import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import { lockfileDiff } from '../../src/lockfile-diff/index.ts'
import type { Side } from '../../src/lockfile-diff/types.ts'
import { loadStandalone } from '../../src/lockfile/load-standalone.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

const fixture = (path: string) =>
  JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, '../fixtures/lockfile-diff', path),
      'utf8',
    ),
  ) as LockfileData

const empty = () =>
  ({
    lockfileVersion: 1,
    options: {},
    nodes: {},
    edges: {},
  }) as LockfileData

const root = joinDepIDTuple(['file', '.'])
const ws = (path: string) => joinDepIDTuple(['workspace', path])

const file = (arg: string, absent = false): Side => ({
  kind: 'file',
  arg,
  path: arg,
  absent,
})

/** the diff of two lockfiles, a missing one as an absent side */
const diff = (
  projectRoot: string,
  a?: LockfileData,
  b?: LockfileData,
) =>
  lockfileDiff(
    {
      data: a ?? empty(),
      graph: loadStandalone(a ?? empty(), { projectRoot }),
    },
    {
      data: b ?? empty(),
      graph: loadStandalone(b ?? empty(), { projectRoot }),
    },
    { base: file('a', !a), head: file('b', !b) },
  )

t.test('a reinstall that changed nothing', async t => {
  const projectRoot = t.testdir()
  const path = 'reinstall-no-change/lockfile.json'
  const sides: { base: Side; head: Side } = {
    base: {
      kind: 'revision',
      arg: 'https://u:p@h.example/x',
      commit: 'abc',
      absent: false,
    },
    head: { kind: 'worktree', arg: '', absent: false },
  }
  const given = structuredClone(sides)
  const side = () => {
    const data = fixture(path)
    return { data, graph: loadStandalone(data, { projectRoot }) }
  }
  const result = lockfileDiff(side(), side(), sides)
  t.strictSame(sides, given, 'the sides given are not changed')
  t.strictSame(result, {
    schemaVersion: 1,
    base: {
      kind: 'revision',
      arg: 'https://***@h.example/x',
      commit: 'abc',
      absent: false,
    },
    head: { kind: 'worktree', arg: '', absent: false },
    differs: false,
    totals: {
      entries: { base: 38, head: 38 },
      edges: { base: 39, head: 39 },
      importers: { base: 1, head: 1 },
    },
    importers: ['.'],
    unclassified: [],
    options: [],
    workspaces: [],
  })
})

t.test('the same packages, written by another version', async t => {
  const result = diff(
    t.testdir(),
    fixture('format-drift/before.json'),
    fixture('format-drift/after.json'),
  )
  const npm = 'https_c++registry.npmjs.org+'
  const use = `~${npm}~use-sync-external-store@1.2.0`
  const peer = `${use}~peer.0bf072c2b84175f6`
  const react = `peer ^16.8.0 || ^17.0.0 || ^18.0.0 ~${npm}~react@18.2.0`
  t.equal(result.differs, true)
  t.strictSame(result.unclassified, [
    {
      kind: 'edge',
      key: `${root} use-sync-external-store`,
      base: `prod 1.2.0 ${use}`,
      head: `prod 1.2.0 ${peer}`,
    },
    { kind: 'edge', key: `${use} react`, base: react },
    { kind: 'edge', key: `${peer} react`, head: react },
    { kind: 'node', key: use, base: 'present' },
    { kind: 'node', key: peer, head: 'present' },
    {
      kind: 'tuple',
      key: `~${npm}~@types+minimist@1.2.5 slot 10`,
      head: 'minimist',
    },
  ])
})

t.test('only typeTarget added (vltpkg e771c55ea)', async t => {
  const before = fixture('vltpkg-e771c55ea/before.json')
  const after = fixture('vltpkg-e771c55ea/after.json')
  const result = diff(t.testdir(), before, after)
  const nodes = after.nodes as Record<string, unknown[]>
  const ids = Object.keys(before.nodes).sort()
  t.equal(ids.length, 26)
  t.strictSame(
    result.unclassified,
    ids.map(id => ({
      kind: 'tuple',
      key: `${id} slot 10`,
      head: nodes[id]?.[10],
    })),
  )
  t.equal(
    result.unclassified[0]?.key,
    '~npm~@types+debug@4.1.13 slot 10',
  )
  t.equal(result.unclassified[0]?.head, 'debug')
})

t.test('a lockfile where there was none', async t => {
  const head = fixture('lockfile-added/first-lockfile.json')
  const result = diff(t.testdir(), undefined, head)
  t.equal(result.differs, true)
  t.strictSame(result.base, file('a', true))
  t.strictSame(result.totals, {
    entries: { base: 0, head: 6 },
    edges: { base: 0, head: 6 },
    importers: { base: 0, head: 1 },
  })
  t.strictSame(result.importers, ['.'])
  t.strictSame(result.workspaces, [
    {
      change: 'added',
      path: '.',
      slots: [
        {
          name: 'chalk',
          type: 'prod',
          spec: '4.1.2',
          target: { name: 'chalk', version: '4.1.2' },
        },
      ],
    },
  ])
  const edges = head.edges as Record<string, string>
  t.strictSame(
    result.unclassified,
    [
      ...Object.keys(edges)
        .filter(key => !key.startsWith(`${root} `))
        .sort()
        .map(key => ({ kind: 'edge', key, head: edges[key] })),
      ...Object.keys(head.nodes)
        .sort()
        .map(key => ({ kind: 'node', key, head: 'present' })),
    ],
    'the root and its edges are named by its entry',
  )
})

t.test('url credentials', async t => {
  const result = diff(
    t.testdir(),
    fixture('url-userinfo/before.json'),
    fixture('url-userinfo/after.json'),
  )
  const json = JSON.stringify(result)
  for (const secret of ['ci-user', 's3cr3t-pa55', 't0k3n-x9']) {
    t.notMatch(json, secret)
  }
  const url =
    'https://***@registry.npmjs.org/ms/-/ms-2.1.2.tgz?token=***'
  const entry = (key: string) =>
    result.unclassified.find(d => d.key === key)
  t.strictSame(entry(`${root} ms-tarball`), {
    kind: 'edge',
    key: `${root} ms-tarball`,
    head: `prod ${url} ${joinDepIDTuple(['remote', url])}`,
  })
  t.strictSame(result.options, [
    {
      section: 'registries',
      key: 'acme',
      to: 'https://***@npm.example.com/',
    },
  ])
  t.equal(entry('registries acme'), undefined, 'named by its entry')
})

t.test('importers', async t => {
  const projectRoot = t.testdir()
  const missing = 'prod ^1.0.0 MISSING'
  const result = diff(
    projectRoot,
    {
      ...empty(),
      edges: { [`${ws('-a')} foo`]: missing },
    } as LockfileData,
    {
      ...empty(),
      edges: {
        [`${ws('a')} foo`]: missing,
        [`${ws('B')} foo`]: missing,
      },
    } as LockfileData,
  )
  t.strictSame(
    result.importers,
    ['.', '-a', 'B', 'a'],
    'the root first, then by code unit',
  )
  t.strictSame(result.totals.importers, { base: 2, head: 3 })

  const none = diff(projectRoot)
  t.equal(none.differs, false)
  t.strictSame(none.importers, [])
  t.strictSame(none.totals.importers, { base: 0, head: 0 })
})

t.test('the root renamed', async t => {
  // the lockfile does not store the root's name or version
  const projectRoot = t.testdir()
  const data = fixture('root-renamed/lockfile.json')
  const side = (name: string, version: string) => ({
    data,
    graph: loadStandalone(data, {
      projectRoot,
      importerManifest: path =>
        path === '.' ? { name, version } : undefined,
    }),
  })
  const result = lockfileDiff(
    side('edge-case', '1.0.0'),
    side('edge-case-renamed', '2.0.0'),
    { base: file('a'), head: file('b') },
  )
  t.equal(result.differs, false)
  t.strictSame(result.options, [])
  t.strictSame(result.workspaces, [])
})

t.test('options only', async t => {
  const projectRoot = t.testdir()
  const mirror = diff(
    projectRoot,
    fixture('vltpkg-5efc8dbac/before.json'),
    fixture('vltpkg-5efc8dbac/after.json'),
  )
  t.equal(mirror.differs, true)
  t.strictSame(mirror.unclassified, [])
  t.strictSame(mirror.workspaces, [])
  t.strictSame(mirror.options, [
    {
      section: 'registries',
      key: 'npm',
      from: 'https://registry.npmjs.org/',
    },
    {
      section: 'registry',
      from: 'https://registry.npmjs.org/',
      to: 'https://registry.vlt.io/upstream/npm/',
    },
  ])

  // a catalog entry nothing uses
  const unused = diff(
    projectRoot,
    fixture('catalog/after.json'),
    fixture('catalog/unused-entry-added.json'),
  )
  t.equal(unused.differs, true)
  t.strictSame(unused.unclassified, [])
  t.strictSame(unused.options, [
    { section: 'catalog', key: 'mri', to: '1.2.0' },
  ])
})

t.test('a catalog entry and a modifier', async t => {
  const projectRoot = t.testdir()
  // a catalog entry changed
  t.strictSame(
    diff(
      projectRoot,
      fixture('catalog/before.json'),
      fixture('catalog/after.json'),
    ).options,
    [{ section: 'catalog', key: 'ms', from: '2.1.2', to: '2.1.3' }],
  )
  // a modifier added
  t.strictSame(
    diff(
      projectRoot,
      fixture('modifiers/before.json'),
      fixture('modifiers/after.json'),
    ).options,
    [{ section: 'modifiers', key: '#supports-color', to: '7.1.0' }],
  )
})

t.test('workspaces added, moved and removed', async t => {
  const projectRoot = t.testdir()
  const mri = {
    name: 'mri',
    type: 'prod',
    spec: '1.2.0',
    target: { name: 'mri', version: '1.2.0' },
  }
  // packages/c added, with one dependency
  t.strictSame(
    diff(
      projectRoot,
      fixture('workspaces/before.json'),
      fixture('workspaces/ws-added.json'),
    ).workspaces,
    [
      {
        change: 'added',
        path: 'packages/c',
        name: 'c',
        slots: [mri],
      },
    ],
  )
  // packages/c moved to libs/c
  const moved = diff(
    projectRoot,
    fixture('workspaces/ws-renamed.json'),
    fixture('workspaces/ws-moved.json'),
  )
  t.strictSame(moved.unclassified, [])
  t.strictSame(moved.workspaces, [
    {
      change: 'moved',
      from: 'packages/c',
      to: 'libs/c',
      inferred: true,
      name: 'c',
      slots: [mri],
    },
  ])
  // libs/c removed
  t.strictSame(
    diff(
      projectRoot,
      fixture('workspaces/ws-moved.json'),
      fixture('workspaces/ws-removed.json'),
    ).workspaces,
    [{ change: 'removed', path: 'libs/c', name: 'c', slots: [mri] }],
  )
  // packages/e added, with two dependencies that were already locked:
  // no package came with it
  const existing = diff(
    projectRoot,
    fixture('workspaces/before.json'),
    fixture('workspaces/ws-added-existing-deps.json'),
  )
  t.strictSame(existing.unclassified, [])
  t.match(existing.workspaces, [
    {
      change: 'added',
      path: 'packages/e',
      slots: [{ name: 'minimist' }, { name: 'ms' }],
    },
  ])
})

t.test('a workspace added (vltpkg a56616c7b)', async t => {
  const result = diff(
    t.testdir(),
    fixture('vltpkg-a56616c7b/before.json'),
    fixture('vltpkg-a56616c7b/after.json'),
  )
  t.match(result.workspaces, [
    { change: 'added', path: 'src/project', name: '@vltpkg/project' },
  ])
  t.equal(result.workspaces[0]?.slots.length, 10)
  t.strictSame(
    result.unclassified,
    [
      {
        kind: 'edge',
        key: `${ws('src/cli-sdk')} @vltpkg/project`,
        head: `prod workspace:* ${ws('src/project')}`,
      },
      {
        kind: 'edge',
        key: `${ws('src/cli-sdk')} promise-call-limit`,
        base: 'prod catalog: ~npm~promise-call-limit@3.0.2',
      },
    ],
    'the dependency edits of a workspace on both sides are left',
  )
})
