import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import {
  byCodeUnit,
  identityOf,
  identityOfID,
  nameInconsistencies,
  refOf,
} from '../../src/lockfile-diff/identity.ts'
import { loadStandalone } from '../../src/lockfile/load-standalone.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

const lock = (nodes: Record<string, unknown[]>) =>
  ({
    lockfileVersion: 1,
    options: {},
    nodes,
    edges: {},
  }) as LockfileData

const git = 'git~github_cnpm+abbrev-js~v4.0.0' as DepID
const sha = '1f9876814876b6a2b24d72639bd55a2c9ff2763d'

t.test('registry', async t => {
  t.strictSame(identityOfID('~acme~@scope+pkg@1.2.3'), {
    key: 'registry @scope/pkg',
    kind: 'registry',
    name: '@scope/pkg',
    version: '1.2.3',
    registry: 'acme',
  })
  t.equal(
    identityOfID(joinDepIDTuple(['registry', 'npm', 'ms@2.1.3'])).key,
    identityOfID(joinDepIDTuple(['registry', 'acme', 'ms@2.1.3']))
      .key,
    'the registry is not part of the key',
  )
  t.strictSame(
    identityOfID(
      joinDepIDTuple(['registry', 'npm', 'ms@2.1.3', 'peer.abc']),
    ).version,
    '2.1.3',
    'a peer context is not part of the version',
  )
  t.equal(identityOfID('~npm~ms').version, '')
})

t.test('git', async t => {
  t.strictSame(
    identityOfID(
      git,
      `https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/${sha}`,
    ),
    {
      key: 'git github:npm/abbrev-js',
      kind: 'git',
      name: 'github:npm/abbrev-js',
      version: sha,
    },
    'the remote, at the commit it is locked to',
  )
  t.equal(identityOfID(git).version, 'v4.0.0', 'else its committish')
})

t.test('file, remote and workspace', async t => {
  const url = 'https://x.example/a.tgz'
  t.strictSame(identityOfID(joinDepIDTuple(['file', 'vendor/a'])), {
    key: 'file vendor/a',
    kind: 'file',
    name: 'vendor/a',
    version: '',
  })
  t.strictSame(identityOfID(joinDepIDTuple(['remote', url])), {
    key: `remote ${url}`,
    kind: 'remote',
    name: url,
    version: '',
  })
  t.equal(
    identityOfID(joinDepIDTuple(['workspace', 'packages/a'])).key,
    'workspace packages/a',
  )
})

t.test('a node: read from its id, once', async t => {
  const id = joinDepIDTuple(['registry', 'npm', 'ms@2.1.3'])
  const graph = loadStandalone(
    lock({
      [id]: [0, 'not-ms'],
      [git]: [
        0,
        'abbrev',
        null,
        `https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/${sha}`,
      ],
    }),
    { projectRoot: t.testdir() },
  )
  const node = graph.nodes.get(id)!
  t.equal(identityOf(node), identityOf(node), 'the same object')
  t.strictSame(
    refOf(node),
    { name: 'ms', version: '2.1.3' },
    'the stored name is ignored, no kind for a registry package',
  )
  t.strictSame(refOf(graph.nodes.get(git)!), {
    kind: 'git',
    name: 'github:npm/abbrev-js',
    version: sha,
  })
})

t.test('byCodeUnit', async t => {
  t.strictSame(['a', 'B', 'b', 'A'].sort(byCodeUnit), [
    'A',
    'B',
    'a',
    'b',
  ])
  t.equal(byCodeUnit('a', 'a'), 0)
})

t.test('nameInconsistencies', async t => {
  t.strictSame(
    nameInconsistencies(
      'head',
      lock({
        '~npm~ms@2.1.3': [0, 'not-ms'],
        '~npm~@scope+pkg@1.0.0': [0, '@scope/pkg'],
        '~npm~a@1.0.0': [0, null],
        '~npm~b@1.0.0': [0],
        [git]: [0, 'abbrev'],
        'file~vendor+a': [0, 'a'],
        '~npm~aaa@1.0.0': [0, 'zzz'],
      }),
    ),
    [
      {
        side: 'head',
        kind: 'name',
        id: '~npm~aaa@1.0.0',
        package: { name: 'aaa', version: '1.0.0' },
        found: 'zzz',
      },
      {
        side: 'head',
        kind: 'name',
        id: '~npm~ms@2.1.3',
        package: { name: 'ms', version: '2.1.3' },
        found: 'not-ms',
      },
    ],
    'registry records only, sorted by id',
  )
})
