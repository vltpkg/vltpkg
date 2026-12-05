import { resolve } from 'node:path'
import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import {
  reach,
  reachedWithout,
  rowsOf,
  under,
  unionOf,
  viaOf,
} from '../../src/lockfile-diff/reach.ts'
import { loadStandalone } from '../../src/lockfile/load-standalone.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'
import type { Node } from '../../src/node.ts'

// only used to build paths: nothing is read from it
const projectRoot = resolve(
  import.meta.dirname,
  '../fixtures/lockfile-diff',
)

const root = joinDepIDTuple(['file', '.'])
const ws = (path: string) => joinDepIDTuple(['workspace', path])
const pkg = (name: string, version = '1.0.0') =>
  `~npm~${name}@${version}` as DepID

/** a graph of registry records and `[from, name, type, to]` edges */
const graphOf = (
  nodes: DepID[],
  edges: [from: DepID, name: string, type: string, to: string][],
) =>
  loadStandalone(
    {
      lockfileVersion: 1,
      options: {},
      nodes: Object.fromEntries(
        nodes.map(id => [id, [0, id.slice(5, id.lastIndexOf('@'))]]),
      ),
      edges: Object.fromEntries(
        edges.map(([from, name, type, to]) => [
          `${from} ${name}`,
          `${type} * ${to}`,
        ]),
      ),
    } as unknown as LockfileData,
    { projectRoot },
  )

const at = (graph: ReturnType<typeof graphOf>, id: DepID) => {
  const node = graph.nodes.get(id)
  if (!node) throw new Error(`no node ${id}`)
  return node
}

t.test('reach', async t => {
  const a = ws('a')
  const b = ws('b')
  const graph = graphOf(
    [pkg('x'), pkg('y'), pkg('z'), pkg('lone')],
    [
      [root, 'a', 'prod', a],
      [a, 'x', 'prod', pkg('x')],
      [b, 'y', 'prod', pkg('y')],
      [b, 'gone', 'prod', 'MISSING'],
      // a cycle
      [pkg('x'), 'z', 'prod', pkg('z')],
      [pkg('z'), 'x', 'prod', pkg('x')],
    ],
  )
  const r = reach(
    graph,
    [root, a, b].map(id => [at(graph, id)]),
  )
  const rows = (id: DepID) => rowsOf(unionOf(r, [at(graph, id)]))
  t.strictSame(
    rows(pkg('z')),
    [0, 1],
    'through a workspace and a cycle',
  )
  t.strictSame(rows(pkg('x')), [0, 1])
  t.strictSame(rows(a), [0, 1], 'the root reaches its workspace')
  t.strictSame(rows(pkg('y')), [2])
  t.strictSame(rows(pkg('lone')), [], 'nothing reaches a lone record')
  t.strictSame(
    rowsOf(unionOf(r, [at(graph, pkg('y')), at(graph, pkg('z'))])),
    [0, 1, 2],
  )
  const other = graphOf([pkg('x')], [])
  t.strictSame(
    rowsOf(unionOf(r, [at(other, pkg('x'))])),
    [],
    'a node of another graph',
  )

  const several = reach(graph, [
    [at(graph, pkg('y')), at(graph, pkg('z'))],
    // not a node of this graph
    [at(other, pkg('x'))],
  ])
  t.strictSame(
    rowsOf(unionOf(several, [at(graph, pkg('x'))])),
    [0],
    'a row of several nodes',
  )
  t.strictSame(rowsOf(unionOf(several, [at(graph, pkg('y'))])), [0])
})

t.test('more rows than a 32-bit word has bits', async t => {
  // 40 workspaces on one package that sits in a cycle
  const names = Array.from({ length: 40 }, (_, i) => `w${i}`)
  const graph = graphOf(
    [pkg('x'), pkg('z')],
    [
      ...names.map((n): [DepID, string, string, string] => [
        ws(n),
        'x',
        'prod',
        pkg('x'),
      ]),
      [pkg('x'), 'z', 'prod', pkg('z')],
      [pkg('z'), 'x', 'prod', pkg('x')],
    ],
  )
  const r = reach(
    graph,
    names.map(n => [at(graph, ws(n))]),
  )
  t.strictSame(
    rowsOf(unionOf(r, [at(graph, pkg('z'))])),
    names.map((_, i) => i),
  )
})

t.test('what a node hangs under', async t => {
  const a = ws('a')
  const graph = graphOf(
    [
      pkg('b'),
      pkg('m'),
      pkg('o'),
      pkg('p'),
      pkg('p', '2.0.0'),
      pkg('t'),
      pkg('u'),
      pkg('x'),
      pkg('z'),
    ],
    [
      [root, 'a', 'prod', a],
      [root, 'b', 'prod', pkg('b')],
      [root, 'z', 'prod', pkg('z')],
      [root, 'p', 'prod', pkg('p')],
      [root, 'o', 'prod', pkg('o')],
      [a, 'p', 'prod', pkg('p', '2.0.0')],
      [a, 'gone', 'prod', 'MISSING'],
      [pkg('b'), 'm', 'prod', pkg('m')],
      [pkg('m'), 'x', 'prod', pkg('x')],
      [pkg('z'), 'x', 'prod', pkg('x')],
      // t is under o and p at the same depth, u under two p versions
      [pkg('p'), 't', 'prod', pkg('t')],
      [pkg('o'), 't', 'prod', pkg('t')],
      [pkg('p'), 'u', 'prod', pkg('u')],
      [pkg('p', '2.0.0'), 'u', 'prod', pkg('u')],
      [pkg('p', '2.0.0'), 'gone', 'prod', 'MISSING'],
    ],
  )
  const n = (name: string, version?: string) =>
    at(graph, pkg(name, version))
  const direct = [...graph.importers].flatMap(i => [
    ...i.edgesOut.values(),
  ])
  const any = under(direct)
  const edited = under(
    [...at(graph, root).edgesOut.values()].filter(
      e => e.name === 'b',
    ),
  )
  const tiers = { edited: new Map(), any }
  t.match(any.get(n('x')), { name: 'z', depth: 1 }, 'the nearer wins')
  t.match(any.get(n('t')), { name: 'o', depth: 1 }, 'ties by name')
  t.match(
    any.get(n('u')),
    { name: 'p', version: '1.0.0', depth: 1 },
    'then by version',
  )
  t.equal(any.get(at(graph, a)), undefined, 'never a workspace')

  t.strictSame(viaOf(tiers, [n('x')], 1), {
    name: 'z',
    version: '1.0.0',
  })
  t.strictSame(
    viaOf({ edited, any }, [n('x')], 4),
    {
      name: 'b',
      version: '1.0.0',
      edit: true,
      more: 3,
    },
    'an edit beats a nearer dependency that did not change',
  )
  t.strictSame(
    viaOf(tiers, [n('m'), n('u')], 2),
    { name: 'b', version: '1.0.0', more: 1 },
    'the nearest of several nodes',
  )
  t.equal(viaOf(tiers, [n('z')], 1), undefined, 'a direct dependency')
  t.equal(
    viaOf({ edited, any }, [n('b'), n('x')], 2),
    undefined,
    'an edited direct dependency',
  )
  const lone = graphOf([pkg('q')], [])
  t.equal(viaOf(tiers, [at(lone, pkg('q'))], 0), undefined)
})

t.test('reached without some edges', async t => {
  const graph = graphOf(
    [
      pkg('a'),
      pkg('b'),
      pkg('c'),
      pkg('d'),
      pkg('e'),
      pkg('o'),
      pkg('p'),
      pkg('q'),
    ],
    [
      [root, 'a', 'dev', pkg('a')],
      [root, 'b', 'prod', pkg('b')],
      [root, 'd', 'dev', pkg('d')],
      [root, 'o', 'optional', pkg('o')],
      [root, 'q', 'peerOptional', pkg('q')],
      [root, 'gone', 'prod', 'MISSING'],
      [pkg('a'), 'c', 'prod', pkg('c')],
      [pkg('b'), 'c', 'prod', pkg('c')],
      [pkg('d'), 'e', 'prod', pkg('e')],
      [pkg('o'), 'p', 'prod', pkg('p')],
    ],
  )
  const ids = (nodes: Set<Node>) => [...nodes].map(n => n.id).sort()
  t.strictSame(
    ids(reachedWithout(graph, new Set(['dev']))),
    [root, pkg('b'), pkg('c'), pkg('o'), pkg('p'), pkg('q')].sort(),
    'c is reached by a prod and a dev dependency',
  )
  t.strictSame(
    ids(reachedWithout(graph, new Set(['optional', 'peerOptional']))),
    [root, pkg('a'), pkg('b'), pkg('c'), pkg('d'), pkg('e')].sort(),
  )
})
