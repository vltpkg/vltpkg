import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { routes } from '../../src/lockfile-diff/routes.ts'
import { loadStandalone } from '../../src/lockfile/load-standalone.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

// only used to build paths: nothing is read from it
const projectRoot = resolve(
  import.meta.dirname,
  '../fixtures/lockfile-diff',
)

const root = joinDepIDTuple(['file', '.'])
const ws = (path: string) => joinDepIDTuple(['workspace', path])
const pkg = (name: string) => `~npm~${name}@1.0.0` as DepID
const hop = (name: string, type = 'prod') => ({
  name,
  type,
  spec: '^1',
  id: pkg(name),
  version: '1.0.0',
})

t.test('one shortest route from each importer', async t => {
  const a = ws('a')
  const b = ws('b')
  const graph = loadStandalone(
    {
      lockfileVersion: 1,
      options: {},
      nodes: Object.fromEntries(
        ['c', 'p', 'q', 't', 'x'].map(n => [pkg(n), [0, n]]),
      ),
      edges: {
        [`${root} a`]: `prod workspace:* ${a}`,
        [`${root} x`]: `prod ^1 ${pkg('x')}`,
        [`${root} gone`]: 'prod ^1 MISSING',
        [`${a} t`]: `dev ^1 ${pkg('t')}`,
        [`${b} q`]: `prod ^1 ${pkg('q')}`,
        [`${b} p`]: `prod ^1 ${pkg('p')}`,
        [`${pkg('q')} t`]: `prod ^1 ${pkg('t')}`,
        [`${pkg('p')} t`]: `optional ^1 ${pkg('t')}`,
        // a cycle
        [`${pkg('t')} c`]: `prod ^1 ${pkg('c')}`,
        [`${pkg('c')} t`]: `prod ^1 ${pkg('t')}`,
      },
    } as unknown as LockfileData,
    { projectRoot },
  )
  t.strictSame(routes(graph, pkg('t')), [
    {
      importer: root,
      hops: [
        {
          name: 'a',
          type: 'prod',
          spec: 'workspace:*',
          id: a,
          version: '',
        },
        hop('t', 'dev'),
      ],
    },
    { importer: a, hops: [hop('t', 'dev')] },
    // p and q are as near: the lower name
    { importer: b, hops: [hop('p'), hop('t', 'optional')] },
  ])
  t.strictSame(
    routes(graph, a),
    [
      {
        importer: root,
        hops: [
          {
            name: 'a',
            type: 'prod',
            spec: 'workspace:*',
            id: a,
            version: '',
          },
        ],
      },
    ],
    'a workspace has no route from itself',
  )
  t.strictSame(routes(graph, pkg('x')), [
    { importer: root, hops: [hop('x')] },
  ])
  t.strictSame(
    routes(graph, pkg('nope')),
    [],
    'an id it does not have',
  )
})

t.test('url credentials', async t => {
  const data = JSON.parse(
    readFileSync(
      resolve(projectRoot, 'url-userinfo/after.json'),
      'utf8',
    ),
  ) as LockfileData
  const id = Object.keys(data.nodes).find(id =>
    id.startsWith('remote~'),
  ) as DepID
  const res = routes(loadStandalone(data, { projectRoot }), id)
  t.match(res, [
    {
      importer: root,
      hops: [
        {
          name: 'ms-tarball',
          spec: 'https://***@registry.npmjs.org/ms/-/ms-2.1.2.tgz?token=***',
          version: '',
        },
      ],
    },
  ])
  t.notMatch(JSON.stringify(res), /s3cr3t|t0k3n/)
})
