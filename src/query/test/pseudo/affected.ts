import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { parse } from '@vltpkg/dss-parser'
import type { GraphLike, NodeLike } from '@vltpkg/types'
import { Query, walk } from '../../src/index.ts'
import { affected } from '../../src/pseudo/affected.ts'
import { getPathBasedGraph } from '../fixtures/graph.ts'
import type { ParserState } from '../../src/types.ts'

// The graph of these tests, where an arrow reads "depends on":
//
// path-based-project -> a, b, c
// c -> b, x, y
// b -> a, x
//
// `a`, `b` and `c` are workspaces at `packages/a`, `packages/b` and
// `c`. `x` and `y` are file dependencies at `x` and `packages/a/y`.
const id = {
  a: joinDepIDTuple(['workspace', 'packages/a']),
  x: joinDepIDTuple(['file', 'x']),
  y: joinDepIDTuple(['file', 'packages/a/y']),
}

type Changes = {
  files?: string[]
  /** `null`: the provider finds no lockfile to compare with */
  ids?: DepID[] | null
}

const getState = (
  query: string,
  graph: GraphLike,
  { files = [], ids = [] }: Changes = {},
  nested = false,
): ParserState => {
  const ast = parse(query)
  return {
    comment: '',
    // `walk` takes the whole query, a selector function takes its own
    // pseudo node
    current: nested ? ast : ast.first.first,
    diffFiles: () => new Set(files),
    diffLockfile: async () => (ids ? new Set(ids) : undefined),
    initial: {
      edges: new Set(graph.edges.values()),
      nodes: new Set(graph.nodes.values()),
    },
    partial: {
      edges: new Set(graph.edges.values()),
      nodes: new Set(graph.nodes.values()),
    },
    collect: {
      edges: new Set(),
      nodes: new Set<NodeLike>(),
    },
    cancellable: async () => {},
    walk: nested ? walk : async i => i,
    retries: 0,
    securityArchive: undefined,
    importers: new Set(graph.importers),
    signal: new AbortController().signal,
    specificity: { idCounter: 0, commonCounter: 0 },
  }
}

const names = (nodes: Iterable<NodeLike>) =>
  [...nodes].map(n => n.name).sort()

t.test('selects changed packages and their dependents', async t => {
  await t.test('a changed file reaches every dependent', async t => {
    const res = await affected(
      getState(':affected(main)', getPathBasedGraph(), {
        files: ['packages/a/src/index.ts'],
      }),
    )
    t.strictSame(
      names(res.partial.nodes),
      ['a', 'b', 'c', 'path-based-project'],
      'b depends on a, and c depends on a only through b',
    )
    t.strictSame(
      [...res.partial.edges].map(e => e.name).sort(),
      ['a', 'a', 'b', 'b', 'c'],
      'only the edges to the selected packages are kept',
    )
  })

  await t.test(
    'a package the lockfile resolves differently',
    async t => {
      const res = await affected(
        getState(':affected(main)', getPathBasedGraph(), {
          ids: [id.y],
        }),
      )
      t.strictSame(
        names(res.partial.nodes),
        ['c', 'path-based-project', 'y'],
        'y and the packages that depend on it',
      )
    },
  )

  await t.test(
    'file changes and lockfile changes add up',
    async t => {
      const res = await affected(
        getState(':affected(main)', getPathBasedGraph(), {
          files: ['x/index.js'],
          ids: [id.a],
        }),
      )
      t.strictSame(names(res.partial.nodes), [
        'a',
        'b',
        'c',
        'path-based-project',
        'x',
      ])
    },
  )

  await t.test('nothing changed', async t => {
    const res = await affected(
      getState(':affected(main)', getPathBasedGraph()),
    )
    t.strictSame(names(res.partial.nodes), [])
    t.strictSame([...res.partial.edges], [])
  })

  await t.test('any changed file changes the root', async t => {
    const graph = getPathBasedGraph()
    graph.mainImporter.location = '.'
    const res = await affected(
      getState(':affected(main)', graph, { files: ['README.md'] }),
    )
    t.strictSame(
      names(res.partial.nodes),
      ['path-based-project'],
      'nothing depends on the root, so nothing else is affected',
    )
  })

  await t.test('without a lockfile only files count', async t => {
    const res = await affected(
      getState(':affected(main)', getPathBasedGraph(), {
        files: ['x/index.js'],
        ids: null,
      }),
    )
    t.strictSame(names(res.partial.nodes), [
      'b',
      'c',
      'path-based-project',
      'x',
    ])
  })

  await t.test('a package without a location', async t => {
    const graph = getPathBasedGraph()
    const x = graph.nodes.get(id.x)
    if (!x) throw new Error('missing fixture node')
    delete x.location
    const state = getState(':affected(main)', graph, {
      files: ['x/index.js', 'packages/b/index.js'],
    })
    const res = await affected(state)
    t.strictSame(
      names(res.partial.nodes),
      ['b', 'c', 'path-based-project'],
      'it has no files to compare, so it is not changed',
    )
  })
})

t.test('reads the whole graph', async t => {
  const graph = getPathBasedGraph()
  const state = getState(':affected(main)', graph, { ids: [id.y] })
  // the selection that a preceding `:workspace` leaves
  for (const node of state.partial.nodes) {
    if (!node.importer || node.mainImporter) {
      state.partial.nodes.delete(node)
    }
  }
  const res = await affected(state)
  t.strictSame(
    names(res.partial.nodes),
    ['c'],
    'y is not in the selection, and c still depends on it',
  )
})

t.test('the commitish', async t => {
  const seen = async (query: string) => {
    const state = getState(query, getPathBasedGraph())
    const calls: string[] = []
    state.diffFiles = commitish => {
      calls.push(commitish)
      return new Set()
    }
    state.diffLockfile = async commitish => {
      calls.push(commitish)
      return undefined
    }
    await affected(state)
    return calls
  }
  t.strictSame(
    await seen(':affected()'),
    ['HEAD', 'HEAD'],
    'defaults to HEAD',
  )
  t.strictSame(
    await seen(':affected(main...HEAD)'),
    ['main...HEAD', 'main...HEAD'],
    'both providers get the range as typed',
  )
  t.strictSame(await seen(':affected("origin/main")'), [
    'origin/main',
    'origin/main',
  ])
  await t.rejects(
    affected(getState(':affected([attr])', getPathBasedGraph())),
    { message: 'Failed to parse :affected selector' },
  )
})

t.test('throws when a provider is missing', async t => {
  const message =
    'The :affected() selector requires diffFiles and diffLockfile providers'
  const noFiles = getState(':affected(main)', getPathBasedGraph())
  delete noFiles.diffFiles
  await t.rejects(affected(noFiles), { message })
  const noLockfile = getState(':affected(main)', getPathBasedGraph())
  delete noLockfile.diffLockfile
  await t.rejects(affected(noLockfile), { message })
})

t.test('errors of the providers are thrown', async t => {
  const state = getState(':affected(nope)', getPathBasedGraph())
  state.diffLockfile = async () => {
    throw new Error('not a revision')
  }
  await t.rejects(affected(state), { message: 'not a revision' })
})

t.test('nested in other selectors', async t => {
  const changes = { files: ['packages/b/index.js'] }
  const search = async (query: string) => {
    const res = await walk(
      getState(query, getPathBasedGraph(), changes, true),
    )
    return names(res.collect.nodes)
  }
  t.strictSame(
    await search(':workspace:affected(main)'),
    ['b', 'c'],
    'the workspaces among the affected packages',
  )
  t.strictSame(await search(':not(:affected(main))'), ['a', 'x', 'y'])
  t.strictSame(await search(':is(:affected(main))'), [
    'b',
    'c',
    'path-based-project',
  ])
  t.strictSame(
    await search(':has(:affected(main))'),
    ['c', 'path-based-project'],
    'the direct dependents of an affected package',
  )
})

t.test('the Query class passes its providers on', async t => {
  const graph = getPathBasedGraph()
  const query = new Query({
    nodes: new Set(graph.nodes.values()),
    edges: graph.edges,
    importers: graph.importers,
    securityArchive: undefined,
    diffFiles: () => new Set(),
    diffLockfile: async () => new Set([id.x]),
  })
  const { nodes } = await query.search(':affected(main)', {
    signal: new AbortController().signal,
  })
  t.strictSame(names(nodes), ['b', 'c', 'path-based-project', 'x'])
})
