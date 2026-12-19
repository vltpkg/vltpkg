import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { RollbackRemove } from '@vltpkg/rollback-remove'
import { Spec } from '@vltpkg/spec'
import { readlinkSync, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { dirname, relative, resolve } from 'node:path'
import { PathScurry } from 'path-scurry'
import t from 'tap'
import { Edge } from '../../src/edge.ts'
import { Node } from '../../src/node.ts'
import { addEdge } from '../../src/reify/add-edge.ts'
import type { GraphLike } from '@vltpkg/types'

const mockRemover = {
  rm: (path: string) => rm(path, { recursive: true, force: true }),
  confirm() {},
  rollback() {},
} as unknown as RollbackRemove

const fooManifest = {
  name: 'foo',
  version: '1.2.3',
  dependencies: { bar: '' },
}

const barManifest = {
  name: 'bar',
  version: '1.2.3',
  bin: { bar: 'bar.js' },
}

t.test('reify an edge', async t => {
  const projectRoot = t.testdir({
    node_modules: {
      '.vlt': {
        [joinDepIDTuple(['registry', '', 'foo@1.2.3'])]: {
          node_modules: {
            foo: {
              'package.json': JSON.stringify(fooManifest),
            },
          },
        },
        [joinDepIDTuple(['registry', '', 'bar@1.2.3'])]: {
          node_modules: {
            bar: {
              'package.json': JSON.stringify(barManifest),
              'bar.js': '#!/usr/local/bin node\nconsole.log("bar")',
            },
          },
        },
      },
    },
  })

  const fooNM =
    projectRoot +
    '/node_modules/.vlt/' +
    joinDepIDTuple(['registry', '', 'foo@1.2.3']) +
    '/node_modules'

  t.throws(() => statSync(projectRoot + '/node_modules/.bin/bar'))
  t.throws(() => statSync(fooNM + '/bar'))
  t.throws(() => statSync(fooNM + '/.bin/bar'))

  const opts = {
    projectRoot,
    graph: {} as GraphLike,
  }

  const fooNode = new Node(
    opts,
    joinDepIDTuple(['registry', '', 'foo@1.2.3']),
    fooManifest,
  )

  fooNode.location =
    projectRoot +
    '/node_modules/.vlt/' +
    joinDepIDTuple(['registry', '', 'foo@1.2.3']) +
    '/node_modules/foo'

  const barNode = new Node(
    opts,
    joinDepIDTuple(['registry', '', 'bar@1.2.3']),
    barManifest,
  )
  barNode.bins = {
    bar: 'bar.js',
  }

  barNode.location =
    projectRoot +
    '/node_modules/.vlt/' +
    joinDepIDTuple(['registry', '', 'bar@1.2.3']) +
    '/node_modules/bar'
  const rootNode = new Node(opts, joinDepIDTuple(['file', '.']), {})
  rootNode.location = projectRoot

  const edge = new Edge('prod', Spec.parse('bar@'), fooNode, barNode)
  const scurry = new PathScurry(projectRoot)

  t.intercept(process, 'platform', { value: 'win32' })
  await addEdge(edge, scurry, mockRemover, barNode.bins)

  t.throws(() => statSync(projectRoot + '/node_modules/.bin/bar'))
  statSync(fooNM + '/bar')
  statSync(fooNM + '/.bin/bar')
  statSync(fooNM + '/.bin/bar.cmd')
  statSync(fooNM + '/.bin/bar.ps1')

  const rootEdge = new Edge(
    'prod',
    Spec.parse('bar@'),
    rootNode,
    barNode,
  )

  t.intercept(process, 'platform', { value: 'darwin' })
  await addEdge(rootEdge, scurry, mockRemover, barNode.bins)
  statSync(projectRoot + '/node_modules/bar')
  statSync(projectRoot + '/node_modules/.bin/bar')
  t.throws(() => statSync(projectRoot + '/node_modules/.bin/bar.cmd'))
  t.throws(() => statSync(projectRoot + '/node_modules/.bin/bar.ps1'))

  const dangle = new Edge(
    'optional',
    Spec.parse('asdf@'),
    rootNode,
    undefined,
  )
  // just verify it doesn't blow up
  await addEdge(dangle, scurry, mockRemover, undefined)

  // exercise the clobbering case
  await addEdge(rootEdge, scurry, mockRemover, barNode.bins)
  statSync(projectRoot + '/node_modules/bar')
  statSync(projectRoot + '/node_modules/.bin/bar')
})

t.test('store link targets match path.relative', async t => {
  const fooId = joinDepIDTuple(['registry', '', 'foo@1.2.3'])
  const barId = joinDepIDTuple(['registry', '', 'bar@1.2.3'])
  const bazId = joinDepIDTuple(['registry', '', '@s/baz@1.0.0'])
  const projectRoot = t.testdir({
    node_modules: {
      '.vlt': {
        [fooId]: { node_modules: { foo: {} } },
        [barId]: { node_modules: { bar: {} } },
        [bazId]: { node_modules: { '@s': { baz: {} } } },
      },
    },
    packages: { w: {} },
  })
  const opts = { projectRoot, graph: {} as GraphLike }
  const fooNode = new Node(opts, fooId, fooManifest)
  const barNode = new Node(opts, barId, barManifest)
  const bazNode = new Node(opts, bazId, {
    name: '@s/baz',
    version: '1.0.0',
  })
  const rootNode = new Node(opts, joinDepIDTuple(['file', '.']), {})
  rootNode.location = '.'
  const wsNode = new Node(
    opts,
    joinDepIDTuple(['workspace', 'packages/w']),
    {},
  )
  wsNode.location = './packages/w'
  const cases: [Node, string, Node][] = [
    ...[fooNode, rootNode, wsNode].flatMap(
      (from): [Node, string, Node][] => [
        [from, 'bar@', barNode],
        [from, '@s/baz@', bazNode],
        [from, 'al@npm:@s/baz@', bazNode],
        [from, '@a/al@npm:bar@', barNode],
      ],
    ),
    [fooNode, 'self@npm:foo@', fooNode],
    [fooNode, 'w@', wsNode],
  ]

  t.intercept(process, 'platform', { value: 'darwin' })
  for (const nocase of [false, true]) {
    const scurry = new PathScurry(projectRoot, { nocase })
    for (const [from, spec, to] of cases) {
      const edge = new Edge('prod', Spec.parse(spec), from, to)
      await addEdge(edge, scurry, mockRemover)
      const link = resolve(from.nodeModules(scurry), edge.spec.name)
      t.equal(
        readlinkSync(link),
        relative(dirname(link), to.resolvedLocation(scurry)),
        `nocase=${nocase} ${from.id} ${spec}`,
      )
    }
  }
})

t.test('reify a scoped edge', async t => {
  const fooId = joinDepIDTuple(['registry', '', 'foo@1.2.3'])
  const bazId = joinDepIDTuple(['registry', '', '@s/baz@1.0.0'])
  const bazManifest = {
    name: '@s/baz',
    version: '1.0.0',
    bin: { baz: 'baz.js' },
  }
  const projectRoot = t.testdir({
    node_modules: {
      '.vlt': {
        [fooId]: {
          node_modules: {
            foo: { 'package.json': JSON.stringify(fooManifest) },
          },
        },
        [bazId]: {
          node_modules: {
            '@s': {
              baz: {
                'package.json': JSON.stringify(bazManifest),
                'baz.js': '#!/usr/bin/env node\n',
              },
            },
          },
        },
      },
    },
  })
  const opts = { projectRoot, graph: {} as GraphLike }
  const scurry = new PathScurry(projectRoot)
  const fooNode = new Node(opts, fooId, fooManifest)
  const bazNode = new Node(opts, bazId, bazManifest)
  bazNode.bins = { baz: 'baz.js' }
  const rootNode = new Node(opts, joinDepIDTuple(['file', '.']), {})
  rootNode.location = '.'
  const bazPath = bazNode.resolvedLocation(scurry)
  const linked = (link: string) =>
    resolve(dirname(link), readlinkSync(link))

  t.intercept(process, 'platform', { value: 'darwin' })
  for (const from of [fooNode, rootNode]) {
    const edge = new Edge(
      'prod',
      Spec.parse('@s/baz@'),
      from,
      bazNode,
    )
    await addEdge(edge, scurry, mockRemover, bazNode.bins)
    const nm = from.nodeModules(scurry)
    const link = resolve(nm, '@s', 'baz')
    t.equal(linked(link), bazPath, 'dep link')
    t.equal(
      linked(resolve(nm, '.bin', 'baz')),
      resolve(link, 'baz.js'),
      'bin link',
    )
  }
})
