import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import {
  importerPath,
  loadStandalone,
  lockfileImporterIDs,
} from '../../src/lockfile/load-standalone.ts'
import type { Graph } from '../../src/graph.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

const fixture = (path: string) =>
  JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, '../fixtures/lockfile-diff', path),
      'utf8',
    ),
  ) as LockfileData

const root = joinDepIDTuple(['file', '.'])
const ws = (path: string) => joinDepIDTuple(['workspace', path])
const npm = (spec: string, extra?: string) =>
  joinDepIDTuple(['registry', 'npm', spec, extra])

// the graph's edges written back as lockfile edge records
const edgeRecords = (graph: Graph) =>
  Object.fromEntries(
    [...graph.edges].map(e => [
      `${e.from.id} ${e.name}`,
      `${e.type} ${e.spec.bareSpec} ${e.to?.id ?? 'MISSING'}`,
    ]),
  )

const importers = (graph: Graph) =>
  [...graph.importers].map(n => [n.id, n.name, n.location])

t.test(
  'workspaces that are not on disk keep their edges',
  async t => {
    const data = fixture('workspaces/ws-depends-on-ws.json')
    const a = ws('packages/a')
    const b = ws('packages/b')
    const c = ws('packages/c')
    t.strictSame(lockfileImporterIDs(data), [root, a, b, c])
    t.equal(importerPath(root), '.')
    t.equal(importerPath(a), 'packages/a')

    const graph = loadStandalone(data, { projectRoot: t.testdir() })
    t.strictSame(importers(graph), [
      [root, root, '.'],
      [a, 'a', './packages/a'],
      [b, 'b', './packages/b'],
      [c, 'c', './packages/c'],
    ])
    t.strictSame(edgeRecords(graph), data.edges)
    t.equal(
      graph.nodes.get(a)?.edgesOut.get('b')?.to,
      graph.nodes.get(b),
    )
    t.strictSame(
      [...(graph.mainImporter.workspaces ?? [])].map(([name, e]) => [
        name,
        `${e.type} ${e.spec.bareSpec}`,
        e.to?.id,
      ]),
      [
        ['a', 'prod workspace:*', a],
        ['b', 'prod workspace:*', b],
        ['c', 'prod workspace:*', c],
      ],
    )
    t.strictSame(graph.nodes.get(npm('ms@2.1.3'))?.manifest, {
      name: 'ms',
      version: '2.1.3',
    })
  },
)

t.test('importer manifests come only from the callback', async t => {
  const a = ws('packages/a')
  const b = ws('packages/b')
  const c = ws('tools/c')
  const foo = npm('foo@1.0.0')
  const data = {
    lockfileVersion: 1,
    options: {},
    nodes: { [foo]: [0, 'foo'] },
    edges: {
      [`${root} @x/b`]: `prod workspace:* ${b}`,
      [`${root} c-alias`]: `prod workspace:@x/c@* ${c}`,
      [`${a} foo`]: `prod ^1.0.0 ${foo}`,
    },
  } as unknown as LockfileData
  const asked: string[] = []
  const graph = loadStandalone(data, {
    projectRoot: t.testdir(),
    importerManifest: path => {
      asked.push(path)
      return (
        path === '.' ? { name: 'root', version: '1.0.0' }
        : path === 'packages/a' ? { name: '@x/a', version: '2.0.0' }
        : undefined
      )
    },
  })
  t.strictSame(asked, ['.', 'packages/a', 'packages/b', 'tools/c'])
  t.strictSame(importers(graph), [
    [root, 'root', '.'],
    [a, '@x/a', './packages/a'],
    // named by the dependency that points at it
    [b, '@x/b', './packages/b'],
    // an alias does not name its target: the path does
    [c, 'c', './tools/c'],
  ])
  t.equal(graph.mainImporter.version, '1.0.0')
  t.strictSame(graph.nodes.get(a)?.manifest, {
    name: '@x/a',
    version: '2.0.0',
  })
  t.strictSame(edgeRecords(graph), data.edges)
})

t.test('each load resolves against its own options', async t => {
  const projectRoot = t.testdir()
  const chalk = npm('chalk@4.1.2')
  const before = loadStandalone(
    fixture('registry-moved/before.json'),
    {
      projectRoot,
    },
  )
  const after = loadStandalone(
    fixture('registry-moved/after-relock.json'),
    { projectRoot },
  )
  t.equal(
    before.nodes.get(chalk)?.resolved,
    'https://registry.vlt.io/upstream/npm/chalk/-/chalk-4.1.2.tar.br',
  )
  t.equal(
    after.nodes.get(chalk)?.resolved,
    'https://registry.npmjs.org/chalk/-/chalk-4.1.2.tgz',
    'not the registry of the lockfile loaded before',
  )
})

t.test('a real vltpkg lockfile', async t => {
  const data = fixture('vltpkg-a56616c7b/before.json')
  const graph = loadStandalone(data, {
    projectRoot: t.testdir(),
    side: 'a56616c7b~1',
  })
  const pcl = npm('promise-call-limit@3.0.2')
  t.strictSame(importers(graph), [
    [root, root, '.'],
    [ws('src/cli-sdk'), '@vltpkg/cli-sdk', './src/cli-sdk'],
    [ws('src/graph'), '@vltpkg/graph', './src/graph'],
    [ws('src/semver'), '@vltpkg/semver', './src/semver'],
  ])
  t.strictSame(edgeRecords(graph), data.edges)
  // the registry and the catalog the lockfile stores
  t.equal(
    graph.nodes.get(pcl)?.resolved,
    'https://registry.npmjs.org/promise-call-limit/-/promise-call-limit-3.0.2.tgz',
  )
  const edge = graph.nodes
    .get(ws('src/cli-sdk'))
    ?.edgesOut.get('promise-call-limit')
  t.equal(edge?.spec.final.bareSpec, '^3.0.2')
  t.equal(edge?.to?.id, pcl)
  const missing = graph.nodes
    .get(npm('eslint@9.39.5', 'peer.12f3518ce9bee39f'))
    ?.edgesOut.get('jiti')
  t.equal(missing?.type, 'peerOptional')
  t.equal(missing?.to, undefined)
})

t.test('older and named option sections', async t => {
  const foo = npm('foo@1.0.0')
  const graph = loadStandalone(
    {
      lockfileVersion: 1,
      options: {
        'scope-registries': { '@x': 'https://x.example/' },
        catalogs: { tools: { foo: '^1.0.0' } },
      },
      nodes: { [foo]: [0, 'foo'] },
      edges: {
        [`${root} @x/y`]: 'prod ^1.0.0 MISSING',
        [`${root} foo`]: `prod catalog:tools ${foo}`,
      },
    } as unknown as LockfileData,
    { projectRoot: t.testdir() },
  )
  const edges = graph.mainImporter.edgesOut
  t.equal(edges.get('@x/y')?.spec.registry, 'https://x.example/')
  t.equal(edges.get('foo')?.spec.final.bareSpec, '^1.0.0')
})

t.test('errors name the side', async t => {
  const projectRoot = t.testdir()
  const lockfile = ({
    version = '"lockfileVersion": 1,',
    top = '',
    options = '{}',
    nodes = '{}',
    edges = '{}',
  } = {}) =>
    `{${version}${top} "options": ${options}, "nodes": ${nodes}, "edges": ${edges}}`
  const load = (text: string, side?: string) => {
    try {
      loadStandalone(JSON.parse(text) as LockfileData, {
        projectRoot,
        side,
      })
    } catch (er) {
      const { message, cause } = er as Error
      return { message, cause }
    }
    return 'did not throw'
  }
  const invalid: [string, string][] = [
    ['null', 'not an object'],
    ['[]', 'not an object'],
    ...['options', 'nodes', 'edges'].map((s): [string, string] => [
      lockfile({ [s]: '[]' }),
      `\`${s}\` is not an object`,
    ]),
    [
      lockfile({ nodes: `{"${npm('foo@1.0.0')}": "x"}` }),
      'a node is not a list',
    ],
    [
      lockfile({ edges: `{"${root} foo": 1}` }),
      'an edge is not a string',
    ],
    [
      lockfile({
        edges: `{"${npm('foo@1.0.0')} bar": "prod * MISSING"}`,
      }),
      'an edge starts at a package that is not in `nodes`',
    ],
    [
      lockfile({ top: '"__proto__": {},' }),
      'a `__proto__` key at the top level',
    ],
    [
      lockfile({ nodes: '{"__proto__": []}' }),
      'a `__proto__` key in `nodes`',
    ],
    [
      lockfile({ edges: '{"__proto__": "x"}' }),
      'a `__proto__` key in `edges`',
    ],
    ...[
      '{"__proto__": {}}',
      '{"registries": {"__proto__": "x"}}',
      '{"catalogs": {"tools": {"__proto__": "1"}}}',
    ].map((options): [string, string] => [
      lockfile({ options }),
      'a `__proto__` key in `options`',
    ]),
  ]
  for (const [text, what] of invalid) {
    t.strictSame(
      load(text, 'HEAD~3'),
      {
        message: `Invalid lockfile in HEAD~3: ${what}`,
        cause: { code: 'EINVAL' },
      },
      text,
    )
  }
  t.strictSame(load('null'), {
    message: 'Invalid lockfile: not an object',
    cause: { code: 'EINVAL' },
  })

  for (const version of ['"lockfileVersion": 0,', '']) {
    const text = lockfile({ version })
    const cause = { code: 'ELOCKFILEVERSION', wanted: 1 }
    t.strictSame(load(text, 'HEAD~3'), {
      message: 'Unsupported lockfile version in HEAD~3',
      cause,
    })
    t.strictSame(load(text), {
      message: 'Unsupported lockfile version',
      cause,
    })
  }
})
