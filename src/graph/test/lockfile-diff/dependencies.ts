import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import {
  instanceSlots,
  listedSlots,
  movementOf,
  slotSide,
} from '../../src/lockfile-diff/dependencies.ts'
import { lockfileDiff } from '../../src/lockfile-diff/index.ts'
import type { LockfileDiff } from '../../src/lockfile-diff/types.ts'
import { loadStandalone } from '../../src/lockfile/load-standalone.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

// only used to build paths: nothing is read from it
const projectRoot = resolve(
  import.meta.dirname,
  '../fixtures/lockfile-diff',
)

const fixture = (path: string) =>
  JSON.parse(
    readFileSync(resolve(projectRoot, path), 'utf8'),
  ) as LockfileData

const run = (
  base: LockfileData | string,
  head: LockfileData | string,
) => {
  const side = (data: LockfileData | string) => {
    const d = typeof data === 'string' ? fixture(data) : data
    return { data: d, graph: loadStandalone(d, { projectRoot }) }
  }
  return lockfileDiff(side(base), side(head), {
    base: { kind: 'file', arg: '', absent: false },
    head: { kind: 'file', arg: '', absent: false },
  })
}

/**
 * each entry with the paths of its importers in place of their set,
 * and without `brings` (tested in index.ts)
 */
const edits = (result: LockfileDiff) =>
  result.dependencies.map(({ importers, brings, ...d }) => ({
    ...d,
    importers: result.sets[importers]?.map(i => result.importers[i]),
  }))

const ref = (name: string, version: string) => ({ name, version })
const prod = (spec: string, name: string, version = spec) => ({
  type: 'prod' as const,
  spec,
  target: ref(name, version),
})
const patch = {
  direction: 'up',
  releaseType: 'patch',
  withinCaret: true,
} as const

t.test('a dependency type that changed', async t => {
  const result = run(
    'prod-to-dev/before.json',
    'prod-to-dev/after.json',
  )
  t.strictSame(edits(result), [
    {
      name: 'chalk',
      from: prod('4.1.2', 'chalk'),
      to: { ...prod('4.1.2', 'chalk'), type: 'dev' },
      importers: ['.'],
    },
  ])
  t.strictSame(result.unclassified, [])
})

t.test('a spec that changed, resolving the same version', async t => {
  const result = run(
    'spec-range-only/before.json',
    'spec-range-only/after.json',
  )
  t.strictSame(edits(result), [
    {
      name: 'ms',
      from: prod('^2.1.3', 'ms', '2.1.3'),
      to: prod('~2.1.3', 'ms', '2.1.3'),
      importers: ['.'],
    },
  ])
  t.strictSame(result.packages, [])
})

t.test('one edit per workspace', async t => {
  t.strictSame(
    edits(
      run(
        'multi-version-two-to-three/before.json',
        'multi-version-two-to-three/after.json',
      ),
    ),
    [
      {
        name: 'ms',
        from: prod('0.7.2', 'ms'),
        to: prod('0.7.3', 'ms'),
        movement: patch,
        importers: ['packages/a'],
      },
      {
        name: 'ms',
        from: prod('2.1.2', 'ms'),
        to: prod('2.1.3', 'ms'),
        movement: patch,
        importers: ['packages/b'],
      },
      {
        name: 'ms',
        to: prod('1.0.0', 'ms'),
        importers: ['packages/c'],
      },
    ],
  )
})

t.test('an edit two workspaces made is one entry', async t => {
  const base = fixture('multi-version-two-to-three/before.json')
  const head = fixture('multi-version-two-to-three/after.json')
  base.edges['workspace~packages+a ms'] = 'prod 2.1.2 ~npm~ms@2.1.2'
  head.edges['workspace~packages+a ms'] = 'prod 2.1.3 ~npm~ms@2.1.3'
  const result = run(base, head)
  t.strictSame(edits(result), [
    {
      name: 'ms',
      from: prod('2.1.2', 'ms'),
      to: prod('2.1.3', 'ms'),
      movement: patch,
      importers: ['packages/a', 'packages/b'],
    },
    {
      name: 'ms',
      to: prod('1.0.0', 'ms'),
      importers: ['packages/c'],
    },
  ])
  t.strictSame(result.unclassified, [])
})

t.test('a dependency removed', async t => {
  t.strictSame(
    edits(
      run(
        'remove-prod-dep/before.json',
        'remove-prod-dep/after.json',
      ),
    ),
    [
      {
        name: 'chalk',
        from: prod('4.1.2', 'chalk'),
        importers: ['.'],
      },
    ],
  )
})

t.test(
  'a dependency on a version that was already locked',
  async t => {
    const result = run(
      'transitive-promoted-to-direct/before.json',
      'transitive-promoted-to-direct/after.json',
    )
    t.strictSame(edits(result), [
      {
        name: 'supports-color',
        to: prod('^7.1.0', 'supports-color', '7.2.0'),
        importers: ['.'],
      },
    ])
    t.strictSame(result.packages, [], 'no package entry')
  },
)

t.test('a dependency the lockfile does not resolve', async t => {
  const head = fixture('add-prod-dep/after.json')
  head.edges['file~_d chalk'] = 'prod 4.1.2 MISSING'
  const result = run('add-prod-dep/before.json', head)
  t.strictSame(edits(result), [
    {
      name: 'chalk',
      to: { type: 'prod', spec: '4.1.2', unresolved: true },
      importers: ['.'],
    },
  ])
  t.strictSame(result.unclassified, [])
})

t.test('a git dependency locked to another commit', async t => {
  const id = 'git~github_cnpm+abbrev-js~v4.0.0'
  const url =
    'https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/'
  const a = '1f9876814876b6a2b24d72639bd55a2c9ff2763d'
  const b = '0123456789abcdef0123456789abcdef01234567'
  const head = fixture('gitdep/gitdep-added.json')
  head.nodes[id] = [0, 'abbrev', 'sha512-other==', url + b]
  const result = run('gitdep/gitdep-added.json', head)
  const git = (commit: string) => ({
    type: 'prod',
    spec: 'github:npm/abbrev-js#v4.0.0',
    target: {
      kind: 'git',
      name: 'github:npm/abbrev-js',
      version: commit,
    },
  })
  t.strictSame(edits(result), [
    {
      name: 'abbrev',
      from: git(a),
      to: git(b),
      movement: { direction: 'other' },
      importers: ['.'],
    },
  ])
  t.strictSame(result.unclassified, [])
})

t.test('major and minor-only spec edits at the root', async t => {
  t.strictSame(
    edits(
      run(
        'vltpkg-7b624ae1d/before.json',
        'vltpkg-7b624ae1d/after.json',
      ),
    ),
    [
      {
        name: '@typescript-eslint/utils',
        from: {
          type: 'dev',
          spec: '^8.49.0',
          target: ref('@typescript-eslint/utils', '8.67.0'),
        },
        to: {
          type: 'dev',
          spec: '^8.56.0',
          target: ref('@typescript-eslint/utils', '8.67.0'),
        },
        importers: ['.'],
      },
      {
        name: 'eslint-plugin-jsdoc',
        from: {
          type: 'dev',
          spec: '^61.5.0',
          target: ref('eslint-plugin-jsdoc', '61.7.1'),
        },
        to: {
          type: 'dev',
          spec: '^62.7.0',
          target: ref('eslint-plugin-jsdoc', '62.9.0'),
        },
        movement: {
          direction: 'up',
          releaseType: 'major',
          withinCaret: false,
        },
        importers: ['.'],
      },
    ],
  )
})

// two instances of `a`, one with a peer context, and three of `b`
const peers = loadStandalone(
  {
    lockfileVersion: 1,
    options: {},
    nodes: {
      '~npm~a@1.0.0': [0, 'a'],
      '~npm~a@1.0.0~peer.1': [0, 'a'],
      '~npm~a@1.0.0~peer.2': [0, 'a'],
      '~npm~a@1.0.0~peer.3': [0, 'a'],
      '~npm~b@1.0.0~peer.1': [0, 'b'],
      '~npm~b@1.0.0~peer.2': [0, 'b'],
      '~npm~c@1.0.0': [0, 'c'],
      '~npm~c@2.0.0': [0, 'c'],
    },
    edges: {
      'file~_d a': 'prod * ~npm~a@1.0.0',
      '~npm~a@1.0.0~peer.1 b': 'peer ^1 ~npm~b@1.0.0~peer.1',
      '~npm~a@1.0.0~peer.1 c': 'prod ^1 ~npm~c@1.0.0',
      '~npm~a@1.0.0~peer.1 gone': 'prod ^1 MISSING',
      '~npm~a@1.0.0~peer.2 b': 'peer ^1 ~npm~b@1.0.0~peer.1',
      '~npm~a@1.0.0~peer.2 c': 'prod ^1 ~npm~c@1.0.0',
      '~npm~a@1.0.0~peer.2 gone': 'prod ^1 MISSING',
      '~npm~a@1.0.0~peer.3 b': 'peer ^1 ~npm~b@1.0.0~peer.2',
      '~npm~a@1.0.0~peer.3 c': 'prod >=1 ~npm~c@2.0.0',
      '~npm~a@1.0.0~peer.3 new': 'dev ^1 ~npm~c@1.0.0',
    },
  },
  { projectRoot },
)
const node = (id: string) => {
  const n = [...peers.nodes.values()].find(n => n.id === id)
  if (!n) throw new Error(id)
  return n
}

t.test('the slots of instances compared with nothing', async t => {
  const b = ref('b', '1.0.0')
  t.strictSame(
    listedSlots(
      [
        '~npm~a@1.0.0',
        '~npm~a@1.0.0~peer.1',
        '~npm~a@1.0.0~peer.2',
      ].map(node),
      n => n.id.startsWith('~npm~b@'),
    ),
    [
      {
        ids: ['~npm~a@1.0.0~peer.1', '~npm~a@1.0.0~peer.2'],
        slots: [
          {
            name: 'b',
            type: 'peer',
            spec: '^1',
            target: b,
            id: '~npm~b@1.0.0~peer.1',
          },
          { name: 'c', ...prod('^1', 'c', '1.0.0') },
          {
            name: 'gone',
            type: 'prod',
            spec: '^1',
            unresolved: true,
          },
        ],
      },
    ],
    'an instance with no slots is left out',
  )
})

t.test('the slots of two instances side by side', async t => {
  t.strictSame(
    instanceSlots(
      node('~npm~a@1.0.0~peer.1'),
      node('~npm~a@1.0.0~peer.3'),
    ),
    [
      {
        name: 'c',
        from: prod('^1', 'c', '1.0.0'),
        to: prod('>=1', 'c', '2.0.0'),
      },
      {
        name: 'gone',
        from: { type: 'prod', spec: '^1', unresolved: true },
      },
      {
        name: 'new',
        to: { ...prod('^1', 'c', '1.0.0'), type: 'dev' },
      },
    ],
    'another instance of the same version is not a difference',
  )
  t.strictSame(
    instanceSlots(
      node('~npm~a@1.0.0~peer.1'),
      node('~npm~a@1.0.0~peer.2'),
    ),
    [],
  )
})

t.test('a side of a slot', async t => {
  const edge = node('~npm~a@1.0.0~peer.1').edgesOut.get('c')
  if (!edge) throw new Error('no edge')
  t.strictSame(slotSide(edge), prod('^1', 'c', '1.0.0'))
  t.strictSame(slotSide(edge, true), { type: 'prod', spec: '^1' })
})

t.test('how two versions relate', async t => {
  t.strictSame(movementOf('registry', '1.2.3', '1.2.4'), patch)
  t.strictSame(movementOf('registry', '2.0.0', '1.9.0'), {
    direction: 'down',
    releaseType: 'major',
    withinCaret: false,
  })
  for (const [kind, from, to] of [
    ['git', '1.0.0', '2.0.0'],
    ['registry', 'abc', '1.0.0'],
    ['registry', '1.0.0', 'abc'],
    ['registry', '1.0.0', '1.0.0+build'],
  ] as const) {
    t.strictSame(
      movementOf(kind, from, to),
      { direction: 'other' },
      `${kind} ${from} ${to}`,
    )
  }
})
