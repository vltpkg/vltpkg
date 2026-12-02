import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import { lockfileDiff } from '../../src/lockfile-diff/index.ts'
import type {
  LockfileDiff,
  Side,
} from '../../src/lockfile-diff/types.ts'
import { loadStandalone } from '../../src/lockfile/load-standalone.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

const fixture = (path: string) =>
  JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, '../fixtures/lockfile-diff', path),
      'utf8',
    ),
  ) as LockfileData

const empty = () =>
  ({
    lockfileVersion: 1,
    options: {},
    nodes: {},
    edges: {},
  }) as LockfileData

const root = joinDepIDTuple(['file', '.'])
const ws = (path: string) => joinDepIDTuple(['workspace', path])

const file = (arg: string, absent = false): Side => ({
  kind: 'file',
  arg,
  path: arg,
  absent,
})

/** the diff of two lockfiles, a missing one as an absent side */
const diff = (
  projectRoot: string,
  a?: LockfileData,
  b?: LockfileData,
) =>
  lockfileDiff(
    {
      data: a ?? empty(),
      graph: loadStandalone(a ?? empty(), { projectRoot }),
    },
    {
      data: b ?? empty(),
      graph: loadStandalone(b ?? empty(), { projectRoot }),
    },
    { base: file('a', !a), head: file('b', !b) },
  )

t.test('a reinstall that changed nothing', async t => {
  const projectRoot = t.testdir()
  const path = 'reinstall-no-change/lockfile.json'
  const sides: { base: Side; head: Side } = {
    base: {
      kind: 'revision',
      arg: 'https://u:p@h.example/x',
      commit: 'abc',
      absent: false,
    },
    head: { kind: 'worktree', arg: '', absent: false },
  }
  const given = structuredClone(sides)
  const side = () => {
    const data = fixture(path)
    return { data, graph: loadStandalone(data, { projectRoot }) }
  }
  const result = lockfileDiff(side(), side(), sides)
  t.strictSame(sides, given, 'the sides given are not changed')
  t.strictSame(result, {
    schemaVersion: 1,
    base: {
      kind: 'revision',
      arg: 'https://***@h.example/x',
      commit: 'abc',
      absent: false,
    },
    head: { kind: 'worktree', arg: '', absent: false },
    differs: false,
    totals: {
      added: 0,
      removed: 0,
      changed: 0,
      entries: { base: 38, head: 38 },
      edges: { base: 39, head: 39 },
      importers: { base: 1, head: 1 },
    },
    importers: ['.'],
    sets: [],
    origins: [],
    unclassified: [],
    inconsistencies: [],
    options: [],
    workspaces: [],
    dependencies: [],
    content: [],
    packages: [],
  })
})

t.test('the same packages, written by another version', async t => {
  const result = diff(
    t.testdir(),
    fixture('format-drift/before.json'),
    fixture('format-drift/after.json'),
  )
  const npm = 'https_c++registry.npmjs.org+'
  const use = `~${npm}~use-sync-external-store@1.2.0`
  const peer = `${use}~peer.0bf072c2b84175f6`
  t.equal(result.differs, true)
  t.strictSame(result.unclassified, [])
  t.strictSame(result.packages, [
    {
      name: 'use-sync-external-store',
      versions: [
        {
          version: '1.2.0',
          on: 'both',
          base: [use],
          head: [peer],
          reach: { base: 0, head: 0 },
          direct: { base: 0, head: 0 },
        },
      ],
      rekeyed: ['1.2.0'],
    },
  ])
  t.strictSame(result.totals.changed, 0, 'only a typeTarget stored')
  t.strictSame(result.content, [
    {
      field: 'typeTarget',
      change: 'added',
      storedOnly: true,
      members: [
        {
          name: '@types/minimist',
          version: '1.2.5',
          id: `~${npm}~@types+minimist@1.2.5`,
          to: 'minimist',
        },
      ],
    },
  ])
})

t.test('only typeTarget added (vltpkg e771c55ea)', async t => {
  const before = fixture('vltpkg-e771c55ea/before.json')
  const after = fixture('vltpkg-e771c55ea/after.json')
  const result = diff(t.testdir(), before, after)
  const nodes = after.nodes as Record<string, unknown[]>
  const ids = Object.keys(before.nodes).sort()
  t.equal(ids.length, 26)
  t.equal(result.differs, true)
  t.strictSame(result.unclassified, [])
  t.match(result.content, [
    { field: 'typeTarget', change: 'added', storedOnly: true },
  ])
  t.equal(result.content.length, 1, 'one stored-only group')
  t.strictSame(
    result.content[0]?.members.map(m => ['id' in m && m.id, m.to]),
    ids.map(id => [id, nodes[id]?.[10]]),
  )
  t.strictSame(result.content[0]?.members[0], {
    name: '@types/debug',
    version: '4.1.13',
    id: '~npm~@types+debug@4.1.13',
    to: 'debug',
  })
})

t.test('a lockfile where there was none', async t => {
  const head = fixture('lockfile-added/first-lockfile.json')
  const result = diff(t.testdir(), undefined, head)
  t.equal(result.differs, true)
  t.strictSame(result.base, file('a', true))
  t.strictSame(result.totals, {
    added: 6,
    removed: 0,
    changed: 0,
    entries: { base: 0, head: 6 },
    edges: { base: 0, head: 6 },
    importers: { base: 0, head: 1 },
  })
  t.strictSame(result.importers, ['.'])
  t.strictSame(result.workspaces, [
    {
      change: 'added',
      path: '.',
      slots: [
        {
          name: 'chalk',
          type: 'prod',
          spec: '4.1.2',
          target: { name: 'chalk', version: '4.1.2' },
        },
      ],
    },
  ])
  t.strictSame(
    result.unclassified,
    [],
    'the root and its edges are named by its entry, the records and theirs by their versions',
  )
})

t.test('importer sets, sorted', async t => {
  // a is moved by packages/b, z by packages/a: the set of b comes first
  const side = (v: string) =>
    ({
      lockfileVersion: 1,
      options: {},
      nodes: {
        [`~npm~a@${v}`]: [0, 'a'],
        [`~npm~z@${v}`]: [0, 'z'],
      },
      edges: {
        [`${ws('packages/b')} a`]: `prod * ~npm~a@${v}`,
        [`${ws('packages/a')} z`]: `prod * ~npm~z@${v}`,
      },
    }) as unknown as LockfileData
  const result = diff(t.testdir(), side('1.0.0'), side('2.0.0'))
  const row = (path: string) => result.importers.indexOf(path)
  t.strictSame(result.sets, [
    [row('packages/a')],
    [row('packages/b')],
  ])
  t.strictSame(
    result.packages.map(p => [
      p.name,
      result.sets[p.moves?.[0]?.importers ?? -1],
    ]),
    [
      ['a', [row('packages/b')]],
      ['z', [row('packages/a')]],
    ],
  )
})

t.test('url credentials', async t => {
  const result = diff(
    t.testdir(),
    fixture('url-userinfo/before.json'),
    fixture('url-userinfo/after.json'),
  )
  const json = JSON.stringify(result)
  for (const secret of ['ci-user', 's3cr3t-pa55', 't0k3n-x9']) {
    t.notMatch(json, secret)
  }
  const url =
    'https://***@registry.npmjs.org/ms/-/ms-2.1.2.tgz?token=***'
  t.strictSame(
    result.dependencies.find(d => d.name === 'ms-tarball')?.to,
    {
      type: 'prod',
      spec: url,
      target: { kind: 'remote', name: url, version: '' },
    },
  )
  t.strictSame(
    result.packages.find(p => p.name === url)?.versions?.[0]?.head,
    [joinDepIDTuple(['remote', url])],
  )
  const entry = (key: string) =>
    result.unclassified.find(d => d.key === key)
  t.strictSame(result.options, [
    {
      section: 'registries',
      key: 'acme',
      to: 'https://***@npm.example.com/',
    },
  ])
  t.equal(entry('registries acme'), undefined, 'named by its entry')
})

t.test('importers', async t => {
  const projectRoot = t.testdir()
  const missing = 'prod ^1.0.0 MISSING'
  const result = diff(
    projectRoot,
    {
      ...empty(),
      edges: { [`${ws('-a')} foo`]: missing },
    } as LockfileData,
    {
      ...empty(),
      edges: {
        [`${ws('a')} foo`]: missing,
        [`${ws('B')} foo`]: missing,
      },
    } as LockfileData,
  )
  t.strictSame(
    result.importers,
    ['.', '-a', 'B', 'a'],
    'the root first, then by code unit',
  )
  t.strictSame(result.totals.importers, { base: 2, head: 3 })

  const none = diff(projectRoot)
  t.equal(none.differs, false)
  t.strictSame(none.importers, [])
  t.strictSame(none.totals.importers, { base: 0, head: 0 })
})

t.test('the root renamed', async t => {
  // the lockfile does not store the root's name or version
  const projectRoot = t.testdir()
  const data = fixture('root-renamed/lockfile.json')
  const side = (name: string, version: string) => ({
    data,
    graph: loadStandalone(data, {
      projectRoot,
      importerManifest: path =>
        path === '.' ? { name, version } : undefined,
    }),
  })
  const result = lockfileDiff(
    side('edge-case', '1.0.0'),
    side('edge-case-renamed', '2.0.0'),
    { base: file('a'), head: file('b') },
  )
  t.equal(result.differs, false)
  t.strictSame(result.options, [])
  t.strictSame(result.workspaces, [])
})

t.test('options only', async t => {
  const projectRoot = t.testdir()
  const mirror = diff(
    projectRoot,
    fixture('vltpkg-5efc8dbac/before.json'),
    fixture('vltpkg-5efc8dbac/after.json'),
  )
  t.equal(mirror.differs, true)
  t.strictSame(mirror.unclassified, [])
  t.strictSame(mirror.workspaces, [])
  t.strictSame(mirror.options, [
    {
      section: 'registries',
      key: 'npm',
      from: 'https://registry.npmjs.org/',
      packages: 1,
    },
    {
      section: 'registry',
      from: 'https://registry.npmjs.org/',
      to: 'https://registry.vlt.io/upstream/npm/',
      packages: 1,
    },
  ])

  // a catalog entry nothing uses
  const unused = diff(
    projectRoot,
    fixture('catalog/after.json'),
    fixture('catalog/unused-entry-added.json'),
  )
  t.equal(unused.differs, true)
  t.strictSame(unused.unclassified, [])
  t.strictSame(unused.options, [
    { section: 'catalog', key: 'mri', to: '1.2.0' },
  ])
})

t.test('a catalog entry and a modifier', async t => {
  const projectRoot = t.testdir()
  // a catalog entry changed
  t.strictSame(
    diff(
      projectRoot,
      fixture('catalog/before.json'),
      fixture('catalog/after.json'),
    ).options,
    [{ section: 'catalog', key: 'ms', from: '2.1.2', to: '2.1.3' }],
  )
  // a modifier added
  t.strictSame(
    diff(
      projectRoot,
      fixture('modifiers/before.json'),
      fixture('modifiers/after.json'),
    ).options,
    [{ section: 'modifiers', key: '#supports-color', to: '7.1.0' }],
  )
})

t.test('workspaces added, moved and removed', async t => {
  const projectRoot = t.testdir()
  const mri = {
    name: 'mri',
    type: 'prod',
    spec: '1.2.0',
    target: { name: 'mri', version: '1.2.0' },
  }
  // packages/c added, with one dependency
  t.strictSame(
    diff(
      projectRoot,
      fixture('workspaces/before.json'),
      fixture('workspaces/ws-added.json'),
    ).workspaces,
    [
      {
        change: 'added',
        path: 'packages/c',
        slots: [mri],
      },
    ],
  )
  // packages/c moved to libs/c
  const moved = diff(
    projectRoot,
    fixture('workspaces/ws-renamed.json'),
    fixture('workspaces/ws-moved.json'),
  )
  t.strictSame(moved.unclassified, [])
  t.strictSame(moved.workspaces, [
    {
      change: 'moved',
      from: 'packages/c',
      to: 'libs/c',
      inferred: true,
      slots: [mri],
    },
  ])
  // libs/c removed
  t.strictSame(
    diff(
      projectRoot,
      fixture('workspaces/ws-moved.json'),
      fixture('workspaces/ws-removed.json'),
    ).workspaces,
    [{ change: 'removed', path: 'libs/c', slots: [mri] }],
  )
  // packages/e added, with two dependencies that were already locked:
  // no package came with it
  const existing = diff(
    projectRoot,
    fixture('workspaces/before.json'),
    fixture('workspaces/ws-added-existing-deps.json'),
  )
  t.strictSame(existing.unclassified, [])
  t.match(existing.workspaces, [
    {
      change: 'added',
      path: 'packages/e',
      slots: [{ name: 'minimist' }, { name: 'ms' }],
    },
  ])
})

t.test('a workspace added (vltpkg a56616c7b)', async t => {
  const result = diff(
    t.testdir(),
    fixture('vltpkg-a56616c7b/before.json'),
    fixture('vltpkg-a56616c7b/after.json'),
  )
  t.match(result.workspaces, [
    { change: 'added', path: 'src/project', name: '@vltpkg/project' },
  ])
  t.equal(result.workspaces[0]?.slots.length, 10)
  t.strictSame(result.unclassified, [])
  const cli = [result.importers.indexOf('src/cli-sdk')]
  t.strictSame(
    result.dependencies,
    [
      {
        name: '@vltpkg/project',
        to: {
          type: 'prod',
          spec: 'workspace:*',
          target: {
            kind: 'workspace',
            name: 'src/project',
            version: '',
          },
        },
        importers: result.sets.findIndex(
          s => s.join() === cli.join(),
        ),
        brings: { added: 0, removed: 0 },
      },
      {
        name: 'promise-call-limit',
        from: {
          type: 'prod',
          spec: 'catalog:',
          target: { name: 'promise-call-limit', version: '3.0.2' },
        },
        importers: result.sets.findIndex(
          s => s.join() === cli.join(),
        ),
        brings: { added: 0, removed: 0 },
      },
    ],
    'the dependency edits of a workspace on both sides',
  )
})

t.test('content changes at ids on both sides', async t => {
  const projectRoot = t.testdir()
  // a registry move: the url origin, the artifact format and its
  // integrity, each one group
  const moved = diff(
    projectRoot,
    fixture('registry-moved/before.json'),
    fixture('registry-moved/after-relock.json'),
  )
  t.strictSame(moved.unclassified, [])
  t.strictSame(
    moved.content.map(g => [g.field, g.members.length]),
    [
      ['format', 2],
      ['integrity', 2],
      ['origin', 2],
    ],
  )

  // nine workspaces removed: the integrity left out of the records
  // that stay is one group
  const removed = diff(
    projectRoot,
    fixture('vltpkg-5a05caac1/before.json'),
    fixture('vltpkg-5a05caac1/after.json'),
  )
  t.match(removed.content, [
    {
      field: 'dev',
      change: 'changed',
      from: true,
      to: false,
      members: [{ id: '~npm~@types+node@22.19.11' }],
    },
    {
      field: 'integrity',
      change: 'removed',
      members: [
        { id: '~npm~@eslint+js@9.39.3' },
        { id: '~npm~@types+node@22.19.11' },
      ],
    },
  ])
  t.equal(removed.content.length, 2)
  t.notOk(
    removed.unclassified.some(d => d.kind === 'tuple'),
    'no record slot is left',
  )

  // one integrity replaced
  const before = fixture('upgrade-patch/after.json')
  const after = fixture('upgrade-patch/after.json')
  ;(after.nodes as Record<string, unknown[]>)[
    '~npm~debug@4.3.7'
  ]![2] = `sha512-${'A'.repeat(86)}==`
  const replaced = diff(projectRoot, before, after)
  t.strictSame(replaced.unclassified, [])
  t.match(replaced.content, [
    {
      field: 'integrity',
      change: 'changed',
      members: [{ name: 'debug' }],
    },
  ])
})

t.test('a single edit at an id on both sides', async t => {
  const projectRoot = t.testdir()
  const id = '~npm~@esbuild+aix-ppc64@0.21.5'
  const flip = (bit: number) => (r: unknown[]) => {
    r[0] = Number(r[0]) ^ bit
  }
  const edits: [string, (r: unknown[]) => void, string[]][] = [
    [
      'integrity',
      r => {
        r[2] = 'sha512-edit=='
      },
      ['integrity'],
    ],
    [
      'resolved',
      r => {
        r[3] = 'https://edit.example/pkg/-/pkg-1.0.0.tgz'
      },
      ['origin', 'resolved'],
    ],
    ['flag dev', flip(2), ['dev']],
    ['flag optional', flip(1), ['optional']],
    ['flag format', flip(4), ['format']],
    ['flag unknown', flip(8), ['flags']],
    [
      'platform',
      r => {
        r[7] = { os: ['edit'] }
      },
      ['platform'],
    ],
    [
      'bins',
      r => {
        r[8] = { ...(r[8] as object), edit: 'x.js' }
      },
      ['bins'],
    ],
    [
      'typeTarget',
      r => {
        r[10] = 'edit'
      },
      ['typeTarget'],
    ],
    [
      'location',
      r => {
        r[4] = './node_modules/edit'
      },
      ['location'],
    ],
  ]
  for (const [kind, edit, fields] of edits) {
    const head = fixture('reinstall-no-change/lockfile.json')
    const record = (head.nodes as Record<string, unknown[]>)[id]!
    edit(record)
    for (let i = 0; i < record.length; i++) record[i] ??= null
    const result = diff(
      projectRoot,
      fixture('reinstall-no-change/lockfile.json'),
      head,
    )
    t.strictSame(result.unclassified, [], kind)
    t.strictSame(
      result.content.map(g => [
        g.field,
        g.members.map(m => 'id' in m && m.id),
      ]),
      fields.map(f => [f, [id]]),
      kind,
    )
  }
})

t.test("a stored name that is not the id's", async t => {
  const before = fixture('upgrade-patch/after.json')
  const after = fixture('upgrade-patch/after.json')
  ;(after.nodes as Record<string, unknown[]>)['~npm~ms@2.1.3']![1] =
    'not-ms'
  const result = diff(t.testdir(), before, after)
  t.strictSame(result.unclassified, [])
  t.match(result.content, [
    {
      field: 'name',
      members: [{ name: 'ms', from: 'ms', to: 'not-ms' }],
    },
  ])
  t.strictSame(result.inconsistencies, [
    {
      side: 'head',
      kind: 'name',
      id: '~npm~ms@2.1.3',
      package: { name: 'ms', version: '2.1.3' },
      found: 'not-ms',
    },
  ])
  t.strictSame(
    diff(t.testdir(), after, before).inconsistencies.map(i => i.side),
    ['base'],
  )
})

t.test('the registry urls of new versions', async t => {
  const head = {
    ...empty(),
    nodes: {
      '~npm~z@1.0.0': [
        0,
        'z',
        'sha512-z==',
        'https://z.example/z/-/z-1.0.0.tgz',
      ],
      '~npm~a@1.0.0': [
        0,
        'a',
        'sha512-a==',
        'https://user:pass@a.example/x/a.tgz',
      ],
    },
    edges: {
      [`${root} z`]: 'prod 1 ~npm~z@1.0.0',
      [`${root} a`]: 'prod 1 ~npm~a@1.0.0',
    },
  } as unknown as LockfileData
  const result = diff(t.testdir(), empty(), head)
  t.notMatch(JSON.stringify(result), 'pass')
  t.strictSame(
    result.origins,
    ['https://***@a.example/x/', 'https://z.example/'],
    'sorted, without credentials',
  )
  t.strictSame(
    result.packages.map(p => [p.name, p.versions?.[0]?.artifact]),
    [
      [
        'a',
        {
          origin: 0,
          format: 'tgz',
          integrity: 'sha512-a==',
          resolved: 'https://***@a.example/x/a.tgz',
        },
      ],
      ['z', { origin: 1, format: 'tgz', integrity: 'sha512-z==' }],
    ],
  )
})

t.test('the packages a registry option moved', async t => {
  const relock = diff(
    t.testdir(),
    fixture('registry-moved/before.json'),
    fixture('registry-moved/after-relock.json'),
  )
  t.strictSame(relock.options, [
    {
      section: 'registries',
      key: 'npm',
      to: 'https://registry.npmjs.org/',
      packages: 2,
    },
  ])
  // a registry url without its last slash
  const side = (url: string) =>
    ({
      ...empty(),
      options: { registry: url },
      nodes: {
        '~npm~ms@1.0.0': [
          0,
          'ms',
          'sha512-ms==',
          `${url}/ms/-/ms-1.0.0.tgz`,
        ],
      },
      edges: { [`${root} ms`]: 'prod 1 ~npm~ms@1.0.0' },
    }) as unknown as LockfileData
  t.strictSame(
    diff(
      t.testdir(),
      side('https://a.example'),
      side('https://b.example'),
    ).options,
    [
      {
        section: 'registry',
        from: 'https://a.example',
        to: 'https://b.example',
        packages: 1,
      },
    ],
  )
})

/** the importer paths of a set */
const paths = (result: LockfileDiff, set?: number) =>
  set === undefined ? undefined : (
    result.sets[set]?.map(i => result.importers[i])
  )

const versionOf = (result: LockfileDiff, name: string, v: string) => {
  const entry = result.packages
    .find(p => p.name === name)
    ?.versions?.find(e => e.version === v)
  if (!entry) throw new Error(`no version ${name}@${v}`)
  return entry
}

t.test(
  'what a dependency brings in, and what hangs under it',
  async t => {
    // chalk added, with the five packages it brings in
    const added = diff(
      t.testdir(),
      fixture('add-prod-dep/before.json'),
      fixture('add-prod-dep/after.json'),
    )
    t.strictSame(
      added.dependencies.map(d => [d.name, d.brings]),
      [['chalk', { added: 5, removed: 0 }]],
    )
    const chalk = versionOf(added, 'chalk', '4.1.2')
    t.equal(
      chalk.via,
      undefined,
      'a direct dependency hangs under none',
    )
    t.strictSame(paths(added, chalk.direct?.head), ['.'])
    for (const name of [
      'ansi-styles',
      'color-convert',
      'color-name',
      'has-flag',
      'supports-color',
    ]) {
      const v = added.packages.find(p => p.name === name)
        ?.versions?.[0]
      t.strictSame(
        v?.via,
        { name: 'chalk', version: '4.1.2', edit: true },
        name,
      )
      t.strictSame(paths(added, v?.reach?.head), ['.'], name)
      t.equal(v?.direct, undefined, name)
    }

    // chalk removed: supports-color stays, as a direct dependency
    const removed = diff(
      t.testdir(),
      fixture('remove-prod-dep/before.json'),
      fixture('remove-prod-dep/after.json'),
    )
    t.strictSame(
      removed.dependencies.map(d => [d.name, d.brings]),
      [['chalk', { added: 0, removed: 3 }]],
    )
    t.strictSame(versionOf(removed, 'color-name', '1.1.4').via, {
      name: 'chalk',
      version: '4.1.2',
      edit: true,
    })

    // the platform packages esbuild brings in are optional-only
    const esbuild = diff(
      t.testdir(),
      fixture('optional-platform-packages/before.json'),
      fixture('optional-platform-packages/esbuild-added.json'),
    )
    t.strictSame(esbuild.dependencies[0]?.brings, {
      added: 23,
      removed: 0,
    })
    const platform = esbuild.packages.filter(p =>
      p.name.startsWith('@esbuild/'),
    )
    t.equal(platform.length, 23)
    for (const p of platform) {
      t.strictSame(
        p.versions?.[0]?.optionalOnly,
        { head: true },
        p.name,
      )
    }
    t.equal(
      versionOf(esbuild, 'esbuild', '0.21.5').optionalOnly,
      undefined,
    )
  },
)

t.test('the importers of each version', async t => {
  // each workspace moved its own ms, a third one added one
  const result = diff(
    t.testdir(),
    fixture('multi-version-two-to-three/before.json'),
    fixture('multi-version-two-to-three/after.json'),
  )
  // direct and reach, base then head
  const sets = (v: string) => {
    const { direct, reach } = versionOf(result, 'ms', v)
    return [direct?.base, direct?.head, reach?.base, reach?.head].map(
      set => paths(result, set),
    )
  }
  const a = ['packages/a']
  const b = ['packages/b']
  const c = ['packages/c']
  t.strictSame(sets('1.0.0'), [undefined, c, undefined, c])
  t.strictSame(sets('0.7.2'), [a, undefined, a, undefined])
  t.strictSame(sets('0.7.3'), [undefined, a, undefined, a])
  t.strictSame(sets('2.1.2'), [b, undefined, b, undefined])
  t.strictSame(sets('2.1.3'), [undefined, b, undefined, b])
})

const npm = (spec: string) => `~npm~${spec}`
const record = (name: string, flags = 0) => [flags, name]

t.test('the nearest edit, and the other ways in', async t => {
  const w = ws('w')
  const base = {
    ...empty(),
    nodes: { [npm('x@1.0.0')]: record('x') },
    edges: { [`${root} x`]: `prod ^1 ${npm('x@1.0.0')}` },
  } as unknown as LockfileData
  const direct = ['a1', 'a2', 'a3', 'a4']
  const head = {
    ...empty(),
    nodes: {
      [npm('x@1.0.0')]: record('x'),
      [npm('deep@1.0.0')]: record('deep'),
      // nothing depends on it
      [npm('lone@1.0.0')]: record('lone'),
      ...Object.fromEntries(
        direct.map(n => [npm(`${n}@1.0.0`), record(n)]),
      ),
    },
    edges: {
      [`${root} x`]: `prod ^1 ${npm('x@1.0.0')}`,
      [`${root} missing`]: 'prod ^1 MISSING',
      [`${w} a1`]: `prod ^1 ${npm('a1@1.0.0')}`,
      ...Object.fromEntries(
        direct.flatMap(n => [
          [`${root} ${n}`, `prod ^1 ${npm(`${n}@1.0.0`)}`],
          [
            `${npm(`${n}@1.0.0`)} deep`,
            `prod ^1 ${npm('deep@1.0.0')}`,
          ],
        ]),
      ),
    },
  } as unknown as LockfileData
  const result = diff(t.testdir(), base, head)
  t.strictSame(
    versionOf(result, 'deep', '1.0.0').via,
    { name: 'a1', version: '1.0.0', edit: true, more: 3 },
    'the lowest name of four, and three more',
  )
  t.strictSame(
    paths(result, versionOf(result, 'a1', '1.0.0').direct?.head),
    ['.', 'w'],
  )
  t.strictSame(
    result.dependencies.map(d => [d.name, d.brings]),
    [
      ['a1', { added: 1, removed: 0 }],
      ['a2', { added: 0, removed: 0 }],
      ['a3', { added: 0, removed: 0 }],
      ['a4', { added: 0, removed: 0 }],
      ['missing', { added: 0, removed: 0 }],
    ],
  )
  const lone = versionOf(result, 'lone', '1.0.0')
  t.strictSame(
    [lone.reach, lone.direct, lone.via, lone.devOnly],
    [undefined, undefined, undefined, undefined],
    'nothing reaches it',
  )
})

t.test('dev-only, and flags the edges contradict', async t => {
  const DEV = 2
  const OPTIONAL = 1
  const peer = (n: number) => npm(`dup@1.0.0~peer.${n}`)
  const base = {
    ...empty(),
    nodes: {
      [npm('keep@1.0.0')]: record('keep'),
      [npm('same@1.0.0')]: record('same', DEV),
      [npm('was@1.0.0')]: record('was', DEV),
      [npm('gone@1.0.0')]: record('gone', DEV),
    },
    edges: {
      [`${root} keep`]: `prod ^1 ${npm('keep@1.0.0')}`,
      [`${root} same`]: `prod ^1 ${npm('same@1.0.0')}`,
      [`${root} was`]: `dev ^1 ${npm('was@1.0.0')}`,
    },
  } as unknown as LockfileData
  const head = {
    ...empty(),
    nodes: {
      // flagged dev, under a prod dependency, where it was not flagged
      [npm('keep@1.0.0')]: record('keep', DEV),
      // as wrong as it was
      [npm('same@1.0.0')]: record('same', DEV),
      // no longer dev-only
      [npm('was@1.0.0')]: record('was', DEV),
      // nothing reached it
      [npm('gone@1.0.0')]: record('gone', DEV),
      [npm('tool@1.0.0')]: record('tool', DEV),
      [npm('both@1.0.0')]: record('both', DEV),
      [npm('lib@1.0.0')]: record('lib', OPTIONAL),
      [npm('opt@1.0.0')]: record('opt', OPTIONAL),
      [peer(2)]: record('dup', DEV),
      [peer(1)]: record('dup', DEV),
      [peer(3)]: record('dup', DEV),
    },
    edges: {
      [`${root} keep`]: `prod ^1 ${npm('keep@1.0.0')}`,
      [`${root} same`]: `prod ^1 ${npm('same@1.0.0')}`,
      [`${root} was`]: `prod ^1 ${npm('was@1.0.0')}`,
      [`${root} gone`]: `prod ^1 ${npm('gone@1.0.0')}`,
      [`${root} tool`]: `dev ^1 ${npm('tool@1.0.0')}`,
      [`${npm('tool@1.0.0')} both`]: `prod ^1 ${npm('both@1.0.0')}`,
      [`${root} lib`]: `prod ^1 ${npm('lib@1.0.0')}`,
      [`${npm('lib@1.0.0')} both`]: `prod ^1 ${npm('both@1.0.0')}`,
      [`${root} opt`]: `optional ^1 ${npm('opt@1.0.0')}`,
      [`${npm('lib@1.0.0')} d2`]: `prod ^1 ${peer(2)}`,
      [`${npm('keep@1.0.0')} d1`]: `prod ^1 ${peer(1)}`,
      [`${npm('same@1.0.0')} d3`]: `prod ^1 ${peer(3)}`,
    },
  } as unknown as LockfileData
  const projectRoot = t.testdir()
  const result = diff(projectRoot, base, head)
  t.strictSame(versionOf(result, 'tool', '1.0.0').devOnly, {
    head: true,
  })
  t.equal(
    versionOf(result, 'both', '1.0.0').devOnly,
    undefined,
    'under a prod dependency too',
  )
  t.strictSame(versionOf(result, 'opt', '1.0.0').optionalOnly, {
    head: true,
  })
  t.strictSame(
    result.devOnly,
    { base: [{ name: 'was', version: '1.0.0' }] },
    'versions on both sides, reached on both',
  )
  const flag = (
    name: string,
    found: 'dev' | 'optional',
    id = npm(`${name}@1.0.0`),
  ) => ({
    side: 'head',
    id,
    package: { name, version: '1.0.0' },
    kind: 'flag',
    found,
  })
  t.strictSame(
    result.inconsistencies,
    [
      flag('both', 'dev'),
      flag('dup', 'dev', peer(1)),
      flag('keep', 'dev'),
      flag('lib', 'optional'),
      flag('was', 'dev'),
    ],
    'once per package and flag, not for a flag that did not change',
  )

  // chalk moved to devDependencies, with all it brings in
  const dev = diff(
    projectRoot,
    fixture('prod-to-dev/before.json'),
    fixture('prod-to-dev/after.json'),
  )
  t.strictSame(dev.inconsistencies, [])
  const chalk = [
    'ansi-styles@4.3.0',
    'chalk@4.1.2',
    'color-convert@2.0.1',
    'color-name@1.1.4',
    'has-flag@4.0.0',
    'supports-color@7.2.0',
  ].map(spec => {
    const [name = '', version = ''] = spec.split('@')
    return { name, version }
  })
  t.strictSame(dev.devOnly, { head: chalk })

  // chalk back to dependencies, its stored dev flags left as they were
  const prod = fixture('prod-to-dev/after.json')
  prod.edges['file~_d chalk'] = 'prod 4.1.2 ~npm~chalk@4.1.2'
  t.strictSame(
    diff(projectRoot, fixture('prod-to-dev/after.json'), prod)
      .devOnly,
    { base: chalk },
    'whatever the stored flags say',
  )
})
