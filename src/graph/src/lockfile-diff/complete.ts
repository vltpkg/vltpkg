import type { DepID } from '@vltpkg/dep-id'
import {
  importerPath,
  lockfileImporterIDs,
} from '../lockfile/load-standalone.ts'
import { LOCKFILE_NODE_FIELDS } from '../lockfile/types.ts'
import type { LockfileData, LockfileNode } from '../lockfile/types.ts'
import { byCodeUnit, identityOfID } from './identity.ts'
import type { Identity } from './identity.ts'
import type {
  ContentField,
  DependencyChange,
  ListedSlot,
  LockfileDiff,
  SlotChange,
  SlotMove,
  SlotSide,
  Unclassified,
  VersionEntry,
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
 * - what the `dependencies` and `packages` entries name, see
 *   {@link packageClaims}
 */
export const claimsOf = (
  base: LockfileData,
  head: LockfileData,
  absent: { base: boolean; head: boolean },
  {
    importers,
    sets,
    options,
    workspaces,
    dependencies,
    content,
    packages,
  }: Pick<
    LockfileDiff,
    | 'importers'
    | 'sets'
    | 'options'
    | 'workspaces'
    | 'dependencies'
    | 'content'
    | 'packages'
  >,
) => {
  const slots = new Set<string>()
  for (const { field, members } of content) {
    for (const m of members) {
      if (!('id' in m)) continue
      for (const slot of SLOTS_OF[field]) slots.add(`${m.id} ${slot}`)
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

  const named = packageClaims(
    { base, head },
    { base: baseIDs, head: headIDs },
    { importers, sets, dependencies, packages },
  )
  return (d: Unclassified) =>
    (d.kind === 'tuple' && slots.has(d.key)) ||
    claims.has(JSON.stringify([d.kind, d.key, d.base, d.head])) ||
    named(d)
}

/** an edge record's value taken apart */
type RawSlot = { type: string; spec: string; to: string }

/** `null` for a value that is not an edge record */
const slotOf = (value: string | undefined) => {
  if (value === undefined) return undefined
  const first = value.indexOf(' ')
  const last = value.lastIndexOf(' ')
  return first < 1 || last <= first ?
      null
    : {
        type: value.slice(0, first),
        spec: value.slice(first + 1, last),
        to: value.slice(last + 1),
      }
}

/** two edge records with the same type and spec */
const sameSpec = (a: RawSlot, b: RawSlot) =>
  a.type === b.type && a.spec === b.spec

type Sides<T> = { base: T; head: T }

/**
 * The differences that `dependencies` and `packages` entries name:
 * - a node id on one side: the version entry that lists it
 * - an edge of an instance on one side: the same slot in the
 *   `instances` of its version entry; else of the other end of a move,
 *   equal or as the move's `dependencies` say; with no move, the same
 *   slot of an instance of its version entry that is on the other side
 *   only
 * - an edge of an id on both sides: the same slot, equal or as the
 *   package's `dependencies` entry for that id says
 * - an edge of an importer on both sides: a `dependencies` entry of
 *   that name and importer that says both values
 * - an edge whose type and spec are the same on both sides and whose
 *   target is another instance or version of the same package: the
 *   version entry that lists both ids, or a move or retarget between
 *   the two that names the source as a consumer, or its importer
 */
const packageClaims = (
  data: Sides<LockfileData>,
  importers: Sides<Set<DepID>>,
  result: Pick<
    LockfileDiff,
    'importers' | 'sets' | 'dependencies' | 'packages'
  >,
) => {
  type End = { other: string; changes: SlotChange[] }
  const listed: Sides<Map<string, VersionEntry>> = {
    base: new Map(),
    head: new Map(),
  }
  const ends: Sides<Map<string, End[]>> = {
    base: new Map(),
    head: new Map(),
  }
  const lone: Sides<Map<string, ListedSlot[]>> = {
    base: new Map(),
    head: new Map(),
  }
  const same = new Map<string, SlotChange[]>()
  const moves = new Map<string, { move: SlotMove; name: string }[]>()
  const direct = new Map<string, DependencyChange[]>()
  const add = <T>(map: Map<string, T[]>, key: string, value: T) =>
    map.set(key, [...(map.get(key) ?? []), value])
  for (const d of result.dependencies) add(direct, d.name, d)
  for (const {
    name,
    versions = [],
    moves: list = [],
    retargets = [],
    dependencies = [],
  } of result.packages) {
    // a move leaves out the id of a version's only instance
    const ids = (version: string, side: keyof Sides<unknown>) =>
      versions.find(v => v.version === version)?.[side] ?? []
    for (const v of versions) {
      for (const id of v.base ?? []) listed.base.set(id, v)
      for (const id of v.head ?? []) listed.head.set(id, v)
      for (const {
        side = v.on === 'base' ? 'base' : 'head',
        ids,
        slots,
      } of v.instances ?? []) {
        for (const id of ids ?? v[side] ?? [])
          lone[side].set(id, slots)
      }
    }
    for (const d of dependencies) same.set(d.id, d.changes)
    // a move holds its two instances together: their slots were compared
    const index = (move: SlotMove, held: boolean) => {
      const changes = move.dependencies ?? []
      for (const x of move.base ?
        [move.base]
      : ids(move.from, 'base')) {
        for (const y of move.head ?
          [move.head]
        : ids(move.to, 'head')) {
          add(moves, `${x} ${y}`, { move, name })
          if (!held) continue
          add(ends.base, x, { other: y, changes })
          add(ends.head, y, { other: x, changes })
        }
      }
    }
    for (const move of list) index(move, true)
    for (const move of retargets) index(move, false)
  }

  const identityAt = (side: keyof Sides<unknown>, id: string) => {
    const t = own(
      data[side].nodes as Record<string, LockfileNode>,
      id,
    )
    return t || importers[side].has(id as DepID) ?
        identityOfID(
          id as DepID,
          typeof t?.[3] === 'string' ? t[3] : undefined,
        )
      : undefined
  }

  /**
   * The slot of `source`, a package or the row of an importer, resolves
   * to another instance or version, and only that.
   */
  const retargeted = (
    a: RawSlot,
    b: RawSlot,
    name: string,
    source: Identity | number | undefined,
  ) => {
    if (a.to === b.to) return true
    const entry = listed.base.get(a.to)
    if (entry && entry === listed.head.get(b.to)) return true
    return !!moves
      .get(`${a.to} ${b.to}`)
      ?.some(({ move, name: pkg }) =>
        typeof source === 'number' ?
          move.importers !== undefined &&
          !!result.sets[move.importers]?.includes(source)
        : !!source &&
          !!move.consumers?.some(
            c =>
              (c.kind ?? 'registry') === source.kind &&
              c.name === source.name &&
              c.version === source.version &&
              (c.as ?? pkg) === name,
          ),
      )
  }

  /** a side of a slot change says what the edge record does */
  const matches = (
    s: SlotSide | undefined,
    r: RawSlot | undefined,
    side: keyof Sides<unknown>,
    bare: boolean,
  ) => {
    if (!s || !r) return !s && !r
    if (s.type !== r.type || s.spec !== r.spec) return false
    if (!s.target && !s.unresolved) return bare
    const t = identityAt(side, r.to)
    return s.target ?
        !!t &&
          (s.target.kind ?? 'registry') === t.kind &&
          s.target.name === t.name &&
          s.target.version === t.version
      : !t
  }

  /** one slot of a base and a head instance held together */
  const paired = (
    x: string,
    y: string,
    name: string,
    changes: SlotChange[],
  ) => {
    const a = slotOf(own(data.base.edges, `${x} ${name}`))
    const b = slotOf(own(data.head.edges, `${y} ${name}`))
    if (a === null || b === null) return false
    const source = identityAt('head', y)
    const ka = a && identityAt('base', a.to)?.key
    const kb = b && identityAt('head', b.to)?.key
    if (a && b && sameSpec(a, b) && ka === kb) {
      return retargeted(a, b, name, source)
    }
    const bare = !!ka && ka === kb
    return (
      changes.some(
        c =>
          c.name === name &&
          matches(c.from, a, 'base', bare) &&
          matches(c.to, b, 'head', bare),
      ) &&
      (!a || !b || !bare || retargeted(a, b, name, source))
    )
  }

  return (d: Unclassified) => {
    if (d.kind === 'node') {
      return listed[d.base ? 'base' : 'head'].has(d.key)
    }
    const space = d.key.indexOf(' ')
    if (d.kind !== 'edge' || space < 1) return false
    const from = d.key.slice(0, space)
    const name = d.key.slice(space + 1)
    const onBase = Object.hasOwn(data.base.nodes, from)
    const onHead = Object.hasOwn(data.head.nodes, from)
    if (onBase !== onHead) {
      const [side, other] =
        onBase ?
          (['base', 'head'] as const)
        : (['head', 'base'] as const)
      const slots = lone[side].get(from)
      if (slots) {
        const r = slotOf(d[side])
        return (
          !!r &&
          slots.some(
            s =>
              s.name === name &&
              matches(s, r, side, false) &&
              (s.id === undefined || s.id === r.to),
          )
        )
      }
      const pair = (o: string, changes: SlotChange[]) =>
        onBase ?
          paired(from, o, name, changes)
        : paired(o, from, name, changes)
      const moved = ends[side].get(from)
      if (moved) return moved.some(e => pair(e.other, e.changes))
      return !!listed[side]
        .get(from)
        ?.[other]?.some(
          o => !Object.hasOwn(data[side].nodes, o) && pair(o, []),
        )
    }
    if (onBase) return paired(from, from, name, same.get(from) ?? [])
    if (
      !importers.base.has(from as DepID) ||
      !importers.head.has(from as DepID)
    ) {
      return false
    }
    // an importer on both sides
    const a = slotOf(d.base)
    const b = slotOf(d.head)
    if (a === null || b === null) return false
    const row = result.importers.indexOf(importerPath(from as DepID))
    const edited = () =>
      !!direct
        .get(name)
        ?.some(
          c =>
            !!result.sets[c.importers]?.includes(row) &&
            matches(c.from, a, 'base', false) &&
            matches(c.to, b, 'head', false),
        )
    const ia = a && identityAt('base', a.to)
    const ib = b && identityAt('head', b.to)
    // the same package version: another instance of it is a move
    return (
        a &&
          b &&
          ia &&
          ib?.key === ia.key &&
          ib.version === ia.version
      ) ?
        (sameSpec(a, b) || edited()) && retargeted(a, b, name, row)
      : edited()
  }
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
