import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import { complete } from '../../src/lockfile-diff/complete.ts'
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
          key: `${foo} slot 2`,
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
          key: `${foo} slot 2`,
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
