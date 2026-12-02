import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type { LockfileData } from '@vltpkg/graph'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import {
  cmp,
  lockfileDiffText,
} from '../../../src/commands/diff/text.ts'

// properties of the static text on every pair of the lockfile diff
// fixtures, colour off

const fixtures = resolve(
  import.meta.dirname,
  '../../../../graph/test/fixtures/lockfile-diff',
)

const read = (dir: string, name: string) =>
  JSON.parse(
    readFileSync(resolve(fixtures, dir, name), 'utf8'),
  ) as LockfileData

/** each directory with two files or more: before, and after */
const pairs = readdirSync(fixtures)
  .sort(cmp)
  .flatMap(dir => {
    const files = readdirSync(resolve(fixtures, dir)).sort(cmp)
    const before =
      files.includes('before.json') ? 'before.json' : files[0]
    const after =
      files.find(f => f.startsWith('after')) ??
      files.find(f => f !== before)
    return before && after ?
        [{ dir, base: read(dir, before), head: read(dir, after) }]
      : []
  })

const texts = (base: LockfileData, head: LockfileData) => {
  const side = (data: LockfileData) => ({
    data,
    graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
  })
  const file = (arg: string) => ({
    kind: 'file' as const,
    arg,
    path: arg,
    absent: false,
  })
  const diff = lockfileDiff(side(base), side(head), {
    base: file('./base.json'),
    head: file('./head.json'),
  })
  return {
    text: lockfileDiffText(diff),
    all: lockfileDiffText(diff, { all: true }),
  }
}

/** mulberry32: the same edits on every run */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let x = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x
  return ((x ^ (x >>> 14)) >>> 0) / 4294967296
}

const KINDS = [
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

const isImporter = (id: string) =>
  id.startsWith('file~') || id.startsWith('workspace~')
/** a node id without what tells instances of one version apart */
const unit = (id: string) => id.split('~').slice(0, 3).join('~')

/**
 * One edit of `kind` to `data`, the record picked by `pick`. Returns
 * the string it wrote when the text must show it, `true` when it wrote
 * none, and nothing when the lockfile has no record to edit.
 */
const edit = (
  kind: (typeof KINDS)[number],
  base: LockfileData,
  data: LockfileData,
  pick: <T>(list: T[]) => T | undefined,
  m: string,
): string | true | undefined => {
  const nodes: Record<string, unknown[]> = data.nodes
  const edges: Record<string, string> = data.edges
  const ids = Object.keys(nodes)
  const keys = Object.keys(edges)
  const fromOf = (key: string) => key.slice(0, key.indexOf(' '))
  switch (kind) {
    case 'edge type':
    case 'edge spec':
    case 'edge target': {
      const key = pick(keys)
      const value = key && edges[key]
      if (!key || !value) return
      const [type = '', ...rest] = value.split(' ')
      let to = rest.pop() ?? ''
      let spec = rest.join(' ')
      let marker: string | true = true
      if (kind === 'edge type') {
        edges[key] =
          `${type === 'prod' ? 'dev' : 'prod'} ${spec} ${to}`
        return true
      }
      if (kind === 'edge spec') {
        spec = `^9.9.9-${m}`
        marker = m
      } else {
        const other = pick(ids.filter(i => i !== to))
        // the text names no instance ids: a new instance's dependency
        // moved to another instance of the same version is not in it
        if (
          !other ||
          (unit(other) === unit(to) && !(fromOf(key) in base.nodes))
        ) {
          return
        }
        to = other
      }
      edges[key] = `${type} ${spec} ${to}`
      return marker
    }
    case 'edge add': {
      const from = pick([
        ...ids,
        ...new Set(keys.map(fromOf).filter(isImporter)),
      ])
      const to = pick(ids)
      if (!from || !to) return
      edges[`${from} ${m}`] = `prod ^1.0.0 ${to}`
      return m
    }
    case 'edge drop': {
      const key = pick(keys)
      if (!key) return
      delete edges[key]
      return true
    }
    case 'node add': {
      const from = pick(ids)
      if (!from) return
      const id = `~npm~${m}@1.0.0`
      nodes[id] = [0, m, `sha512-${m}==`]
      edges[`${from} ${m}`] = `prod ^1.0.0 ${id}`
      return m
    }
    case 'node drop': {
      // a package nothing hangs under, so the lockfile still loads
      const sources = new Set(keys.map(fromOf))
      const id = pick(ids.filter(i => !sources.has(i)))
      if (!id) return
      delete nodes[id]
      return true
    }
    case 'option add':
      data.options.registries = {
        ...data.options.registries,
        [m]: `https://${m}.example/`,
      }
      return m
    case 'option change':
      data.options.registry = `https://${m}.example/`
      return m
    case 'importer add': {
      const to = pick(ids)
      if (!to) return
      edges[`workspace~packages+${m} dep`] = `prod ^1.0.0 ${to}`
      return m
    }
    case 'importer drop': {
      const id = pick([
        ...new Set(
          keys.map(fromOf).filter(i => i.startsWith('workspace~')),
        ),
      ])
      // only one that nothing depends on: the lockfile has no other
      // trace of it
      if (
        !id ||
        Object.values(edges).some(v => v.endsWith(` ${id}`))
      ) {
        return
      }
      for (const k of keys) if (fromOf(k) === id) delete edges[k]
      return true
    }
  }
  // a field of a record
  const t = pick(
    ids.filter(i => i.startsWith('~')).map(i => nodes[i]),
  )
  if (!t) return
  let marker: string | true = m
  if (kind === 'integrity') t[2] = `sha512-${m}==`
  else if (kind === 'resolved') {
    t[3] = `https://${m}.example/pkg/-/pkg-1.0.0.tgz`
  } else if (kind === 'platform') t[7] = { os: [m] }
  else if (kind === 'bins') t[8] = { ...Object(t[8]), [m]: 'x.js' }
  else if (kind === 'typeTarget') t[10] = m
  else if (kind === 'location') t[4] = `./node_modules/${m}`
  else {
    const bit =
      kind === 'flag dev' ? 2
      : kind === 'flag optional' ? 1
      : kind === 'flag format' ? 4
      : 8
    t[0] = (Number(t[0]) || 0) ^ bit
    marker = true
  }
  for (let i = 0; i < t.length; i++) t[i] ??= null
  return marker
}

t.test('a single edit is named in the --all text', async t => {
  const rnd = random(1)
  const pick = <T>(list: T[]) => list[Math.floor(rnd() * list.length)]
  let trials = 0
  let refused = 0
  const missed: string[] = []
  for (const { dir, base, head } of pairs) {
    const { all } = texts(base, head)
    for (const [n, kind] of KINDS.entries()) {
      const edited = structuredClone(head)
      const m = `edit${n}x`
      const marker = edit(kind, base, edited, pick, m)
      if (!marker) continue
      trials++
      let text: string
      try {
        text = texts(base, edited).all
      } catch {
        refused++
        continue
      }
      if (
        text === all ||
        (marker !== true && !text.includes(marker))
      ) {
        missed.push(`${dir}: ${kind}`)
      }
    }
  }
  t.strictSame(missed, [], 'every edit is named')
  t.ok(
    trials - refused > trials * 0.8,
    `most edits load: ${trials - refused} of ${trials}`,
  )
})

t.test('no ids, hashes, field names or project paths', async t => {
  const forbidden = [
    /(^|[\s"(,])(~[\w.+-]*~[^\s]+@|file~|workspace~|git~|remote~)/,
    /~peer\.|peer\.[0-9a-f]{8,}/,
    /\b(typeTarget|buildState|rawManifest|peerSetHash|pairedBy|withinCaret|releaseType|storedOnly|lockfileVersion)\b/,
  ]
  for (const { dir, base, head } of pairs) {
    for (const text of Object.values(texts(base, head))) {
      const lines = text
        .split('\n')
        .filter(
          line =>
            line.includes(fixtures) ||
            forbidden.some(r => r.test(line)),
        )
      t.strictSame(lines, [], dir)
    }
  }
})

t.test('control characters print as data', async t => {
  const bad = '\u{0}\u{7}\u{1b}[2J\u{9b}31m\u{202e}\u{200b}\r\n\u{7f}'
  const raw =
    /[\u{0}-\u{8}\u{b}\u{c}\u{e}-\u{1f}\u{7f}-\u{9f}\u{ad}\u{61c}\u{180e}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{feff}\u{fff9}-\u{fffb}\u{ffff}\u{e0000}-\u{e0fff}]/u
  let loaded = 0
  for (const { dir, base, head } of pairs) {
    const edited = structuredClone(head)
    const edges: Record<string, string> = edited.edges
    for (const [key, value] of Object.entries(edges)) {
      const [type = '', ...rest] = value.split(' ')
      const to = rest.pop() ?? ''
      const spec = rest.join(' ')
      // (a catalog or a workspace range that does not exist does not
      // load)
      if (/^(catalog|workspace):/.test(spec)) continue
      edges[key] = `${type} ${spec}${bad} ${to}`
    }
    for (const node of Object.values(edited.nodes)) {
      const t: unknown[] = node
      if (typeof t[2] === 'string') t[2] = `${t[2]}${bad}`
      if (typeof t[3] === 'string') t[3] = `${t[3]}${bad}`
      t[8] = { [`bin${bad}`]: `x${bad}.js` }
    }
    edited.options.registries = {
      ...edited.options.registries,
      [`r${bad}`]: `https://r.example/${bad}`,
    }
    let text: { text: string; all: string }
    try {
      text = texts(base, edited)
    } catch {
      continue
    }
    loaded++
    t.notOk(raw.test(text.all), `${dir}, all`)
    t.notOk(raw.test(text.text), dir)
  }
  t.equal(loaded, pairs.length, 'every pair loads')
})
