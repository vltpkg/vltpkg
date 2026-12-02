import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { optionsDiff } from '../../src/lockfile-diff/options.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

const fixture = (path: string) =>
  JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, '../fixtures/lockfile-diff', path),
      'utf8',
    ),
  ) as LockfileData

const lock = (options: Record<string, unknown>) => ({
  lockfileVersion: 1,
  options,
  nodes: {},
  edges: {},
})

const diff = (
  a: Record<string, unknown>,
  b: Record<string, unknown>,
) => optionsDiff(lock(a), lock(b))

t.test(
  'registries moved to the public mirror (vltpkg 5efc8dbac)',
  async t => {
    t.strictSame(
      optionsDiff(
        fixture('vltpkg-5efc8dbac/before.json'),
        fixture('vltpkg-5efc8dbac/after.json'),
      ),
      [
        {
          section: 'registries',
          key: 'npm',
          from: 'https://registry.npmjs.org/',
        },
        {
          section: 'registry',
          from: 'https://registry.npmjs.org/',
          to: 'https://registry.vlt.io/upstream/npm/',
        },
      ],
    )
  },
)

t.test('catalog entries', async t => {
  t.strictSame(
    optionsDiff(
      fixture('catalog/before.json'),
      fixture('catalog/after.json'),
    ),
    [{ section: 'catalog', key: 'ms', from: '2.1.2', to: '2.1.3' }],
  )
  t.strictSame(
    optionsDiff(
      fixture('catalog/after.json'),
      fixture('catalog/unused-entry-added.json'),
    ),
    [{ section: 'catalog', key: 'mri', to: '1.2.0' }],
    'an entry nothing uses',
  )
  t.strictSame(
    diff(
      { catalogs: { tools: { foo: '^1.0.0' } } },
      { catalogs: { tools: { foo: '^2.0.0', bar: '1.0.0' } } },
    ),
    [
      { section: 'catalogs', key: 'tools bar', to: '1.0.0' },
      {
        section: 'catalogs',
        key: 'tools foo',
        from: '^1.0.0',
        to: '^2.0.0',
      },
    ],
    'a named catalog',
  )
})

t.test('a modifier added, changed and removed', async t => {
  const before = fixture('modifiers/before.json')
  const after = fixture('modifiers/after.json')
  const changed = fixture('modifiers/modifier-changed.json')
  const key = '#supports-color'
  t.strictSame(optionsDiff(before, after), [
    { section: 'modifiers', key, to: '7.1.0' },
  ])
  t.strictSame(optionsDiff(after, changed), [
    { section: 'modifiers', key, from: '7.1.0', to: '7.0.0' },
  ])
  // removing the modifier gave back the lockfile it started from
  t.strictSame(optionsDiff(changed, before), [
    { section: 'modifiers', key, from: '7.0.0' },
  ])
})

t.test('a scoped registry added', async t => {
  t.strictSame(
    optionsDiff(
      fixture('scoped-registry-added/before.json'),
      fixture('scoped-registry-added/after-relock.json'),
    ),
    [
      {
        section: 'scoped-registries',
        key: '@types',
        to: 'https://registry.npmjs.org/',
      },
    ],
  )
})

t.test('entries are compared as stored', async t => {
  t.strictSame(
    diff(
      {},
      {
        registries: { npm: 'https://registry.vlt.io/upstream/npm/' },
      },
    ),
    [
      {
        section: 'registries',
        key: 'npm',
        to: 'https://registry.vlt.io/upstream/npm/',
      },
    ],
    'a built-in default is an entry',
  )
  t.strictSame(
    diff(
      { registry: 'https://a.example/', catalog: { b: '1', a: '1' } },
      { catalog: { a: '2', b: '2' }, registry: 'https://b.example/' },
    ),
    [
      { section: 'catalog', key: 'a', from: '1', to: '2' },
      { section: 'catalog', key: 'b', from: '1', to: '2' },
      {
        section: 'registry',
        from: 'https://a.example/',
        to: 'https://b.example/',
      },
    ],
    'sorted by section, then entry',
  )
  t.strictSame(
    diff(
      { catalog: { a: '1', b: '2' }, registry: 'x' },
      { registry: 'x', catalog: { b: '2', a: '1' } },
    ),
    [],
    'key order is not a change',
  )
})

t.test('values that are not text', async t => {
  t.strictSame(
    diff(
      {
        registry: null,
        catalogs: { a: null, b: 'x', c: { foo: '1' } },
        registries: { x: 1, y: 'https://y.example/' },
        'git-hosts': ['a'],
        'jsr-registries': 'x',
      },
      {
        catalogs: null,
        registries: { x: 2 },
        'jsr-registries': { jsr: 'y' },
      },
    ),
    [
      { section: 'catalogs', key: 'c foo', from: '1' },
      { section: 'registries', key: 'y', from: 'https://y.example/' },
    ],
    'no entry for them, and no error',
  )
})
