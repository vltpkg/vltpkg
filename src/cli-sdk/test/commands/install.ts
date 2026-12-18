import { error } from '@vltpkg/error-cause'
import { GraphModifier } from '@vltpkg/graph'
import type { Graph } from '@vltpkg/graph'
import t from 'tap'
import type { LoadedConfig } from '../../src/config/index.ts'
import type { InstallResult } from '../../src/commands/install.ts'
import type { SelfUpdate } from '../../src/self-update.ts'
import { isLazyView, loadLazyView } from '../../src/view.ts'

const options = {}
const parsedAdd = new Map()
let log = ''
t.afterEach(() => (log = ''))

// modules `install.ts` imports: handing the already-loaded copies to
// `t.mockImport` stops tap from reloading (and re-instrumenting) their
// whole import graphs on every call. A test's own mocks still win.
// `parse-add-remove-args.ts`, `save-types.ts` and
// `migrate-workspaces.ts` stay out: they import `@vltpkg/graph`, which
// every test here mocks.
const shared = {
  '../../src/allow-query.ts':
    await import('../../src/allow-query.ts'),
  '../../src/allow-skills.ts':
    await import('../../src/allow-skills.ts'),
  '../../src/commands/install/summary.ts':
    await import('../../src/commands/install/summary.ts'),
  '../../src/config/usage.ts':
    await import('../../src/config/usage.ts'),
  '../../src/global.ts': await import('../../src/global.ts'),
  '../../src/global-bin-dir.ts':
    await import('../../src/global-bin-dir.ts'),
  '../../src/install-options.ts':
    await import('../../src/install-options.ts'),
  '../../src/persist-spec-config.ts':
    await import('../../src/persist-spec-config.ts'),
  '../../src/require-registry.ts':
    await import('../../src/require-registry.ts'),
  '../../src/self-update.ts':
    await import('../../src/self-update.ts'),
  '../../src/telemetry.ts': await import('../../src/telemetry.ts'),
  '../../src/view.ts': await import('../../src/view.ts'),
}

const Command = await t.mockImport<
  typeof import('../../src/commands/install.ts')
>('../../src/commands/install.ts', {
  ...shared,
  '@vltpkg/graph': {
    GraphModifier,
    assertQuery: async () => {},
    async install() {
      log += 'install\n'
      return {
        graph: {
          toJSON: () => ({}),
        },
      }
    },
  },
  '../../src/parse-add-remove-args.ts': {
    parseAddArgs: (conf: LoadedConfig) => {
      const items =
        conf.positionals.length > 0 ?
          `from ${conf.positionals.join(',')}`
        : ''
      const values =
        Object.keys(conf.values).length > 0 ?
          `, with values ${Object.entries(conf.values).join('=')}`
        : ''
      log += `parse add args ${items}${values}\n`
      return { add: parsedAdd }
    },
  },
  '../../src/save-types.ts': {
    addTypesDeps: async (_: LoadedConfig, add: unknown) => {
      log += `add types deps, parsed map: ${add === parsedAdd}\n`
    },
  },
})

t.matchSnapshot(Command.usage().usage(), 'usage')

await Command.command({
  positionals: [],
  values: {},
  options,
  explicit: {},
  get: () => undefined,
} as unknown as LoadedConfig)
t.matchSnapshot(log, 'should call install with expected options')

// adds a new package
await Command.command({
  positionals: ['abbrev@2'],
  values: { 'save-dev': true },
  options,
  explicit: {},
  get: () => undefined,
} as unknown as LoadedConfig)
t.matchSnapshot(log, 'should install adding a new dependency')

// adds matching @types/* packages
await Command.command({
  positionals: ['express'],
  values: { 'save-types': true },
  options,
  explicit: {},
  get: () => undefined,
} as unknown as LoadedConfig)
t.matchSnapshot(log, 'should add types deps with save-types')

// Helper to create mock nodes
const mockNode = (
  name: string,
  version: string,
  importer = false,
) => ({
  id: `~~${name}@${version}`,
  name,
  version,
  importer,
})

// Helper to create a mock "from" (actual) graph with a set of node IDs
const mockFrom = (...ids: string[]) => ({
  nodes: new Map(ids.map(id => [id, true])),
})

// Test JSON view with no diff (e.g. lockfile-only mode)
t.strictSame(
  Command.views.json({
    graph: {} as any,
  }),
  {
    add: [],
    added: 0,
    change: [],
    changed: 0,
    remove: [],
    removed: 0,
  },
  'json view without diff should return empty diff result',
)

// Test JSON view with added packages
t.strictSame(
  Command.views.json({
    graph: {} as any,
    diff: {
      nodes: {
        add: new Set([mockNode('simple-output', '3.0.0')]),
        delete: new Set(),
      },
    } as any,
  }),
  {
    add: [{ name: 'simple-output', version: '3.0.0' }],
    added: 1,
    change: [],
    changed: 0,
    remove: [],
    removed: 0,
  },
  'json view should show added packages',
)

// Test JSON view with removed packages (node was on disk = real removal)
t.strictSame(
  Command.views.json({
    graph: {} as any,
    diff: {
      from: mockFrom('~~old-dep@1.0.0'),
      nodes: {
        add: new Set(),
        delete: new Set([mockNode('old-dep', '1.0.0')]),
      },
    } as any,
  }),
  {
    add: [],
    added: 0,
    change: [],
    changed: 0,
    remove: [{ name: 'old-dep', version: '1.0.0' }],
    removed: 1,
  },
  'json view should show removed packages',
)

// Test JSON view with changed packages (same name in both add and delete)
t.strictSame(
  Command.views.json({
    graph: {} as any,
    diff: {
      from: mockFrom('~~my-dep@1.0.0'),
      nodes: {
        add: new Set([mockNode('my-dep', '2.0.0')]),
        delete: new Set([mockNode('my-dep', '1.0.0')]),
      },
    } as any,
  }),
  {
    add: [],
    added: 0,
    change: [{ name: 'my-dep', from: '1.0.0', to: '2.0.0' }],
    changed: 1,
    remove: [],
    removed: 0,
  },
  'json view should show changed packages',
)

// Test JSON view with a mix of add, change, and remove
t.strictSame(
  Command.views.json({
    graph: {} as any,
    diff: {
      from: mockFrom('~~removed-dep@1.0.0', '~~updated-dep@2.0.0'),
      nodes: {
        add: new Set([
          mockNode('new-dep', '1.0.0'),
          mockNode('updated-dep', '3.0.0'),
        ]),
        delete: new Set([
          mockNode('removed-dep', '1.0.0'),
          mockNode('updated-dep', '2.0.0'),
        ]),
      },
    } as any,
  }),
  {
    add: [{ name: 'new-dep', version: '1.0.0' }],
    added: 1,
    change: [{ name: 'updated-dep', from: '2.0.0', to: '3.0.0' }],
    changed: 1,
    remove: [{ name: 'removed-dep', version: '1.0.0' }],
    removed: 1,
  },
  'json view should categorize add, change, and remove correctly',
)

// Test JSON view filters out importers
t.strictSame(
  Command.views.json({
    graph: {} as any,
    diff: {
      nodes: {
        add: new Set([
          mockNode('my-project', '1.0.0', true),
          mockNode('real-dep', '2.0.0'),
        ]),
        delete: new Set([mockNode('my-project', '0.9.0', true)]),
      },
    } as any,
  }),
  {
    add: [{ name: 'real-dep', version: '2.0.0' }],
    added: 1,
    change: [],
    changed: 0,
    remove: [],
    removed: 0,
  },
  'json view should filter out importer nodes',
)

// Test JSON view: already-missing optional deps should NOT be reported as removed.
// These are platform-specific binaries (e.g. lightningcss-android-arm64) that
// were never installed because they don't match the current OS/arch. The diff's
// optionalFail moves them to the delete set, but they were never on disk (not
// in the "from" actual graph) so they should be filtered out.
t.strictSame(
  Command.views.json({
    graph: {} as any,
    diff: {
      from: mockFrom(), // empty actual graph — nothing was on disk
      nodes: {
        add: new Set(),
        delete: new Set([
          mockNode('lightningcss-android-arm64', '1.29.3'),
          mockNode('@rolldown/binding-win32-x64-msvc', '1.0.0'),
        ]),
      },
    } as any,
  }),
  {
    add: [],
    added: 0,
    change: [],
    changed: 0,
    remove: [],
    removed: 0,
  },
  'json view should NOT report already-missing optional deps as removed',
)

// Test JSON view: optional dep that WAS installed and is actually being
// removed should still appear in the remove list.
t.strictSame(
  Command.views.json({
    graph: {} as any,
    diff: {
      // The dep existed in the actual graph (was on disk)
      from: mockFrom('~~lightningcss-linux-x64-gnu@1.29.3'),
      nodes: {
        add: new Set(),
        delete: new Set([
          mockNode('lightningcss-linux-x64-gnu', '1.29.3'),
        ]),
      },
    } as any,
  }),
  {
    add: [],
    added: 0,
    change: [],
    changed: 0,
    remove: [
      { name: 'lightningcss-linux-x64-gnu', version: '1.29.3' },
    ],
    removed: 1,
  },
  'json view should report actually-installed optional dep as removed when deleted',
)

// Test JSON view with buildQueue
t.strictSame(
  Command.views.json({
    buildQueue: ['~~foo@1.0.0' as any, '~~bar@2.0.0' as any],
    graph: {} as any,
    diff: {
      nodes: {
        add: new Set([
          mockNode('foo', '1.0.0'),
          mockNode('bar', '2.0.0'),
        ]),
        delete: new Set(),
      },
    } as any,
  }),
  {
    add: [
      { name: 'foo', version: '1.0.0' },
      { name: 'bar', version: '2.0.0' },
    ],
    added: 2,
    change: [],
    changed: 0,
    remove: [],
    removed: 0,
    buildQueue: ['~~foo@1.0.0', '~~bar@2.0.0'],
    message:
      '2 packages that will need to be built, run "vlt build" to complete the install.',
  },
  'json view with buildQueue should include buildQueue and message',
)

// Test JSON view with empty buildQueue (should not include buildQueue or message)
t.strictSame(
  Command.views.json({
    buildQueue: [],
    graph: {} as any,
  }),
  {
    add: [],
    added: 0,
    change: [],
    changed: 0,
    remove: [],
    removed: 0,
  },
  'json view with empty buildQueue should not include buildQueue or message',
)

t.test('an up-to-date tree', async t => {
  const seen: { upToDateCheck?: boolean }[] = []
  const Command = await t.mockImport<
    typeof import('../../src/commands/install.ts')
  >('../../src/commands/install.ts', {
    ...shared,
    '@vltpkg/graph': {
      GraphModifier,
      assertQuery: async () => {},
      async install(o: { upToDateCheck?: boolean }) {
        seen.push(o)
        return {
          buildQueue: ['~~built@1.0.0'],
          upToDate: {
            nodes: 4,
            add: [['gone', '1.0.0'], ['git-opt']],
          },
        }
      },
    },
    '../../src/parse-add-remove-args.ts': {
      parseAddArgs: () => ({ add: new Map() }),
    },
    '../../src/save-types.ts': { addTypesDeps: async () => {} },
  })
  const result = await Command.command({
    positionals: [],
    values: {},
    options,
    explicit: {},
    get: () => undefined,
  } as unknown as LoadedConfig)
  t.equal(seen[0]?.upToDateCheck, true, 'vlt install checks')
  t.ok('graph' in result, 'an install result')
  t.equal(
    JSON.stringify(Command.views.json(result)),
    JSON.stringify({
      add: [{ name: 'gone', version: '1.0.0' }, { name: 'git-opt' }],
      added: 2,
      change: [],
      changed: 0,
      remove: [],
      removed: 0,
      buildQueue: ['~~built@1.0.0'],
      message:
        '1 packages that will need to be built, run "vlt build" to complete the install.',
    }),
    'what a full no-op prints',
  )
})

t.test('frozen-lockfile flag', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'test',
      version: '1.0.0',
    }),
    'vlt-lock.json': JSON.stringify({
      lockfileVersion: 1,
      options: {},
      nodes: {},
      edges: {},
    }),
  })

  const options = {
    projectRoot: dir,
    scurry: { relativePosix: () => '' },
    'frozen-lockfile': true,
  }

  let log = ''
  const Command = await t.mockImport<
    typeof import('../../src/commands/install.ts')
  >('../../src/commands/install.ts', {
    ...shared,
    '@vltpkg/graph': {
      GraphModifier,
      assertQuery: async () => {},
      async install(opts: any, add: any) {
        log += `install frozenLockfile=${opts.frozenLockfile}\n`
        if (add && add.size > 0) {
          log += `add packages: ${add.size}\n`
        }
        return {
          graph: {
            toJSON: () => ({}),
          },
        }
      },
      asDependency: (dep: any) => dep,
      addKey: (spec: any) =>
        spec.name === '(unknown)' ? spec.spec : spec.name,
    },
  })

  await Command.command({
    positionals: [],
    values: {},
    options,
    explicit: {},
    get: () => undefined,
  } as unknown as LoadedConfig)

  t.match(
    log,
    /install frozenLockfile=true/,
    'should pass frozenLockfile to install',
  )
})

t.test('lockfile-only flag', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'test',
      version: '1.0.0',
    }),
  })

  const options = {
    projectRoot: dir,
    scurry: { relativePosix: () => '' },
    'lockfile-only': true,
  }

  let log = ''
  const Command = await t.mockImport<
    typeof import('../../src/commands/install.ts')
  >('../../src/commands/install.ts', {
    ...shared,
    '@vltpkg/graph': {
      GraphModifier,
      assertQuery: async () => {},
      async install(opts: any, add: any) {
        log += `install lockfileOnly=${opts.lockfileOnly}\n`
        if (add && add.size > 0) {
          log += `add packages: ${add.size}\n`
        }
        return {
          graph: {},
        }
      },
      asDependency: (dep: any) => dep,
      addKey: (spec: any) =>
        spec.name === '(unknown)' ? spec.spec : spec.name,
    },
  })

  await Command.command({
    positionals: [],
    values: {},
    options,
    explicit: {},
    get: () => undefined,
  } as unknown as LoadedConfig)

  t.match(
    log,
    /install lockfileOnly=true/,
    'should pass lockfileOnly to install',
  )
})

t.test('persists spec config after install', async t => {
  const plan = {
    which: 'project',
    values: { registries: { loc: 'http://loc/' } },
  }
  const setup = async (opts: {
    plan?: typeof plan
    conflict?: boolean
    fail?: boolean | Error
  }) => {
    let log = ''
    const Command = await t.mockImport<
      typeof import('../../src/commands/install.ts')
    >('../../src/commands/install.ts', {
      ...shared,
      '@vltpkg/graph': {
        GraphModifier,
        assertQuery: async () => {},
        async install() {
          log += 'install\n'
          if (opts.fail instanceof Error) throw opts.fail
          if (opts.fail) throw new Error('install failed')
          return { graph: {} }
        },
      },
      '../../src/parse-add-remove-args.ts': {
        parseAddArgs: () => ({ add: new Map() }),
      },
      '../../src/save-types.ts': {
        addTypesDeps: async () => {
          log += 'types\n'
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
      values: { 'save-types': true },
      options: {},
      explicit: {},
      get: () => undefined,
      addConfigToFile: async (which: string, values: unknown) => {
        log += `write ${which} ${JSON.stringify(values)}\n`
      },
    } as unknown as LoadedConfig
    return {
      run: async () => (await Command.command(conf)) as InstallResult,
      log: () => log,
    }
  }

  t.test('writes after install', async t => {
    const { run, log } = await setup({ plan })
    const res = await run()
    t.equal(
      log(),
      'plan\ntypes\ninstall\nwrite project {"registries":{"loc":"http://loc/"}}\n',
    )
    t.strictSame(res.persistedConfig, plan)
  })
  t.test('no plan, no write', async t => {
    const { run, log } = await setup({})
    const res = await run()
    t.equal(log(), 'plan\ntypes\ninstall\n')
    t.equal(res.persistedConfig, undefined)
  })
  t.test('failed install, no write', async t => {
    const { run, log } = await setup({ plan, fail: true })
    await t.rejects(run(), { message: 'install failed' })
    t.equal(log(), 'plan\ntypes\ninstall\n')
  })
  t.test('unknown spec prefix from package.json', async t => {
    const { run } = await setup({
      fail: error('Protocol nope: is not defined', {
        spec: 'bar@nope:bar@^2.x',
        found: 'nope:',
      }),
    })
    await t.rejects(run(), {
      message:
        /^Unknown spec prefix "nope:" in "bar@nope:bar@\^2\.x"/,
      cause: { code: 'ECONFIG' },
    })
  })
  t.test('conflict, no install', async t => {
    const { run, log } = await setup({ plan, conflict: true })
    await t.rejects(run(), { message: 'conflict' })
    t.equal(log(), 'plan\n')
  })
  t.end()
})

t.test('migrates workspaces after install', async t => {
  const migrated = {
    source: 'package.json' as const,
    workspaces: ['packages/*'],
  }
  const spec = {
    importer: 'packages/app',
    name: 'utils',
    type: 'dependencies' as const,
    from: '^1.0.0',
    to: 'workspace:*' as const,
  }
  const setup = async (
    options: Record<string, unknown>,
    fail = false,
    { specs = [] as (typeof spec)[], save = true } = {},
  ) => {
    const calls: string[] = []
    const Command = await t.mockImport<
      typeof import('../../src/commands/install.ts')
    >('../../src/commands/install.ts', {
      ...shared,
      '@vltpkg/graph': {
        GraphModifier,
        assertQuery: async () => {},
        async install() {
          calls.push('install')
          if (fail) throw new Error('install failed')
          return { graph: {} }
        },
      },
      '../../src/parse-add-remove-args.ts': {
        parseAddArgs: () => ({ add: new Map() }),
      },
      '../../src/save-types.ts': { addTypesDeps: async () => {} },
      '../../src/migrate-workspaces.ts': {
        findWorkspaceSpecs: () => {
          calls.push('find')
          return specs
        },
        addWorkspaceSpecs: (_: unknown, s: (typeof spec)[]) => {
          calls.push(`add ${s.length}`)
          return s
        },
        migrateWorkspaces: (c: LoadedConfig) => {
          calls.push(`migrate ${c === conf}`)
          return save ? migrated : undefined
        },
        warnWorkspaceModifiers: () => {},
      },
    })
    const conf = {
      positionals: [],
      values: {},
      explicit: {},
      options,
      get: () => undefined,
    } as unknown as LoadedConfig
    return {
      run: async () => (await Command.command(conf)) as InstallResult,
      calls,
    }
  }

  t.test('saves after install', async t => {
    const { run, calls } = await setup({})
    const res = await run()
    t.strictSame(calls, ['find', 'add 0', 'install', 'migrate true'])
    t.strictSame(res.migratedWorkspaces, migrated)
    t.match(Command.views.json(res), { migratedWorkspaces: migrated })
  })
  t.test('workspace references saved by the install', async t => {
    const { run, calls } = await setup({}, false, { specs: [spec] })
    const res = await run()
    t.strictSame(calls, ['find', 'add 1', 'install', 'migrate true'])
    t.strictSame(res.migratedWorkspaces, {
      ...migrated,
      specs: [spec],
    })
    t.match(Command.views.json(res), {
      migratedWorkspaces: { specs: [spec] },
    })
  })
  t.test('references w/o a vlt.json save', async t => {
    const { run } = await setup({}, false, {
      specs: [spec],
      save: false,
    })
    const res = await run()
    t.strictSame(res.migratedWorkspaces, { specs: [spec] })
  })
  for (const flag of ['frozen-lockfile', 'expect-lockfile']) {
    t.test(`not with --${flag}`, async t => {
      const { run, calls } = await setup({ [flag]: true })
      const res = await run()
      t.strictSame(calls, ['find', 'add 0', 'install'])
      t.equal(res.migratedWorkspaces, undefined)
    })
  }
  t.test('failed install, no write', async t => {
    const { run, calls } = await setup({}, true)
    await t.rejects(run(), { message: 'install failed' })
    t.strictSame(calls, ['find', 'add 0', 'install'])
  })
  t.end()
})

t.test('json view includes persistedConfig', async t => {
  const persistedConfig = {
    which: 'project' as const,
    values: { registries: { loc: 'http://loc/' } },
  }
  t.match(Command.views.json({ graph: {} as any, persistedConfig }), {
    persistedConfig,
  })
})

t.test('allow-skills', async t => {
  const skills = {
    linked: [{ mount: '.agents/skills/a' }],
    unchanged: [{ mount: '.agents/skills/c' }],
    removed: ['.agents/skills/x'],
    conflicts: ['.claude/skills/b'],
    dirs: ['.agents/skills', '.claude/skills'],
  }
  let seen: unknown
  const Command = await t.mockImport<
    typeof import('../../src/commands/install.ts')
  >('../../src/commands/install.ts', {
    ...shared,
    '@vltpkg/graph': {
      GraphModifier,
      assertQuery: async () => {},
      async install(opts: {
        allowSkills?: string
        skillsDirs?: string[]
      }) {
        seen = [opts.allowSkills, opts.skillsDirs]
        return {
          graph: {},
          ...(opts.allowSkills ? { skills } : null),
        }
      },
    },
    '../../src/parse-add-remove-args.ts': {
      parseAddArgs: () => ({ add: new Map() }),
    },
    '../../src/save-types.ts': { addTypesDeps: async () => {} },
  })
  const run = async (value?: string, dirs?: string[]) =>
    (await Command.command({
      positionals: [],
      values: {},
      options: {},
      explicit: {},
      get: (k: string) =>
        k === 'allow-skills' ? value
        : k === 'skills-dir' ? dirs
        : undefined,
    } as unknown as LoadedConfig)) as InstallResult

  const res = await run('#foo', ['.claude/skills'])
  t.strictSame(
    seen,
    ['#foo', ['.claude/skills']],
    'passed to install',
  )
  t.equal(res.skills, skills, 'returned')
  t.notOk('skills' in (await run()), 'no skills key when unset')

  const json = (s: object) => {
    const r = Command.views.json({
      graph: {},
      skills: s,
    } as unknown as InstallResult)
    // self-update hand-off returns only { self }
    return 'skills' in r ? r.skills : undefined
  }
  const out = {
    linked: ['.agents/skills/a'],
    removed: ['.agents/skills/x'],
    conflicts: ['.claude/skills/b'],
    dirs: ['.agents/skills', '.claude/skills'],
  }
  t.strictSame(json(skills), out)
  const notes = {
    skipped: ['.kiro/skills (outside the project)'],
    gitignore: ['.claude/skills/.gitignore'],
  }
  t.strictSame(json({ ...skills, ...notes }), { ...out, ...notes })
  const unmatched = [{ pattern: 'x', skills: ['a'] }]
  t.strictSame(json({ ...skills, unmatched }), { ...out, unmatched })
  const allowSkills = { query: '#foo' }
  t.match(
    Command.views.json({ graph: {}, allowSkills } as InstallResult),
    { allowSkills },
  )
})

t.test('saves --allow-skills after install', async t => {
  const setup = async (o: {
    explicit?: string
    stored?: string
    fail?: boolean
    lockfileOnly?: boolean
    yes?: boolean
  }) => {
    const log: string[] = []
    const Command = await t.mockImport<
      typeof import('../../src/commands/install.ts')
    >('../../src/commands/install.ts', {
      ...shared,
      '@vltpkg/graph': {
        GraphModifier,
        assertQuery: async () => {},
        async install() {
          log.push('install')
          if (o.fail) throw new Error('install failed')
          return { graph: {} }
        },
      },
      '../../src/parse-add-remove-args.ts': {
        parseAddArgs: () => ({ add: new Map() }),
      },
      '../../src/save-types.ts': { addTypesDeps: async () => {} },
    })
    const conf = {
      positionals: [],
      values: {},
      options: { 'lockfile-only': o.lockfileOnly },
      explicit: o.explicit ? { 'allow-skills': o.explicit } : {},
      layers:
        o.stored ? { project: { 'allow-skills': o.stored } } : {},
      get: (k: string) =>
        k === 'allow-skills' ? (o.explicit ?? o.stored)
        : k === 'yes' ? o.yes
        : undefined,
      addConfigToFile: async (which: string, values: unknown) => {
        log.push(`write ${which} ${JSON.stringify(values)}`)
      },
    } as unknown as LoadedConfig
    return {
      run: async () => (await Command.command(conf)) as InstallResult,
      log,
    }
  }

  t.test('nothing stored: saved', async t => {
    const { run, log } = await setup({ explicit: '#foo' })
    const res = await run()
    t.strictSame(log, [
      'install',
      'write project {"allow-skills":"#foo"}',
    ])
    t.strictSame(res.allowSkills, { query: '#foo' })
  })

  t.test('same stored: no write', async t => {
    const { run, log } = await setup({
      explicit: '#foo',
      stored: '#foo',
    })
    t.notOk('allowSkills' in (await run()))
    t.strictSame(log, ['install'])
  })

  t.test('another stored: kept, -y changes nothing', async t => {
    for (const yes of [false, true]) {
      const { run, log } = await setup({
        explicit: '#foo',
        stored: '#bar',
        yes,
      })
      t.strictSame((await run()).allowSkills, {
        query: '#foo',
        stored: { query: '#bar', which: 'project' },
      })
      t.strictSame(log, ['install'])
    }
  })

  t.test('stored only, or :not(*): nothing', async t => {
    for (const o of [{ stored: '#bar' }, { explicit: ':not(*)' }]) {
      const { run, log } = await setup(o)
      t.notOk('allowSkills' in (await run()))
      t.strictSame(log, ['install'])
    }
  })

  t.test('failed install: no write', async t => {
    const { run, log } = await setup({ explicit: '#foo', fail: true })
    await t.rejects(run(), { message: 'install failed' })
    t.strictSame(log, ['install'])
  })

  t.test('lockfile-only: no write', async t => {
    const { run, log } = await setup({
      explicit: '#foo',
      lockfileOnly: true,
    })
    t.notOk('allowSkills' in (await run()))
    t.strictSame(log, ['install'])
  })
})

t.test('--global', async t => {
  let glog = ''
  let fail = false
  let failPersist = false
  let failResolve = false
  const add = new Map()
  const created = ['/g/packages/foo-ws']
  const importers = new Set(['workspace~packages+foo-ws'])
  const global = {
    binDir: '/g/bin',
    source: 'global-dir' as const,
    bins: ['foo'],
    conflicts: [],
    inPath: true,
    otherDirs: [],
  }
  const binDir = { dir: '/g/bin', source: 'global-dir', inPath: true }
  const options = { projectRoot: '/g', scurry: {}, force: true }
  const selfResult: SelfUpdate = {
    case: 'global-project',
    status: 'updated',
    from: '1.0.0',
    to: '1.1.0',
    dir: '/g/bin',
  }
  let selfPlan: unknown = undefined
  let keep: string | undefined = undefined
  const Command = await t.mockImport<
    typeof import('../../src/commands/install.ts')
  >('../../src/commands/install.ts', {
    ...shared,
    '@vltpkg/graph': {
      GraphModifier,
      assertQuery: async () => {},
      async install(
        o: { keepNodes?: Set<string>; upToDateCheck?: boolean },
        a: unknown,
      ) {
        const k = o.keepNodes ? ` ${[...o.keepNodes].join()}` : ''
        // global bins are linked from the graph
        const c = o.upToDateCheck ? ' checked' : ''
        glog += `install ${a === add}${k}${c}\n`
        if (fail) throw new Error('nope')
        return { graph: { nodes: new Map() } }
      },
    },
    '../../src/save-types.ts': {
      addTypesDeps: async () => {
        glog += 'types\n'
      },
    },
    '../../src/parse-add-remove-args.ts': {
      parseAddArgs: () => {
        glog += 'parse\n'
        return { add: new Map() }
      },
    },
    '../../src/self-update.ts': {
      selfUpdate: async () => {
        glog += 'self\n'
        return selfPlan
      },
      runningStoreDep: async () => keep,
      deferSelfRemove: async (
        root: string,
        _: unknown,
        k?: string,
      ) => {
        glog += `defer ${root} ${k}\n`
      },
    },
    '../../src/persist-spec-config.ts': {
      planSpecConfigPersist: () => {
        glog += 'persist\n'
        if (failPersist) throw new Error('persist')
      },
    },
    '../../src/global-bin-dir.ts': {
      resolveGlobalBinDir: async (
        _: unknown,
        o?: { selfUnwritable?: boolean },
      ) => {
        glog += `resolve ${!!o?.selfUnwritable}\n`
        if (failResolve) throw new Error('resolve')
        return binDir
      },
    },
    '../../src/global.ts': {
      assertGlobalOptions: () => {
        glog += 'assert\n'
      },
      parseGlobalAddArgs: async () => {
        glog += 'parse global\n'
        return { add, created, importers }
      },
      removeGlobalWorkspaces: async (dirs: string[]) => {
        glog += `remove ${dirs.join()}\n`
      },
      linkGlobalBins: async (
        _: unknown,
        opts: {
          projectRoot: string
          scurry: unknown
          force: boolean
          binDir: unknown
          fallback: () => Promise<unknown>
        },
        i: unknown,
      ) => {
        const { projectRoot, scurry, force } = opts
        const same =
          projectRoot === '/g' &&
          scurry === options.scurry &&
          force &&
          opts.binDir === binDir
        glog += `link ${same} ${i === importers}\n`
        await opts.fallback()
        return global
      },
    },
  })
  const conf = (globalRoot?: string, values = {}) =>
    ({
      globalRoot,
      projectRoot: '/g',
      positionals: ['foo'],
      values,
      options,
      explicit: {},
      get: () => undefined,
    }) as unknown as LoadedConfig

  const res = (await Command.command(conf('/g'))) as InstallResult
  t.equal(res.global, global)
  t.equal(res.self, undefined)
  t.equal(
    glog,
    'assert\npersist\nself\nresolve false\nparse global\ninstall true\ndefer /g undefined\nlink true true\nresolve true\n',
  )

  glog = ''
  const local = (await Command.command(conf())) as InstallResult
  t.equal(local.global, undefined)
  t.equal(
    glog,
    'persist\nself\nparse\ninstall false checked\n',
    'no global helpers',
  )

  glog = ''
  const types = { 'save-types': true }
  await Command.command(conf('/g', types))
  t.equal(
    glog,
    'assert\npersist\nself\nresolve false\nparse global\ninstall true\ndefer /g undefined\nlink true true\nresolve true\n',
    'no types deps in global ws',
  )
  glog = ''
  await Command.command(conf(undefined, types))
  t.equal(
    glog,
    'persist\nself\nparse\ntypes\ninstall false checked\n',
  )

  glog = ''
  keep = 'running'
  await Command.command(conf('/g'))
  t.match(glog, 'install true running\n', 'running vlt kept')
  t.match(glog, 'defer /g running\n')
  keep = undefined

  glog = ''
  selfPlan = { done: selfResult }
  t.strictSame(await Command.command(conf('/g')), {
    self: selfResult,
  })
  t.equal(glog, 'assert\npersist\nself\n', 'nothing installed')

  glog = ''
  selfPlan = {
    selfUnwritable: true,
    finish: async (g: unknown) => {
      glog += `finish ${g === global}\n`
      return selfResult
    },
  }
  const boot = (await Command.command(conf('/g'))) as InstallResult
  t.equal(boot.self, selfResult)
  t.equal(boot.global, global)
  t.equal(
    glog,
    'assert\npersist\nself\nresolve true\nparse global\ninstall true\ndefer /g undefined\nlink true true\nresolve true\nfinish true\n',
  )
  selfPlan = undefined

  glog = ''
  failPersist = true
  await t.rejects(Command.command(conf('/g')), { message: 'persist' })
  t.equal(glog, 'assert\npersist\n', 'no workspace created')
  failPersist = false

  glog = ''
  failResolve = true
  await t.rejects(Command.command(conf('/g')), { message: 'resolve' })
  t.equal(
    glog,
    'assert\npersist\nself\nresolve false\n',
    'resolved before any workspace is created',
  )
  failResolve = false

  glog = ''
  const badOptions = Object.defineProperty(conf('/g'), 'options', {
    get: () => {
      throw new Error('options')
    },
  })
  await t.rejects(Command.command(badOptions), { message: 'options' })
  t.equal(
    glog,
    'assert\npersist\nself\nresolve false\nparse global\nremove /g/packages/foo-ws\n',
    'removed on any error before install',
  )

  glog = ''
  fail = true
  await t.rejects(Command.command(conf('/g')), { message: 'nope' })
  t.equal(
    glog,
    'assert\npersist\nself\nresolve false\nparse global\ninstall true\nremove /g/packages/foo-ws\n',
    'created workspaces removed',
  )

  glog = ''
  await t.rejects(Command.command(conf()), { message: 'nope' })
  t.equal(glog, 'persist\nself\nparse\ninstall false checked\n')

  t.match(
    Command.views.json({
      graph: {} as unknown as Graph,
      buildQueue: ['~~x@1.0.0'],
      global,
    }),
    {
      message:
        '1 packages that will need to be built, run "vlt build -g" to complete the install.',
      global,
    },
  )
  t.strictSame(
    Command.views.json({ self: selfResult }),
    { self: selfResult },
    'self only',
  )
  t.match(
    Command.views.json({
      graph: {} as unknown as Graph,
      global,
      self: selfResult,
    }),
    { added: 0, global, self: selfResult },
  )
})

t.test('saves --allow-scripts after install', async t => {
  const setup = async (o: {
    explicit?: string
    stored?: string
    fail?: boolean
    lockfileOnly?: boolean
    invalid?: boolean
  }) => {
    const log: string[] = []
    const Command = await t.mockImport<
      typeof import('../../src/commands/install.ts')
    >('../../src/commands/install.ts', {
      ...shared,
      '@vltpkg/graph': {
        GraphModifier,
        assertQuery: async (q: string, flag: string) => {
          log.push(`check ${flag} ${q}`)
          if (o.invalid) throw new Error('bad query')
        },
        async install({ allowScripts }: { allowScripts: string }) {
          log.push(`install ${allowScripts}`)
          if (o.fail) throw new Error('install failed')
          return { graph: {} }
        },
      },
      '../../src/parse-add-remove-args.ts': {
        parseAddArgs: () => ({ add: new Map() }),
      },
      '../../src/save-types.ts': { addTypesDeps: async () => {} },
    })
    const conf = {
      positionals: [],
      values: {},
      options: { 'lockfile-only': o.lockfileOnly },
      explicit: o.explicit ? { 'allow-scripts': o.explicit } : {},
      layers:
        o.stored ? { project: { 'allow-scripts': o.stored } } : {},
      get: (k: string) =>
        k === 'allow-scripts' ? (o.explicit ?? o.stored) : undefined,
      addConfigToFile: async (which: string, values: unknown) => {
        log.push(`write ${which} ${JSON.stringify(values)}`)
      },
    } as unknown as LoadedConfig
    return {
      Command,
      run: async () => (await Command.command(conf)) as InstallResult,
      log,
    }
  }

  t.test('nothing stored: saved', async t => {
    const { Command, run, log } = await setup({ explicit: '#foo' })
    const res = await run()
    t.strictSame(log, [
      'check allow-scripts #foo',
      'install #foo',
      'write project {"allow-scripts":"#foo"}',
    ])
    t.strictSame(res.allowScripts, { query: '#foo' })
    t.match(Command.views.json(res), {
      allowScripts: { query: '#foo' },
    })
  })

  t.test('same stored: no write', async t => {
    const { run, log } = await setup({
      explicit: '#foo',
      stored: '#foo',
    })
    t.notOk('allowScripts' in (await run()))
    t.strictSame(log, ['check allow-scripts #foo', 'install #foo'])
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
    t.strictSame(log, ['check allow-scripts #foo', 'install #foo'])
  })

  t.test('stored only, or :not(*): nothing', async t => {
    const stored = await setup({ stored: '#bar' })
    t.notOk('allowScripts' in (await stored.run()))
    t.strictSame(stored.log, ['install #bar'], 'stored: not checked')
    const none = await setup({ explicit: ':not(*)' })
    t.notOk('allowScripts' in (await none.run()))
    t.strictSame(none.log, [
      'check allow-scripts :not(*)',
      'install :not(*)',
    ])
  })

  t.test('failed install: no write', async t => {
    const { run, log } = await setup({ explicit: '#foo', fail: true })
    await t.rejects(run(), { message: 'install failed' })
    t.strictSame(log, ['check allow-scripts #foo', 'install #foo'])
  })

  t.test('lockfile-only: no write', async t => {
    const { run, log } = await setup({
      explicit: '#foo',
      lockfileOnly: true,
    })
    t.notOk('allowScripts' in (await run()))
    t.strictSame(log, ['check allow-scripts #foo', 'install #foo'])
  })

  t.test('invalid: fails before installing', async t => {
    const { run, log } = await setup({
      explicit: '#bad',
      invalid: true,
    })
    await t.rejects(run(), { message: 'bad query' })
    t.strictSame(log, ['check allow-scripts #bad'])
  })
})

t.test('views.markdown is the install markdown view', async t => {
  t.ok(isLazyView(Command.views.markdown))
  const markdown = await loadLazyView(Command.views.markdown)
  t.equal(markdown.name, 'installMarkdownView')
})
