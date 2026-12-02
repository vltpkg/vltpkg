import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { WorkspaceChange } from '../../src/lockfile-diff/types.ts'
import { workspacesDiff } from '../../src/lockfile-diff/workspaces.ts'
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

const lock = (
  edges: Record<string, string>,
  nodes: Record<string, unknown[]> = {},
) =>
  ({
    lockfileVersion: 1,
    options: {},
    nodes,
    edges,
  }) as LockfileData

const both = { base: false, head: false }

const diff = (
  a: LockfileData | string,
  b: LockfileData | string,
  absent = both,
) => {
  const graph = (data: LockfileData | string) =>
    loadStandalone(typeof data === 'string' ? fixture(data) : data, {
      projectRoot,
    })
  return workspacesDiff(graph(a), graph(b), absent)
}

const mri = {
  name: 'mri',
  type: 'prod',
  spec: '1.2.0',
  target: { name: 'mri', version: '1.2.0' },
}

t.test('a workspace added, moved and removed', async t => {
  t.strictSame(
    diff('workspaces/before.json', 'workspaces/ws-added.json'),
    [
      {
        change: 'added',
        path: 'packages/c',
        slots: [mri],
      },
    ],
  )
  t.strictSame(
    diff('workspaces/ws-renamed.json', 'workspaces/ws-moved.json'),
    [
      {
        change: 'moved',
        from: 'packages/c',
        to: 'libs/c',
        inferred: true,
        slots: [mri],
      },
    ],
  )
  t.strictSame(
    diff('workspaces/ws-moved.json', 'workspaces/ws-removed.json'),
    [{ change: 'removed', path: 'libs/c', slots: [mri] }],
  )
  // adding a workspace with no dependencies left the lockfile as it was
  t.strictSame(
    diff('workspaces/ws-added.json', 'workspaces/ws-added.json'),
    [],
    'a workspace with no dependencies leaves no trace',
  )
})

t.test(
  'a workspace added with dependencies already locked',
  async t => {
    t.strictSame(
      diff(
        'workspaces/before.json',
        'workspaces/ws-added-existing-deps.json',
      ),
      [
        {
          change: 'added',
          path: 'packages/e',
          slots: [
            {
              name: 'minimist',
              type: 'prod',
              spec: '1.2.8',
              target: { name: 'minimist', version: '1.2.8' },
            },
            {
              name: 'ms',
              type: 'prod',
              spec: '2.1.3',
              target: { name: 'ms', version: '2.1.3' },
            },
          ],
        },
      ],
    )
  },
)

t.test('a workspace added (vltpkg a56616c7b)', async t => {
  const [w, ...rest] = diff(
    'vltpkg-a56616c7b/before.json',
    'vltpkg-a56616c7b/after.json',
  )
  t.strictSame(rest, [])
  t.match(w, {
    change: 'added',
    path: 'src/project',
    name: '@vltpkg/project',
  })
  t.strictSame(
    w?.slots.map(
      s =>
        `${s.name} ${s.type} ${s.spec} ${s.target?.name}@${s.target?.version}`,
    ),
    [
      '@eslint/js dev catalog: @eslint/js@9.39.5',
      '@types/node dev catalog: @types/node@22.20.1',
      'eslint dev catalog: eslint@9.39.5',
      'path-scurry prod catalog: path-scurry@2.0.2',
      'prettier dev catalog: prettier@3.9.6',
      'promise-call-limit prod catalog: promise-call-limit@3.0.2',
      'tap dev catalog: tap@21.8.0',
      'typedoc dev catalog: typedoc@0.27.9',
      'typescript dev catalog: typescript@5.7.3',
      'typescript-eslint dev catalog: typescript-eslint@8.67.0',
    ],
  )
})

t.test('nine workspaces removed (vltpkg 5a05caac1)', async t => {
  const result = diff(
    'vltpkg-5a05caac1/before.json',
    'vltpkg-5a05caac1/after.json',
  )
  t.strictSame(
    result.map(w => [w.change, 'path' in w && w.path, w.name]),
    [
      ['removed', 'infra/cli-compiled', undefined],
      ['removed', 'infra/cli-darwin-arm64', undefined],
      ['removed', 'infra/cli-darwin-x64', undefined],
      ['removed', 'infra/cli-linux-arm64', undefined],
      ['removed', 'infra/cli-linux-x64', undefined],
      ['removed', 'infra/cli-win32-x64', undefined],
      ['removed', 'src/gui', '@vltpkg/gui'],
      ['removed', 'src/server', '@vltpkg/server'],
      ['removed', 'src/vsr', undefined],
    ],
    'only the names the lockfile gives',
  )
  t.strictSame(result[7]?.slots, [
    {
      name: '@types/mime-types',
      type: 'dev',
      spec: '^3.0.1',
      target: { name: '@types/mime-types', version: '3.0.1' },
    },
    {
      name: '@vltpkg/gui',
      type: 'prod',
      spec: 'workspace:*',
      target: { kind: 'workspace', name: 'src/gui', version: '' },
    },
  ])
})

t.test('a move is only inferred when it is the only one', async t => {
  const dep = `prod ^1.2.0 ${joinDepIDTuple(['registry', 'npm', 'mri@1.2.0'])}`
  const nodes = {
    [joinDepIDTuple(['registry', 'npm', 'mri@1.2.0'])]: [0, 'mri'],
  }
  const ws = (path: string) =>
    `${joinDepIDTuple(['workspace', path])} mri`
  const result = diff(
    lock({ [ws('a')]: dep, [ws('b')]: dep }, nodes),
    lock({ [ws('c')]: dep, [ws('d')]: dep, [ws('e')]: dep }, nodes),
  )
  t.strictSame(
    result.map(w => [w.change, 'path' in w && w.path]),
    [
      ['removed', 'a'],
      ['removed', 'b'],
      ['added', 'c'],
      ['added', 'd'],
      ['added', 'e'],
    ],
    'two with the same dependencies on each side',
  )
  t.strictSame(
    diff(
      lock({ [ws('packages/c')]: dep }, nodes),
      lock({ [ws('libs/d')]: dep, [ws('libs/e')]: dep }, nodes),
    ).map(w => w.change),
    ['added', 'added', 'removed'],
    'two candidates on one side',
  )
  const [moved, other] = diff(
    lock({ [ws('packages/c')]: dep }, nodes),
    lock(
      { [ws('libs/d')]: dep, [ws('libs/e')]: dep.replace('^', '~') },
      nodes,
    ),
  )
  t.match(other, { change: 'added', path: 'libs/e' })
  t.match(moved, {
    change: 'moved',
    from: 'packages/c',
    to: 'libs/d',
  })
  t.notOk(moved && 'name' in moved, 'a path is no name')
})

t.test('the name of a moved workspace', async t => {
  const mriID = joinDepIDTuple(['registry', 'npm', 'mri@1.2.0'])
  const nodes = { [mriID]: [0, 'mri'] }
  const root = joinDepIDTuple(['file', '.'])
  const side = (path: string, name?: string) => {
    const id = joinDepIDTuple(['workspace', path])
    return lock(
      {
        [`${id} mri`]: `prod ^1.2.0 ${mriID}`,
        ...(name && {
          [`${root} ${name}`]: `prod workspace:* ${id}`,
        }),
      },
      nodes,
    )
  }
  const nameOf = (a: LockfileData, b: LockfileData) =>
    diff(a, b).map(w => [w.change, w.name])
  t.strictSame(
    nameOf(side('packages/c', 'lib'), side('libs/d', 'lib')),
    [['moved', 'lib']],
    'both sides name it',
  )
  t.strictSame(
    nameOf(side('packages/c', 'lib'), side('libs/d', 'other')),
    [['moved', undefined]],
    'the two disagree',
  )
  t.strictSame(
    nameOf(side('packages/c'), side('libs/d', 'c')),
    [['moved', undefined]],
    'one side has only a path',
  )
})

t.test('what a dependency resolves to', async t => {
  const git = joinDepIDTuple(['git', 'github:a/b', 'main'])
  const pinned = joinDepIDTuple(['git', 'github:a/c', 'v1'])
  const remote = joinDepIDTuple(['remote', 'https://x.example/f.tgz'])
  const file = joinDepIDTuple(['file', 'local'])
  const bare = joinDepIDTuple(['registry', 'npm', 'bare'])
  const sha = 'a'.repeat(40)
  const ws = joinDepIDTuple(['workspace', 'x'])
  const result = diff(
    lock({}),
    lock(
      {
        [`${ws} a`]: `prod github:a/b#main ${git}`,
        [`${ws} b`]: `dev github:a/c#v1 ${pinned}`,
        [`${ws} c`]: `optional https://x.example/f.tgz ${remote}`,
        [`${ws} d`]: `peer file:./local ${file}`,
        [`${ws} e`]: `prod workspace:* ${joinDepIDTuple(['workspace', 'y'])}`,
        [`${ws} f`]: 'peerOptional ^1.0.0 MISSING',
        [`${ws} g`]: `prod * ${bare}`,
      },
      {
        [git]: [0, 'b'],
        [pinned]: [
          0,
          'c',
          null,
          `git+ssh://git@github.com/a/c.git#${sha}`,
        ],
        [remote]: [0, 'f'],
        [file]: [0, 'local'],
        [bare]: [0, 'bare'],
      },
    ),
  )
  t.strictSame(result, [
    {
      change: 'added',
      path: 'x',
      slots: [
        {
          name: 'a',
          type: 'prod',
          spec: 'github:a/b#main',
          target: {
            kind: 'git',
            name: 'github:a/b',
            version: 'main',
          },
        },
        {
          name: 'b',
          type: 'dev',
          spec: 'github:a/c#v1',
          target: { kind: 'git', name: 'github:a/c', version: sha },
        },
        {
          name: 'c',
          type: 'optional',
          spec: 'https://x.example/f.tgz',
          target: {
            kind: 'remote',
            name: 'https://x.example/f.tgz',
            version: '',
          },
        },
        {
          name: 'd',
          type: 'peer',
          spec: 'file:./local',
          target: { kind: 'file', name: 'local', version: '' },
        },
        {
          name: 'e',
          type: 'prod',
          spec: 'workspace:*',
          target: { kind: 'workspace', name: 'y', version: '' },
        },
        {
          name: 'f',
          type: 'peerOptional',
          spec: '^1.0.0',
          unresolved: true,
        },
        {
          name: 'g',
          type: 'prod',
          spec: '*',
          target: { name: 'bare', version: '' },
        },
      ],
    },
    { change: 'added', path: 'y', name: 'e', slots: [] },
  ] satisfies WorkspaceChange[])
})

t.test('an absent side has no importers', async t => {
  const empty = lock({})
  t.strictSame(
    diff(empty, 'workspaces/ws-added.json', {
      base: true,
      head: false,
    }).map(w => [w.change, 'path' in w && w.path, w.name]),
    [
      ['added', '.', undefined],
      ['added', 'packages/a', undefined],
      ['added', 'packages/b', undefined],
      ['added', 'packages/c', undefined],
    ],
    'the root too',
  )
  t.strictSame(
    diff('workspaces/before.json', empty, {
      base: false,
      head: true,
    }).map(w => w.change),
    ['removed', 'removed', 'removed'],
  )
})
