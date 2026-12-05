// Properties of lockfileDiff() on every fixture pair, checked against
// comparisons that share no code with the model.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import t from 'tap'
import { splitDepID } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { complete } from '../../src/lockfile-diff/complete.ts'
import { lockfileDiff } from '../../src/lockfile-diff/index.ts'
import { redactResult } from '../../src/lockfile-diff/redact.ts'
import type {
  LockfileDiff,
  LockfileSide,
  Unclassified,
} from '../../src/lockfile-diff/types.ts'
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
  ...[
    'add-prod-dep',
    'remove-prod-dep',
    'upgrade-patch',
    'upgrade-minor',
    'upgrade-major',
    'downgrade-major',
    'downgrade-patch',
    'transitive-only-update',
    'transitive-only-relock',
    'multi-version-two-to-three',
    'multi-version-converge',
    'peer-set-rekey-single',
    'peer-set-rekey-workspaces',
    'vltpkg-f9956d13',
    'vltpkg-v1.0.1-v1.9.0',
    'vltpkg-7b624ae1d',
    'prod-to-dev',
    'spec-range-only',
    'bin-map-changes',
  ].map((dir): [string, string] => [
    `${dir}/before.json`,
    `${dir}/after.json`,
  ]),
  ...[
    ['npm-alias', 'before', 'alias-added'],
    ['npm-alias', 'alias-added', 'alias-retargeted'],
    ['npm-alias', 'alias-retargeted', 'alias-version-moved'],
    ['file-link-remote', 'before', 'file-added'],
    ['file-link-remote', 'file-added', 'link-added'],
    ['file-link-remote', 'link-added', 'remote-added'],
    ['file-link-remote', 'remote-added', 'remote-moved'],
    ['file-link-remote', 'remote-moved', 'file-to-link'],
    ['peer-set-rekey-workspaces', 'after', 'split'],
    ['peer-variants-regrouped', 'before', 'after'],
    ['peer-variants-regrouped', 'after', 'regrouped'],
    ['peer-variants-regrouped', 'regrouped', 'merged'],
    ['optional-platform-packages', 'before', 'esbuild-added'],
    ['optional-platform-packages', 'esbuild-added', 'esbuild-bumped'],
    // removing esbuild gives back the lockfile it was added to
    ['optional-platform-packages', 'esbuild-bumped', 'before'],
  ].map(([dir, a, b]): [string, string] => [
    `${dir}/${a}.json`,
    `${dir}/${b}.json`,
  ]),
]

const read = (path: string | null): LockfileData =>
  path ?
    (JSON.parse(
      readFileSync(resolve(fixtures, path), 'utf8'),
    ) as LockfileData)
  : { lockfileVersion: 1, options: {}, nodes: {}, edges: {} }

const side = (data: LockfileData): LockfileSide => ({
  data,
  graph: loadStandalone(data, { projectRoot: fixtures }),
})

const run = (
  [a, b]: [string | null, string | null],
  base = side(read(a)),
  head = side(read(b)),
) =>
  lockfileDiff(base, head, {
    base: { kind: 'file', arg: a ?? '', absent: !a },
    head: { kind: 'file', arg: b ?? '', absent: !b },
  })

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

t.test('every difference is named by an entry', async t => {
  for (const pair of PAIRS) {
    t.strictSame(run(pair).unclassified, [], `${pair[0]} ${pair[1]}`)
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
            side(shuffleKeys(read(a), seed)),
            side(shuffleKeys(read(b), seed + 100)),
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
  ['up', 'down'],
  ['down', 'up'],
])

/** the values that name a side or a direction */
const SWAPPED_VALUES = new Set(['change', 'on', 'direction', 'side'])

/**
 * base and head swapped everywhere, and what came and went; a
 * consumer's version and the one it `was` trade places
 */
const mirror = (v: unknown, key?: string): unknown =>
  Array.isArray(v) ?
    v.map(x =>
      mirror(
        key === 'consumers' && 'was' in x ?
          { ...x, version: x.was, was: x.version }
        : x,
      ),
    )
  : v && typeof v === 'object' ?
    Object.fromEntries(
      Object.entries(v).map(([k, x]) => [
        swapped.get(k) ?? k,
        mirror(x, k),
      ]),
    )
  : key && SWAPPED_VALUES.has(key) ? (swapped.get(String(v)) ?? v)
  : v

/**
 * What the mirror is compared on. A pairing by name is one-way (the new
 * version inside the caret range of the old one), and so is a
 * consumer's range that the new version is `outside` of: each name
 * pairing is counted as a removal and an addition instead, also in
 * what the edit it hangs under brings. What the records of a version
 * new on head say is told for head only.
 */
const symmetric = (result: LockfileDiff) => {
  const r = structuredClone(result)
  r.origins = []
  r.inconsistencies = r.inconsistencies.filter(
    i => i.kind !== 'artifact',
  )
  for (const p of r.packages) {
    for (const v of p.versions ?? []) delete v.artifact
    const named = p.replacements?.filter(x => x.pairedBy === 'name')
    if (named?.length) {
      r.totals.changed -= named.length
      r.totals.added += named.length
      r.totals.removed += named.length
      for (const { on, version, via } of p.versions ?? []) {
        const end = named.some(x =>
          on === 'base' ? x.from === version : x.to === version,
        )
        if (!end || !via?.edit) continue
        for (const d of r.dependencies) {
          const s = on === 'base' ? d.from : d.to
          if (
            d.name === via.name &&
            s?.target?.version === via.version
          ) {
            d.brings[on === 'base' ? 'removed' : 'added']++
          }
        }
      }
      p.replacements = p.replacements?.filter(
        x => x.pairedBy !== 'name',
      )
      if (!p.replacements?.length) delete p.replacements
    }
    for (const m of p.moves ?? []) {
      for (const c of m.consumers ?? []) delete c.outside
    }
  }
  return r
}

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

t.test('what the edits bring is no more than the totals', async t => {
  for (const pair of PAIRS) {
    const result = run(pair)
    // entries with the same name and target bring the same
    const sum = (side: 'from' | 'to', count: 'added' | 'removed') => {
      const brings = new Map<string, number>()
      for (const d of result.dependencies) {
        const target = d[side]?.target
        if (target)
          brings.set(`${d.name} ${target.version}`, d.brings[count])
      }
      return [...brings.values()].reduce((a, b) => a + b, 0)
    }
    t.ok(
      sum('to', 'added') <= result.totals.added,
      `${pair[0]} ${pair[1]}`,
    )
    t.ok(
      sum('from', 'removed') <= result.totals.removed,
      `${pair[0]} ${pair[1]}`,
    )
  }
})

t.test('swapped sides give the mirror', async t => {
  for (const pair of PAIRS) {
    const [a, b] = pair
    t.strictSame(
      canonical(symmetric(run([b, a]))),
      canonical(mirror(symmetric(run(pair))) as object),
      `${a} ${b}`,
    )
  }
})

/** a tuple without the `null` slots that pad its end, keys sorted */
const record = (tuple: readonly unknown[] = []) => {
  const slots = [...tuple]
  while (slots.at(-1) === null) slots.pop()
  return canonicalJSON(slots)
}

t.test('re-keyed versions hold the same records', async t => {
  let rekeyed = 0
  for (const pair of PAIRS) {
    const [a, b] = pair
    const base = read(a)
    const head = read(b)
    const bag = (
      data: LockfileData,
      other: LockfileData,
      ids: DepID[] = [],
    ) =>
      ids
        .filter(id => !Object.hasOwn(other.nodes, id))
        .map(id => record(data.nodes[id]))
        .sort()
    for (const p of run(pair).packages) {
      for (const version of p.rekeyed ?? []) {
        rekeyed++
        const v = p.versions?.find(v => v.version === version)
        t.strictSame(
          bag(base, head, v?.base),
          bag(head, base, v?.head),
          `${a} ${b}: ${p.name}@${version}`,
        )
      }
    }
  }
  t.ok(rekeyed, 'some versions are re-keyed')
})

t.test(
  'name@version on head minus base is added minus removed',
  async t => {
    /** registry ids by name@version, any other id as it is */
    const units = (data: LockfileData) =>
      new Set(
        Object.keys(data.nodes).map(id => {
          const [type, , second] = splitDepID(id)
          return type === 'registry' ? second : id
        }),
      ).size
    for (const pair of PAIRS) {
      const [a, b] = pair
      const { added, removed } = run(pair).totals
      t.equal(
        units(read(b)) - units(read(a)),
        added - removed,
        `${a} ${b}`,
      )
    }
  },
)

/** the 21 kinds of single edit to a lockfile */
const EDITS = [
  'integrity',
  'resolved',
  'flag dev',
  'flag optional',
  'flag format',
  'flag unknown',
  'platform',
  'bins',
  'typeTarget',
  'location',
  'edge type',
  'edge spec',
  'edge target',
  'edge add',
  'edge drop',
  'node add',
  'node drop',
  'option add',
  'option change',
  'importer add',
  'importer drop',
] as const

const FLAG_BITS = {
  'flag optional': 1,
  'flag dev': 2,
  'flag format': 4,
  'flag unknown': 8,
} as const

const isImporterID = (id: string) =>
  id.startsWith('file~') || id.startsWith('workspace~')

/**
 * Applies one edit of a kind to a lockfile, in place, at a record that
 * `pick` chooses. Returns the marker string it wrote, if any, or
 * `false` when the lockfile has nothing to apply it to.
 */
const applyEdit = (
  data: LockfileData,
  kind: (typeof EDITS)[number],
  marker: string,
  pick: <T>(list: T[]) => T,
): string | undefined | false => {
  const nodes = data.nodes as Record<string, unknown[]>
  const edges = data.edges as Record<string, string>
  const options = data.options as Record<string, unknown>
  const keys = Object.keys(edges)
  const sources = new Set(keys.map(k => k.slice(0, k.indexOf(' '))))
  const ids = Object.keys(nodes).filter(id => !isImporterID(id))
  if (!ids.length || !keys.length) return false
  const record = nodes[pick(ids)]!
  switch (kind) {
    case 'edge type':
    case 'edge spec':
    case 'edge target': {
      const key = pick(keys)
      const [type, ...rest] = edges[key]!.split(' ')
      const to = rest.pop()!
      edges[key] =
        kind === 'edge type' ?
          `${type === 'prod' ? 'dev' : 'prod'} ${rest.join(' ')} ${to}`
        : kind === 'edge spec' ? `${type} ^9.9.9-${marker} ${to}`
        : `${type} ${rest.join(' ')} ${pick(ids.filter(id => id !== to))}`
      return kind === 'edge spec' ? marker : undefined
    }
    case 'edge add': {
      const from = pick([
        ...ids,
        ...[...sources].filter(isImporterID),
      ])
      edges[`${from} ${marker}`] = `prod ^1.0.0 ${pick(ids)}`
      return marker
    }
    case 'edge drop':
      delete edges[pick(keys)]
      return undefined
    case 'node add':
      nodes[`~npm~${marker}@1.0.0`] = [
        0,
        marker,
        `sha512-${marker}==`,
      ]
      edges[`${pick(ids)} ${marker}`] =
        `prod ^1.0.0 ~npm~${marker}@1.0.0`
      return marker
    case 'node drop': {
      // a package nothing hangs under, so the lockfile still loads
      const leaves = ids.filter(id => !sources.has(id))
      if (!leaves.length) return false
      delete nodes[pick(leaves)]
      return undefined
    }
    case 'option add':
      options.registries = {
        ...(options.registries as object),
        [marker]: `https://${marker}.example/`,
      }
      return marker
    case 'option change':
      options.registry = `https://${marker}.example/`
      return marker
    case 'importer add':
      edges[`workspace~packages+${marker} dep`] =
        `prod ^1.0.0 ${pick(ids)}`
      return marker
    case 'importer drop': {
      // one that nothing depends on: no other record names it
      const free = [...sources].filter(
        id =>
          id.startsWith('workspace~') &&
          !Object.values(edges).some(v => v.endsWith(` ${id}`)),
      )
      if (!free.length) return false
      const id = pick(free)
      for (const k of keys)
        if (k.startsWith(`${id} `)) delete edges[k]
      return undefined
    }
    case 'flag dev':
    case 'flag optional':
    case 'flag format':
    case 'flag unknown':
      record[0] = (Number(record[0]) | 0) ^ FLAG_BITS[kind]
      for (let i = 0; i < record.length; i++) record[i] ??= null
      return undefined
  }
  const slot = {
    integrity: [2, `sha512-${marker}==`],
    resolved: [3, `https://${marker}.example/pkg/-/pkg-1.0.0.tgz`],
    location: [4, `./node_modules/${marker}`],
    platform: [7, { os: [marker] }],
    bins: [8, { ...(record[8] as object), [marker]: 'x.js' }],
    typeTarget: [10, marker],
  } as const
  const [i, value] = slot[kind]
  record[i] = value
  for (let j = 0; j < record.length; j++) record[j] ??= null
  return marker
}

t.test('a single edit to head is named in the result', async t => {
  // every kind of edit on every pair that changed, at a record a
  // seeded generator picks
  const changed = PAIRS.filter(
    ([a, b]) =>
      !!a && !!b && canonicalJSON(read(a)) !== canonicalJSON(read(b)),
  )
  const rnd = rng(1)
  const pick = <T>(list: T[]) =>
    list[Math.floor(rnd() * list.length)]!
  const unedited = changed.map(pair => JSON.stringify(run(pair)))
  let edited = 0
  for (const [i, kind] of EDITS.entries()) {
    for (const [j, pair] of changed.entries()) {
      const [a, b] = pair
      const base = read(a)
      const head = read(b)
      const marker = `edit${i}x${j}x`
      const written = applyEdit(head, kind, marker, pick)
      if (written === false) continue
      let sides: [LockfileSide, LockfileSide]
      try {
        sides = [side(base), side(head)]
      } catch {
        // an edit the loader refuses is not a lockfile to compare
        continue
      }
      const result = run(pair, ...sides)
      edited++
      const json = JSON.stringify(result)
      const at = `${a} ${b}: ${kind}`
      t.equal(
        result.differs,
        canonicalJSON(base) !== canonicalJSON(head),
        `${at}, differs`,
      )
      t.strictSame(result.unclassified, [], `${at}, unclassified`)
      if (result.differs) {
        t.not(json, unedited[j], `${at}, named`)
      }
      if (written) t.ok(json.includes(written), `${at}, marker`)
    }
  }
  t.ok(
    edited > EDITS.length * changed.length * 0.9,
    'most edits apply',
  )
})
