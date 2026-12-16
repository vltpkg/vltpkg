import t from 'tap'
import type { Test } from 'tap'
import { GraphModifier } from '../src/modifiers.ts'
import type { ModifierActiveEntry } from '../src/modifiers.ts'
import { Spec } from '@vltpkg/spec'
import type { SpecOptions } from '@vltpkg/spec'
import { reload, unload } from '@vltpkg/vlt-json'
import type { Node } from '../src/node.ts'
import { Edge } from '../src/edge.ts'
import type {
  DependencyTypeShort,
  NormalizedManifest,
  GraphLike,
  NodeLike,
  EdgeLike,
} from '@vltpkg/types'
import { joinDepIDTuple } from '@vltpkg/dep-id'

// Graph fixtures code
const specOptions: SpecOptions = {
  registries: {
    custom: 'http://example.com',
  },
}

const projectRoot = '.'

const newGraph = (rootName: string): GraphLike => {
  const graph = {} as GraphLike
  const addNode = newNode(graph)
  const mainImporter = addNode(rootName)
  mainImporter.id = joinDepIDTuple(['file', '.'])
  mainImporter.mainImporter = true
  mainImporter.importer = true
  mainImporter.graph = graph

  // Initialize empty workspaces Map for consistency with NodeLike interface
  mainImporter.workspaces = new Map()

  graph.importers = new Set([mainImporter])
  graph.mainImporter = mainImporter
  graph.nodes = new Map([[mainImporter.id, mainImporter]])
  graph.edges = new Set()

  return graph
}

const newNode =
  (graph: GraphLike) =>
  (name: string, version = '1.0.0'): NodeLike => ({
    projectRoot,
    confused: false,
    edgesIn: new Set(),
    edgesOut: new Map(),
    importer: false,
    mainImporter: false,
    graph,
    id: joinDepIDTuple(['registry', '', `${name}@${version}`]),
    name,
    version,
    location: `node_modules/.vlt/joinDepIDTuple('registry', '', name + '@' + version)/node_modules/${name}`,
    manifest: { name, version },
    integrity: 'sha512-deadbeef',
    resolved: undefined,
    dev: false,
    optional: false,
    workspaces: undefined,
    options: specOptions,
    setConfusedManifest() {},
    maybeSetConfusedManifest() {},
    setResolved() {},
    toJSON() {
      return {
        id: this.id,
        name: this.name,
        version: this.version,
        location: this.location,
        importer: this.importer,
        manifest: this.manifest,
        projectRoot: this.projectRoot,
        integrity: this.integrity,
        resolved: this.resolved,
        dev: this.dev,
        optional: this.optional,
        confused: false,
      }
    },
    toString() {
      return `${this.name}@${this.version}`
    },
  })

const newEdge = (
  from: NodeLike,
  spec: Spec,
  type: DependencyTypeShort,
  to?: NodeLike,
) => {
  const edge = {
    name: spec.name,
    from,
    to,
    spec,
    type,
    get optional() {
      return this.type === 'peerOptional' || this.type === 'optional'
    },
    get peer() {
      return this.type === 'peer' || this.type === 'peerOptional'
    },
  } as EdgeLike
  from.edgesOut.set(spec.name, edge)
  if (to) {
    to.edgesIn.add(edge)
  }
  from.graph.edges.add(edge)
  return edge
}

/*
Returns a graph that looks like:

```mermaid
flowchart TD
  root --> a
  root --> b:::dev
  root --> e
  root --> y("@x/y"):::dev
  b --> c
  b --> d
  d --> e
  d --> f:::optional

  classDef dev fill:palegreen
  classDef optional fill:cornsilk
```
*/
const getSimpleGraph = (): GraphLike => {
  const graph = newGraph('my-project')
  const addNode = newNode(graph)
  const [a, b, c, d, e, f, y] = [
    'a',
    'b',
    'c',
    'd',
    'e',
    'f',
    '@x/y',
  ].map(i => addNode(i)) as [
    NodeLike,
    NodeLike,
    NodeLike,
    NodeLike,
    NodeLike,
    NodeLike,
    NodeLike,
  ]
  b.dev = c.dev = d.dev = e.dev = f.dev = y.dev = true // deps of dev deps
  f.optional = true
  y.id = joinDepIDTuple(['file', 'y'])
  ;[a, b, c, d, e, f, y].forEach(i => {
    graph.nodes.set(i.id, i)
  })
  newEdge(
    graph.mainImporter,
    Spec.parse('a', '^1.0.0', specOptions),
    'prod',
    a,
  )
  newEdge(
    graph.mainImporter,
    Spec.parse('b', '^1.0.0', specOptions),
    'dev',
    b,
  )
  newEdge(
    graph.mainImporter,
    Spec.parse('e', '^1.0.0', specOptions),
    'prod',
    e,
  )
  newEdge(
    graph.mainImporter,
    Spec.parse('@x/y', 'file:y', specOptions),
    'dev',
    y,
  )
  newEdge(b, Spec.parse('c', '^1.0.0', specOptions), 'prod', c)
  newEdge(b, Spec.parse('d', '^1.0.0', specOptions), 'prod', d)
  newEdge(d, Spec.parse('e', '^1.0.0', specOptions), 'prod', e)
  newEdge(d, Spec.parse('f', '^1.0.0', specOptions), 'optional', f)

  // give some nodes an expanded manifest so that we can test
  // more attribute selector scenarios
  b.manifest = {
    ...b.manifest,
    version: '1.0.0',
    scripts: {
      postinstall: 'postinstall',
      test: 'test',
    },
    contributors: [
      {
        name: 'Ruy Adorno',
        email: 'ruyadorno@example.com',
      },
    ],
  }

  c.manifest = {
    ...c.manifest,
    peerDependenciesMeta: {
      foo: {
        optional: true,
      },
    },
    keywords: ['something', 'someother'],
  }

  d.manifest = {
    ...d.manifest,
    private: true,
    a: {
      b: [
        {
          c: {
            d: 'foo',
          },
        },
        {
          c: {
            d: 'bar',
          },
        },
      ],
      e: ['foo', 'bar'],
    },
  } as NormalizedManifest
  return graph
}

/* Returns a graph that looks like:
```mermaid
flowchart TD
  root --> a
  a --> b
  b --> a
```
*/
const getCycleGraph = (): GraphLike => {
  const graph = newGraph('cycle-project')
  graph.mainImporter.manifest = {
    ...graph.mainImporter.manifest,
    dependencies: {
      a: '^1.0.0',
    },
  }
  const addNode = newNode(graph)

  const a = addNode('a')
  a.manifest = {
    ...a.manifest,
    scripts: {
      test: 'foo',
    },
    dependencies: {
      b: '^1.0.0',
    },
  }
  graph.nodes.set(a.id, a)
  newEdge(
    graph.mainImporter,
    Spec.parse('a', '^1.0.0', specOptions),
    'prod',
    a,
  )

  const b = addNode('b')
  b.manifest = {
    ...b.manifest,
    scripts: {
      test: 'bar',
    },
    dependencies: {
      a: '^1.0.0',
    },
  }
  graph.nodes.set(b.id, b)
  newEdge(a, Spec.parse('b', '^1.0.0', specOptions), 'prod', b)
  newEdge(b, Spec.parse('a', '^1.0.0', specOptions), 'prod', a)

  return graph
}

/* Returns a complex graph with multiple workspaces with dependencies:
```mermaid
flowchart TD
  root --> y("@x/y")
  root --> a
  root --> b
  root --> c
  b --> a
  b --> d
  b --> e
  a --> f
```
*/
const getMultiWorkspaceGraph = (): GraphLike => {
  const graph = newGraph('ws')
  const addNode = newNode(graph)
  const a = addNode('a')
  a.id = joinDepIDTuple(['workspace', 'a'])
  graph.nodes.set(a.id, a)
  graph.importers.add(a)
  a.importer = true
  // Initialize workspaces Map for workspace importer
  a.workspaces = new Map()

  const b = addNode('b')
  b.id = joinDepIDTuple(['workspace', 'b'])
  graph.nodes.set(b.id, b)
  graph.importers.add(b)
  b.importer = true
  // Initialize workspaces Map for workspace importer
  b.workspaces = new Map()

  const c = addNode('c')
  c.id = joinDepIDTuple(['workspace', 'c'])
  graph.nodes.set(c.id, c)
  graph.importers.add(c)
  c.importer = true
  // Initialize workspaces Map for workspace importer
  c.workspaces = new Map()

  // Set up workspaces property on mainImporter
  graph.mainImporter.workspaces!.set('a', {
    name: 'a',
    from: graph.mainImporter,
    spec: Spec.parse('a', 'workspace:*', specOptions),
    type: 'prod',
  })
  graph.mainImporter.workspaces!.set('b', {
    name: 'b',
    from: graph.mainImporter,
    spec: Spec.parse('b', 'workspace:*', specOptions),
    type: 'prod',
  })
  graph.mainImporter.workspaces!.set('c', {
    name: 'c',
    from: graph.mainImporter,
    spec: Spec.parse('c', 'workspace:*', specOptions),
    type: 'prod',
  })

  const [d, e, f, y] = ['d', 'e', 'f', '@x/y'].map(i => {
    const n = addNode(i)
    graph.nodes.set(n.id, n)
    return n
  }) as [NodeLike, NodeLike, NodeLike, NodeLike]

  newEdge(b, Spec.parse('a', 'workspace:*', specOptions), 'prod', a)
  newEdge(b, Spec.parse('d', '^1.0.0', specOptions), 'prod', d)
  newEdge(b, Spec.parse('e', '^1.0.0', specOptions), 'prod', e)
  newEdge(a, Spec.parse('f', '^1.0.0', specOptions), 'prod', f)
  newEdge(
    graph.mainImporter,
    Spec.parse('@x/y', '^1.0.0', specOptions),
    'prod',
    y,
  )
  return graph
}

// Test fixtures
const validStringConfig = {
  '#a > #c': '1.0.0',
}

// Mock options for tests
const mockSpecOptions: SpecOptions = {
  registry: 'https://registry.npmjs.org',
}

// Helper function to create a test edge
const createMockEdge = (from: Node, to: Node, name: string): Edge => {
  const spec = new Spec(name, '1.0.0')
  return new Edge('prod', spec, from, to)
}

t.test('GraphModifier', async t => {
  await t.test('constructor', async t => {
    // Test with empty config
    const emptyconfigDir = t.testdir({
      'vlt.json': JSON.stringify({}), // No modifiers key
    })
    const options = {
      ...mockSpecOptions,
    }
    // Reload vlt.json to ensure we have the latest config
    t.chdir(emptyconfigDir)
    reload('modifiers', 'project')

    const emptyModifier = new GraphModifier(options)
    t.same(
      emptyModifier.config,
      {},
      'should return empty object when no config is found',
    )
  })

  await t.test('targetsImporterEdge', async t => {
    const testdir = t.testdir({
      'vlt.json': JSON.stringify({
        modifiers: {
          ':root > #abbrev': '2.0.0',
          '#lodash': '4.0.0',
          ':root > #unused > #deep': '1.0.0',
          ':workspace > #ws-only': '1.0.0',
          '#core:workspace > #ws-only': '2.0.0',
          ':root > #qualified:semver(^1.0.0)': '1.1.1',
          '#lone:v(^1.0.0)': '1.1.1',
          ':root > #lodash': '4.1.0',
          ':project > #proj': '1.0.0',
        },
      }),
    })
    t.chdir(testdir)
    reload('modifiers', 'project')

    const modifier = new GraphModifier({ ...mockSpecOptions })
    const root = { mainImporter: true, importer: true } as Node
    const ws = { mainImporter: false, importer: true } as Node
    const core = {
      mainImporter: false,
      importer: true,
      name: 'core',
    } as Node
    // a nested folder dep the user adds to, never an importer
    const folder = { mainImporter: false, importer: false } as Node
    const spec = (name: string, bareSpec = '*') =>
      Spec.parse(name, bareSpec, mockSpecOptions)
    t.equal(
      modifier.targetsImporterEdge(root, spec('abbrev')),
      true,
      'direct root edge',
    )
    t.equal(
      modifier.targetsImporterEdge(ws, spec('abbrev')),
      false,
      ':root does not select a workspace',
    )
    t.equal(
      modifier.targetsImporterEdge(ws, spec('ws-only')),
      true,
      ':workspace selects a workspace',
    )
    t.equal(
      modifier.targetsImporterEdge(root, spec('lodash')),
      true,
      'single id selector matches anywhere',
    )
    t.equal(
      modifier.targetsImporterEdge(root, spec('deep')),
      false,
      'a deeper scope leaves the importer edge alone',
    )
    t.equal(
      modifier.targetsImporterEdge(root, spec('foo')),
      false,
      'unrelated name',
    )
    t.equal(
      modifier.targetsImporterEdge(root, spec('qualified', '^1.2.0')),
      true,
      ':semver qualifier accepts the spec',
    )
    t.equal(
      modifier.targetsImporterEdge(root, spec('qualified', '^2.0.0')),
      false,
      ':semver qualifier rejects the spec',
    )
    t.equal(
      modifier.targetsImporterEdge(root, spec('lone', '1.0.0')),
      true,
      ':v qualifier accepts the spec on a lone selector',
    )
    t.equal(
      modifier.targetsImporterEdge(root, spec('lone', '2.0.0')),
      false,
      ':v qualifier rejects the spec on a lone selector',
    )
    t.equal(
      modifier.targetsImporterEdge(root, spec('lone', 'github:a/b')),
      false,
      'a non-semver spec cannot satisfy a qualifier',
    )
    t.equal(
      modifier.targetsImporterEdge(ws, spec('proj')),
      true,
      ':project selects a workspace',
    )
    t.equal(
      modifier.targetsImporterEdge(folder, spec('proj')),
      false,
      ':project does not select a nested folder',
    )
    t.equal(
      modifier.targetsImporterEdge(folder, spec('lodash')),
      true,
      'a lone selector matches a nested folder edge',
    )
    t.equal(
      modifier.importerEdgeModifier(root, spec('lodash'))?.query,
      ':root > #lodash',
      'the most specific modifier wins',
    )
    t.equal(
      modifier.importerEdgeModifier(ws, spec('lodash'))?.query,
      '#lodash',
      'the lone selector governs a workspace edge',
    )
    t.equal(
      modifier.importerEdgeModifier(core, spec('ws-only'))?.query,
      '#core:workspace > #ws-only',
      'a named workspace selector wins in that workspace',
    )
    t.equal(
      modifier.importerEdgeModifier(ws, spec('ws-only'))?.query,
      ':workspace > #ws-only',
      'a named workspace selector skips other workspaces',
    )
    t.equal(
      modifier.importerEdgeModifier(root, spec('foo')),
      undefined,
      'no governing modifier',
    )
  })

  await t.test('removesImporterEdge', async t => {
    const testdir = t.testdir({
      'vlt.json': JSON.stringify({
        modifiers: {
          ':root > #abbrev': '-',
          '#lone': '-',
          ':root > #unused > #deep': '-',
          ':root > #q:semver(^1.0.0)': '-',
          '#x': '-',
          ':root > #x': '1.0.0',
          '#y': '1.0.0',
          ':root > #y': '-',
          '#swap': '2.0.0',
          '#tie:semver(^1.0.0)': '-',
          ':root > #tie': '1.0.0',
          ':workspace > #wsdep': '-',
          '#core:workspace > #wsdep': '1.0.0',
          ':workspace#core > #named': '-',
          ':root > #lista, #listb': '-',
        },
      }),
    })
    t.chdir(testdir)
    reload('modifiers', 'project')

    const modifier = new GraphModifier({ ...mockSpecOptions })
    const root = { mainImporter: true, importer: true } as Node
    const ws = { mainImporter: false, importer: true } as Node
    const core = {
      mainImporter: false,
      importer: true,
      name: 'core',
    } as Node
    const spec = (name: string, bareSpec = '*') =>
      Spec.parse(name, bareSpec, mockSpecOptions)
    // the `-` selector the traversal itself applies (see appendNodes)
    const enginePick = (importer: Node, s: Spec) => {
      const engine = new GraphModifier({ ...mockSpecOptions })
      engine.tryImporter(importer)
      const active = engine.tryNewDependency(importer, s)
      const complete =
        active?.interactiveBreadcrumb.current ===
        active?.modifier.breadcrumb.last
      return complete && active?.modifier.value === '-' ?
          active.modifier.query
        : undefined
    }
    const cases: [Node, Spec, string | undefined, string][] = [
      [root, spec('abbrev'), ':root > #abbrev', 'direct root edge'],
      [ws, spec('abbrev'), undefined, ':root skips a workspace'],
      [root, spec('lone'), '#lone', 'lone selector, root edge'],
      [ws, spec('lone'), '#lone', 'lone selector, workspace edge'],
      [root, spec('deep'), undefined, 'a deeper scope is not it'],
      [
        root,
        spec('q', '^1.2.0'),
        ':root > #q:semver(^1.0.0)',
        ':semver qualifier accepts the spec',
      ],
      [root, spec('q', '^2.0.0'), undefined, 'qualifier rejects it'],
      [root, spec('x'), undefined, 'more specific swap wins'],
      [ws, spec('x'), '#x', 'lone removal where the swap is not'],
      [root, spec('y'), ':root > #y', 'more specific removal wins'],
      [
        root,
        spec('tie', '^1.0.0'),
        undefined,
        'importer-anchored entry wins a specificity tie',
      ],
      [ws, spec('wsdep'), ':workspace > #wsdep', ':workspace'],
      [
        core,
        spec('wsdep'),
        undefined,
        'named workspace swap wins over :workspace removal',
      ],
      [
        core,
        spec('named'),
        ':workspace#core > #named',
        'named workspace removal',
      ],
      [ws, spec('named'), undefined, 'another workspace'],
      [
        root,
        spec('lista'),
        ':root > #lista, #listb',
        'first selector of a list',
      ],
      [
        ws,
        spec('lista'),
        undefined,
        ':root of a list skips a workspace',
      ],
      [
        ws,
        spec('listb'),
        ':root > #lista, #listb',
        'second selector of a list',
      ],
      [root, spec('swap'), undefined, 'non-removal value'],
      [root, spec('unrelated'), undefined, 'unrelated name'],
    ]
    for (const [importer, s, expected, msg] of cases) {
      t.equal(
        modifier.removesImporterEdge(importer, s),
        expected,
        msg,
      )
      t.equal(
        enginePick(importer, s),
        expected,
        `${msg}, engine agrees`,
      )
    }
  })

  await t.test('removesEdge', async t => {
    const testdir = t.testdir({
      'vlt.json': JSON.stringify({
        modifiers: {
          ':root > #a > #b': '-',
          '#c': '1.0.0',
        },
      }),
    })
    t.chdir(testdir)
    reload('modifiers', 'project')

    const modifier = new GraphModifier({ ...mockSpecOptions })
    t.equal(modifier.removesEdge('b'), true, 'removed anywhere')
    t.equal(modifier.removesEdge('c'), false, 'not a removal')
    t.equal(modifier.removesEdge('d'), false, 'unknown name')
  })

  await t.test('config getter', async t => {
    const testdir = t.testdir({
      'vlt.json': JSON.stringify({ modifiers: validStringConfig }),
    })

    const options = {
      ...mockSpecOptions,
    }
    // Reload vlt.json to ensure we have the latest config
    t.chdir(testdir)
    reload('modifiers', 'project')

    // Create a GraphModifier instance
    const modifier = new GraphModifier(options)

    // Test with config from vlt.json
    t.same(
      modifier.config,
      validStringConfig,
      'should load config from vlt.json',
    )

    // Test cache behavior (accessing config property again)
    t.same(
      modifier.config,
      validStringConfig,
      'should return same cached config',
    )
  })

  await t.test(
    'tryImporter and tryNewDependency with simple graph',
    async t => {
      const testdir = t.testdir({
        'vlt.json': JSON.stringify({
          modifiers: {
            ':root > #a': '1.0.0',
            '#b > #c': '2.0.0',
          },
        }),
      })

      const options = {
        ...mockSpecOptions,
      }
      // Reload vlt.json to ensure we have the latest config
      t.chdir(testdir)
      reload('modifiers', 'project')

      const modifier = new GraphModifier(options)

      // Use nodes from the simple graph
      const simpleGraph = getSimpleGraph()
      const mainImporter = simpleGraph.mainImporter as Node
      const nodeA = Array.from(simpleGraph.nodes.values()).find(
        n => n.name === 'a',
      )! as Node

      // Test tryImporter
      modifier.tryImporter(mainImporter)
      t.pass(
        'tryImporter should process main importer node without errors',
      )

      t.strictSame(
        modifier.activeModifiers.size,
        1,
        'should have two active entries after processing main importer',
      )

      // Test tryNewDependency
      const result = modifier.tryNewDependency(
        mainImporter,
        Spec.parse('a', '^1.0.0', options),
      )
      t.ok(
        result,
        'should return a modifier active entry for matching name',
      )
      if (result) {
        t.same(
          result.originalFrom,
          mainImporter,
          'should set originalFrom to the provided parent node',
        )
        t.equal(
          result.modifier.query,
          ':root > #a',
          'should match the correct modifier query',
        )
      }

      t.strictSame(
        modifier.activeModifiers.size,
        0,
        'should have deregistered a after matching a new dependency',
      )

      // Test with non-matching name
      const nonMatchingResult = modifier.tryNewDependency(
        nodeA,
        Spec.parse('nonexistent', '^1.0.0', options),
      )
      t.equal(
        nonMatchingResult,
        undefined,
        'should return undefined for non-matching name',
      )
    },
  )

  await t.test('tryDependencies method', async t => {
    const testdir = t.testdir({
      'vlt.json': JSON.stringify({
        modifiers: {
          ':root > #a': '1.0.0',
          ':root > #b': '2.0.0',
          '#c': '3.0.0',
        },
      }),
    })

    const options = {
      ...mockSpecOptions,
    }
    // Reload vlt.json to ensure we have the latest config
    t.chdir(testdir)
    reload('modifiers', 'project')

    const modifier = new GraphModifier(options)

    // Use nodes from the simple graph
    const simpleGraph = getSimpleGraph()
    const mainImporter = simpleGraph.mainImporter as Node

    // Process the root
    modifier.tryImporter(mainImporter)

    // Create mock dependencies
    const dependencies = [
      {
        spec: Spec.parse('a', '^1.0.0', options),
        type: 'prod' as DependencyTypeShort,
      },
      {
        spec: Spec.parse('b', '^1.0.0', options),
        type: 'prod' as DependencyTypeShort,
      },
      {
        spec: Spec.parse('nonexistent', '^1.0.0', options),
        type: 'prod' as DependencyTypeShort,
      },
    ]

    // Test tryDependencies
    const modifierRefs = modifier.tryDependencies(
      mainImporter,
      dependencies,
    )

    t.equal(
      modifierRefs.size,
      2,
      'should return map with only the matching dependencies',
    )

    t.ok(
      modifierRefs.has('a'),
      'should include entry for dependency "a"',
    )

    t.ok(
      modifierRefs.has('b'),
      'should include entry for dependency "b"',
    )

    t.notOk(
      modifierRefs.has('nonexistent'),
      'should not include entry for non-matching dependency',
    )

    const aEntry = modifierRefs.get('a')
    t.equal(
      aEntry?.modifier.query,
      ':root > #a',
      'should have correct query for dependency "a"',
    )

    const bEntry = modifierRefs.get('b')
    t.equal(
      bEntry?.modifier.query,
      ':root > #b',
      'should have correct query for dependency "b"',
    )
  })

  await t.test(
    'three-level navigation and non-matching queries',
    async t => {
      const testdir = t.testdir({
        'vlt.json': JSON.stringify({
          modifiers: {
            // Three-level navigation pattern
            ':root > #b > #c': '3.0.0',
            // Non-matching pattern (r doesn't exist)
            ':root > #a > #r': '1.0.0',
            // Another non-matching pattern
            '#r': '1.0.0',
            // Single node match
            '#c': '4.0.0',
          },
        }),
      })

      const options = {
        ...mockSpecOptions,
      }
      // Reload vlt.json to ensure we have the latest config
      t.chdir(testdir)
      reload('modifiers', 'project')

      const modifier = new GraphModifier(options)

      // Use nodes from the simple graph
      const simpleGraph = getSimpleGraph()
      const mainImporter = simpleGraph.mainImporter as Node
      const nodeA = Array.from(simpleGraph.nodes.values()).find(
        n => n.name === 'a',
      )! as Node
      const nodeB = Array.from(simpleGraph.nodes.values()).find(
        n => n.name === 'b',
      )! as Node
      const nodeC = Array.from(simpleGraph.nodes.values()).find(
        n => n.name === 'c',
      )! as Node

      // Let's manually perform the graph traversal
      // First, process the root
      modifier.tryImporter(mainImporter)
      t.equal(
        modifier.activeModifiers.size,
        2,
        'should have two active entries that start with :root',
      )

      // try to match 'a' from root
      const resultA = modifier.tryNewDependency(
        mainImporter,
        Spec.parse('a', '^1.0.0', options),
      )
      t.ok(resultA, 'should find a match for "a" from root')
      t.equal(
        resultA?.modifier.query,
        ':root > #a > #r',
        'should match modifier that contains a as a dep from root',
      )

      // try to match 'b' from root
      const resultB = modifier.tryNewDependency(
        mainImporter,
        Spec.parse('b', '^1.0.0', options),
      )
      t.ok(resultB, 'should find a match for "b" from root')
      t.equal(
        resultB?.modifier.query,
        ':root > #b > #c',
        'should match modifier that contains b as a dep from root',
      )

      // try to match '@x/y' from root (should not match)
      const resultY = modifier.tryNewDependency(
        mainImporter,
        Spec.parse('@x/y', '^1.0.0', options),
      )
      t.equal(
        resultY,
        undefined,
        'should return undefined for non-matching @x/y from root',
      )

      // update the active entries as we go a level deeper
      if (resultA) modifier.updateActiveEntry(nodeA, resultA)
      if (resultB) modifier.updateActiveEntry(nodeB, resultB)

      t.equal(
        modifier.activeModifiers.size,
        2,
        'should only update the existing active entries so the count remains the same',
      )

      // Now try to match deps of b
      const resultC = modifier.tryNewDependency(
        nodeB,
        Spec.parse('c', '^1.0.0', options),
      )
      t.ok(resultC, 'should find a match for "c" from node b')

      // When there are multiple matching selectors, we pick the most specific one
      // based on specificity, here the three-level selector ':root > #b > #c'
      // should win over the simpler '#c' selector
      t.equal(
        resultC?.modifier.query,
        ':root > #b > #c',
        'should match most specific modifier for c',
      )

      const resultD = modifier.tryNewDependency(
        nodeB,
        Spec.parse('d', '^1.0.0', options),
      )
      t.equal(
        resultD,
        undefined,
        'should return undefined for node with no matching breadcrumb item',
      )

      // Update the active entry for nodeC active modifiers
      if (resultC) modifier.updateActiveEntry(nodeC, resultC)

      t.equal(
        modifier.activeModifiers.size,
        1,
        'should add a leftover active modifier entry for non-matching r',
      )
      modifier.rollbackActiveEntries()
      t.equal(
        modifier.activeModifiers.size,
        0,
        'should remove the leftover active modifier entry after rollback',
      )
    },
  )

  await t.test('modifiers sharing a path all apply', async t => {
    const setup = (t: Test, modifiers: Record<string, string>) => {
      t.chdir(
        t.testdir({ 'vlt.json': JSON.stringify({ modifiers }) }),
      )
      reload('modifiers', 'project')
      const modifier = new GraphModifier(mockSpecOptions)
      const graph = getSimpleGraph()
      const node = (name: string) =>
        [...graph.nodes.values()].find(n => n.name === name) as Node
      const root = graph.mainImporter as Node
      modifier.tryImporter(root)
      const dep = (from: Node, name: string) =>
        modifier.tryNewDependency(
          from,
          Spec.parse(name, '^1.0.0', mockSpecOptions),
        )
      return { modifier, root, node, dep }
    }

    await t.test(
      'partial entries with a specificity tie',
      async t => {
        for (const modifiers of [
          { '#b > #c': '2.0.0', '#b > #d': '3.0.0' },
          { '#b > #d': '3.0.0', '#b > #c': '2.0.0' },
        ]) {
          await t.test(Object.keys(modifiers).join(', '), async t => {
            const { modifier, root, node, dep } = setup(t, modifiers)
            const lead = dep(root, 'b')
            t.equal(
              lead?.modifier.query,
              Object.keys(modifiers)[0],
              'first key leads on a tie',
            )
            modifier.updateActiveEntry(node('b'), lead!)
            t.equal(dep(node('b'), 'c')?.modifier.query, '#b > #c')
            t.equal(dep(node('b'), 'd')?.modifier.query, '#b > #d')
            t.equal(modifier.activeModifiers.size, 0, 'all complete')
          })
        }
      },
    )

    await t.test(
      'partial entries of different specificity',
      async t => {
        for (const modifiers of [
          { ':root > #b > #d': '3.0.0', '#b > #c': '2.0.0' },
          { '#b > #c': '2.0.0', ':root > #b > #d': '3.0.0' },
        ]) {
          await t.test(Object.keys(modifiers).join(', '), async t => {
            const { modifier, root, node, dep } = setup(t, modifiers)
            const lead = dep(root, 'b')
            t.equal(lead?.modifier.query, ':root > #b > #d')
            modifier.updateActiveEntry(node('b'), lead!)
            t.equal(dep(node('b'), 'c')?.modifier.query, '#b > #c')
            t.equal(
              dep(node('b'), 'd')?.modifier.query,
              ':root > #b > #d',
            )
          })
        }
      },
    )

    await t.test('a complete entry and a longer one', async t => {
      const { modifier, root, node, dep } = setup(t, {
        '#b': '2.0.0',
        '#b > #c': '3.0.0',
      })
      const lead = dep(root, 'b')
      t.equal(lead?.modifier.query, '#b', 'complete entry swaps b')
      modifier.updateActiveEntry(node('b'), lead!)
      t.equal(dep(node('b'), 'c')?.modifier.query, '#b > #c')
    })

    await t.test('a longer entry through a complete one', async t => {
      const { modifier, root, node, dep } = setup(t, {
        '#b > #d': '2.0.0',
        '#b > #d > #e': '3.0.0',
      })
      const leadB = dep(root, 'b')
      t.equal(leadB?.modifier.query, '#b > #d > #e')
      modifier.updateActiveEntry(node('b'), leadB!)
      const leadD = dep(node('b'), 'd')
      t.equal(
        leadD?.modifier.query,
        '#b > #d',
        'complete entry swaps d',
      )
      modifier.updateActiveEntry(node('d'), leadD!)
      t.equal(dep(node('d'), 'e')?.modifier.query, '#b > #d > #e')
    })

    await t.test(
      'a complete entry rejected by its qualifier',
      async t => {
        const { modifier, root, node, dep } = setup(t, {
          ':root > #b:semver(^2)': '2.0.0',
          '#b > #c': '3.0.0',
        })
        const lead = dep(root, 'b')
        t.equal(
          lead?.modifier.query,
          '#b > #c',
          'partial entry leads',
        )
        modifier.updateActiveEntry(node('b'), lead!)
        t.equal(dep(node('b'), 'c')?.modifier.query, '#b > #c')
      },
    )

    await t.test(
      'a partial entry rejected by its qualifier',
      async t => {
        const { modifier, root, node, dep } = setup(t, {
          '#b:semver(^2) > #c': '2.0.0',
          '#b > #d': '3.0.0',
        })
        const lead = dep(root, 'b')
        t.equal(lead?.modifier.query, '#b > #d')
        modifier.updateActiveEntry(node('b'), lead!)
        t.equal(dep(node('b'), 'c'), undefined, 'c is not modified')
        t.equal(dep(node('b'), 'd')?.modifier.query, '#b > #d')
      },
    )

    await t.test('every selector of a list', async t => {
      const key = ':root > #a, #b > #c, #b > #d > #e'
      const { modifier, root, node, dep } = setup(t, {
        '#c': '3.0.0',
        [key]: '2.0.0',
      })
      // the spec a complete entry of the list swaps in
      const swap = (entry?: ModifierActiveEntry) =>
        (
          entry?.modifier.query === key &&
          entry.interactiveBreadcrumb.current ===
            entry.modifier.breadcrumb.last &&
          entry.modifier.type === 'edge'
        ) ?
          `${entry.modifier.spec.name}@${entry.modifier.spec.bareSpec}`
        : undefined
      t.equal(
        modifier.importerEdgeModifier(
          root,
          Spec.parse('a', '^1.0.0', mockSpecOptions),
        )?.query,
        key,
        'governs the root a edge',
      )
      t.equal(swap(dep(root, 'a')), 'a@2.0.0', ':root > #a')
      const b = dep(root, 'b')
      t.equal(b?.modifier.query, key, 'b is on the way to c and e')
      modifier.updateActiveEntry(node('b'), b!)
      t.equal(
        swap(dep(node('b'), 'c')),
        'c@2.0.0',
        '#b > #c, more specific than #c',
      )
      const d = dep(node('b'), 'd')
      t.equal(swap(d), undefined, 'd is on the way to e')
      modifier.updateActiveEntry(node('d'), d!)
      t.equal(swap(dep(node('d'), 'e')), 'e@2.0.0', '#b > #d > #e')
      t.equal(dep(root, 'e'), undefined, 'e of the root untouched')
      t.equal(modifier.activeModifiers.size, 0, 'all complete')
    })
  })

  await t.test('rollbackActiveEntries with cycle graph', async t => {
    const testdir = t.testdir({
      'vlt.json': JSON.stringify({
        modifiers: {
          '#a > #b': '1.0.0',
        },
      }),
    })

    const options = {
      ...mockSpecOptions,
    }
    // Reload vlt.json to ensure we have the latest config
    t.chdir(testdir)
    reload('modifiers', 'project')

    const modifier = new GraphModifier(options)

    // Use nodes from the cycle graph
    const cycleGraph = getCycleGraph()
    const nodes = Array.from(cycleGraph.nodes.values())
    const mainImporter = cycleGraph.mainImporter as Node
    const nodeA = nodes.find(n => n.name === 'a') as Node
    const nodeB = nodes.find(n => n.name === 'b') as Node

    const resultA = modifier.tryNewDependency(
      mainImporter,
      Spec.parse('a', '^1.0.0', options),
    )
    // call updateActiveEntry to set an active entry for nodeA
    if (resultA) {
      modifier.updateActiveEntry(nodeA, resultA)
      t.equal(
        modifier.activeModifiers.size,
        1,
        'should have one active entry after processing a',
      )
      // rollback unfinished parsed breadcrumb
      t.doesNotThrow(
        () => modifier.rollbackActiveEntries(),
        'rollbackActiveEntries should not throw',
      )
      t.equal(
        modifier.activeModifiers.size,
        0,
        'should have no active entry left after rollback',
      )
    }

    // traverse again
    const newResultA = modifier.tryNewDependency(
      mainImporter,
      Spec.parse('a', '^1.0.0', options),
    )
    if (newResultA) {
      modifier.updateActiveEntry(nodeA, newResultA)
      t.equal(
        modifier.activeModifiers.size,
        1,
        'should have one active entry after processing a again',
      )
      const resultB = modifier.tryNewDependency(
        nodeA,
        Spec.parse('b', '^1.0.0', options),
      )
      if (resultB) {
        modifier.updateActiveEntry(nodeB, resultB)
        t.equal(
          modifier.activeModifiers.size,
          0,
          'should have no active entry left after completing b',
        )
      }
    }
  })

  await t.test('more complex rollbackActiveEntries', async t => {
    const testdir = t.testdir({
      'vlt.json': JSON.stringify({
        modifiers: {
          ':root > #a': '2.0.0',
          ':root > #b': '3.0.0',
          ':root > #b > #c': '3.0.0',
          '#b > #c': '4.0.0',
          '#b > #d': '4.0.0',
        },
      }),
    })

    const options = {
      ...mockSpecOptions,
    }
    // Reload vlt.json to ensure we have the latest config
    t.chdir(testdir)
    reload('modifiers', 'project')

    const modifier = new GraphModifier(options)

    // Use nodes from the simple graph
    const simpleGraph = getSimpleGraph()
    const mainImporter = simpleGraph.mainImporter as Node
    const nodeA = Array.from(simpleGraph.nodes.values()).find(
      n => n.name === 'a',
    )! as Node
    const nodeB = Array.from(simpleGraph.nodes.values()).find(
      n => n.name === 'b',
    )! as Node

    // Process the root
    modifier.tryImporter(mainImporter)

    // Process multiple paths to build up multiple active entries
    const resultA = modifier.tryNewDependency(
      mainImporter,
      Spec.parse('a', '^1.0.0', options),
    )
    if (resultA) {
      t.equal(
        resultA.modifier.query,
        ':root > #a',
        'should match a from root with a single query',
      )
    }

    const resultB = modifier.tryNewDependency(
      mainImporter,
      Spec.parse('b', '^1.0.0', options),
    )
    if (resultB) {
      // :root > #b is matching a breadcrumb last-element
      // in its query so that's picked up
      t.equal(
        resultB.modifier.query,
        ':root > #b',
        'should match b from root with the most specific selector',
      )

      // Update the active entry for nodeB
      modifier.updateActiveEntry(nodeB, resultB)

      // Now try to match c from b
      const resultC = modifier.tryNewDependency(
        nodeB,
        Spec.parse('c', '^1.0.0', options),
      )
      t.equal(
        resultC?.modifier.query,
        ':root > #b > #c',
        'should match c from b with the most specific query',
      )

      // Set up an edge to rollback
      const newEdge = createMockEdge(nodeA, nodeB, 'test-edge')
      nodeA.edgesOut.set('test-edge', newEdge)

      // Simulate having an original edge in the active entry
      if (resultA) {
        resultA.originalEdge = newEdge
      }

      // Now rollback all active entries
      modifier.rollbackActiveEntries()

      // Check if the original edge was restored
      t.equal(
        nodeA.edgesOut.get('test-edge'),
        newEdge,
        'should restore original edge during rollback',
      )
    }
  })

  await t.test('static methods', async t => {
    const testdir = t.testdir({
      'vlt.json': JSON.stringify({
        modifiers: validStringConfig,
      }),
    })

    const options = {
      ...mockSpecOptions,
    }
    // Reload vlt.json to ensure we have the latest config
    t.chdir(testdir)
    reload('modifiers', 'project')

    // Test maybeLoad with config
    const loaded = GraphModifier.maybeLoad(options)
    t.ok(
      loaded instanceof GraphModifier,
      'should return GraphModifier instance when config exists',
    )

    // Test load
    const forcedLoad = GraphModifier.load(options)
    t.ok(
      forcedLoad instanceof GraphModifier,
      'should return GraphModifier instance',
    )
  })

  await t.test('missing config', async t => {
    const emptyDir = t.testdir({
      'vlt.json': JSON.stringify({}),
    })
    const options = {
      ...mockSpecOptions,
    }
    // Reload vlt.json to ensure we have the latest config
    t.chdir(emptyDir)
    reload('modifiers', 'project')
    // Test maybeLoad with no config
    const notLoaded = GraphModifier.maybeLoad(options)
    t.equal(
      notLoaded,
      undefined,
      'should return undefined when no config exists',
    )

    const mod = new GraphModifier(options)
    t.match(
      mod.config,
      {},
      'should return empty config when no config exists',
    )
  })

  await t.test('load method with various config types', async t => {
    // Test with a mix of edge and node modifiers
    const configDir = t.testdir({
      'vlt.json': JSON.stringify({
        modifiers: {
          // Edge modifier
          ':root > #a': '2.0.0',
          // Single non-importer selector
          '#c': '1.0.0',
        },
      }),
    })

    const options = {
      ...mockSpecOptions,
    }

    // Reload vlt.json to ensure we have the latest config
    t.chdir(configDir)
    reload('modifiers', 'project')

    // Create a new modifier to test loading various config types
    const modifier = new GraphModifier(options)

    // Check if the config was properly loaded
    t.equal(
      Object.keys(modifier.config).length,
      2,
      'should load all three modifiers',
    )
    t.equal(
      typeof modifier.config[':root > #a'],
      'string',
      'should load edge modifier as string',
    )
    t.equal(
      typeof modifier.config['#c'],
      'string',
      'should load single selector as string',
    )
  })

  await t.test('blank values are rejected', async t => {
    for (const [key, value] of [
      ['#d', ''],
      [':root > #a > #d', ' '],
      [':project > :workspace', ''],
    ] as const) {
      await t.test(`${key}: ${JSON.stringify(value)}`, async t => {
        t.chdir(
          t.testdir({
            'vlt.json': JSON.stringify({
              modifiers: { '#e': '1.0.0', [key]: value },
            }),
          }),
        )
        reload('modifiers', 'project')
        t.throws(() => new GraphModifier({ ...mockSpecOptions }), {
          message: 'Invalid graph modifier in vlt.json',
          cause: {
            code: 'ECONFIG',
            found: JSON.stringify({ [key]: value }),
          },
        })
      })
    }
  })

  await t.test('invalid entries name their key', async t => {
    const cases: [string, unknown, string, string][] = [
      ['key', { '#a #b': '1' }, '"#a #b"', 'Invalid query'],
      ['empty key', { '': '1' }, '""', 'Failed to parse query'],
      ['list', { '#a, #b,': '1' }, '"#a, #b,"', 'Invalid query'],
      [
        'pseudo',
        { ':not(#b)': '1' },
        '":not(#b)"',
        'Invalid pseudo selector',
      ],
      [
        'value',
        { '#b': 'foo:bar@1' },
        '{"#b":"foo:bar@1"}',
        'Protocol foo: is not defined',
      ],
      [
        'record',
        { '#b': { version: '1' } },
        '{"#b":{"version":"1"}}',
        'Invalid record',
      ],
      ['array', ['#b'], '["#b"]', 'Invalid record'],
    ]
    for (const [name, modifiers, found, message] of cases) {
      await t.test(name, async t => {
        t.chdir(
          t.testdir({ 'vlt.json': JSON.stringify({ modifiers }) }),
        )
        unload('project')
        const wanted = {
          message: 'Invalid graph modifier in vlt.json',
          cause: {
            code: 'ECONFIG',
            found,
            wanted: String,
            cause: { message },
          },
        }
        t.throws(
          () => new GraphModifier({ ...mockSpecOptions }),
          wanted,
        )
        t.throws(
          () => GraphModifier.maybeLoad(mockSpecOptions),
          wanted,
        )
      })
    }
    await t.test('workspace value', async t => {
      const modifiers = { ':project > :workspace': 'foo:bar@1' }
      t.chdir(
        t.testdir({ 'vlt.json': JSON.stringify({ modifiers }) }),
      )
      unload('project')
      const modifier = new GraphModifier({ ...mockSpecOptions })
      t.throws(() => modifier.expandWorkspaceNames(['a']), {
        message: 'Invalid graph modifier in vlt.json',
        cause: { code: 'ECONFIG', found: JSON.stringify(modifiers) },
      })
    })
  })

  await t.test('workspaces modifiers', async t => {
    const testdir = t.testdir({
      'vlt.json': JSON.stringify({
        modifiers: {
          ':workspace > #d': '2.0.0',
          ':workspace > #f': '3.0.0',
          ':workspace > #a > #f': '4.0.0', // <- not matched since a is not a dep of another workspace
        },
      }),
    })

    const options = {
      ...mockSpecOptions,
    }
    // Reload vlt.json to ensure we have the latest config
    t.chdir(testdir)
    reload('modifiers', 'project')

    const modifier = new GraphModifier(options)

    // Use the multi-workspace graph
    const multiWorkspaceGraph = getMultiWorkspaceGraph()
    const mainImporter = multiWorkspaceGraph.mainImporter as Node
    const importers = [...multiWorkspaceGraph.importers] as Node[]
    const workspaceA = importers.find(n => n.name === 'a')!
    const workspaceB = importers.find(n => n.name === 'b')!
    const workspaceC = importers.find(n => n.name === 'c')!
    const nodeD = [...multiWorkspaceGraph.nodes.values()].find(
      n => n.name === 'd',
    )! as Node
    const nodeF = [...multiWorkspaceGraph.nodes.values()].find(
      n => n.name === 'f',
    )! as Node

    // Process all importers
    modifier.tryImporter(mainImporter)
    modifier.tryImporter(workspaceA)
    modifier.tryImporter(workspaceB)
    modifier.tryImporter(workspaceC)

    // Test :workspace modifier for dependency 'd' from workspace 'b'
    const resultD = modifier.tryNewDependency(
      workspaceB,
      Spec.parse('d', '^1.0.0', options),
    )
    t.ok(resultD, 'should match d from workspace b')
    t.equal(
      resultD?.modifier.query,
      ':workspace > #d',
      'should match d from workspace b with :workspace query',
    )

    // Test :workspace modifier for dependency 'f' from workspace 'a'
    const resultF = modifier.tryNewDependency(
      workspaceA,
      Spec.parse('f', '^1.0.0', options),
    )
    t.ok(resultF, 'should match f from workspace a')
    t.equal(
      resultF?.modifier.query,
      ':workspace > #f',
      'should match f from workspace a with :workspace query',
    )

    // Test that no modifiers match for dependency 'e' from workspace 'b'
    const resultE = modifier.tryNewDependency(
      workspaceB,
      Spec.parse('e', '^1.0.0', options),
    )
    t.equal(
      resultE,
      undefined,
      'should return undefined for e with no matching query',
    )

    // Update active entries
    if (resultD) modifier.updateActiveEntry(nodeD, resultD)
    if (resultF) modifier.updateActiveEntry(nodeF, resultF)

    // Test rollback
    t.equal(
      modifier.activeModifiers.size,
      4,
      'should have leftover active entries after processing',
    )
    modifier.rollbackActiveEntries()
    t.equal(
      modifier.activeModifiers.size,
      0,
      'should have no leftover active entries after rollback',
    )
  })

  await t.test('named workspace modifiers', async t => {
    const testdir = t.testdir({
      'vlt.json': JSON.stringify({
        modifiers: {
          ':workspace > #d': '2.0.0',
          '#b:workspace > #d': '3.0.0',
          ':workspace#a > #f': '4.0.0',
        },
      }),
    })
    t.chdir(testdir)
    reload('modifiers', 'project')

    const modifier = new GraphModifier({ ...mockSpecOptions })
    const graph = getMultiWorkspaceGraph()
    const importer = (name: string) =>
      [...graph.importers].find(n => n.name === name) as Node
    const spec = (name: string) =>
      Spec.parse(name, '^1.0.0', mockSpecOptions)
    // build order: each importer, then its dependencies
    const pick = (from: Node, name: string) => {
      modifier.tryImporter(from)
      return modifier.tryNewDependency(from, spec(name))?.modifier
        .query
    }
    t.equal(
      pick(importer('b'), 'd'),
      '#b:workspace > #d',
      'the named workspace selector wins in b',
    )
    t.equal(
      pick(importer('c'), 'd'),
      ':workspace > #d',
      'other workspaces get the :workspace selector',
    )
    t.equal(
      pick(importer('a'), 'f'),
      ':workspace#a > #f',
      'pseudo-first spelling selects a',
    )
    t.equal(pick(importer('b'), 'f'), undefined, 'b is not a')
    t.equal(
      modifier.tryNewDependency(
        graph.mainImporter as Node,
        spec('b'),
      ),
      undefined,
      'does not start at a dependency named after the workspace',
    )
  })

  await t.test('semver pseudo selector', async t => {
    await t.test('direct dependency semver matching', async t => {
      const testdir = t.testdir({
        'vlt.json': JSON.stringify({
          modifiers: {
            // Valid semver match - should work
            ':root > #a:semver(^1.0.0)': '2.0.0',
            // Invalid semver match - should not work
            ':root > #b:semver(^2.0.0)': '3.0.0',
          },
        }),
      })

      const options = {
        ...mockSpecOptions,
      }
      // Reload vlt.json to ensure we have the latest config
      t.chdir(testdir)
      reload('modifiers', 'project')

      const modifier = new GraphModifier(options)

      // Use nodes from the simple graph
      const simpleGraph = getSimpleGraph()
      const mainImporter = simpleGraph.mainImporter as Node

      // Process the root
      modifier.tryImporter(mainImporter)

      // Test valid semver match - dependency 'a' with spec '^1.0.0' should match :semver(^1.0.0)
      const validResult = modifier.tryNewDependency(
        mainImporter,
        Spec.parse('a', '^1.0.0', options),
      )
      t.ok(
        validResult,
        'should match dependency a with valid semver comparison',
      )
      t.equal(
        validResult?.modifier.query,
        ':root > #a:semver(^1.0.0)',
        'should match the correct modifier query with valid semver',
      )
      t.equal(
        validResult?.modifier.value,
        '2.0.0',
        'should have the correct modifier value for valid semver match',
      )

      // will fail to match the defined :semver(^2.0.0)
      const bResult = modifier.tryNewDependency(
        mainImporter,
        Spec.parse('b', '^1.0.0', options),
      )
      t.notOk(
        bResult,
        'should not match dependency b with invalid semver comparison',
      )
    })

    await t.test(
      'invalid direct dependency semver matching',
      async t => {
        // Test that the invalid semver selector doesn't have any results
        // Since we only have ':root > #a:semver(^2.0.0)' in config and our spec is '^1.0.0'
        // this should return undefined because the semver doesn't match
        const invalidTestDir = t.testdir({
          'vlt.json': JSON.stringify({
            modifiers: {
              // Only invalid semver match - should not work
              ':root > #a:semver(^2.0.0)': '3.0.0',
            },
          }),
        })
        const options = {
          ...mockSpecOptions,
        }
        t.chdir(invalidTestDir)
        reload('modifiers', 'project')

        // Use nodes from the simple graph
        const simpleGraph = getSimpleGraph()
        const mainImporter = simpleGraph.mainImporter as Node
        const modifier = new GraphModifier(options)
        modifier.tryImporter(mainImporter)

        // Test invalid semver match - dependency 'a' with spec '^1.0.0' should not match :semver(^2.0.0)
        const invalidResult = modifier.tryNewDependency(
          mainImporter,
          Spec.parse('a', '^1.0.0', options),
        )
        t.equal(
          invalidResult,
          undefined,
          'should not match dependency a with invalid semver comparison',
        )
      },
    )

    await t.test(
      'intermediary dependency semver matching',
      async t => {
        const testdir = t.testdir({
          'vlt.json': JSON.stringify({
            modifiers: {
              // Valid semver match in intermediary - should work
              ':root > #b:semver(^1.0.0) > #d': '2.0.0',
            },
          }),
        })

        const options = {
          ...mockSpecOptions,
        }
        // Reload vlt.json to ensure we have the latest config
        t.chdir(testdir)
        reload('modifiers', 'project')

        const modifier = new GraphModifier(options)

        // Use nodes from the simple graph
        const simpleGraph = getSimpleGraph()
        const mainImporter = simpleGraph.mainImporter as Node
        const nodeB = Array.from(simpleGraph.nodes.values()).find(
          n => n.name === 'b',
        )! as Node

        // Process the root
        modifier.tryImporter(mainImporter)

        // First, match dependency 'b' from root with valid semver
        const resultB = modifier.tryNewDependency(
          mainImporter,
          Spec.parse('b', '^1.0.0', options),
        )
        t.ok(
          resultB,
          'should find a match for "b" from root with valid semver',
        )
        t.equal(
          resultB?.modifier.query,
          ':root > #b:semver(^1.0.0) > #d',
          'should match modifier with valid intermediary semver',
        )

        // Update the active entry for nodeB
        if (resultB) modifier.updateActiveEntry(nodeB, resultB)

        // Now try to match 'd' from 'b'
        const resultD = modifier.tryNewDependency(
          nodeB,
          Spec.parse('d', '^1.0.0', options),
        )
        t.ok(
          resultD,
          'should find a match for "d" from node b after valid intermediary semver match',
        )
        t.equal(
          resultD?.modifier.query,
          ':root > #b:semver(^1.0.0) > #d',
          'should complete the three-level selector with valid intermediary semver',
        )
      },
    )

    await t.test(
      'intermediary invalid dependency semver matching',
      async t => {
        // Test that the invalid semver selector doesn't have any results
        const invalidTestDir2 = t.testdir({
          'vlt.json': JSON.stringify({
            modifiers: {
              // Only invalid semver match in intermediary - should not work
              ':root > #b:semver(^2.0.0) > #d': '3.0.0',
            },
          }),
        })
        const options = {
          ...mockSpecOptions,
        }
        // Reload vlt.json to ensure we have the latest config
        t.chdir(invalidTestDir2)
        reload('modifiers', 'project')

        // Use nodes from the simple graph
        const simpleGraph = getSimpleGraph()
        const mainImporter = simpleGraph.mainImporter as Node

        const modifier = new GraphModifier(options)
        modifier.tryImporter(mainImporter)

        // Test invalid semver match in intermediary - dependency 'b' with spec '^1.0.0' should not match :semver(^2.0.0)
        const invalidResultB = modifier.tryNewDependency(
          mainImporter,
          Spec.parse('b', '^1.0.0', options),
        )
        t.equal(
          invalidResultB,
          undefined,
          'should not match dependency b with invalid intermediary semver comparison',
        )
      },
    )

    await t.test('mixed semver and regular selectors', async t => {
      const testdir = t.testdir({
        'vlt.json': JSON.stringify({
          modifiers: {
            // Mix of semver and regular selectors
            ':root > #a:semver(^1.0.0)': '2.0.0',
            ':root > #b > #c': '3.0.0',
            '#d:v(^1.0.0)': '4.0.0',
          },
        }),
      })

      const options = {
        ...mockSpecOptions,
      }
      // Reload vlt.json to ensure we have the latest config
      t.chdir(testdir)
      reload('modifiers', 'project')

      const modifier = new GraphModifier(options)

      // Use nodes from the simple graph
      const simpleGraph = getSimpleGraph()
      const mainImporter = simpleGraph.mainImporter as Node
      const nodeB = Array.from(simpleGraph.nodes.values()).find(
        n => n.name === 'b',
      )! as Node

      // Process the root
      modifier.tryImporter(mainImporter)

      // Test semver selector for 'a'
      const resultA = modifier.tryNewDependency(
        mainImporter,
        Spec.parse('a', '^1.0.0', options),
      )
      t.ok(resultA, 'should match dependency a with semver selector')
      t.equal(
        resultA?.modifier.query,
        ':root > #a:semver(^1.0.0)',
        'should match the semver-specific modifier',
      )

      // Test regular selector for 'b'
      const resultB = modifier.tryNewDependency(
        mainImporter,
        Spec.parse('b', '^1.0.0', options),
      )
      t.ok(resultB, 'should match dependency b with regular selector')
      t.equal(
        resultB?.modifier.query,
        ':root > #b > #c',
        'should match the regular multi-level selector',
      )

      // Update active entry for nodeB
      if (resultB) modifier.updateActiveEntry(nodeB, resultB)

      // Test regular selector for 'c' from 'b'
      const resultC = modifier.tryNewDependency(
        nodeB,
        Spec.parse('c', '^1.0.0', options),
      )
      t.ok(resultC, 'should match dependency c with regular selector')
      t.equal(
        resultC?.modifier.query,
        ':root > #b > #c',
        'should complete the regular multi-level selector',
      )

      // Test non-importer semver selector for 'd'
      const resultD = modifier.tryNewDependency(
        nodeB,
        Spec.parse('d', '^1.0.0', options),
      )
      t.ok(
        resultD,
        'should match dependency d with non-importer semver selector',
      )
      t.equal(
        resultD?.modifier.query,
        '#d:v(^1.0.0)',
        'should match the non-importer semver selector',
      )
    })
  })
})

t.test('trailing :workspace', async t => {
  const spec = (name: string, bareSpec = '*') =>
    Spec.parse(name, bareSpec, mockSpecOptions)
  const setup = (t: Test, modifiers: Record<string, string>) => {
    t.chdir(t.testdir({ 'vlt.json': JSON.stringify({ modifiers }) }))
    reload('modifiers', 'project')
    const modifier = new GraphModifier({ ...mockSpecOptions })
    const graph = getMultiWorkspaceGraph()
    const [root, a, b, c] = [...graph.importers] as [
      Node,
      Node,
      Node,
      Node,
    ]
    return { modifier, graph, root, a, b, c }
  }
  const isComplete = (entry?: ModifierActiveEntry) =>
    !!entry &&
    entry.interactiveBreadcrumb.current ===
      entry.modifier.breadcrumb.last

  await t.test(':workspace > :workspace', async t => {
    const { modifier, root, a, b, c } = setup(t, {
      ':workspace > :workspace': 'workspace:*',
    })
    for (const importer of [root, a, b, c])
      modifier.tryImporter(importer)
    const entry = modifier.tryNewDependency(b, spec('a', '^9.0.0'))
    t.equal(entry?.modifier.query, ':workspace > :workspace')
    t.ok(isComplete(entry), 'complete entry')
    const modSpec =
      entry?.modifier.type === 'edge' && entry.modifier.spec
    t.equal(modSpec && modSpec.bareSpec, 'workspace:*')
    t.equal(modSpec && modSpec.workspace, 'a')
    t.equal(
      modifier.tryNewDependency(b, spec('d')),
      undefined,
      'non workspace name untouched',
    )
  })

  await t.test(':project > :workspace links every name', async t => {
    const { modifier, root } = setup(t, {
      ':project > :workspace': 'workspace:*',
    })
    modifier.tryImporter(root)
    for (const name of ['a', 'b', 'c']) {
      const entry = modifier.tryNewDependency(root, spec(name))
      t.equal(entry?.modifier.query, ':project > :workspace', name)
      t.ok(isComplete(entry), `${name} complete`)
    }
  })

  await t.test('in a selector list', async t => {
    const key = ':project > :workspace, :root > #d'
    const { modifier, root } = setup(t, { [key]: 'workspace:*' })
    modifier.tryImporter(root)
    t.equal(
      new Set([...modifier.activeModifiers].map(e => e.modifier))
        .size,
      4,
      'a, b and c expanded, d loaded once',
    )
    for (const name of ['a', 'b', 'c', 'd']) {
      const entry = modifier.tryNewDependency(root, spec(name))
      t.equal(entry?.modifier.query, key, name)
      t.ok(isComplete(entry), `${name} complete`)
    }
  })

  await t.test('explicit names win', async t => {
    const { modifier, b } = setup(t, {
      ':workspace > :workspace': 'workspace:*',
      ':workspace > #a': 'workspace:^1.0.0',
    })
    modifier.tryImporter(b)
    const entry = modifier.tryNewDependency(b, spec('a'))
    t.equal(entry?.modifier.query, ':workspace > #a')
  })

  await t.test('targetsImporterEdge', async t => {
    const { modifier, root, a } = setup(t, {
      ':workspace > :workspace': 'workspace:*',
    })
    t.equal(modifier.targetsImporterEdge(a, spec('b')), true)
    t.equal(modifier.targetsImporterEdge(root, spec('b')), true)
    t.equal(modifier.targetsImporterEdge(a, spec('d')), false)
  })

  // own subtest: a 2nd testdir in the same test can't rmdir cwd on win32
  await t.test('targetsImporterEdge :root only', async t => {
    const { modifier, root, b } = setup(t, {
      ':root > :workspace': 'workspace:*',
    })
    t.equal(modifier.targetsImporterEdge(root, spec('a')), true)
    t.equal(
      modifier.targetsImporterEdge(b, spec('a')),
      false,
      ':root does not select a workspace',
    )
  })

  await t.test('importer without a graph', async t => {
    const { modifier, root } = setup(t, {
      ':project > :workspace': 'workspace:*',
      ':root > #d': '2.0.0',
    })
    const plain = { importer: true, mainImporter: true }
    t.equal(
      modifier.importerEdgeModifier(plain, spec('a')),
      undefined,
      'nothing to expand :workspace with',
    )
    t.equal(
      modifier.importerEdgeModifier(plain, spec('d'))?.query,
      ':root > #d',
    )
    modifier.expandWorkspaceNames(['a', 'a'])
    t.equal(
      modifier.importerEdgeModifier(plain, spec('a'))?.query,
      ':project > :workspace',
      'expanded by name',
    )
    t.equal(
      modifier.importerEdgeModifier(plain, spec('b')),
      undefined,
      'other names untouched',
    )
    t.equal(
      modifier.importerEdgeModifier(root, spec('b'))?.query,
      ':project > :workspace',
      'expanded with a graph node',
    )
  })

  await t.test('nameless workspaces are skipped', async t => {
    const { modifier, graph, root } = setup(t, {
      ':project > :workspace': 'workspace:*',
    })
    const addNode = newNode(graph)
    for (const folder of ['utils', 'tools']) {
      const ws = addNode(folder)
      ws.id = joinDepIDTuple(['workspace', `packages/${folder}`])
      ws.importer = true
      graph.nodes.set(ws.id, ws)
      graph.importers.add(ws)
    }
    const [utils, tools] = [...graph.importers].slice(-2) as [
      Node,
      Node,
    ]
    utils.manifest = { version: '1.0.0' }
    tools.manifest = undefined
    t.equal(modifier.targetsImporterEdge(root, spec('utils')), false)
    t.equal(modifier.targetsImporterEdge(root, spec('tools')), false)
    modifier.tryImporter(root)
    t.equal(modifier.tryNewDependency(root, spec('utils')), undefined)
    t.equal(modifier.tryNewDependency(root, spec('tools')), undefined)
    t.ok(isComplete(modifier.tryNewDependency(root, spec('a'))))
  })

  await t.test('expands once per graph and name', async t => {
    const { modifier, graph, root } = setup(t, {
      ':project > :workspace': 'workspace:*',
    })
    const addImporter = (g: typeof graph, name: string) => {
      const ws = newNode(g)(name)
      ws.id = joinDepIDTuple(['workspace', name])
      ws.importer = true
      g.nodes.set(ws.id, ws)
      g.importers.add(ws)
    }
    // modifiers behind the active entries, i.e. the expanded ones
    const expanded = () =>
      new Set([...modifier.activeModifiers].map(e => e.modifier)).size
    modifier.tryImporter(root)
    t.equal(expanded(), 3, 'a, b and c')

    addImporter(graph, 'y')
    t.equal(
      modifier.targetsImporterEdge(root, spec('y')),
      false,
      'importers are read once per graph',
    )
    modifier.tryImporter(root)
    t.equal(expanded(), 3, 'same graph, nothing new')

    const other = getMultiWorkspaceGraph()
    addImporter(other, 'z')
    const otherRoot = other.mainImporter as Node
    t.equal(modifier.targetsImporterEdge(otherRoot, spec('z')), true)
    modifier.tryImporter(otherRoot)
    t.equal(expanded(), 4, 'only z is new')
  })

  await t.test('invalid selectors', async t => {
    for (const key of [
      ':v(1.0.0)',
      ':workspace',
      ':root',
      '#d > :workspace',
      ':root > #d > :workspace',
      '#a:workspace > :workspace',
      ':root > :project > :workspace',
      ':project > :workspace, :workspace',
    ]) {
      await t.test(key, async t => {
        t.chdir(
          t.testdir({
            'vlt.json': JSON.stringify({
              modifiers: { [key]: '1.0.0' },
            }),
          }),
        )
        reload('modifiers', 'project')
        t.throws(() => new GraphModifier({ ...mockSpecOptions }), {
          message: 'Invalid graph modifier in vlt.json',
          cause: { code: 'ECONFIG', found: JSON.stringify(key) },
        })
      })
    }
  })
})
