import type { DepID } from '@vltpkg/dep-id'
import {
  importerPath,
  lockfileImporterIDs,
} from '../lockfile/load-standalone.ts'
import { LOCKFILE_NODE_FIELDS } from '../lockfile/types.ts'
import type { LockfileData } from '../lockfile/types.ts'
import { byCodeUnit } from './identity.ts'
import type {
  ContentField,
  LockfileDiff,
  Unclassified,
} from './types.ts'

/** the slots each content field is read from */
const SLOTS_OF: Record<
  ContentField,
  (typeof LOCKFILE_NODE_FIELDS)[number][]
> = {
  dev: ['flags'],
  optional: ['flags'],
  flags: ['flags'],
  format: ['flags', 'resolved'],
  origin: ['resolved'],
  resolved: ['resolved'],
  commit: ['resolved'],
  name: ['name'],
  integrity: ['integrity'],
  location: ['location'],
  platform: ['platform'],
  bins: ['bins'],
  typeTarget: ['typeTarget'],
}

/**
 * Compares two parsed lockfiles record by record, whatever the order
 * of their keys: the top-level keys, every option entry, node ids and
 * each slot of their tuples, importers and edges. `differs` comes from
 * this comparison alone. A difference that `claimed` does not say an
 * entry of the result names is listed in `unclassified`, with its raw
 * values, sorted by `kind`, then `key`.
 */
export const complete = (
  base: LockfileData,
  head: LockfileData,
  absent: { base: boolean; head: boolean },
  claimed: (d: Unclassified) => boolean = () => false,
): { differs: boolean; unclassified: Unclassified[] } => {
  let differs = absent.base !== absent.head
  const unclassified: Unclassified[] = []
  const differ = (
    kind: Unclassified['kind'],
    key: string,
    a: unknown,
    b: unknown,
  ) => {
    differs = true
    const d: Unclassified = { kind, key }
    if (a !== undefined) d.base = raw(a)
    if (b !== undefined) d.head = raw(b)
    if (!claimed(d)) unclassified.push(d)
  }

  const baseTop = base as Record<string, unknown>
  const headTop = head as Record<string, unknown>
  for (const key of unionKeys(Object.keys(base), Object.keys(head))) {
    if (key === 'options' || key === 'nodes' || key === 'edges')
      continue
    const a = own(baseTop, key)
    const b = own(headTop, key)
    if (stable(a) !== stable(b)) differ('lockfile', key, a, b)
  }

  const baseOptions = flatOptions(base.options)
  const headOptions = flatOptions(head.options)
  for (const [path, { key }] of new Map([
    ...baseOptions,
    ...headOptions,
  ])) {
    const a = baseOptions.get(path)?.value
    const b = headOptions.get(path)?.value
    if (stable(a) !== stable(b)) differ('option', key, a, b)
  }

  const baseNodes = base.nodes as Record<string, unknown[]>
  const headNodes = head.nodes as Record<string, unknown[]>
  for (const id of unionKeys(
    Object.keys(baseNodes),
    Object.keys(headNodes),
  )) {
    const a = own(baseNodes, id)
    const b = own(headNodes, id)
    if (!a || !b) {
      differ('node', id, a && 'present', b && 'present')
      continue
    }
    // a `null` slot loads as a missing one, and writing a later slot
    // pads the ones before it with `null`
    let padding = false
    let other = false
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      const u = a[i]
      const v = b[i]
      if (u === v || stable(u) === stable(v)) continue
      if ((u ?? null) === null && (v ?? null) === null) {
        padding = true
      } else {
        other = true
        const slot = LOCKFILE_NODE_FIELDS[i] ?? `slot ${i}`
        differ('tuple', `${id} ${slot}`, u, v)
      }
    }
    if (padding && !other) differ('tuple', `${id} padding`, a, b)
  }

  // a lockfile that is not there has no importers, not even a root
  const baseImporters = new Set<string>(
    absent.base ? [] : lockfileImporterIDs(base),
  )
  const headImporters = new Set<string>(
    absent.head ? [] : lockfileImporterIDs(head),
  )
  for (const id of unionKeys(baseImporters, headImporters)) {
    const a = baseImporters.has(id)
    const b = headImporters.has(id)
    if (a !== b) {
      differ(
        'importer',
        id,
        a ? 'present' : undefined,
        b ? 'present' : undefined,
      )
    }
  }

  const baseEdges = base.edges as Record<string, string>
  const headEdges = head.edges as Record<string, string>
  for (const key of unionKeys(
    Object.keys(baseEdges),
    Object.keys(headEdges),
  )) {
    const a = own(baseEdges, key)
    const b = own(headEdges, key)
    if (a !== b) differ('edge', key, a, b)
  }

  unclassified.sort(
    (x, y) =>
      byCodeUnit(x.kind, y.kind) ||
      byCodeUnit(x.key, y.key) ||
      // two option paths can join to the same key
      byCodeUnit(JSON.stringify(x), JSON.stringify(y)),
  )
  return { differs, unclassified }
}

/**
 * The differences that the `options`, `workspaces` and `content`
 * entries of a result name, as the `claimed` argument of
 * {@link complete}:
 * - an option entry: the entry with that section, key and values
 * - an importer on one side: its added, removed or moved entry
 * - an edge of an added or removed importer: a slot of that name on
 *   the entry; of a moved one: the edge of the same name, with the
 *   same value, at its other path
 * - a tuple slot of an id on both sides: a content member with that
 *   id, of a field read from that slot
 */
export const claimsOf = (
  base: LockfileData,
  head: LockfileData,
  absent: { base: boolean; head: boolean },
  {
    options,
    workspaces,
    content,
  }: Pick<LockfileDiff, 'options' | 'workspaces' | 'content'>,
) => {
  const slots = new Set<string>()
  for (const { field, members } of content) {
    for (const { id } of members) {
      for (const slot of SLOTS_OF[field]) slots.add(`${id} ${slot}`)
    }
  }

  const claims = new Set<string>()
  const claim = (
    kind: Unclassified['kind'],
    key: string,
    a?: string,
    b?: string,
  ) => claims.add(JSON.stringify([kind, key, a, b]))

  for (const { section, key, from, to } of options) {
    claim(
      'option',
      key === undefined ? section : `${section} ${key}`,
      from,
      to,
    )
  }

  const baseIDs = new Set(
    absent.base ? [] : lockfileImporterIDs(base),
  )
  const headIDs = new Set(
    absent.head ? [] : lockfileImporterIDs(head),
  )
  const baseOnly = oneSided(base, baseIDs, headIDs)
  const headOnly = oneSided(head, headIDs, baseIDs)
  for (const w of workspaces) {
    if (w.change === 'moved') {
      const xs = baseOnly.get(w.from) ?? []
      const ys = headOnly.get(w.to) ?? []
      for (const x of xs) claim('importer', x.id, 'present')
      for (const y of ys)
        claim('importer', y.id, undefined, 'present')
      for (const x of xs) {
        for (const y of ys) {
          for (const [name, value] of x.edges) {
            if (y.edges.get(name) !== value) continue
            claim('edge', `${x.id} ${name}`, value)
            claim('edge', `${y.id} ${name}`, undefined, value)
          }
        }
      }
      continue
    }
    const names = new Set(w.slots.map(s => s.name))
    const onBase = w.change === 'removed'
    const sides = (v: string) =>
      onBase ? ([v, undefined] as const) : ([undefined, v] as const)
    const xs = (onBase ? baseOnly : headOnly).get(w.path) ?? []
    for (const x of xs) {
      claim('importer', x.id, ...sides('present'))
      for (const [name, value] of x.edges) {
        if (names.has(name)) {
          claim('edge', `${x.id} ${name}`, ...sides(value))
        }
      }
    }
  }

  return (d: Unclassified) =>
    (d.kind === 'tuple' && slots.has(d.key)) ||
    claims.has(JSON.stringify([d.kind, d.key, d.base, d.head]))
}

/** the importers of one side that the other has not, by path */
const oneSided = (
  data: LockfileData,
  mine: Set<DepID>,
  theirs: Set<DepID>,
) => {
  const byID = new Map<string, Map<string, string>>()
  const byPath = new Map<
    string,
    { id: string; edges: Map<string, string> }[]
  >()
  for (const id of mine) {
    if (theirs.has(id)) continue
    const edges = new Map<string, string>()
    byID.set(id, edges)
    const path = importerPath(id)
    byPath.set(path, [...(byPath.get(path) ?? []), { id, edges }])
  }
  for (const [key, value] of Object.entries(
    data.edges as Record<string, string>,
  )) {
    const space = key.indexOf(' ')
    byID.get(key.slice(0, space))?.set(key.slice(space + 1), value)
  }
  return byPath
}

/** JSON with the keys of every object sorted */
export const stable = (v: unknown): string | undefined =>
  JSON.stringify(v, (_, o: unknown) =>
    isRecord(o) ?
      Object.fromEntries(
        Object.entries(o).sort(([a], [b]) => byCodeUnit(a, b)),
      )
    : o,
  )

/** a string as it is, anything else as JSON */
const raw = (v: unknown) =>
  typeof v === 'string' ? v : String(stable(v))

const isRecord = (o: unknown): o is Record<string, unknown> =>
  !!o && typeof o === 'object' && !Array.isArray(o)

const own = <T>(o: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(o, key) ? o[key] : undefined

const unionKeys = (a: Iterable<string>, b: Iterable<string>) =>
  new Set([...a, ...b])

/**
 * Every option entry by its path: a section, an entry of a record
 * section, or a dependency of a catalog in `catalogs`. An empty record
 * is an entry of its own. `key` joins the path with spaces, as
 * `OptionsChange` names an entry.
 */
const flatOptions = (options: object) => {
  const flat = new Map<string, { key: string; value: unknown }>()
  const walk = (path: string[], value: unknown, depth: number) => {
    const entries =
      depth > 0 && isRecord(value) ? Object.entries(value) : []
    if (!entries.length) {
      flat.set(JSON.stringify(path), { key: path.join(' '), value })
    }
    for (const [k, v] of entries) walk([...path, k], v, depth - 1)
  }
  for (const [section, value] of Object.entries(options)) {
    walk([section], value, section === 'catalogs' ? 2 : 1)
  }
  return flat
}
