import { joinDepIDTuple } from '@vltpkg/dep-id'
import { emitter } from '@vltpkg/output'
import type { Events } from '@vltpkg/output'
import * as ink from 'ink'
import { PassThrough } from 'node:stream'
import { setTimeout } from 'node:timers/promises'
import t from 'tap'
import type { InstallResult } from '../../../src/commands/install.ts'
import type { LoadedConfig } from '../../../src/config/index.ts'
import type { GlobalBins } from '../../../src/global.ts'
import type { SelfUpdate } from '../../../src/self-update.ts'
import type { OfferOptions } from '../../../src/shell-setup/index.ts'

let out = ''
const stdout = Object.assign(new PassThrough(), {
  columns: 200,
  rows: 24,
})
// ink in CI writes a bare newline on unmount
stdout.on('data', (c: Buffer) => {
  if (String(c) !== '\n') out = String(c)
})
const debugOpts: ink.RenderOptions = {
  debug: true,
  patchConsole: false,
}
let renderOpts = debugOpts

const offers: [unknown, OfferOptions][] = []
let onOffer = (_o: OfferOptions) => {}

const { InstallReporter } = await t.mockImport<
  typeof import('../../../src/commands/install/reporter.ts')
>('../../../src/commands/install/reporter.ts', {
  '../../../src/shell-setup/index.ts': {
    ...(await import('../../../src/shell-setup/index.ts')),
    offerPathSetup: async (g: unknown, o: OfferOptions) => {
      offers.push([g, o])
      onOffer(o)
    },
  },
  '@vltpkg/output': await import('@vltpkg/output'),
  react: await import('react'),
  ink: {
    ...ink,
    render: (el: Parameters<typeof ink.render>[0]) =>
      ink.render(el, {
        stdout: stdout as unknown as NodeJS.WriteStream,
        ...renderOpts,
      }),
  },
})

const reporter = (vals: Record<string, unknown> = {}) =>
  new InstallReporter({}, {
    projectRoot: '/g',
    get: (k: string) => vals[k],
  } as unknown as LoadedConfig)
const request = (state: Events['request']['state']) =>
  emitter.emit('request', { url: 'https://x/', state })

t.test('steps, requests and trailer', async t => {
  const r = reporter()
  r.start()
  await setTimeout(50)
  t.match(out, 'resolving dependencies')
  emitter.emit('graphStep', { step: 'build', state: 'start' })
  request('start')
  await setTimeout(50)
  t.match(out, /1 request$/m)
  request('start')
  request('cache')
  await setTimeout(50)
  t.match(out, '2 requests')
  t.match(out, '1 cache hit')
  emitter.emit('graphStep', { step: 'build', state: 'stop' })
  request('stale')
  request('complete')
  await setTimeout(50)
  t.match(out, 'resolving dependencies ✓')
  t.match(out, '2 cache hits')
  request('store')
  request('store')
  await setTimeout(50)
  t.match(out, '4 cache hits', 'store links count as cache hits')
  t.notMatch(out, 'store')
  await r.done(
    {
      buildQueue: [joinDepIDTuple(['registry', '', 'a@1.0.0'])],
      persistedConfig: {
        which: 'project',
        values: { registries: { loc: 'http://u:t@loc/' } },
      },
      migratedWorkspaces: {
        source: 'pnpm-workspace.yaml',
        workspaces: ['packages/*'],
      },
    } as unknown as InstallResult,
    { time: 5 },
  )
  await setTimeout(50)
  t.match(out, 'Done in 5ms')
  t.match(out, '1 packages have install scripts')
  t.match(
    out,
    'Saved registries.loc=http://***@loc/ to project vlt.json',
  )
  t.match(
    out,
    'Saved workspaces from pnpm-workspace.yaml to vlt.json',
  )
  r.error(new Error('x'))
})

t.test(
  'console output after done() is not routed through ink',
  async t => {
    let routed = ''
    const stderr = new PassThrough()
    stderr.on('data', (c: Buffer) => (routed += String(c)))
    const printed: unknown[][] = []
    const { error } = console
    console.error = (...a: unknown[]) => printed.push(a)
    renderOpts = { stderr }
    const r = reporter()
    t.teardown(() => {
      r.error(new Error('x'))
      console.error = error
      renderOpts = debugOpts
    })
    r.start()
    await r.done({}, { time: 1 })
    console.error('Update available')
    await setTimeout(50)
    t.equal(routed, '')
    t.strictSame(printed, [['Update available']])
  },
)

t.test('skills', async t => {
  type Row = { id: string; skill: string; dir: string }
  const row = (skill: string, dir = '.agents/skills'): Row => ({
    id: joinDepIDTuple(['registry', '', 'foo@1.0.0']),
    skill,
    dir,
  })
  const done = async (
    linked: Row[],
    conflicts: string[],
    removed: string[] = [],
    notes: {
      skipped?: string[]
      gitignore?: string[]
      unmatched?: { pattern: string; skills: string[] }[]
      unscanned?: string[]
      unscannedReason?: 'timeout' | 'unscanned'
    } = {},
  ) => {
    const r = reporter()
    r.start()
    await r.done(
      {
        skills: {
          linked,
          unchanged: [],
          removed,
          conflicts,
          dirs: [],
          ...notes,
        },
      } as unknown as InstallResult,
      { time: 1 },
    )
    await setTimeout(50)
    // ink in CI writes a bare newline on unmount
    const res = out
    r.error(new Error('x'))
    return res
  }
  const one = await done([row('a')], ['.agents/skills/y'])
  t.match(one, 'Linked 1 agent skill into .agents/skills')
  t.match(
    one,
    '1 skill link skipped, path in use or taken by another package: .agents/skills/y',
  )
  const two = await done(
    [
      row('a'),
      row('a', '.claude/skills'),
      row('b'),
      row('b', '.claude/skills'),
    ],
    ['.agents/skills/y', '.claude/skills/z (bar@1.0.0)'],
  )
  t.match(
    two,
    'Linked 2 agent skills into .agents/skills, .claude/skills',
    'distinct skills, distinct dirs',
  )
  t.match(
    two,
    '2 skill links skipped, path in use or taken by another package: .agents/skills/y, .claude/skills/z (bar@1.0.0)',
  )
  const conflictOnly = await done([], ['.agents/skills/y'])
  t.match(
    conflictOnly,
    /Done in 1ms\n⚠️ 1 skill link skipped/,
    'own line when nothing linked',
  )
  t.notMatch(conflictOnly, 'Linked')
  const none = await done([], [])
  t.notMatch(none, 'skill')
  const pruned = await done([], [], ['.agents/skills/y'])
  t.match(pruned, '🧹 Removed 1 stale skill link: .agents/skills/y')
  t.notMatch(pruned, 'link again')
  t.match(
    await done([], [], ['.agents/skills/y', '.claude/skills/z']),
    'Removed 2 stale skill links: .agents/skills/y, .claude/skills/z',
  )
  const notes = await done([], [], [], {
    skipped: [
      '.claude/skills (outside the project)',
      '.kiro/skills (not a directory)',
    ],
    gitignore: ['.agents/skills/.gitignore'],
  })
  t.match(
    notes,
    '⚠️ Skipped .claude/skills (outside the project), .kiro/skills (not a directory)',
  )
  t.match(notes, '⚠️ Could not update .agents/skills/.gitignore')
  const unmatched = await done([], [], [], {
    unmatched: [
      { pattern: 'nope', skills: ['a', 'b'] },
      { pattern: 'x*', skills: [] },
    ],
  })
  t.match(
    unmatched,
    '⚠️ No skill matches "nope"; the selected packages ship: a, b\n' +
      '⚠️ No skill matches "x*"; the selected packages ship no skills',
  )
  t.match(
    await done([], [], [], {
      unscanned: ['a (foo@1.0.0)'],
      unscannedReason: 'timeout',
    }),
    '⏳ 1 skill left out, security data timed out: a (foo@1.0.0). Try again later.',
  )
})

t.test('allow-skills saved or kept', async t => {
  const done = async (allowSkills: InstallResult['allowSkills']) => {
    const r = reporter()
    r.start()
    await r.done({ allowSkills }, { time: 1 })
    await setTimeout(50)
    const res = out
    r.error(new Error('x'))
    return res
  }
  t.match(
    await done({ query: '#foo' }),
    'Saved allow-skills="#foo" to vlt.json',
  )
  for (const [which, label] of [
    ['project', 'vlt.json'],
    ['user', 'user vlt.json'],
  ] as const) {
    const kept = await done({
      query: '#foo',
      stored: { query: '#bar', which },
    })
    t.match(
      kept,
      `allow-skills is already set (${label}): "#bar"; not replaced. Run vlt skills link to change it, or edit ${label}`,
    )
    t.notMatch(kept, 'Saved')
  }
})

t.test('workspace references rewritten', async t => {
  const done = async (
    migratedWorkspaces: InstallResult['migratedWorkspaces'],
  ) => {
    const r = reporter()
    r.start()
    await r.done({ migratedWorkspaces }, { time: 1 })
    await setTimeout(50)
    const res = out
    r.error(new Error('x'))
    return res
  }
  const spec = (importer: string, name: string) => ({
    importer,
    name,
    type: 'dependencies' as const,
    from: '^1.0.0',
    to: 'workspace:*' as const,
  })
  const both = await done({
    source: 'package.json',
    workspaces: ['packages/*'],
    specs: [
      spec('.', 'a'),
      spec('packages/app', 'a'),
      spec('packages/app', 'b'),
    ],
  })
  t.match(both, 'Saved workspaces from package.json to vlt.json')
  t.match(
    both,
    'Rewrote 3 workspace references to workspace:* in package.json, packages/app/package.json',
  )
  const one = await done({ specs: [spec('packages/app', 'a')] })
  t.match(
    one,
    'Rewrote 1 workspace reference to workspace:* in packages/app/package.json',
  )
  t.notMatch(one, 'Saved workspaces')
})

t.test('allow-scripts saved or kept', async t => {
  const done = async (r: Partial<InstallResult>) => {
    const rep = reporter()
    rep.start()
    await rep.done(r, { time: 1 })
    await setTimeout(50)
    const res = out
    rep.error(new Error('x'))
    return res
  }
  t.match(
    await done({
      allowSkills: { query: '#s' },
      allowScripts: { query: '#foo' },
    }),
    'Saved allow-skills="#s" to vlt.json\nSaved allow-scripts="#foo" to vlt.json',
  )
  for (const [which, label] of [
    ['project', 'vlt.json'],
    ['user', 'user vlt.json'],
  ] as const) {
    const kept = await done({
      allowScripts: {
        query: '#foo',
        stored: { query: '#bar', which },
      },
    })
    t.match(
      kept,
      `allow-scripts is already set (${label}): "#bar"; not replaced. Run vlt build to change it, or edit ${label}`,
    )
    t.notMatch(kept, 'Saved')
  }
})

t.test('no start, no persisted config', async t => {
  const r = reporter()
  t.equal(await r.done({}, { time: 1 }), undefined)
  r.error(new Error('x'))
})

t.test('a non-TTY stdout is given a width and height', async t => {
  // without both, Ink spawns tput on every render
  const real = process.stdout as unknown as {
    isTTY?: boolean
    columns?: number
    rows?: number
  }
  const prev = {
    isTTY: real.isTTY,
    columns: real.columns,
    rows: real.rows,
    COLUMNS: process.env.COLUMNS,
  }
  t.teardown(() => {
    real.isTTY = prev.isTTY
    real.columns = prev.columns
    real.rows = prev.rows
    if (prev.COLUMNS === undefined) delete process.env.COLUMNS
    else process.env.COLUMNS = prev.COLUMNS
  })
  const start = () => {
    const r = reporter()
    r.start()
    r.error(new Error('x'))
  }

  real.isTTY = false
  real.columns = undefined
  real.rows = undefined
  delete process.env.COLUMNS
  start()
  t.equal(
    real.columns,
    80,
    "Ink's own fallback, so output is unchanged",
  )
  t.equal(real.rows, 24, "Ink's own fallback height")

  real.columns = undefined
  process.env.COLUMNS = '120'
  start()
  t.equal(real.columns, 120, 'COLUMNS in the environment wins')

  real.columns = undefined
  process.env.COLUMNS = '-1'
  start()
  t.equal(real.columns, 80, 'a non-positive COLUMNS falls back')

  real.columns = undefined
  process.env.COLUMNS = 'Infinity'
  start()
  t.equal(real.columns, 80, 'a non-integer COLUMNS falls back')

  real.columns = 33
  real.rows = 10
  start()
  t.equal(real.columns, 33, 'a width already present is left alone')
  t.equal(real.rows, 10, 'a height already present is left alone')

  real.isTTY = true
  real.columns = undefined
  real.rows = undefined
  start()
  t.equal(real.columns, undefined, 'a real terminal is left alone')
  t.equal(real.rows, undefined, 'a real terminal keeps no height')
})

t.test('global', async t => {
  const r = reporter()
  r.start()
  await r.done(
    {
      buildQueue: [joinDepIDTuple(['registry', '', 'a@1.0.0'])],
      global: {
        binDir: '/g/bin',
        source: 'global-dir',
        otherDirs: [],
        bins: ['a', 'b'],
        conflicts: ['c'],
        inPath: false,
      },
    } as unknown as InstallResult,
    { time: 5 },
  )
  await setTimeout(50)
  t.match(out, 'vlt query -g :scripts')
  t.match(out, 'vlt build -g')
  t.match(out, 'Linked a, b in /g/bin')
  t.match(out, 'Skipped c: already in /g/bin')
  t.match(out, '/g/bin is not on your PATH, so a, b')
  r.error(new Error('x'))

  const r2 = reporter()
  r2.start()
  await r2.done(
    {
      global: {
        binDir: '/g/bin',
        source: 'global-dir',
        otherDirs: [],
        bins: [],
        conflicts: [],
        inPath: true,
      },
    } as unknown as InstallResult,
    { time: 6 },
  )
  await setTimeout(50)
  t.match(out, 'Done in 6ms')
  t.notMatch(out, 'Linked')
  t.notMatch(out, 'Skipped')
  t.notMatch(out, 'PATH')
  r2.error(new Error('x'))

  // PATH hint only when there are bins
  for (const [conflicts, hint] of [
    [[], false],
    [['c'], true],
  ] as const) {
    const r = reporter()
    r.start()
    await r.done(
      {
        global: {
          binDir: '/g/bin',
          source: 'global-dir',
          otherDirs: [],
          bins: [],
          conflicts,
          inPath: false,
        },
      } as unknown as InstallResult,
      { time: 7 },
    )
    await setTimeout(50)
    t.match(out, 'Done in 7ms')
    t.equal(out.includes('PATH'), hint, `hint: ${hint}`)
    r.error(new Error('x'))
  }
})

t.test('PATH offer', async t => {
  offers.length = 0
  t.teardown(() => {
    onOffer = () => {}
  })
  const global = {
    binDir: '/g/bin',
    source: 'global-dir',
    otherDirs: [],
    bins: ['a'],
    conflicts: [],
    inPath: false,
  }
  const r = reporter({ yes: true, 'no-modify-path': false })
  r.start()
  // ink in CI writes only a newline on unmount in debug mode
  let frame = ''
  onOffer = o => {
    frame = out
    o.beforeOutput?.()
  }
  await r.done({ global } as unknown as InstallResult, { time: 8 })
  t.match(offers, [
    [global, { globalDir: '/g', yes: true, noModifyPath: false }],
  ])
  t.match(frame, 'Done in 8ms', 'final frame drawn before the offer')
  t.match(frame, '/g/bin is not on your PATH')
  r.error(new Error('x'))

  offers.length = 0
  const r2 = reporter({ 'no-modify-path': true })
  await r2.done({ global } as unknown as InstallResult, { time: 9 })
  t.match(offers, [[global, { yes: false, noModifyPath: true }]])
  offers[0]?.[1].beforeOutput?.()
  r2.error(new Error('x'))

  offers.length = 0
  await reporter().done({}, { time: 1 })
  t.strictSame(offers, [], 'not global')
})

t.test('vlt install -g vlt', async t => {
  const conf = {
    command: 'install',
    globalRoot: '/g',
    projectRoot: '/g',
    positionals: ['vlt'],
    get: () => undefined,
  } as unknown as LoadedConfig
  const self: SelfUpdate = {
    case: 'npm',
    status: 'updated',
    from: '1.0.0',
    to: '1.1.0',
    dir: '/g/bin',
  }
  const global: GlobalBins = {
    binDir: '/g/bin',
    source: 'global-dir',
    otherDirs: [],
    bins: ['vlt'],
    conflicts: [],
    inPath: true,
  }
  const run = async (result: Partial<InstallResult>) => {
    const r = new InstallReporter({}, conf)
    out = ''
    r.start()
    await setTimeout(50)
    t.equal(out, '', 'no live view')
    t.equal(await r.done(result, { time: 5 }), undefined)
    await setTimeout(50)
    // read before unmount: ink in CI writes a newline on unmount
    const o = out
    r.error(new Error('x'))
    return o
  }

  t.test('self only', async t => {
    offers.length = 0
    const o = await run({ self })
    t.match(o, '⬆️  Updated vlt 1.0.0 → 1.1.0 in /g/bin')
    t.notMatch(o, 'via npm')
    t.notMatch(o, 'Done in')
    t.match(
      await run({ self: { ...self, status: 'up-to-date' } }),
      '✅ vlt 1.1.0 is already up to date',
    )
    t.match(
      await run({
        self: { ...self, status: 'newer-running', tag: 'latest' },
      }),
      'ℹ️  vlt 1.0.0 is running but "latest" is 1.1.0; run `vlt i -g vlt@latest` to downgrade',
    )
    t.equal(
      await run({ self: { ...self, status: 'failed' } }),
      '',
      'npm already said why',
    )
    const no = await run({
      self: {
        status: 'refused',
        from: '1.0.0',
        dir: '/b',
        message: 'vlt at /b was installed by Homebrew.',
      },
    })
    t.match(no, 'vlt at /b was installed by Homebrew.')
    t.notMatch(no, 'Done in')
    t.strictSame(offers, [], 'nothing linked: no PATH offer')
  })

  t.test('global-project', async t => {
    const o = await run({
      graph: {} as InstallResult['graph'],
      self: { ...self, case: 'global-project' },
      global,
    })
    t.match(
      o,
      /Done in 5ms\n⬆️ {2}Updated vlt 1\.0\.0 → 1\.1\.0 in \/g\/bin\n🔗 Linked vlt in \/g\/bin/,
    )
    t.notMatch(o, 'via npm')
  })

  t.test('bootstrap', async t => {
    const boot: SelfUpdate = {
      ...self,
      case: 'bootstrap',
      notWritable: '/usr/bin',
    }
    const result = {
      graph: {} as InstallResult['graph'],
      self: boot,
      global: { ...global, notWritable: '/usr/bin' },
    }
    const o = await run(result)
    t.match(
      o,
      'ℹ️  /usr/bin is not writable, so vlt 1.1.0 was installed as a global package.',
    )
    t.notMatch(o, 'Using')
    t.notMatch(o, 'earlier in your PATH')
    t.match(
      await run({
        ...result,
        self: { ...boot, shadowedBy: '/usr/bin' },
      }),
      '⚠️  /usr/bin is earlier in your PATH, so `vlt` still runs vlt 1.0.0.',
    )

    // linked off PATH: offer after the plain frame
    offers.length = 0
    let frame = ''
    onOffer = o => {
      frame = out
      o.beforeOutput?.()
    }
    t.teardown(() => {
      onOffer = () => {}
    })
    const off = { ...result.global, inPath: false }
    await run({ ...result, global: off })
    t.match(offers, [[off, { globalDir: '/g' }]])
    t.match(frame, 'was installed as a global package')
    t.match(frame, '/g/bin is not on your PATH')
  })
})
