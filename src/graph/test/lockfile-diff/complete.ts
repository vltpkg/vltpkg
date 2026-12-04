import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import {
  claimsOf,
  complete,
} from '../../src/lockfile-diff/complete.ts'
import type { LockfileDiff } from '../../src/lockfile-diff/types.ts'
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
        options: [],
        workspaces: [],
        content: [],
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
      claimsOf(x, y, both, { options: [], workspaces: [], content }),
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
})
