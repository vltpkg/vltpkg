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
  const edges = head.edges as Record<string, string>
  t.strictSame(result.unclassified, [
    ...Object.keys(edges)
      .sort()
      .map(key => ({ kind: 'edge', key, head: edges[key] })),
    { kind: 'importer', key: root, head: 'present' },
    ...Object.keys(head.nodes)
      .sort()
      .map(key => ({ kind: 'node', key, head: 'present' })),
  ])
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
  t.strictSame(entry('registries acme'), {
    kind: 'option',
    key: 'registries acme',
    head: 'https://***@npm.example.com/',
  })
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
