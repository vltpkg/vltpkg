import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import {
  claimsOf,
  complete,
} from '../../src/lockfile-diff/complete.ts'
import type {
  LockfileDiff,
  PackageChange,
} from '../../src/lockfile-diff/types.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

const root = joinDepIDTuple(['file', '.'])
const foo = joinDepIDTuple(['registry', 'npm', 'foo@1.0.0'])
const bar = joinDepIDTuple(['registry', 'npm', 'bar@1.0.0'])

const lock = (o: Record<string, unknown> = {}) =>
  ({
    lockfileVersion: 1,
    options: {},
    nodes: {},
    edges: {},
    ...o,
  }) as LockfileData

const both = { base: false, head: false }

const diff = (
  a: Record<string, unknown>,
  b: Record<string, unknown>,
  absent = both,
) => complete(lock(a), lock(b), absent)

t.test('the same lockfile', async t => {
  const data = {
    options: { registry: 'https://r.example/' },
    nodes: { [foo]: [0, 'foo'] },
    edges: { [`${root} foo`]: `prod ^1.0.0 ${foo}` },
  }
  t.strictSame(diff(data, data), { differs: false, unclassified: [] })
})

t.test('top-level keys', async t => {
  t.strictSame(
    diff({ extra: { a: 1, b: [2] } }, { extra: { b: [2], a: 1 } }),
    { differs: false, unclassified: [] },
    'key order does not count',
  )
  t.strictSame(diff({ extra: { a: 1 }, gone: 'x' }, { extra: 'y' }), {
    differs: true,
    unclassified: [
      { kind: 'lockfile', key: 'extra', base: '{"a":1}', head: 'y' },
      { kind: 'lockfile', key: 'gone', base: 'x' },
    ],
  })
})

t.test('options', async t => {
  t.strictSame(
    diff(
      {
        options: {
          registry: 'https://a.example/',
          registries: { npm: 'https://a.example/', x: 'https://x/' },
          catalogs: { tools: { foo: '^1.0.0', bar: '^1.0.0' } },
          'git-hosts': { gh: { a: 1, b: 2 } },
          catalog: {},
        },
      },
      {
        options: {
          registry: 'https://b.example/',
          registries: { x: 'https://x/', npm: 'https://b.example/' },
          catalogs: { tools: { bar: '^1.0.0', foo: '^2.0.0' } },
          'git-hosts': { gh: { b: 2, a: 1 } },
        },
      },
    ),
    {
      differs: true,
      unclassified: [
        { kind: 'option', key: 'catalog', base: '{}' },
        {
          kind: 'option',
          key: 'catalogs tools foo',
          base: '^1.0.0',
          head: '^2.0.0',
        },
        {
          kind: 'option',
          key: 'registries npm',
          base: 'https://a.example/',
          head: 'https://b.example/',
        },
        {
          kind: 'option',
          key: 'registry',
          base: 'https://a.example/',
          head: 'https://b.example/',
        },
      ],
    },
  )
  t.strictSame(
    diff(
      { options: { catalogs: { a: {} } } },
      { options: { catalogs: { b: {} } } },
    ).unclassified,
    [
      { kind: 'option', key: 'catalogs a', base: '{}' },
      { kind: 'option', key: 'catalogs b', head: '{}' },
    ],
    'empty catalogs',
  )
  t.strictSame(
    diff(
      { options: { catalogs: { 'x y': { z: '1' } } } },
      { options: { catalogs: { x: { 'y z': '1' } } } },
    ).unclassified,
    [
      { kind: 'option', key: 'catalogs x y z', base: '1' },
      { kind: 'option', key: 'catalogs x y z', head: '1' },
    ],
    'two paths with the same key are two entries',
  )
})

t.test('node ids on one side', async t => {
  t.strictSame(
    diff({ nodes: { [foo]: [0, 'foo'] } }, { nodes: { [bar]: [0] } }),
    {
      differs: true,
      unclassified: [
        { kind: 'node', key: bar, head: 'present' },
        { kind: 'node', key: foo, base: 'present' },
      ],
    },
  )
})

t.test('tuple slots', async t => {
  const slots = (a: unknown[], b: unknown[]) =>
    diff({ nodes: { [foo]: a } }, { nodes: { [foo]: b } })
  t.strictSame(
    slots([0, 'foo', 'sha512-a'], [0, 'foo', 'sha512-b']),
    {
      differs: true,
      unclassified: [
        {
          kind: 'tuple',
          key: `${foo} integrity`,
          base: 'sha512-a',
          head: 'sha512-b',
        },
      ],
    },
  )
  t.strictSame(
    slots(
      [0, 'foo', null, null, null, { name: 'foo', version: '1.0.0' }],
      [0, 'foo', null, null, null, { version: '1.0.0', name: 'foo' }],
    ),
    { differs: false, unclassified: [] },
    'objects compared whatever their key order',
  )
  t.strictSame(
    slots(
      [0, 'foo', null, null, null, { name: 'foo', version: '1.0.0' }],
      [0, 'foo', null, null, null, { name: 'foo', version: '1.0.1' }],
    ).unclassified,
    [
      {
        kind: 'tuple',
        key: `${foo} manifest`,
        base: '{"name":"foo","version":"1.0.0"}',
        head: '{"name":"foo","version":"1.0.1"}',
      },
    ],
    'a slot by its name',
  )
  t.strictSame(
    slots([0, 'foo', null, null], [0, 'foo']),
    {
      differs: true,
      unclassified: [
        {
          kind: 'tuple',
          key: `${foo} padding`,
          base: '[0,"foo",null,null]',
          head: '[0,"foo"]',
        },
      ],
    },
    'null slots against missing ones',
  )
  t.strictSame(
    slots([0, 'foo', null, null], [0, 'foo', 'sha512-b']),
    {
      differs: true,
      unclassified: [
        {
          kind: 'tuple',
          key: `${foo} integrity`,
          base: 'null',
          head: 'sha512-b',
        },
      ],
    },
    'padding next to a changed slot',
  )
  t.strictSame(
    slots(
      [1],
      [
        1,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        { x: 1 },
      ],
    ).unclassified,
    [{ kind: 'tuple', key: `${foo} slot 11`, head: '{"x":1}' }],
    'a slot past the last known one',
  )
})

t.test('importers', async t => {
  const ws = joinDepIDTuple(['workspace', 'packages/a'])
  t.strictSame(
    diff(
      { edges: { [`${root} foo`]: `prod ^1.0.0 ${foo}` } },
      {
        edges: {
          [`${root} foo`]: `prod ^1.0.0 ${foo}`,
          [`${ws} foo`]: `prod ^1.0.0 ${foo}`,
        },
      },
    ).unclassified,
    [
      { kind: 'edge', key: `${ws} foo`, head: `prod ^1.0.0 ${foo}` },
      { kind: 'importer', key: ws, head: 'present' },
    ],
  )
  t.strictSame(
    diff({}, {}, { base: true, head: false }),
    {
      differs: true,
      unclassified: [
        { kind: 'importer', key: root, head: 'present' },
      ],
    },
    'an absent side has no root',
  )
  t.strictSame(
    diff({}, {}, { base: false, head: true }).unclassified,
    [{ kind: 'importer', key: root, base: 'present' }],
  )
  t.strictSame(
    diff({}, {}, { base: true, head: true }),
    { differs: false, unclassified: [] },
    'two absent sides',
  )
})

t.test('edges', async t => {
  t.strictSame(
    diff(
      {
        edges: {
          [`${root} a`]: `prod ^1.0.0 ${foo}`,
          [`${root} c`]: `prod ^1.0.0 ${foo}`,
        },
      },
      {
        edges: {
          [`${root} a`]: `prod ^1.0.1 ${foo}`,
          [`${root} B`]: `dev ^1.0.0 ${bar}`,
        },
      },
    ).unclassified,
    [
      { kind: 'edge', key: `${root} B`, head: `dev ^1.0.0 ${bar}` },
      {
        kind: 'edge',
        key: `${root} a`,
        base: `prod ^1.0.0 ${foo}`,
        head: `prod ^1.0.1 ${foo}`,
      },
      { kind: 'edge', key: `${root} c`, base: `prod ^1.0.0 ${foo}` },
    ],
    'sorted by code unit',
  )
})

t.test('claimed differences are not listed', async t => {
  const seen: string[] = []
  t.strictSame(
    complete(
      lock({
        nodes: { [foo]: [0] },
        edges: { [`${root} foo`]: `prod ^1.0.0 ${foo}` },
      }),
      lock(),
      both,
      d => {
        seen.push(d.key)
        return d.kind === 'edge'
      },
    ),
    {
      differs: true,
      unclassified: [{ kind: 'node', key: foo, base: 'present' }],
    },
  )
  t.strictSame(seen, [foo, `${root} foo`])
})

t.test('what options and workspaces entries claim', async t => {
  const ws = (path: string) => joinDepIDTuple(['workspace', path])
  const claimed = (
    a: Record<string, unknown>,
    b: Record<string, unknown>,
    entries: Partial<
      Pick<LockfileDiff, 'options' | 'workspaces' | 'content'>
    >,
    absent = both,
  ) =>
    complete(
      lock(a),
      lock(b),
      absent,
      claimsOf(lock(a), lock(b), absent, {
        importers: [],
        sets: [],
        dependencies: [],
        options: [],
        workspaces: [],
        content: [],
        packages: [],
        ...entries,
      }),
    ).unclassified

  const options = {
    options: {
      registry: 'https://a.example/',
      catalogs: { t: { foo: '1' } },
    },
  }
  const changed = {
    options: {
      registry: 'https://b.example/',
      catalogs: { t: { foo: '2' } },
    },
  }
  t.strictSame(
    claimed(options, changed, {
      options: [
        { section: 'catalogs', key: 't foo', from: '1', to: '2' },
        {
          section: 'registry',
          from: 'https://a.example/',
          to: 'https://b.example/',
        },
      ],
    }),
    [],
    'an option entry with its values',
  )
  t.strictSame(
    claimed(options, changed, {
      options: [
        { section: 'catalogs', key: 't foo', to: '2' },
        { section: 'registry', from: 'https://a.example/', to: 'x' },
      ],
    }).map(d => d.key),
    ['catalogs t foo', 'registry'],
    'not with other values',
  )

  const edge = `prod ^1.0.0 ${foo}`
  const added = {
    edges: {
      [`${ws('a')} foo`]: edge,
      [`${ws('a')} bar`]: `prod ^1.0.0 ${bar}`,
    },
  }
  const slot = {
    name: 'foo',
    type: 'prod' as const,
    spec: '^1.0.0',
    target: { name: 'foo', version: '1.0.0' },
  }
  t.strictSame(
    claimed({}, added, {
      workspaces: [{ change: 'added', path: 'a', slots: [slot] }],
    }),
    [
      {
        kind: 'edge',
        key: `${ws('a')} bar`,
        head: `prod ^1.0.0 ${bar}`,
      },
    ],
    'an added importer, and the edges its slots name',
  )
  t.strictSame(
    claimed(
      added,
      {},
      {
        workspaces: [{ change: 'removed', path: 'a', slots: [slot] }],
      },
    ),
    [
      {
        kind: 'edge',
        key: `${ws('a')} bar`,
        base: `prod ^1.0.0 ${bar}`,
      },
    ],
    'a removed one',
  )
  t.strictSame(
    claimed(
      added,
      {},
      {
        workspaces: [{ change: 'added', path: 'a', slots: [slot] }],
      },
    ).length,
    3,
    'not by an entry of the other side',
  )
  t.strictSame(
    claimed(
      {},
      {},
      {
        workspaces: [{ change: 'added', path: '.', slots: [] }],
      },
      { base: true, head: false },
    ),
    [],
    'the root of a lockfile that was not there',
  )

  const moved = {
    change: 'moved' as const,
    from: 'packages/c',
    to: 'libs/c',
    inferred: true as const,
    slots: [slot],
  }
  t.strictSame(
    claimed(
      {
        edges: {
          [`${ws('packages/c')} foo`]: edge,
          [`${ws('packages/c')} bar`]: `prod ^1.0.0 ${bar}`,
        },
      },
      {
        edges: {
          [`${ws('libs/c')} foo`]: edge,
          [`${ws('libs/c')} bar`]: `prod ^2.0.0 ${bar}`,
        },
      },
      { workspaces: [moved] },
    ),
    [
      {
        kind: 'edge',
        key: `${ws('libs/c')} bar`,
        head: `prod ^2.0.0 ${bar}`,
      },
      {
        kind: 'edge',
        key: `${ws('packages/c')} bar`,
        base: `prod ^1.0.0 ${bar}`,
      },
    ],
    'a moved importer, and the edges equal at its other path',
  )
  t.strictSame(
    claimed(added, {}, { workspaces: [moved] }).length,
    3,
    'not by a move between paths that have no importers',
  )
  t.strictSame(
    claimed(
      added,
      {},
      {
        workspaces: [{ change: 'removed', path: 'a', slots: [slot] }],
      },
      { base: false, head: true },
    ),
    [
      {
        kind: 'edge',
        key: `${ws('a')} bar`,
        base: `prod ^1.0.0 ${bar}`,
      },
      { kind: 'importer', key: root, base: 'present' },
    ],
    'the root of a lockfile that is gone has no entry here',
  )
})

t.test('what content entries claim', async t => {
  const claimed = (
    a: unknown[],
    b: unknown[],
    content: LockfileDiff['content'],
  ) => {
    const x = lock({ nodes: { [foo]: a, [bar]: a } })
    const y = lock({ nodes: { [foo]: b, [bar]: b } })
    return complete(
      x,
      y,
      both,
      claimsOf(x, y, both, {
        importers: [],
        sets: [],
        dependencies: [],
        options: [],
        workspaces: [],
        content,
        packages: [],
      }),
    ).unclassified.map(d => d.key)
  }
  const fooRef = { name: 'foo', version: '1.0.0', id: foo }
  const barRef = { name: 'bar', version: '1.0.0', id: bar }
  t.strictSame(
    claimed(
      [0, 'foo', 'sha512-a', null, null, { name: 'foo' }],
      [0, 'foo', 'sha512-b', null, null, { name: 'bar' }],
      [
        {
          field: 'integrity',
          change: 'changed',
          members: [{ ...fooRef, from: 'sha512-a', to: 'sha512-b' }],
        },
      ],
    ),
    [`${bar} integrity`, `${bar} manifest`, `${foo} manifest`],
    'the slot of a member, not the same slot at another id',
  )
  t.strictSame(
    claimed(
      [4, 'foo', null, 'https://r.example/foo/-/foo-1.0.0.tar.br'],
      [0, 'foo', null, 'https://r.example/foo/-/foo-1.0.0.tgz'],
      [
        {
          field: 'format',
          change: 'changed',
          from: 'tar.br',
          to: 'tgz',
          members: [fooRef, barRef],
        },
      ],
    ),
    [],
    'a format change claims the flags and the url',
  )
  t.strictSame(
    claimed(
      [0, 'foo', 'sha512-a'],
      [0, 'foo', 'sha512-b'],
      [
        {
          field: 'integrity',
          change: 'changed',
          members: [
            { name: 'foo', version: '1.0.0', base: foo, head: bar },
          ],
        },
      ],
    ),
    [`${bar} integrity`, `${foo} integrity`],
    'a member of two instances claims no slot of an id',
  )
})

t.test('what package entries claim', async t => {
  const id = (spec: string) =>
    joinDepIDTuple(['registry', 'npm', spec])
  const ms1 = id('ms@1.0.0')
  const ms2 = id('ms@2.0.0')
  const d1 = id('d@1.0.0')
  const d2 = id('d@1.1.0')
  const h1 = id('h@1.0.0')
  const h2 = id('h@1.1.0')
  const e = id('e@1.0.0')
  const f = id('f@1.0.0')
  const p = id('p@1.0.0')
  const q = id('q@1.0.0')
  const peer = (n: number) =>
    joinDepIDTuple(['registry', 'npm', 'foo@1.0.0', `peer.${n}`])
  const shared = {
    [e]: [0, 'e', null, 'https://r.example/e/-/e-1.0.0.tgz'],
    [f]: [0, 'f'],
    [p]: [0, 'p'],
    [q]: [0, 'q'],
    [peer(3)]: [0, 'foo'],
  }
  const lone = id('lone@1.0.0')
  const base = lock({
    options: { registry: 'https://a.example/' },
    nodes: {
      ...shared,
      [ms1]: [0, 'ms'],
      [d1]: [0, 'd'],
      [h1]: [0, 'h'],
      [peer(1)]: [0, 'foo'],
      [lone]: [0, 'lone'],
    },
    edges: {
      [`${ms1} same`]: `prod ^1 ${e}`,
      [`${ms1} spec`]: `prod ^1 ${e}`,
      [`${ms1} gone`]: `prod ^1 ${e}`,
      [`${ms1} d`]: `prod ^1 ${d1}`,
      [`${ms1} both`]: `prod ^1 ${d1}`,
      [`${ms1} other`]: `prod ^1 ${e}`,
      [`${ms1} wrong`]: `prod ^1 ${e}`,
      [`${ms1} typo`]: `prod ^1 ${e}`,
      [`${ms1} bad`]: 'garbage',
      [`${ms1} w`]: 'prod workspace:* workspace~a',
      [`${peer(1)} e`]: `prod ^1 ${e}`,
      [`${peer(1)} g`]: `prod ^1 ${e}`,
      [`${lone} e`]: `prod ^1 ${e}`,
      [`${p} foo`]: `prod * ${peer(1)}`,
      [`${p} d`]: `prod * ${d1}`,
      [`${q} d`]: `prod * ${d1}`,
      [`${p} h`]: `prod * ${h1}`,
      [`${p} spec`]: `prod ^1 ${e}`,
      [`${p} bad`]: 'garbage',
      [`${root} foo`]: `prod * ${peer(1)}`,
      [`${root} d`]: `prod * ${d1}`,
      [`${id('ghost@1.0.0')} foo`]: `prod * ${peer(1)}`,
      nospace: `prod * ${peer(1)}`,
    },
  })
  const head = lock({
    options: { registry: 'https://b.example/' },
    nodes: {
      ...shared,
      [ms2]: [0, 'ms'],
      [d2]: [0, 'd'],
      [h2]: [0, 'h'],
      [peer(2)]: [0, 'foo'],
    },
    edges: {
      [`${ms2} same`]: `prod ^1 ${e}`,
      [`${ms2} spec`]: `prod ^2 ${e}`,
      [`${ms2} new`]: 'optional ^1 MISSING',
      [`${ms2} d`]: `prod ^1 ${d2}`,
      [`${ms2} both`]: `prod ^2 ${d2}`,
      [`${ms2} other`]: `prod ^1 ${f}`,
      [`${ms2} wrong`]: `prod ^1 ${f}`,
      [`${ms2} typo`]: `prod ^2 ${e}`,
      [`${ms2} w`]: 'prod workspace:* workspace~a',
      [`${peer(2)} e`]: `prod ^1 ${e}`,
      [`${peer(3)} g`]: `prod ^1 ${e}`,
      [`${p} foo`]: `prod * ${peer(2)}`,
      [`${p} d`]: `prod * ${d2}`,
      [`${q} d`]: `prod * ${d2}`,
      [`${p} h`]: `prod * ${h2}`,
      [`${p} spec`]: `prod ^2 ${e}`,
      [`${p} bad`]: 'garbage too',
      [`${root} foo`]: `prod * ${peer(2)}`,
      [`${root} d`]: `prod * ${d2}`,
      [`${id('ghost@1.0.0')} foo`]: `prod * ${peer(2)}`,
      nospace: `prod * ${peer(2)}`,
    },
  })
  const full = (name: string, spec = '^1') => ({
    type: 'prod' as const,
    spec,
    target: { name, version: '1.0.0' },
  })
  const packages: LockfileDiff['packages'] = [
    // a move with no version entry to take its ids from
    { name: 'zz', moves: [{ from: '1.0.0', to: '2.0.0' }] },
    {
      name: 'd',
      versions: [
        { version: '1.0.0', on: 'base', base: [d1] },
        { version: '1.1.0', on: 'head', head: [d2] },
      ],
      moves: [
        {
          from: '1.0.0',
          to: '1.1.0',
          consumers: [
            { name: 'ms', version: '2.0.0', was: '1.0.0' },
            {
              name: 'ms',
              version: '2.0.0',
              was: '1.0.0',
              as: 'both',
            },
            { name: 'p', version: '1.0.0' },
          ],
        },
      ],
    },
    {
      name: 'foo',
      versions: [
        {
          version: '1.0.0',
          on: 'both',
          base: [peer(1), peer(3)],
          head: [peer(2), peer(3)],
        },
      ],
    },
    {
      name: 'h',
      versions: [
        { version: '1.0.0', on: 'base', base: [h1] },
        { version: '1.1.0', on: 'head', head: [h2] },
      ],
      moves: [
        {
          from: '1.0.0',
          to: '1.1.0',
          base: h1,
          head: h2,
          importers: 0,
        },
      ],
    },
    {
      name: 'ms',
      versions: [
        { version: '1.0.0', on: 'base', base: [ms1] },
        { version: '2.0.0', on: 'head', head: [ms2] },
      ],
      moves: [
        {
          from: '1.0.0',
          to: '2.0.0',
          dependencies: [
            {
              name: 'spec',
              from: { type: 'prod', spec: '^1' },
              to: { type: 'prod', spec: '^2' },
            },
            {
              name: 'both',
              from: { type: 'prod', spec: '^1' },
              to: { type: 'prod', spec: '^2' },
            },
            { name: 'gone', from: full('e') },
            {
              name: 'new',
              to: { type: 'optional', spec: '^1', unresolved: true },
            },
            { name: 'other', from: full('e'), to: full('f') },
            { name: 'wrong', from: full('e'), to: full('e') },
            {
              name: 'typo',
              from: { type: 'prod', spec: '^0' },
              to: { type: 'prod', spec: '^2' },
            },
          ],
        },
      ],
    },
  ]
  const claimed = (pkgs: LockfileDiff['packages']) =>
    complete(
      base,
      head,
      both,
      claimsOf(base, head, both, {
        importers: [],
        sets: [],
        dependencies: [],
        options: [],
        workspaces: [],
        content: [],
        packages: pkgs,
      }),
    ).unclassified.map(d => `${d.kind} ${d.key}`)

  t.strictSame(
    claimed(packages),
    [
      // a slot change that does not say what the record says
      `edge ${ms1} wrong`,
      `edge ${ms2} wrong`,
      `edge ${ms1} typo`,
      `edge ${ms2} typo`,
      // not an edge record
      'edge nospace',
      `edge ${ms1} bad`,
      `edge ${p} bad`,
      // nothing names the source
      `edge ${id('ghost@1.0.0')} foo`,
      `edge ${lone} e`,
      `node ${lone}`,
      // only an instance on both sides has the slot
      `edge ${peer(1)} g`,
      `edge ${peer(3)} g`,
      // a move that does not name the source
      `edge ${p} h`,
      `edge ${q} d`,
      // an importer's dependency at another version, and a spec edit
      `edge ${root} d`,
      `edge ${p} spec`,
      'option registry',
    ].sort(),
  )
  t.strictSame(
    claimed([]).filter(k => k.startsWith('node')),
    [d1, d2, h1, h2, lone, ms1, ms2, peer(1), peer(2)]
      .map(id => `node ${id}`)
      .sort(),
    'node ids are claimed by the version entry that lists them',
  )
})

t.test(
  'what dependency edits, retargets, slot lists and same-id changes claim',
  async t => {
    const id = (spec: string) =>
      joinDepIDTuple(['registry', 'npm', spec])
    const a = id('a@1.0.0')
    const b = id('b@1.0.0')
    const peer = (n: number) =>
      joinDepIDTuple(['registry', 'npm', 'c@1.0.0', `peer.${n}`])
    const old = id('old@1.0.0')
    const fresh = id('fresh@1.0.0')
    const w = joinDepIDTuple(['workspace', 'w'])
    const added = joinDepIDTuple(['workspace', 'new'])
    const shared = {
      [a]: [0, 'a'],
      [b]: [0, 'b'],
      [peer(1)]: [0, 'c'],
      [peer(2)]: [0, 'c'],
    }
    const base = lock({
      nodes: { ...shared, [old]: [0, 'old'] },
      edges: {
        [`${root} dep`]: `prod ^1 ${b}`,
        [`${root} wrongrow`]: `prod ^1 ${b}`,
        [`${root} wrongval`]: `prod ^1 ${b}`,
        [`${root} peer`]: `prod * ${peer(1)}`,
        [`${root} bad`]: 'garbage',
        [`${w} peer`]: `prod * ${peer(1)}`,
        [`${a} e`]: `prod ^1 ${b}`,
        [`${a} f`]: `prod ^1 ${b}`,
        [`${a} peer`]: `prod * ${peer(1)}`,
        [`${old} k`]: `prod ^1 ${b}`,
      },
    })
    const head = lock({
      nodes: { ...shared, [fresh]: [0, 'fresh'] },
      edges: {
        [`${root} dep`]: `prod ^1.1 ${b}`,
        [`${root} wrongrow`]: `prod ^2 ${b}`,
        [`${root} wrongval`]: `prod ^3 ${b}`,
        [`${root} peer`]: `prod * ${peer(2)}`,
        [`${root} bad`]: `prod * ${b}`,
        [`${root} added`]: `prod ^1 ${b}`,
        [`${w} peer`]: `prod * ${peer(2)}`,
        [`${added} x`]: `prod * ${b}`,
        [`${a} e`]: `prod ^2 ${b}`,
        [`${a} f`]: `prod ^2 ${b}`,
        [`${a} peer`]: `prod * ${peer(2)}`,
        [`${fresh} g`]: `prod ^1 ${b}`,
        [`${fresh} h`]: `prod ^1 ${b}`,
        [`${fresh} i`]: `prod * ${peer(2)}`,
        [`${fresh} j`]: `prod * ${peer(2)}`,
        [`${fresh} bad`]: 'garbage',
      },
    })
    const toB = (spec: string) => ({
      type: 'prod' as const,
      spec,
      target: { name: 'b', version: '1.0.0' },
    })
    const c = { name: 'c', version: '1.0.0' }
    const brings = { added: 0, removed: 0 }
    const result: Pick<LockfileDiff, 'dependencies' | 'packages'> = {
      dependencies: [
        { name: 'added', to: toB('^1'), importers: 0, brings },
        {
          name: 'dep',
          from: toB('^1'),
          to: toB('^1.1'),
          importers: 0,
          brings,
        },
        // another importer's edit
        {
          name: 'wrongrow',
          from: toB('^1'),
          to: toB('^2'),
          importers: 1,
          brings,
        },
        // not what the record says
        {
          name: 'wrongval',
          from: toB('^1'),
          to: toB('^4'),
          importers: 0,
          brings,
        },
      ],
      packages: [
        {
          name: 'a',
          dependencies: [
            {
              id: a,
              version: '1.0.0',
              changes: [
                {
                  name: 'e',
                  from: { type: 'prod', spec: '^1' },
                  to: { type: 'prod', spec: '^2' },
                },
              ],
            },
          ],
        },
        {
          name: 'c',
          retargets: [
            {
              from: '1.0.0',
              to: '1.0.0',
              base: peer(1),
              head: peer(2),
              consumers: [
                { name: 'a', version: '1.0.0', as: 'peer' },
              ],
            },
            {
              from: '1.0.0',
              to: '1.0.0',
              base: peer(1),
              head: peer(2),
              importers: 0,
            },
          ],
        },
        {
          name: 'fresh',
          versions: [
            {
              version: '1.0.0',
              on: 'head',
              head: [fresh],
              instances: [
                {
                  slots: [
                    { name: 'g', ...toB('^1') },
                    { name: 'h', ...toB('^9') },
                    {
                      name: 'i',
                      type: 'prod',
                      spec: '*',
                      target: c,
                      id: peer(1),
                    },
                    {
                      name: 'j',
                      type: 'prod',
                      spec: '*',
                      target: c,
                      id: peer(2),
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          name: 'old',
          versions: [
            {
              version: '1.0.0',
              on: 'base',
              base: [old],
              instances: [
                { ids: [old], slots: [{ name: 'k', ...toB('^1') }] },
              ],
            },
          ],
        },
        // a slot list of a side the entry has no ids for
        {
          name: 'zz',
          versions: [
            {
              version: '1.0.0',
              on: 'base',
              base: [id('zz@1.0.0')],
              instances: [{ side: 'head', slots: [] }],
            },
          ],
        },
      ],
    }
    const claimed = (
      r: Pick<LockfileDiff, 'dependencies' | 'packages'>,
    ) =>
      complete(
        base,
        head,
        both,
        claimsOf(base, head, both, {
          importers: ['.', 'new', 'w'],
          sets: [[0], [2]],
          options: [],
          workspaces: [],
          content: [],
          ...r,
        }),
      ).unclassified.map(d => `${d.kind} ${d.key}`)

    const left = [
      `edge ${root} wrongrow`,
      `edge ${root} wrongval`,
      // not an edge record
      `edge ${root} bad`,
      `edge ${fresh} bad`,
      // the retarget names another importer
      `edge ${w} peer`,
      // an importer on one side only, which no workspace entry names
      `edge ${added} x`,
      `importer ${added}`,
      `edge ${a} f`,
      // a slot list that says another spec or instance
      `edge ${fresh} h`,
      `edge ${fresh} i`,
    ]
    t.strictSame(claimed(result), left.sort())
    t.strictSame(
      claimed({ ...result, dependencies: [] }),
      [...left, `edge ${root} added`, `edge ${root} dep`].sort(),
      'the edits of an importer by their entries',
    )
    const without = (drop: (p: PackageChange) => PackageChange) =>
      claimed({ ...result, packages: result.packages.map(drop) })
    t.strictSame(
      without(({ dependencies: _, ...p }) => p),
      [...left, `edge ${a} e`].sort(),
      'the slots of an id on both sides by its entry',
    )
    t.strictSame(
      without(({ retargets: _, ...p }) => p),
      [...left, `edge ${a} peer`, `edge ${root} peer`].sort(),
      'another instance by a retarget',
    )
    t.strictSame(
      without(p => ({
        ...p,
        versions: p.versions?.map(({ instances: _, ...v }) => v),
      })),
      [
        ...left,
        `edge ${fresh} g`,
        `edge ${fresh} j`,
        `edge ${old} k`,
      ].sort(),
      'the slots of an instance compared with nothing by its list',
    )
  },
)
