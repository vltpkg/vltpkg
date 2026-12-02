import { lockfileImporterIDs } from '../lockfile/load-standalone.ts'
import type { LockfileData } from '../lockfile/types.ts'
import type { Unclassified } from './types.ts'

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
        differ('tuple', `${id} slot ${i}`, u, v)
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

const byCodeUnit = (a: string, b: string) =>
  a < b ? -1
  : a > b ? 1
  : 0

/** JSON with the keys of every object sorted */
const stable = (v: unknown): string | undefined =>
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
