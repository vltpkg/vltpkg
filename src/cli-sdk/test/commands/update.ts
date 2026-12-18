import { error } from '@vltpkg/error-cause'
import t from 'tap'
import type { LoadedConfig } from '../../src/config/index.ts'
import type { InstallResult } from '../../src/commands/install.ts'
import * as summary from '../../src/commands/install/summary.ts'
import { isLazyView, loadLazyView } from '../../src/view.ts'

const options = {}
const diff = { the: 'diff' }
let log = ''
t.afterEach(() => (log = ''))

// modules `update.ts` imports: handing the already-loaded copies to
// `t.mockImport` stops tap from reloading (and re-instrumenting) their
// whole import graphs on every call. A test's own mocks still win.
const shared = {
  '@vltpkg/error-cause': await import('@vltpkg/error-cause'),
  '../../src/allow-query.ts':
    await import('../../src/allow-query.ts'),
  '../../src/commands/install/summary.ts': summary,
  '../../src/config/usage.ts':
    await import('../../src/config/usage.ts'),
  '../../src/persist-spec-config.ts':
    await import('../../src/persist-spec-config.ts'),
  '../../src/require-registry.ts':
    await import('../../src/require-registry.ts'),
  '../../src/view.ts': await import('../../src/view.ts'),
}

const Command = await t.mockImport<
  typeof import('../../src/commands/update.ts')
>('../../src/commands/update.ts', {
  ...shared,
  '@vltpkg/graph': {
    assertQuery: async () => {},
    async update() {
      log += 'update\n'
      return {
        graph: {},
        diff,
      }
    },
  },
  '../../src/commands/install/summary.ts': summary,
})

t.test('usage', t => {
  t.matchSnapshot(Command.usage().usage(), 'usage')
  t.end()
})

t.test('update with no arguments', async t => {
  log = ''
  await Command.command({
    positionals: [],
    values: {},
    options,
    explicit: {},
    get: (_key: string) => undefined,
  } as unknown as LoadedConfig)
  t.matchSnapshot(log, 'should call update with expected options')
})

t.test('keeps the diff next to the result', async t => {
  const result = await Command.command({
    positionals: [],
    values: {},
    options,
    explicit: {},
    get: (_key: string) => undefined,
  } as unknown as LoadedConfig)
  t.equal(summary.diffOf(result), diff)
  t.strictSame(
    Object.keys(result),
    ['buildQueue', 'graph'],
    'not in the result',
  )
})

t.test('unknown spec prefix from package.json', async t => {
  const { command } = await t.mockImport<
    typeof import('../../src/commands/update.ts')
  >('../../src/commands/update.ts', {
    ...shared,
    '@vltpkg/graph': {
      assertQuery: async () => {},
      async update() {
        throw error('Protocol nope: is not defined', {
          spec: 'bar@nope:bar@^2.x',
          found: 'nope:',
        })
      },
    },
  })
  await t.rejects(
    command({
      positionals: [],
      values: {},
      options,
      explicit: {},
      get: () => undefined,
    } as unknown as LoadedConfig),
    {
      message: /^Unknown spec prefix "nope:"/,
      cause: { code: 'ECONFIG' },
    },
  )
})

t.test('package names and --target', async t => {
  let seen: unknown
  const { command } = await t.mockImport<
    typeof import('../../src/commands/update.ts')
  >('../../src/commands/update.ts', {
    ...shared,
    '@vltpkg/graph': {
      assertQuery: async () => {},
      async update(opts: { target?: string }) {
        seen = opts.target
        return { graph: {} }
      },
    },
  })
  // target: --target / env; config: vlt.json `target`
  const run = (
    positionals: string[],
    target?: string,
    config?: string,
  ) =>
    command({
      positionals,
      values: {},
      options: config ? { target: config } : options,
      explicit: target === undefined ? {} : { target },
      get: (k: string) =>
        k === 'target' ? (target ?? config) : undefined,
    } as unknown as LoadedConfig)

  await run(['a', '@s/b', 'c.d'])
  t.equal(seen, '#a, #@s/b, #c.d', 'names compile to a query')
  await run([], ':root > *')
  t.equal(seen, ':root > *', '--target as given')
  await run([])
  t.equal(seen, undefined, 'none: update all')
  await run(['a'], '')
  t.equal(seen, '#a', 'empty --target: names')
  await run([], undefined, '#b')
  t.equal(seen, undefined, 'config target: update all')
  await run(['a'], undefined, '#b')
  t.equal(seen, '#a', 'config target + names: names')
  await t.rejects(run(['a'], '#b'), {
    cause: { code: 'EUSAGE', found: 'a' },
  })
  for (const name of ['a@1', '#a', ':root', '../x']) {
    await t.rejects(run([name]), {
      cause: { code: 'EUSAGE', found: name },
    })
  }
})

t.test('views.json returns graph toJSON', t => {
  const mockGraph = {
    buildQueue: [],
    graph: {
      toJSON: () => ({ updated: true }),
    },
  } as unknown as InstallResult

  t.strictSame(Command.views.json(mockGraph), {
    graph: { updated: true },
  })
  t.end()
})

t.test('views.human uses InstallReporter', async t => {
  t.ok(isLazyView(Command.views.human))
  const human = await loadLazyView(Command.views.human)
  t.equal(human.name, 'InstallReporter')
})

t.test('views.markdown is the install markdown view', async t => {
  t.ok(isLazyView(Command.views.markdown))
  const markdown = await loadLazyView(Command.views.markdown)
  t.equal(markdown.name, 'installMarkdownView')
})

// Test JSON view with buildQueue
t.strictSame(
  Command.views.json({
    buildQueue: ['~~foo@1.0.0' as any, '~~bar@2.0.0' as any],
    graph: {
      toJSON: () => ({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
    } as any,
  }),
  {
    buildQueue: ['~~foo@1.0.0', '~~bar@2.0.0'],
    message:
      '2 packages that will need to be built, run "vlt build" to complete the update.',
    graph: { lockfileVersion: 1, options: {}, nodes: {}, edges: {} },
  },
  'json view with buildQueue should include buildQueue, message, and graph',
)

t.test('persists spec config after update', async t => {
  const plan = {
    which: 'project',
    values: { registries: { loc: 'http://loc/' } },
  }
  const setup = async (opts: {
    plan?: typeof plan
    conflict?: boolean
    fail?: boolean
  }) => {
    let log = ''
    const Command = await t.mockImport<
      typeof import('../../src/commands/update.ts')
    >('../../src/commands/update.ts', {
      ...shared,
      '@vltpkg/graph': {
        assertQuery: async () => {},
        async update() {
          log += 'update\n'
          if (opts.fail) throw new Error('update failed')
          return { graph: { toJSON: () => ({}) } }
        },
      },
      '../../src/persist-spec-config.ts': {
        planSpecConfigPersist: () => {
          log += 'plan\n'
          if (opts.conflict) throw new Error('conflict')
          return opts.plan
        },
      },
    })
    const conf = {
      positionals: [],
      values: {},
      options: {},
      explicit: {},
      get: () => undefined,
      addConfigToFile: async (which: string, values: unknown) => {
        log += `write ${which} ${JSON.stringify(values)}\n`
      },
    } as unknown as LoadedConfig
    return {
      Command,
      run: () => Command.command(conf),
      log: () => log,
    }
  }

  t.test('writes after update', async t => {
    const { Command, run, log } = await setup({ plan })
    const res = await run()
    t.equal(
      log(),
      'plan\nupdate\nwrite project {"registries":{"loc":"http://loc/"}}\n',
    )
    t.strictSame(res.persistedConfig, plan)
    t.match(Command.views.json(res), { persistedConfig: plan })
  })
  t.test('no plan, no write', async t => {
    const { run, log } = await setup({})
    t.equal((await run()).persistedConfig, undefined)
    t.equal(log(), 'plan\nupdate\n')
  })
  t.test('failed update, no write', async t => {
    const { run, log } = await setup({ plan, fail: true })
    await t.rejects(run(), { message: 'update failed' })
    t.equal(log(), 'plan\nupdate\n')
  })
  t.test('conflict, no update', async t => {
    const { run, log } = await setup({ plan, conflict: true })
    await t.rejects(run(), { message: 'conflict' })
    t.equal(log(), 'plan\n')
  })
  t.end()
})

t.test('allow-skills', async t => {
  const skills = {
    linked: [{ mount: '.agents/skills/a' }],
    unchanged: [],
    removed: ['.agents/skills/x'],
    conflicts: ['.agents/skills/b'],
    dirs: ['.agents/skills'],
    skipped: ['.claude/skills (not a directory)'],
  }
  let seen: unknown
  const Command = await t.mockImport<
    typeof import('../../src/commands/update.ts')
  >('../../src/commands/update.ts', {
    ...shared,
    '@vltpkg/graph': {
      assertQuery: async () => {},
      async update(opts: {
        allowSkills?: string
        skillsDirs?: string[]
      }) {
        seen = [opts.allowSkills, opts.skillsDirs]
        return {
          graph: { toJSON: () => ({}) },
          ...(opts.allowSkills ? { skills } : null),
        }
      },
    },
  })
  const run = (value?: string, dirs?: string[]) =>
    Command.command({
      positionals: [],
      values: {},
      options: {},
      explicit: {},
      get: (k: string) =>
        k === 'allow-skills' ? value
        : k === 'skills-dir' ? dirs
        : undefined,
    } as unknown as LoadedConfig)

  const res = await run('#foo', [])
  t.strictSame(seen, ['#foo', []], 'passed to update')
  t.equal(res.skills, skills, 'returned')
  t.notOk('skills' in (await run()), 'no skills key when unset')
  t.strictSame(Command.views.json(res), {
    graph: {},
    skills: {
      linked: ['.agents/skills/a'],
      removed: ['.agents/skills/x'],
      conflicts: ['.agents/skills/b'],
      dirs: ['.agents/skills'],
      skipped: ['.claude/skills (not a directory)'],
    },
  })
  const allowSkills = { query: '#foo' }
  t.match(Command.views.json({ ...res, allowSkills }), {
    allowSkills,
  })
})

t.test('saves --allow-skills after update', async t => {
  const setup = async (o: { stored?: string; fail?: boolean }) => {
    const log: string[] = []
    const Command = await t.mockImport<
      typeof import('../../src/commands/update.ts')
    >('../../src/commands/update.ts', {
      ...shared,
      '@vltpkg/graph': {
        assertQuery: async () => {},
        async update() {
          log.push('update')
          if (o.fail) throw new Error('update failed')
          return { graph: {} }
        },
      },
    })
    const conf = {
      positionals: [],
      values: {},
      options: {},
      explicit: { 'allow-skills': '#foo' },
      layers:
        o.stored ? { project: { 'allow-skills': o.stored } } : {},
      get: (k: string) => (k === 'allow-skills' ? '#foo' : undefined),
      addConfigToFile: async (which: string, values: unknown) => {
        log.push(`write ${which} ${JSON.stringify(values)}`)
      },
    } as unknown as LoadedConfig
    return { run: () => Command.command(conf), log }
  }

  t.test('saved', async t => {
    const { run, log } = await setup({})
    t.strictSame((await run()).allowSkills, { query: '#foo' })
    t.strictSame(log, [
      'update',
      'write project {"allow-skills":"#foo"}',
    ])
  })

  t.test('another stored: kept', async t => {
    const { run, log } = await setup({ stored: '#bar' })
    t.strictSame((await run()).allowSkills, {
      query: '#foo',
      stored: { query: '#bar', which: 'project' },
    })
    t.strictSame(log, ['update'])
  })

  t.test('failed update: no write', async t => {
    const { run, log } = await setup({ fail: true })
    await t.rejects(run(), { message: 'update failed' })
    t.strictSame(log, ['update'])
  })
})

t.test('saves --allow-scripts after update', async t => {
  const setup = async (o: {
    explicit?: string
    stored?: string
    fail?: boolean
    invalid?: boolean
  }) => {
    const log: string[] = []
    const Command = await t.mockImport<
      typeof import('../../src/commands/update.ts')
    >('../../src/commands/update.ts', {
      ...shared,
      '@vltpkg/graph': {
        assertQuery: async (q: string, flag: string) => {
          log.push(`check ${flag} ${q}`)
          if (o.invalid) throw new Error('bad query')
        },
        async update({ allowScripts }: { allowScripts: string }) {
          log.push(`update ${allowScripts}`)
          if (o.fail) throw new Error('update failed')
          return { graph: { toJSON: () => ({}) } }
        },
      },
    })
    const conf = {
      positionals: [],
      values: {},
      options: {},
      explicit: o.explicit ? { 'allow-scripts': o.explicit } : {},
      layers:
        o.stored ? { project: { 'allow-scripts': o.stored } } : {},
      get: (k: string) =>
        k === 'allow-scripts' ? (o.explicit ?? o.stored) : undefined,
      addConfigToFile: async (which: string, values: unknown) => {
        log.push(`write ${which} ${JSON.stringify(values)}`)
      },
    } as unknown as LoadedConfig
    return { Command, run: () => Command.command(conf), log }
  }

  t.test('saved', async t => {
    const { Command, run, log } = await setup({ explicit: '#foo' })
    const res = await run()
    t.strictSame(res.allowScripts, { query: '#foo' })
    t.strictSame(log, [
      'check allow-scripts #foo',
      'update #foo',
      'write project {"allow-scripts":"#foo"}',
    ])
    t.match(Command.views.json(res), {
      allowScripts: { query: '#foo' },
    })
  })

  t.test('another stored: kept', async t => {
    const { run, log } = await setup({
      explicit: '#foo',
      stored: '#bar',
    })
    t.strictSame((await run()).allowScripts, {
      query: '#foo',
      stored: { query: '#bar', which: 'project' },
    })
    t.strictSame(log, ['check allow-scripts #foo', 'update #foo'])
  })

  t.test('stored only: not checked, nothing saved', async t => {
    const { run, log } = await setup({ stored: '#bar' })
    t.notOk('allowScripts' in (await run()))
    t.strictSame(log, ['update #bar'])
  })

  t.test('failed update: no write', async t => {
    const { run, log } = await setup({ explicit: '#foo', fail: true })
    await t.rejects(run(), { message: 'update failed' })
    t.strictSame(log, ['check allow-scripts #foo', 'update #foo'])
  })

  t.test('invalid: fails before updating', async t => {
    const { run, log } = await setup({
      explicit: '#bad',
      invalid: true,
    })
    await t.rejects(run(), { message: 'bad query' })
    t.strictSame(log, ['check allow-scripts #bad'])
  })
})
