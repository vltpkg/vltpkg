// Properties of lockfileDiff() on every fixture pair, checked against
// comparisons that share no code with the model.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import t from 'tap'
import { complete } from '../../src/lockfile-diff/complete.ts'
import { lockfileDiff } from '../../src/lockfile-diff/index.ts'
import { redactResult } from '../../src/lockfile-diff/redact.ts'
import type { Unclassified } from '../../src/lockfile-diff/types.ts'
import {
  loadStandalone,
  lockfileImporterIDs,
} from '../../src/lockfile/load-standalone.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

const fixtures = resolve(
  import.meta.dirname,
  '../fixtures/lockfile-diff',
)

/** [base, head]: `null` is an absent side */
const PAIRS: [string | null, string | null][] = [
  [
    'reinstall-no-change/lockfile.json',
    'reinstall-no-change/lockfile.json',
  ],
  ['format-drift/before.json', 'format-drift/after.json'],
  [null, 'lockfile-added/first-lockfile.json'],
  ['vltpkg-e771c55ea/before.json', 'vltpkg-e771c55ea/after.json'],
  ['url-userinfo/before.json', 'url-userinfo/after.json'],
  ['registry-moved/before.json', 'registry-moved/after-relock.json'],
  ['vltpkg-a56616c7b/before.json', null],
  ['workspaces/ws-depends-on-ws.json', null],
  ['workspaces/before.json', 'workspaces/ws-added.json'],
  // adding a workspace with no dependencies left the lockfile as it was
  ['workspaces/ws-added.json', 'workspaces/ws-added.json'],
  ['workspaces/ws-renamed.json', 'workspaces/ws-moved.json'],
  ['workspaces/ws-moved.json', 'workspaces/ws-removed.json'],
  [
    'workspaces/before.json',
    'workspaces/ws-added-existing-deps.json',
  ],
  ['root-renamed/lockfile.json', 'root-renamed/lockfile.json'],
  ['modifiers/before.json', 'modifiers/after.json'],
  ['modifiers/after.json', 'modifiers/modifier-changed.json'],
  ['modifiers/modifier-changed.json', 'modifiers/before.json'],
  ['catalog/before.json', 'catalog/after.json'],
  ['catalog/after.json', 'catalog/unused-entry-added.json'],
  [
    'scoped-registry-added/before.json',
    'scoped-registry-added/after-relock.json',
  ],
  ['vltpkg-a56616c7b/before.json', 'vltpkg-a56616c7b/after.json'],
  ['vltpkg-5a05caac1/before.json', 'vltpkg-5a05caac1/after.json'],
  ['vltpkg-5efc8dbac/before.json', 'vltpkg-5efc8dbac/after.json'],
]

const read = (path: string | null): LockfileData =>
  path ?
    (JSON.parse(
      readFileSync(resolve(fixtures, path), 'utf8'),
    ) as LockfileData)
  : { lockfileVersion: 1, options: {}, nodes: {}, edges: {} }

const run = (
  [a, b]: [string | null, string | null],
  base = read(a),
  head = read(b),
) =>
  lockfileDiff(
    {
      data: base,
      graph: loadStandalone(base, { projectRoot: fixtures }),
    },
    {
      data: head,
      graph: loadStandalone(head, { projectRoot: fixtures }),
    },
    {
      base: { kind: 'file', arg: a ?? '', absent: !a },
      head: { kind: 'file', arg: b ?? '', absent: !b },
    },
  )

const byJSON = (a: unknown, b: unknown) => {
  const x = JSON.stringify(a)
  const y = JSON.stringify(b)
  return (
    x < y ? -1
    : x > y ? 1
    : 0
  )
}

/** the same value with the keys of every object sorted */
const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys)
  : v && typeof v === 'object' ?
    Object.fromEntries(
      Object.keys(v)
        .sort()
        .map(k => [k, sortKeys((v as Record<string, unknown>)[k])]),
    )
  : v

const canonicalJSON = (v: unknown) => JSON.stringify(sortKeys(v))

const keys = (a: object, b: object) =>
  new Set([...Object.keys(a), ...Object.keys(b)])

/** what differs, as `<kind> <key>` of the record it is in */
const records = (
  base: LockfileData,
  head: LockfileData,
  absent: { base: boolean; head: boolean },
) => {
  const found = new Set<string>()
  const compare = (kind: string, a: object, b: object) => {
    const x = a as Record<string, unknown>
    const y = b as Record<string, unknown>
    for (const key of keys(x, y)) {
      if (canonicalJSON(x[key]) !== canonicalJSON(y[key])) {
        found.add(`${kind} ${key}`)
      }
    }
  }
  const top = (data: LockfileData) =>
    Object.fromEntries(
      Object.entries(data).filter(
        ([k]) => !['options', 'nodes', 'edges'].includes(k),
      ),
    )
  compare('lockfile', top(base), top(head))
  compare('option', base.options, head.options)
  compare('node', base.nodes, head.nodes)
  compare('edge', base.edges, head.edges)
  const importers = (data: LockfileData, isAbsent: boolean) =>
    new Set<string>(isAbsent ? [] : lockfileImporterIDs(data))
  const a = importers(base, absent.base)
  const b = importers(head, absent.head)
  for (const id of new Set([...a, ...b])) {
    if (a.has(id) !== b.has(id)) found.add(`importer ${id}`)
  }
  return found
}

const recordOf = (d: Unclassified) =>
  d.kind === 'option' ? `option ${d.key.split(' ')[0]}`
  : d.kind === 'tuple' ? `node ${d.key.split(' ')[0]}`
  : `${d.kind} ${d.key}`

t.test('differs is whether the files differ', async t => {
  for (const pair of PAIRS) {
    const [a, b] = pair
    t.equal(
      run(pair).differs,
      canonicalJSON(read(a)) !== canonicalJSON(read(b)) || !a !== !b,
      `${a} ${b}`,
    )
  }
})

t.test('every differing record is listed', async t => {
  for (const pair of PAIRS) {
    const [a, b] = pair
    const absent = { base: !a, head: !b }
    const expected = records(read(a), read(b), absent)
    const listed = complete(read(a), read(b), absent).unclassified
    t.strictSame(
      [...new Set(listed.map(recordOf))].sort(),
      [...expected].sort(),
      `${a} ${b}`,
    )
    const redacted = new Set([...expected].map(r => redactResult(r)))
    for (const d of run(pair).unclassified) {
      t.ok(redacted.has(recordOf(d)), `${a} ${b}: ${recordOf(d)}`)
    }
  }
})

/** a small seeded generator (mulberry32) */
const rng = (seed: number) => {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let r = s
    r = Math.imul(r ^ (r >>> 15), r | 1)
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61)
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

/** the keys of every object in another order; arrays keep theirs */
const shuffleKeys = (data: LockfileData, seed: number) => {
  const rnd = rng(seed)
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk)
    if (!v || typeof v !== 'object') return v
    const entries = Object.entries(v)
    for (let i = entries.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1))
      ;[entries[i], entries[j]] = [entries[j]!, entries[i]!]
    }
    return Object.fromEntries(entries.map(([k, x]) => [k, walk(x)]))
  }
  return walk(data) as LockfileData
}

t.test('key order does not change the result', async t => {
  for (const pair of PAIRS) {
    const [a, b] = pair
    const json = JSON.stringify(run(pair))
    for (const seed of [1, 2, 3]) {
      t.equal(
        JSON.stringify(
          run(
            pair,
            shuffleKeys(read(a), seed),
            shuffleKeys(read(b), seed + 100),
          ),
        ),
        json,
        `${a} ${b} seed ${seed}`,
      )
    }
  }
})

t.test('the locale does not change the result', async t => {
  const src = (path: string) =>
    JSON.stringify(
      pathToFileURL(resolve(import.meta.dirname, '../../src', path))
        .href,
    )
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import { readFileSync } from 'node:fs'
const { loadStandalone } = await import(${src('lockfile/load-standalone.ts')})
const { lockfileDiff } = await import(${src('lockfile-diff/index.ts')})
const projectRoot = ${JSON.stringify(fixtures)}
const read = path => path ?
  JSON.parse(readFileSync(projectRoot + '/' + path, 'utf8'))
  : { lockfileVersion: 1, options: {}, nodes: {}, edges: {} }
const results = JSON.parse(readFileSync(0, 'utf8')).map(([a, b]) => {
  const base = read(a)
  const head = read(b)
  return lockfileDiff(
    { data: base, graph: loadStandalone(base, { projectRoot }) },
    { data: head, graph: loadStandalone(head, { projectRoot }) },
    {
      base: { kind: 'file', arg: a ?? '', absent: !a },
      head: { kind: 'file', arg: b ?? '', absent: !b },
    },
  )
})
process.stdout.write(JSON.stringify({
  locale: Intl.DateTimeFormat().resolvedOptions().locale,
  json: JSON.stringify(results),
}))`,
    ],
    {
      input: JSON.stringify(PAIRS),
      encoding: 'utf8',
      env: {
        ...process.env,
        LC_ALL: 'cs_CZ.UTF-8',
        LANG: 'cs_CZ.UTF-8',
      },
    },
  )
  t.equal(child.status, 0, child.stderr)
  const { locale, json } = JSON.parse(child.stdout) as {
    locale: string
    json: string
  }
  // Windows ignores LC_ALL
  if (locale === Intl.DateTimeFormat().resolvedOptions().locale) {
    t.pass(`the locale is ${locale} in both`)
    return
  }
  t.equal(json, JSON.stringify(PAIRS.map(pair => run(pair))))
})

const swapped = new Map([
  ['base', 'head'],
  ['head', 'base'],
  ['from', 'to'],
  ['to', 'from'],
  ['added', 'removed'],
  ['removed', 'added'],
])

/** base and head swapped everywhere, and what came and went */
const mirror = (v: unknown, key?: string): unknown =>
  Array.isArray(v) ? v.map(x => mirror(x))
  : v && typeof v === 'object' ?
    Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        swapped.get(k) ?? k,
        mirror(x, k),
      ]),
    )
  : key === 'change' ? (swapped.get(String(v)) ?? v)
  : v

/**
 * Every array sorted by the JSON of its items and every object by key,
 * but the order of the top-level `importers`.
 */
const canonical = (result: object) => {
  const walk = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(walk).sort(byJSON)
    : v && typeof v === 'object' ?
      Object.fromEntries(
        Object.keys(v)
          .sort()
          .map(k => [k, walk((v as Record<string, unknown>)[k])]),
      )
    : v
  return {
    ...(walk(result) as object),
    importers: (result as { importers: unknown }).importers,
  }
}

t.test('swapped sides give the mirror', async t => {
  for (const pair of PAIRS) {
    const [a, b] = pair
    t.strictSame(
      canonical(run([b, a])),
      canonical(mirror(run(pair)) as object),
      `${a} ${b}`,
    )
  }
})
