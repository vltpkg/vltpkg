import { joinDepIDTuple } from '@vltpkg/dep-id'
import {
  mkdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import type { Test } from 'tap'
import pkg from '@vltpkg/graph/package.json' with { type: 'json' }
import {
  STATE_VERSION,
  capture,
  checkState,
  installView,
  ns,
  stamp,
  stateFile,
  writeState,
} from '../src/up-to-date.ts'
import type { Stamp, StateData } from '../src/up-to-date.ts'

const a = joinDepIDTuple(['registry', '', 'a@1.0.0'])
const old = new Date('2020-01-01T00:00:00Z')

t.test('installView', async t => {
  for (const [argv, view] of [
    [['install'], ''],
    [['i'], ''],
    [['install', '--view=silent'], 'silent'],
    [['i', '--view=json'], 'json'],
    [[], undefined],
    [['ci'], undefined],
    [['install', 'a'], undefined],
    [['install', '--view', 'silent'], undefined],
    [['install', '--view=silent', 'a'], undefined],
  ] as const) {
    t.equal(installView([...argv]), view, argv.join(' '))
  }
})

// a fresh module instance: each process takes its own entry
const load = (t: Test, user: string) =>
  t.mockImport<typeof import('../src/up-to-date.ts')>(
    '../src/up-to-date.ts',
    { '@vltpkg/vlt-json': { find: () => user } },
  )

// run `fn` as a process with this argv, env and cwd would
const as = <T>(
  argv: readonly string[],
  env: NodeJS.ProcessEnv,
  fn: () => T,
  cwd = process.cwd(),
): T => {
  const saved = {
    argv: process.argv,
    env: process.env,
    cwd: process.cwd,
  }
  process.argv = ['node', 'vlt', ...argv]
  process.env = env
  process.cwd = () => cwd
  try {
    return fn()
  } finally {
    process.argv = saved.argv
    process.env = saved.env
    process.cwd = saved.cwd
  }
}

t.test('installEntry', async t => {
  const dir = t.testdir({ 'vlt.json': '{"a":1}', other: {} })
  const user = resolve(dir, 'vlt.json')
  const env = { PATH: '/bin', VLT_X: '1', VLT_Y: '1' }
  const entry = async ({
    argv = ['install'],
    e = env,
    cwd = dir,
    u = user,
  }: {
    argv?: readonly string[]
    e?: NodeJS.ProcessEnv
    cwd?: string
    u?: string
  } = {}) => {
    const { installEntry } = await load(t, u)
    return as(argv, e, installEntry, cwd)
  }
  const base = await entry()
  t.type(base, 'string')
  t.equal(await entry({ argv: ['i', '--view=silent'] }), base, 'view')
  t.equal(
    await entry({ e: { ...env, HYPERFINE_RANDOMIZED: 'x' } }),
    base,
    'unrelated env',
  )
  t.equal(
    await entry({ e: { VLT_Y: '1', PATH: '/bin', VLT_X: '1' } }),
    base,
    'env order',
  )

  for (const [name, o] of [
    ['a vlt env', { e: { ...env, VLT_X: '2' } }],
    ['an internal env', { e: { ...env, __VLT_INTERNAL_X: '1' } }],
    ['an npm config env', { e: { ...env, npm_config_x: '1' } }],
    ['node options', { e: { ...env, NODE_OPTIONS: '--x' } }],
    ['cwd', { cwd: resolve(dir, 'other') }],
    ['no user config', { u: resolve(dir, 'nope.json') }],
  ] as const) {
    const changed = await entry(o)
    t.type(changed, 'string', name)
    t.not(changed, base, name)
  }
  writeFileSync(user, '{"a":2}')
  t.not(await entry(), base, 'user config bytes')

  for (const [name, o] of [
    ['another command', { argv: ['ci'] }],
    ['an add', { argv: ['install', 'a'] }],
    ['a trace', { e: { ...env, VLT_TRACE: 'x' } }],
    ['phases', { e: { ...env, VLT_PHASES: '1' } }],
    ['a store linker', { e: { ...env, VLT_STORE_LINKER: 'x' } }],
    [
      'an empty store linker',
      { e: { ...env, VLT_STORE_LINKER: '' } },
    ],
    ['unreadable user config', { u: dir }],
  ] as const) {
    t.equal(await entry(o), undefined, name)
  }

  const { installEntry } = await load(t, user)
  const first = as(['install'], env, installEntry)
  t.equal(
    as(['install'], { ...env, VLT_VIEW: 'human' }, installEntry),
    first,
    'taken once: the CLI rewriting the env keeps it',
  )
})

const setup = (t: Test) => {
  const root = t.testdir({
    'package.json': '{"dependencies":{"a":"1"}}',
    'vlt.json': '{}',
    node_modules: {
      '.vlt-lock.json': '{}',
      '.vlt': { [a]: { node_modules: { a: {} } } },
      a: t.fixture('symlink', `.vlt/${a}/node_modules/a`),
    },
  })
  const path = (p: string) => resolve(root, p)
  utimesSync(path('package.json'), old, old)
  utimesSync(path('vlt.json'), old, old)
  const now = ns(Date.now())
  const data: StateData = {
    v: STATE_VERSION,
    vlt: pkg.version,
    config: 'c',
    workspaces: [],
    inputs: ['package.json', 'vlt.json', 'pnpm-workspace.yaml'].map(
      p => capture(root, p, now),
    ),
    hidden: stamp(path('node_modules/.vlt-lock.json'))!,
    tree: [['.', 'a']],
    buildQueue: [],
    nodes: 2,
    add: [],
  }
  const state = () =>
    JSON.parse(readFileSync(path(stateFile), 'utf8')) as StateData
  return { root, path, data, state }
}

t.test('checkState', async t => {
  const hit = {
    hit: { buildQueue: undefined, upToDate: { nodes: 2, add: [] } },
    links: [],
  }
  const miss = { links: [] }

  await t.test('a hit', async t => {
    const { root, data, state } = setup(t)
    t.strictSame(
      data.inputs.map(i => [i[0], !!i[1], i[3]]),
      [
        ['package.json', true, undefined],
        ['vlt.json', true, undefined],
        ['pnpm-workspace.yaml', false, undefined],
      ],
      'old inputs are not racy',
    )
    t.strictSame(checkState(root, data), hit)
    t.throws(() => state(), 'nothing written')
    t.strictSame(
      checkState(root, { ...data, buildQueue: [a] }).hit?.buildQueue,
      [a],
      'pending builds',
    )
  })

  const cases: [
    string,
    (o: ReturnType<typeof setup>) => StateData | void,
  ][] = [
    ['state version', ({ data }) => ({ ...data, v: 0 })],
    ['vlt version', ({ data }) => ({ ...data, vlt: '0.0.0' })],
    [
      'hidden lockfile',
      ({ path }) =>
        writeFileSync(path('node_modules/.vlt-lock.json'), '{ }'),
    ],
    [
      'input changed',
      ({ path }) => writeFileSync(path('vlt.json'), '{"x":1}'),
    ],
    [
      'input added',
      ({ path }) => writeFileSync(path('pnpm-workspace.yaml'), ''),
    ],
    ['input removed', ({ path }) => rmSync(path('vlt.json'))],
    [
      'node_modules not a dir',
      ({ data, path }) => {
        rmSync(path('node_modules'), { recursive: true })
        writeFileSync(path('node_modules'), '')
        return { ...data, hidden: null as unknown as Stamp }
      },
    ],
    [
      '.vlt not a dir',
      ({ path }) => {
        rmSync(path('node_modules/.vlt'), { recursive: true })
        writeFileSync(path('node_modules/.vlt'), '')
      },
    ],
  ]
  for (const [name, change] of cases) {
    await t.test(name, async t => {
      const o = setup(t)
      t.strictSame(checkState(o.root, change(o) ?? o.data), miss)
    })
  }

  await t.test('lost links', async t => {
    const { root, data, path } = setup(t)
    rmSync(path('node_modules/a'))
    t.strictSame(checkState(root, data), { links: [['.', 'a']] })
  })

  await t.test('an input rewritten as is', async t => {
    const { root, data, path, state } = setup(t)
    writeFileSync(
      path('package.json'),
      readFileSync(path('package.json')),
    )
    t.strictSame(checkState(root, data), hit)
    const [before] = data.inputs
    const [after] = state().inputs
    t.equal(after?.[2], before?.[2], 'same hash')
    t.not(after?.[1]?.[1], before?.[1]?.[1], 'stamp refreshed')
    t.equal(after?.[3], 1, 'just written: racy')
  })

  await t.test('a racy input', async t => {
    const { root, data, path, state } = setup(t)
    const now = ns(Date.now())
    writeFileSync(path('vlt.json'), '{}')
    const racy = { ...data, inputs: [capture(root, 'vlt.json', now)] }
    t.equal(racy.inputs[0]?.[3], 1)
    t.strictSame(checkState(root, racy), hit, 'hashed again')
    t.throws(() => state(), 'nothing to refresh')
    utimesSync(path('vlt.json'), old, old)
    t.strictSame(checkState(root, racy), hit)
    t.equal(state().inputs[0]?.[3], undefined, 'old enough: trusted')
    writeFileSync(path('vlt.json'), '{"x":1}')
    t.strictSame(checkState(root, racy), miss, 'other bytes')
  })

  await t.test('an unwritable refresh', async t => {
    const { root, data, path } = setup(t)
    mkdirSync(path(stateFile))
    utimesSync(path('package.json'), new Date(), new Date())
    t.strictSame(checkState(root, data), hit, 'best effort')
  })
})

t.test('isUpToDate', async t => {
  const env = { VLT_X: '1' }
  // the state a bare install records under `e`
  const record = async (t: Test, e: NodeJS.ProcessEnv = env) => {
    const o = setup(t)
    const user = o.path('nope.json')
    const { installEntry } = await load(t, user)
    writeState(o.root, {
      ...o.data,
      entry: as(['install'], e, installEntry),
    })
    // a later `vlt install --view=silent`
    const later = async (e2: NodeJS.ProcessEnv = env) => {
      const { isUpToDate } = await load(t, user)
      return as(['install', '--view=silent'], e2, () =>
        isUpToDate(o.root),
      )
    }
    return { ...o, later }
  }

  await t.test('recorded by a bare install', async t => {
    const { later } = await record(t)
    t.equal(await later(), true)
  })

  await t.test('an input rewritten as is', async t => {
    const { later, path, state } = await record(t)
    const before = state()
    writeFileSync(
      path('package.json'),
      readFileSync(path('package.json')),
    )
    t.equal(await later(), true)
    const after = state()
    t.not(after.inputs[0]?.[1]?.[1], before.inputs[0]?.[1]?.[1])
    t.equal(after.entry, before.entry, 'entry kept')
  })

  await t.test('another env', async t => {
    const { later } = await record(t)
    t.equal(await later({ VLT_X: '2' }), false)
  })

  await t.test('a lost link', async t => {
    const { later, path } = await record(t)
    rmSync(path('node_modules/a'))
    t.equal(await later(), false)
  })

  await t.test('no entry recorded', async t => {
    const { later } = await record(t, { ...env, VLT_PHASES: '1' })
    t.equal(await later(), false)
  })

  await t.test('no state', async t => {
    const { later, path } = await record(t)
    rmSync(path(stateFile))
    t.equal(await later(), false)
  })
})
