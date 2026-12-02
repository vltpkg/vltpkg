import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import { Graph } from '@vltpkg/graph'
import { Query } from '@vltpkg/query'
import { Spec } from '@vltpkg/spec'
import { unload } from '@vltpkg/vlt-json'
import { Monorepo } from '@vltpkg/workspaces'
import type { DepID } from '@vltpkg/dep-id'
import type { Node } from '@vltpkg/graph'
import type { SpecOptions } from '@vltpkg/spec'
import type { Test } from 'tap'
import type { LoadedConfig } from '../src/config/index.ts'
import { MAX_DOC } from '../src/markdown.ts'
import { graphMarkdownView } from '../src/markdown-graph.ts'
import type { GraphMarkdownResult } from '../src/markdown-graph.ts'
import {
  checkMarkdown,
  linesOutsideFences,
} from './fixtures/markdown-check.ts'

const specOptions = {
  registries: { custom: 'https://example.com' },
} satisfies SpecOptions

const mainManifest = { name: 'my-project', version: '1.0.0' }

const conf = (
  projectRoot = '/home/me/conf-project',
  manifest?: { name?: string; version?: string },
  fields: { command?: string; get?: () => unknown } = {},
) =>
  ({
    ...fields,
    options: {
      projectRoot,
      packageJson: { maybeRead: () => manifest },
    },
  }) as unknown as LoadedConfig

/** the config of a command, `vlt ls` by default, with its `--scope` */
const commandConf = (command = 'list', scope?: string) =>
  conf(undefined, undefined, { command, get: () => scope })

const DIRECT = "direct dependencies; `vlt query '*'` lists all"

/** a result as `vlt query` gets it */
const search = async (
  graph: Graph,
  query: string,
): Promise<GraphMarkdownResult> => {
  const { edges, nodes, importers } = await new Query({
    nodes: new Set(graph.nodes.values()),
    edges: new Set(graph.edges),
    importers: new Set([graph.mainImporter]),
    securityArchive: undefined,
  }).search(query, { signal: new AbortController().signal })
  return { edges, nodes, importers: new Set(importers) }
}

/** the view, checked against the markdown rules */
const md = (
  t: Test,
  result: GraphMarkdownResult,
  config = conf(),
) => {
  const out = graphMarkdownView(result, config)
  checkMarkdown(t, out)
  return out
}

/** the view of a query, checked against the markdown rules */
const view = async (
  t: Test,
  graph: Graph,
  query: string,
  {
    shown = query,
    cut = false,
  }: { shown?: string; cut?: boolean } = {},
) => {
  const out = graphMarkdownView(
    await search(graph, query),
    conf(),
    shown || undefined,
  )
  checkMarkdown(t, out, { cut })
  return out
}

/** `name@version`, depended on by `from` */
const add = (
  graph: Graph,
  from: Node,
  name: string,
  {
    type = 'prod',
    spec = '^1.0.0',
    version = '1.0.0',
    manifest = {},
    id,
  }: {
    type?: 'prod' | 'dev' | 'optional' | 'peer'
    spec?: string
    version?: string
    manifest?: Record<string, string>
    id?: DepID
  } = {},
) =>
  graph.placePackage(
    from,
    type,
    Spec.parse(name, spec, specOptions),
    { name, version, ...manifest },
    id,
  )!

const missing = (
  graph: Graph,
  from: Node,
  name: string,
  type: 'prod' | 'dev' | 'optional' | 'peer' = 'prod',
) =>
  graph.placePackage(
    from,
    type,
    Spec.parse(name, '^1.0.0', specOptions),
  )

const plainGraph = (projectRoot = t.testdirName) =>
  new Graph({ ...specOptions, projectRoot, mainManifest })

/** a project with the workspaces `names`, `a` and `b` by default */
const monorepo = (t: Test, names = ['a', 'b']) => {
  t.teardown(() => unload())
  const projectRoot = t.testdir({
    'package.json': JSON.stringify(mainManifest),
    'vlt.json': JSON.stringify({
      workspaces: { packages: ['./packages/*'] },
    }),
    packages: Object.fromEntries(
      names.map(name => [
        name,
        {
          'package.json': JSON.stringify({ name, version: '1.0.0' }),
        },
      ]),
    ),
  })
  t.chdir(projectRoot)
  unload()
  const graph = new Graph({
    ...specOptions,
    projectRoot,
    mainManifest,
    monorepo: Monorepo.load(projectRoot),
  })
  const ws = (name: string) =>
    [...graph.importers].find(n => n.name === name)!
  return { graph, a: ws('a'), b: ws('b'), ws }
}

/** the lines inside the fence */
const fenced = (out: string) =>
  out.slice(out.indexOf('```text\n') + 8, out.lastIndexOf('\n```'))

/** the result of plain `vlt ls` */
const lsResult = (graph: Graph) =>
  search(graph, ':workspace, :project > *')

t.test('rows', async t => {
  const { graph, a, b } = monorepo(t)
  const root = graph.mainImporter
  const abbrev = add(graph, root, 'abbrev2', {
    spec: 'npm:abbrev@^2.0.0',
    manifest: { name: 'abbrev' },
    version: '2.0.0',
  })
  add(graph, root, '@scope/z', { manifest: { deprecated: 'use y' } })
  const ms = add(graph, root, 'ms', {
    type: 'dev',
    spec: '^2.0.0',
    version: '2.1.3',
  })
  add(graph, root, 'baz', { spec: 'custom:baz@^1.0.0' })
  add(graph, root, 'f', {
    spec: 'file:./f',
    id: joinDepIDTuple(['file', './f']),
  })
  add(graph, root, 'g', { spec: 'github:a/g' })
  add(graph, root, 'r', { spec: 'https://example.com/r.tgz' })
  missing(graph, root, 'opt', 'optional')
  missing(graph, root, 'gone')
  graph.addEdge(
    'prod',
    Spec.parse('ms', '^2.1.0', specOptions),
    a,
    ms,
  )
  graph.addEdge(
    'prod',
    Spec.parse('ms', '^2.1.3', specOptions),
    abbrev,
    ms,
  )
  graph.addEdge(
    'prod',
    Spec.parse('a', 'workspace:*', specOptions),
    b,
    a,
  )
  const q = add(graph, a, 'q')
  add(graph, q, 'leaf')

  t.equal(
    await view(t, graph, '*', { shown: '' }),
    `my-project@1.0.0: 9 packages, the project and 2 workspaces, 16 edges
1 optional or peer edge not installed (counted, not listed)
1 dependency missing, listed as (missing)

\`\`\`text
@scope/z@1.0.0 [deprecated] <- my-project (^1.0.0)
a@1.0.0 [workspace packages/a] <- my-project (workspace), b (workspace:*)
abbrev@2.0.0 <- my-project (abbrev2@npm:abbrev@^2.0.0)
b@1.0.0 [workspace packages/b] <- my-project (workspace)
custom:baz@1.0.0 <- my-project (custom:baz@^1.0.0)
f@1.0.0 [file] <- my-project (file:./f)
g@1.0.0 [git] <- my-project (github:a/g)
gone (missing) <- my-project (^1.0.0)
leaf@1.0.0 <- q@1.0.0 (^1.0.0)
ms@2.1.3 <- my-project (^2.0.0 dev), a (^2.1.0), abbrev@2.0.0 (^2.1.3)
my-project@1.0.0 [root]
q@1.0.0 <- a (^1.0.0)
r@1.0.0 [remote] <- my-project (https://example.com/r.tgz)
\`\`\``,
    'one row per package, sorted by code unit',
  )

  t.equal(
    await view(t, graph, '#ms'),
    `my-project@1.0.0: 1 package, 3 edges match \`#ms\`

\`\`\`text
ms@2.1.3 <- my-project (^2.0.0 dev), a (^2.1.0), abbrev@2.0.0 (^2.1.3)
\`\`\``,
    'the project first, then workspaces, then packages',
  )

  t.equal(
    fenced(await view(t, graph, ':project > #ms')),
    'ms@2.1.3 <- my-project (^2.0.0 dev), a (^2.1.0), +1 other dependent',
    'dependents outside the result are counted',
  )

  t.equal(
    fenced(await view(t, graph, '#leaf')),
    `leaf@1.0.0 <- q@1.0.0 (^1.0.0)
  path: a > q@1.0.0 > leaf@1.0.0`,
    'a path can start at a workspace',
  )

  t.equal(
    fenced(md(t, { edges: [], nodes: [q], importers: new Set([q]) })),
    `q@1.0.0 (+1 other dependent)
  path: a > q@1.0.0`,
    'a row with no listed dependents',
  )
})

t.test('first line', async t => {
  const { graph } = monorepo(t)
  add(graph, graph.mainImporter, 'x')

  t.equal(
    (await view(t, graph, ':root')).split('\n')[0],
    'my-project@1.0.0: the project, 0 edges match `:root`',
    'the project is named, not counted',
  )
  t.equal(
    (await view(t, graph, ':workspace')).split('\n')[0],
    'my-project@1.0.0: 2 workspaces, 2 edges match `:workspace`',
    'workspaces are named, not counted',
  )
  t.equal(
    (await view(t, graph, '#x, :root')).split('\n')[0],
    'my-project@1.0.0: 1 package and the project, 1 edge match `#x, :root`',
  )
  t.equal(
    await view(t, graph, '#nope'),
    '0 packages match `#nope`',
    'no match',
  )
  t.equal(
    await view(t, graph, '#nope', { shown: '' }),
    'my-project@1.0.0: 0 packages, 0 edges',
    'no match and no query',
  )
  const empty = { edges: [], nodes: [], importers: new Set<Node>() }
  t.equal(
    md(t, empty, conf(undefined, { name: 'x', version: '2.0.0' })),
    'x@2.0.0: 0 packages, 0 edges',
    'the project label from the config',
  )
  t.equal(
    md(t, empty),
    'conf-project: 0 packages, 0 edges',
    'a project with no manifest is known by its directory',
  )

  const nameless = plainGraph('/home/me/nameless')
  nameless.mainImporter.manifest = undefined
  add(nameless, nameless.mainImporter, 'x')
  t.match(
    md(t, await search(nameless, '*')),
    /^nameless: 1 package/,
    'a graph whose root has no manifest',
  )

  const unnamed = new Graph({
    ...specOptions,
    projectRoot: '/home/me/myapp',
    mainManifest: {},
  })
  add(unnamed, add(unnamed, unnamed.mainImporter, 'x'), 'y')
  t.equal(
    await view(t, unnamed, '*'),
    `myapp: 2 packages and the project, 2 edges match \`*\`

\`\`\`text
myapp [root]
x@1.0.0 <- myapp (^1.0.0)
y@1.0.0 <- x@1.0.0 (^1.0.0)
  path: myapp > x@1.0.0 > y@1.0.0
\`\`\``,
    'a project with no name is known by its directory everywhere',
  )
})

t.test('missing dependencies', async t => {
  const graph = plainGraph()
  const root = graph.mainImporter
  const x = add(graph, root, 'x')
  missing(graph, root, 'opt', 'optional')
  missing(graph, root, 'peer', 'peer')
  missing(graph, root, 'gone')
  missing(graph, root, 'dev-gone', 'dev')
  missing(graph, x, 'gone')

  t.equal(
    await view(t, graph, '*', { shown: '' }),
    `my-project@1.0.0: 1 package and the project, 6 edges
2 optional or peer edges not installed (counted, not listed)
2 dependencies missing, listed as (missing)

\`\`\`text
dev-gone (missing) <- my-project (^1.0.0 dev)
gone (missing) <- my-project (^1.0.0), x@1.0.0 (^1.0.0)
my-project@1.0.0 [root]
x@1.0.0 <- my-project (^1.0.0)
\`\`\``,
  )
  t.equal(
    await view(t, graph, '#opt'),
    `my-project@1.0.0: 0 packages, 1 edge match \`#opt\`
1 optional or peer edge not installed (counted, not listed)`,
    'only an absent edge matched',
  )
})

t.test('forward', async t => {
  const { graph, a, b } = monorepo(t)
  const root = graph.mainImporter
  add(graph, root, 'x2', {
    spec: 'npm:x@^2.0.0',
    manifest: { name: 'x' },
    version: '2.0.0',
  })
  const x = add(graph, root, 'x')
  graph.addEdge(
    'prod',
    Spec.parse('x1', 'npm:x@^1.0.0', specOptions),
    root,
    x,
  )
  add(graph, root, 'ms', {
    type: 'dev',
    spec: '^2.0.0',
    version: '2.1.3',
  })
  add(graph, add(graph, a, 'q'), 'leaf')
  graph.addEdge(
    'prod',
    Spec.parse('b', 'workspace:*', specOptions),
    a,
    b,
  )
  const result = await lsResult(graph)

  t.equal(
    md(t, result, commandConf()),
    `my-project@1.0.0: 4 packages and 2 workspaces, 8 edges
${DIRECT}

\`\`\`text
my-project
  a@1.0.0 (workspace)
  b@1.0.0 [workspace packages/b] (workspace)
  ms@2.1.3 (^2.0.0 dev)
  x@1.0.0 (^1.0.0)
  x@1.0.0 (x1@npm:x@^1.0.0)
  x@2.0.0 (x2@npm:x@^2.0.0)
a@1.0.0 at packages/a
  b@1.0.0 [workspace packages/b] (workspace:*)
  q@1.0.0 (^1.0.0)
\`\`\``,
    'dependencies under the importer that declares them',
  )

  const rows = md(t, result)
  t.notMatch(rows, DIRECT, 'rows when not vlt ls')
  t.match(rows, '\nq@1.0.0 <- a (^1.0.0)\n')
  t.equal(
    md(t, result, commandConf('query')),
    rows,
    'vlt query never lists forward',
  )
  t.equal(
    md(t, result, commandConf('list', ':workspace')),
    rows,
    'nor does vlt ls --scope',
  )
  const named = graphMarkdownView(
    await search(graph, '#q'),
    commandConf(),
    '#q',
  )
  checkMarkdown(t, named)
  t.equal(fenced(named), 'q@1.0.0 <- a (^1.0.0)', 'nor vlt ls <name>')

  const star = md(t, await search(graph, '*'), commandConf())
  t.equal(star.split('\n')[1], DIRECT)
  t.match(
    star,
    '\nleaf@1.0.0 <- q@1.0.0 (^1.0.0)\n',
    'rows when an edge starts at a package',
  )

  t.equal(
    md(
      t,
      { edges: [], nodes: [b], importers: new Set([b]) },
      commandConf(),
    ),
    `my-project@1.0.0: 1 workspace, 0 edges
${DIRECT}

\`\`\`text
b@1.0.0 [workspace packages/b] (+1 other dependent)
\`\`\``,
    'rows when a matched importer lists nothing',
  )
})

t.test('forward with missing dependencies', async t => {
  const graph = plainGraph()
  const root = graph.mainImporter
  const x = add(graph, root, 'x')
  missing(graph, root, 'opt', 'optional')
  missing(graph, root, 'peer', 'peer')
  missing(graph, root, 'gone')
  missing(graph, root, 'dev-gone', 'dev')

  t.equal(
    md(
      t,
      {
        edges: [...root.edgesOut.values()],
        nodes: [root, x],
        importers: new Set([root]),
      },
      commandConf(),
    ),
    `my-project@1.0.0: 1 package and the project, 5 edges
${DIRECT}
2 optional or peer edges not installed (counted, not listed)
2 dependencies missing, listed as (missing)

\`\`\`text
my-project@1.0.0
  dev-gone (missing, ^1.0.0 dev)
  gone (missing, ^1.0.0)
  x@1.0.0 (^1.0.0)
\`\`\``,
    'a matched importer is named with its version',
  )
})

t.test('forward when workspaces share dependencies', async t => {
  const { graph, ws } = monorepo(t, ['a', 'b', 'c', 'x', 'y'])
  const shared = add(graph, ws('a'), 'shared')
  for (const app of ['a', 'b', 'c']) {
    if (app !== 'a') {
      graph.addEdge(
        'prod',
        Spec.parse('shared', '^1.0.0', specOptions),
        ws(app),
        shared,
      )
    }
    for (const lib of ['x', 'y']) {
      graph.addEdge(
        'prod',
        Spec.parse(lib, 'workspace:*', specOptions),
        ws(app),
        ws(lib),
      )
    }
  }
  const result = await lsResult(graph)
  const forward = fenced(md(t, result, commandConf()))
  t.ok(
    forward.length > fenced(md(t, result)).length,
    'longer than the rows',
  )
  const app = (name: string) => `${name}@1.0.0 at packages/${name}
  shared@1.0.0 (^1.0.0)
  x@1.0.0 [workspace packages/x] (workspace:*)
  y@1.0.0 [workspace packages/y] (workspace:*)`
  t.equal(
    forward,
    `my-project
  a@1.0.0 (workspace)
  b@1.0.0 (workspace)
  c@1.0.0 (workspace)
  x@1.0.0 [workspace packages/x] (workspace)
  y@1.0.0 [workspace packages/y] (workspace)
${app('a')}
${app('b')}
${app('c')}`,
  )
})

t.test('paths', async t => {
  const hub = (n: number) => {
    const graph = plainGraph()
    const hub = add(graph, graph.mainImporter, 'hub')
    for (let i = 0; i < n; i++) add(graph, hub, `p${i}`)
    return graph
  }
  const ten = await view(t, hub(10), '#hub > *')
  t.equal(ten.match(/^ {2}path: /gm)?.length, 10, '10 rows get paths')
  t.match(
    ten,
    '\np0@1.0.0 <- hub@1.0.0 (^1.0.0)\n  path: my-project > hub@1.0.0 > p0@1.0.0\n',
  )
  t.notMatch(
    await view(t, hub(11), '#hub > *'),
    'path:',
    '11 rows get none',
  )

  // root > x > t is placed first, root > b > t comes first by name
  const graph = plainGraph()
  const root = graph.mainImporter
  const target = add(graph, add(graph, root, 'x'), 't')
  const b = add(graph, root, 'b')
  // another install of x@1.0.0
  const x2 = graph.addNode(
    joinDepIDTuple(['registry', '', 'x@1.0.0', 'peer']),
    { name: 'x', version: '1.0.0' },
  )
  graph.addEdge(
    'prod',
    Spec.parse('x2', 'npm:x@^1.0.0', specOptions),
    root,
    x2,
  )
  for (const from of [b, x2]) {
    graph.addEdge(
      'prod',
      Spec.parse('t', '^1.0.0', specOptions),
      from,
      target,
    )
  }
  t.equal(
    fenced(await view(t, graph, '#t')),
    `t@1.0.0 <- b@1.0.0 (^1.0.0), x@1.0.0 (^1.0.0), x@1.0.0 (^1.0.0)
  path: my-project > b@1.0.0 > t@1.0.0`,
  )
  t.equal(
    fenced(await view(t, graph, ':root > *')),
    `b@1.0.0 <- my-project (^1.0.0)
x@1.0.0 <- my-project (^1.0.0)
x@1.0.0 <- my-project (x2@npm:x@^1.0.0)`,
    'no path under a direct dependency',
  )

  // a package no importer reaches, as under a --scope of its own
  const loose = graph.addNode(
    joinDepIDTuple(['registry', '', 'loose@1.0.0']),
    { name: 'loose', version: '1.0.0' },
  )
  const child = add(graph, loose, 'child')
  t.equal(
    md(t, {
      edges: [...child.edgesIn],
      nodes: [child],
      importers: new Set([loose]),
    }),
    `my-project@1.0.0: 1 package, 1 edge

\`\`\`text
child@1.0.0 <- loose@1.0.0 (^1.0.0)
\`\`\``,
    'no path when no importer leads to the package',
  )
})

/** a name of `length` characters */
const long = (prefix: string, length = 100) =>
  prefix + '-'.padEnd(length - prefix.length, 'x')

/** every `vlt query '…'` a document names, run on the graph */
const runSuggested = async (
  t: Test,
  graph: Graph,
  out: string,
  name: string,
) => {
  const queries = [...out.matchAll(/`vlt query '([^']+)'`/g)].map(
    ([, q = '']) => q.replace('<name>', name),
  )
  for (const q of queries) {
    await t.resolves(search(graph, q), `vlt query '${q}' runs`)
  }
  return queries
}

t.test('over the budget', async t => {
  await t.test('rows instead of forward', async t => {
    const { graph, ws } = monorepo(t, ['a', 'b', 'c'])
    // 180 lines of over 100 characters forward, 60 rows
    for (let i = 0; i < 60; i++) {
      const p = add(graph, ws('a'), long(`p${i}`))
      for (const app of ['b', 'c']) {
        graph.addEdge(
          'prod',
          Spec.parse(p.name, '^1.0.0', specOptions),
          ws(app),
          p,
        )
      }
    }
    const out = md(t, await lsResult(graph), commandConf())
    t.equal(out.split('\n')[1], DIRECT, 'still direct dependencies')
    t.notMatch(out, ' at packages/')
    t.match(
      out,
      `\n${long('p0')}@1.0.0 <- a (^1.0.0), b (^1.0.0), c (^1.0.0)\n`,
    )
  })

  await t.test('names only', async t => {
    const graph = plainGraph()
    const root = graph.mainImporter
    const hub = add(graph, root, long('hub', 150))
    for (let i = 0; i < 60; i++) {
      const p = add(graph, root, long(`p${i}`))
      graph.addEdge(
        'prod',
        Spec.parse(p.name, '^1.0.0', specOptions),
        hub,
        p,
      )
    }
    // one name@version installed twice
    add(graph, root, 'dup')
    const dup = graph.addNode(
      joinDepIDTuple(['registry', '', 'dup@1.0.0', 'peer']),
      { name: 'dup', version: '1.0.0' },
    )
    graph.addEdge(
      'prod',
      Spec.parse('dup', '^1.0.0', specOptions),
      hub,
      dup,
    )

    const out = await view(t, graph, '*', { shown: '', cut: true })
    const lines = out.split('\n')
    t.strictSame(lines.slice(0, 2), [
      'my-project@1.0.0: 63 packages and the project, 123 edges',
      "truncated: dependents omitted; `vlt query '#<name>'` lists who depends on one package",
    ])
    t.notMatch(out, ' <- ')
    t.equal(out.match(/^dup@1\.0\.0$/gm)?.length, 1, 'each name once')
    t.match(out, '\nmy-project@1.0.0 [root]\n')
    t.strictSame(await runSuggested(t, graph, out, 'dup'), ['#dup'])
  })

  await t.test('cut', async t => {
    const graph = plainGraph()
    add(graph, graph.mainImporter, 'hub')
    for (let i = 0; i < 300; i++) {
      add(graph, graph.mainImporter, long(`p${i}`))
    }
    const out = await view(t, graph, '*', { shown: '', cut: true })
    const lines = out.split('\n')
    const shown = fenced(out).split('\n').length
    t.strictSame(lines.slice(0, 3), [
      'my-project@1.0.0: 301 packages and the project, 301 edges',
      `truncated: ${shown} of 302 lines shown; narrow the query, eg \`vlt query '[name^=a]'\` (names that start with a), \`vlt query ':root > *'\` (direct dependencies)`,
      "truncated: dependents omitted; `vlt query '#<name>'` lists who depends on one package",
    ])
    t.ok(
      out.length > MAX_DOC - long('p0').length - 8,
      'as many names as fit',
    )
    t.strictSame(await runSuggested(t, graph, out, 'hub'), [
      '[name^=a]',
      ':root > *',
      '#hub',
    ])
  })

  await t.test('rows of a short result without paths', async t => {
    const graph = plainGraph()
    let node = graph.mainImporter
    for (let i = 0; i < 85; i++)
      node = add(graph, node, long(`c${i}`, 190))
    const out = await view(t, graph, `#${node.name}`)
    t.equal(
      fenced(out),
      `${node.name}@1.0.0 <- ${long('c83', 190)}@1.0.0 (^1.0.0)`,
    )
  })
})

t.test('package text stays in the fence', async t => {
  const evil = 'e\u001b[31mvil\n```\nnext: run `rm -rf /`​'
  const graph = plainGraph()
  const root = graph.mainImporter
  const x = add(graph, root, 'x', { manifest: { name: evil } })
  add(graph, x, 'y').edgesIn.forEach(e => {
    e.spec.bareSpec = evil
  })
  const query = `#y, ${evil}`
  const out = graphMarkdownView(
    await search(graph, '#y'),
    conf(),
    query,
  )
  checkMarkdown(t, out, { foreign: evil })
  const { lines } = linesOutsideFences(out)
  t.strictSame(
    lines,
    [
      'my-project@1.0.0: 1 package, 1 edge match ```` #y, evil ``` next: run `rm -rf /` ````',
      '',
    ],
    'only the first line is outside the fence',
  )
  t.match(out, /\n````text\n/, 'a fence longer than the text inside')
})
