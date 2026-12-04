import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import type { Test } from 'tap'
import type { DepID } from '@vltpkg/dep-id'
import {
  diffContent,
  tarball,
} from '../../src/lockfile-diff/content.ts'
import { loadStandalone } from '../../src/lockfile/load-standalone.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

type Nodes = Record<string, unknown[]>

const fixture = (path: string) =>
  JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, '../fixtures/lockfile-diff', path),
      'utf8',
    ),
  ) as LockfileData

const content = (t: Test, base: LockfileData, head: LockfileData) => {
  const projectRoot = t.testdir()
  return diffContent(
    { data: base, graph: loadStandalone(base, { projectRoot }) },
    { data: head, graph: loadStandalone(head, { projectRoot }) },
  )
}

/** the content changes from a fixture to a copy of it after `edit` */
const edited = (
  t: Test,
  path: string,
  edit: (nodes: Nodes) => void,
) => {
  const head = fixture(path)
  edit(head.nodes)
  return content(t, fixture(path), head)
}

const npm = 'https://registry.vlt.io/upstream/npm/'
const minimist = '~npm~minimist@1.2.8'
const mkdirp = '~npm~mkdirp@0.5.6'
const nanoid = '~npm~nanoid@2.1.11'
const refs = {
  [minimist]: { name: 'minimist', version: '1.2.8', id: minimist },
  [mkdirp]: { name: 'mkdirp', version: '0.5.6', id: mkdirp },
  [nanoid]: { name: 'nanoid', version: '2.1.11', id: nanoid },
}
const bins = 'bin-map-changes/before.json'

t.test('an integrity replaced at the same version', async t => {
  const debug = '~npm~debug@4.3.7'
  const to = `sha512-${'A'.repeat(86)}==`
  t.strictSame(
    edited(t, 'upgrade-patch/after.json', nodes => {
      nodes[debug]![2] = to
    }),
    [
      {
        field: 'integrity',
        change: 'changed',
        members: [
          {
            name: 'debug',
            version: '4.3.7',
            id: debug,
            from: 'sha512-uPp5DdMDW4y+Y/UOKkISSUpDJk+Wswqw8c+lfT/+M7wyW1/kmYy6Hzskf7xpBselkKn7/poC7w+n8zf2pKgEQQ==',
            to,
          },
        ],
      },
    ],
  )
})

t.test('a registry move is one group per cause', async t => {
  const base = fixture('registry-moved/before.json')
  const head = fixture('registry-moved/after-relock.json')
  const ansi = '~npm~ansi-styles@4.3.0'
  const chalk = '~npm~chalk@4.1.2'
  const members = [
    { name: 'ansi-styles', version: '4.3.0', id: ansi },
    { name: 'chalk', version: '4.1.2', id: chalk },
  ]
  const result = content(t, base, head)
  t.strictSame(result, [
    {
      field: 'format',
      change: 'changed',
      from: 'tar.br',
      to: 'tgz',
      members,
    },
    {
      field: 'integrity',
      change: 'changed',
      members: [
        {
          ...members[0],
          from: base.nodes[ansi]?.[2],
          to: head.nodes[ansi]?.[2],
        },
        {
          ...members[1],
          from: base.nodes[chalk]?.[2],
          to: head.nodes[chalk]?.[2],
        },
      ],
    },
    {
      field: 'origin',
      change: 'changed',
      from: npm,
      to: 'https://registry.npmjs.org/',
      members,
    },
  ])

  const reversed = (data: LockfileData) => ({
    ...data,
    nodes: Object.fromEntries(Object.entries(data.nodes).reverse()),
  })
  t.equal(
    JSON.stringify(content(t, reversed(base), reversed(head))),
    JSON.stringify(result),
    'members by id, whatever the order of the records',
  )
})

t.test('a git pin moved at the same id', async t => {
  const git = 'git~github_cnpm+abbrev-js~v4.0.0'
  const path = 'gitdep/gitdep-added.json'
  const [, , integrity, url] = fixture(path).nodes[git]!
  const from = '1f9876814876b6a2b24d72639bd55a2c9ff2763d'
  const to = '7dad0ef8d3f10af8ebd462c3853b73247b5c00d5'
  const moved = `https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/${to}`
  const other =
    'sha512-C25dU/tOOQctivf9JwXqSUn/b7tulFyi3v675PzS731KlfEd3K/6V30kwkQCoihKb5NM6XyYoKzzyx2D4QM/Cw=='
  const ref = {
    kind: 'git',
    name: 'github:npm/abbrev-js',
    version: 'v4.0.0',
    id: git,
  }
  t.strictSame(
    edited(t, path, nodes => {
      nodes[git]![2] = other
      nodes[git]![3] = moved
    }),
    [
      {
        field: 'commit',
        change: 'changed',
        members: [{ ...ref, from, to }],
      },
      {
        field: 'integrity',
        change: 'changed',
        members: [{ ...ref, from: integrity, to: other }],
      },
      {
        field: 'resolved',
        change: 'changed',
        members: [{ ...ref, from: url, to: moved }],
      },
    ],
    'named by its committish, the commit is a change',
  )
  t.strictSame(
    edited(t, path, nodes => {
      nodes[git]![2] = other
    }),
    [
      {
        field: 'integrity',
        change: 'changed',
        members: [
          { ...ref, version: from, from: integrity, to: other },
        ],
      },
    ],
    'at the commit it is locked to on both sides',
  )
})

t.test('bins', async t => {
  t.strictSame(
    edited(t, bins, nodes => {
      nodes[mkdirp]![8] = { mkdirp: './bin/cmd.js' }
      nodes[nanoid] = [
        ...nodes[nanoid]!,
        null,
        null,
        null,
        null,
        { nanoid: 'bin/nanoid.cjs' },
      ]
      // a path that is not a string is compared as it is
      nodes[minimist] = [
        ...nodes[minimist]!,
        null,
        null,
        null,
        null,
        { x: 1 },
      ]
    }),
    [
      {
        field: 'bins',
        change: 'added',
        members: [
          { ...refs[minimist], to: { x: 1 } },
          { ...refs[nanoid], to: { nanoid: 'bin/nanoid.cjs' } },
        ],
      },
      {
        field: 'bins',
        change: 'changed',
        storedOnly: true,
        members: [
          {
            ...refs[mkdirp],
            from: { mkdirp: 'bin/cmd.js' },
            to: { mkdirp: './bin/cmd.js' },
          },
        ],
      },
    ],
  )
})

t.test('location and platform', async t => {
  const result = edited(t, bins, nodes => {
    nodes[minimist] = [
      ...nodes[minimist]!,
      './node_modules/.vlt/x',
      null,
      null,
      { os: ['linux'], cpu: ['x64'] },
    ]
  })
  t.strictSame(result, [
    {
      field: 'location',
      change: 'added',
      members: [{ ...refs[minimist], to: './node_modules/.vlt/x' }],
    },
    {
      field: 'platform',
      change: 'added',
      members: [
        { ...refs[minimist], to: { cpu: ['x64'], os: ['linux'] } },
      ],
    },
  ])
  t.equal(
    JSON.stringify(result[1]?.members[0]?.to),
    '{"cpu":["x64"],"os":["linux"]}',
    'keys sorted',
  )
})

t.test('typeTarget', async t => {
  const types = '~npm~@types+node@22.0.0'
  const base = fixture(bins)
  const nodes = base.nodes as Nodes
  nodes[types] = [0, '@types/node']
  const head = structuredClone(base)
  const pad = [null, null, null, null, null, null]
  const headNodes = head.nodes as Nodes
  headNodes[types] = [0, '@types/node', null, null, ...pad, 'node']
  headNodes[nanoid] = [...headNodes[nanoid]!, ...pad, 'x']
  t.strictSame(content(t, base, head), [
    {
      field: 'typeTarget',
      change: 'added',
      members: [{ ...refs[nanoid], to: 'x' }],
    },
    {
      field: 'typeTarget',
      change: 'added',
      storedOnly: true,
      members: [
        {
          name: '@types/node',
          version: '22.0.0',
          id: types,
          to: 'node',
        },
      ],
    },
  ])
})

t.test('resolved', async t => {
  const url = (name: string, version: string, ext: string) =>
    `${npm}${name}/-/${name}-${version}.${ext}`
  t.strictSame(
    edited(t, bins, nodes => {
      // rebuilt as it was stored
      nodes[minimist] = nodes[minimist]!.slice(0, 3)
      nodes[mkdirp]![3] = url('mkdirp', '0.5.6-1', 'tar.br')
      // an extension the format bit does not name
      nodes[nanoid]![3] = url('nanoid', '2.1.11', 'tar.br')
    }),
    [
      {
        field: 'resolved',
        change: 'changed',
        members: [
          {
            ...refs[mkdirp],
            from: url('mkdirp', '0.5.6', 'tar.br'),
            to: url('mkdirp', '0.5.6-1', 'tar.br'),
          },
          {
            ...refs[nanoid],
            from: url('nanoid', '2.1.11', 'tgz'),
            to: url('nanoid', '2.1.11', 'tar.br'),
          },
        ],
      },
      {
        field: 'resolved',
        change: 'removed',
        storedOnly: true,
        members: [
          {
            ...refs[minimist],
            from: url('minimist', '1.2.8', 'tar.br'),
          },
        ],
      },
    ],
  )
  const moved = 'https://s.example/nanoid/-/nanoid-2.1.11.tar.gz'
  t.strictSame(
    edited(t, bins, nodes => {
      nodes[nanoid]![3] = moved
    }),
    [
      {
        field: 'origin',
        change: 'changed',
        from: npm,
        to: 'https://s.example/',
        members: [refs[nanoid]],
      },
      {
        field: 'resolved',
        change: 'changed',
        members: [
          {
            ...refs[nanoid],
            from: url('nanoid', '2.1.11', 'tgz'),
            to: moved,
          },
        ],
      },
    ],
    'another extension of the same format, with an origin move',
  )
})

t.test('flags', async t => {
  t.strictSame(
    edited(t, bins, nodes => {
      nodes[mkdirp]![0] = 6
      nodes[nanoid]![0] = 9
      nodes[minimist]![0] = 0
    }),
    [
      {
        field: 'dev',
        change: 'changed',
        from: false,
        to: true,
        members: [refs[mkdirp]],
      },
      {
        field: 'flags',
        change: 'changed',
        from: 0,
        to: 9,
        members: [refs[nanoid]],
      },
      {
        field: 'format',
        change: 'changed',
        from: 'tar.br',
        to: 'tgz',
        members: [refs[minimist]],
      },
      {
        field: 'optional',
        change: 'changed',
        from: false,
        to: true,
        members: [refs[nanoid]],
      },
    ],
    'dev, optional, the Brotli bit and an unknown bit',
  )
  t.strictSame(
    edited(t, bins, nodes => {
      nodes[minimist]![0] = '4'
    }),
    [
      {
        field: 'flags',
        change: 'changed',
        from: 4,
        to: '4',
        members: [refs[minimist]],
      },
    ],
    'flags that are not a number',
  )
  t.strictSame(
    edited(t, bins, nodes => {
      nodes[mkdirp]![0] = 4294967302
    }),
    [
      {
        field: 'dev',
        change: 'changed',
        from: false,
        to: true,
        members: [refs[mkdirp]],
      },
      {
        field: 'flags',
        change: 'changed',
        from: 4,
        to: 4294967302,
        members: [refs[mkdirp]],
      },
    ],
    'an unknown bit above bit 31 next to a known one',
  )
  const base = fixture(bins)
  const head = fixture(bins)
  ;(base.nodes as Nodes)[mkdirp]![0] = 6
  ;(head.nodes as Nodes)[nanoid]![0] = 2
  t.strictSame(
    content(t, base, head),
    [
      {
        field: 'dev',
        change: 'changed',
        from: false,
        to: true,
        members: [refs[nanoid]],
      },
      {
        field: 'dev',
        change: 'changed',
        from: true,
        to: false,
        members: [refs[mkdirp]],
      },
    ],
    'groups of one field and change in value order',
  )
})

t.test('the stored name', async t => {
  t.strictSame(
    edited(t, bins, nodes => {
      nodes[nanoid]![1] = 'nano-id'
    }),
    [
      {
        field: 'name',
        change: 'changed',
        members: [{ ...refs[nanoid], from: 'nanoid', to: 'nano-id' }],
      },
    ],
  )
})

t.test('two instances compared under other ids', async t => {
  const path = 'format-drift/before.json'
  const projectRoot = t.testdir()
  const side = (data: LockfileData) => ({
    data,
    graph: loadStandalone(data, { projectRoot }),
  })
  const reg = '~https_c++registry.npmjs.org+~'
  const types = `${reg}@types+minimist@1.2.5`
  const use = `${reg}use-sync-external-store@1.2.0`
  const base = side(fixture(path))
  const head = side(fixture(path))
  head.data.nodes[types]![2] = 'sha512-b=='
  const node = (s: typeof base, id: string) =>
    s.graph.nodes.get(id as DepID)!
  t.match(
    diffContent(base, head, [
      {
        base: node(base, use),
        head: node(head, use),
        changes: [
          { field: 'integrity', from: 'sha512-a==', to: 'x' },
        ],
      },
    ]),
    [
      {
        field: 'integrity',
        change: 'changed',
        members: [
          { name: '@types/minimist', id: types, to: 'sha512-b==' },
          {
            name: 'use-sync-external-store',
            version: '1.2.0',
            base: use,
            head: use,
            from: 'sha512-a==',
            to: 'x',
          },
        ],
      },
    ],
  )
})

t.test('nothing to compare', async t => {
  t.strictSame(
    edited(t, bins, () => {}),
    [],
    'the same records',
  )
  t.strictSame(
    edited(t, bins, nodes => {
      delete nodes[nanoid]
    }),
    [],
    'an id on one side',
  )
  const root = (name: string) =>
    ({
      lockfileVersion: 1,
      options: {},
      nodes: { 'file~_d': [0, name] },
      edges: {},
    }) as LockfileData
  t.strictSame(
    content(t, root('a'), root('b')),
    [],
    'the record of an importer',
  )
})

t.test('tarball', async t => {
  t.strictSame(tarball(`${npm}@s/p/-/p-1.0.0.tgz`, '@s/p'), {
    origin: npm,
    file: '@s/p/-/p-1.0.0',
    format: 'tgz',
  })
  t.strictSame(
    tarball('https://r.example/@s%2fp/-/p-1.0.0.tar.br', '@s/p'),
    {
      origin: 'https://r.example/',
      file: '@s%2fp/-/p-1.0.0',
      format: 'tar.br',
    },
  )
  t.strictSame(
    tarball('https://r.example/@s%2Fp/-/p-1.0.0.tar.gz', '@s/p'),
    {
      origin: 'https://r.example/',
      file: '@s%2Fp/-/p-1.0.0',
      format: 'tgz',
    },
  )
  t.strictSame(tarball('https://r.example/files/p.zip', 'p'), {
    origin: 'https://r.example/files/',
    file: 'p.zip',
    format: undefined,
  })
})
