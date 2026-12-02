import { parse, satisfies } from '@vltpkg/semver'
import type { Edge } from '../edge.ts'
import type { Graph } from '../graph.ts'
import { importerPath } from '../lockfile/load-standalone.ts'
import {
  LockfileNodeFlagDev,
  LockfileNodeFlagOptional,
} from '../lockfile/types.ts'
import type { LockfileNode } from '../lockfile/types.ts'
import type { Node } from '../node.ts'
import { stable } from './complete.ts'
import {
  compareContent,
  diffContent,
  formatOf,
  KNOWN_FLAGS,
  ordered,
  tarball,
} from './content.ts'
import type { ComparedPair } from './content.ts'
import { slotList } from './correspond.ts'
import type {
  Correspondence,
  NodePair,
  SlotDiff,
} from './correspond.ts'
import {
  instanceSlots,
  listedSlots,
  movementOf,
  slotSide,
} from './dependencies.ts'
import { byCodeUnit, identityOf, refOf } from './identity.ts'
import type { Identity } from './identity.ts'
import type {
  Artifact,
  Consumer,
  ContentField,
  Inconsistency,
  InstanceDependencies,
  InstanceSlots,
  LockfileSide,
  PackageChange,
  Replacement,
  SlotChange,
  SlotMove,
  VersionEntry,
} from './types.ts'

/**
 * Values interned in first-use order: `add()` gives each distinct key
 * an index, and `finish()` puts the values in the code-unit order of
 * their keys and maps each index `add()` gave to its final one (any
 * other to -1).
 */
export type Table<T> = {
  add: (value: T) => number
  finish: () => { values: T[]; final: (index: number) => number }
}

export const table = <T>(keyOf: (value: T) => string): Table<T> => {
  const index = new Map<string, number>()
  const entries: { key: string; value: T }[] = []
  return {
    add: value => {
      const key = keyOf(value)
      let i = index.get(key)
      if (i === undefined) {
        index.set(key, (i = entries.length))
        entries.push({ key, value })
      }
      return i
    },
    finish: () => {
      const order = entries
        .map((e, was) => ({ ...e, was }))
        .sort((a, b) => byCodeUnit(a.key, b.key))
      const final = new Map(order.map(({ was }, now) => [was, now]))
      return {
        values: order.map(e => e.value),
        final: i => final.get(i) ?? -1,
      }
    },
  }
}

type Units = Map<string, Map<string, Node[]>>

/**
 * what an instance with no counterpart is compared on: its artifact,
 * location, type target and unknown flag bits
 */
const ARTIFACT = new Set<ContentField>([
  'name',
  'integrity',
  'origin',
  'format',
  'flags',
  'resolved',
  'commit',
  'location',
  'bins',
  'platform',
  'typeTarget',
])

/**
 * One entry per package that has a version on one side only, whose
 * instances are under other ids, that a slot moved to or from, or
 * whose instance on both sides changed its dependencies, from the
 * pairs of the slot walk: its versions, the replacements among them,
 * the moves and retargets between its instances, the versions that
 * were only re-keyed and the dependency changes. Also returns the
 * content changes, those of instance pairs included, the instances of
 * a new version that disagree, and the package totals. Importer sets
 * and registry urls are interned in `tables`.
 */
export const packagesDiff = (
  base: LockfileSide,
  head: LockfileSide,
  corr: Correspondence,
  /** the importer paths that sets index into */
  importers: string[],
  tables: { sets: Table<number[]>; origins: Table<string> },
) => {
  const known = new Map<string, Identity>()
  const unitsOf = (graph: Graph) => {
    const units: Units = new Map()
    for (const node of graph.nodes.values()) {
      if (node.importer) continue
      const i = identityOf(node)
      known.set(i.key, i)
      let versions = units.get(i.key)
      if (!versions) {
        units.set(i.key, (versions = new Map<string, Node[]>()))
      }
      const nodes = versions.get(i.version)
      if (nodes) nodes.push(node)
      else versions.set(i.version, [node])
    }
    return units
  }
  const baseUnits = unitsOf(base.graph)
  const headUnits = unitsOf(head.graph)

  // pairs under other ids, git ids locked to another commit, and the
  // slot changes of ids on both sides
  const pairs = new Map<string, NodePair[]>()
  const pins = new Map<string, [string, string][]>()
  const same = new Map<string, InstanceDependencies[]>()
  const continued = new Set<Node>()
  for (const p of corr.pairs) {
    const { base: x, head: y } = p
    if (x.importer || p.kind === 'other') continue
    const { key, version } = identityOf(x)
    if (x.id !== y.id) {
      push(pairs, key, p)
      if (p.continues) continued.add(x).add(y)
      continue
    }
    const to = identityOf(y).version
    if (to !== version) push(pins, key, [version, to])
    if (p.slots.length) {
      push(same, key, {
        id: x.id,
        version,
        changes: p.slots.map(slotChange).sort(bySlot),
      })
    }
  }

  /** the instances nothing was compared with, with their slots */
  const listed = (
    nodes: Node[],
    every: Node[],
    units: Units,
    side?: 'base' | 'head',
  ): InstanceSlots[] =>
    listedSlots(
      nodes.filter(n => !continued.has(n)),
      n => (instancesOf(units, n)?.length ?? 0) > 1,
    ).map(({ ids, slots }) => ({
      ...(side ? { side } : undefined),
      ...(ids.length === every.length ? undefined : { ids }),
      slots,
    }))
  const inconsistencies: Inconsistency[] = []

  const compared: ComparedPair[] = []
  /** compares two instances, true when they differ */
  const compare = (x: Node, y: Node, artifact = false) => {
    const changes = compareContent(
      x,
      tupleOf(base, x),
      y,
      tupleOf(head, y),
    ).filter(
      c => !artifact || (!c.storedOnly && ARTIFACT.has(c.field)),
    )
    if (changes.length) compared.push({ base: x, head: y, changes })
    return changes.length > 0
  }
  const packages: PackageChange[] = []
  let added = 0
  let removed = 0
  let replaced = 0

  for (const [key, { kind, name }] of known) {
    const bv = baseUnits.get(key) ?? new Map<string, Node[]>()
    const hv = headUnits.get(key) ?? new Map<string, Node[]>()

    // the versions with an instance on one side only
    const versions: VersionEntry[] = []
    const both = new Map<
      string,
      { base: Node[]; head: Node[]; first: [Node, Node] }
    >()
    for (const version of [
      ...new Set([...bv.keys(), ...hv.keys()]),
    ].sort(byCodeUnit)) {
      const xs = byID(bv.get(version))
      const ys = byID(hv.get(version))
      const onlyBase = xs.filter(n => !head.graph.nodes.has(n.id))
      const onlyHead = ys.filter(n => !base.graph.nodes.has(n.id))
      if (!onlyBase.length && !onlyHead.length) continue
      const [x] = xs
      const [y] = ys
      const instances = [
        ...listed(onlyBase, xs, baseUnits, y && 'base'),
        ...listed(onlyHead, ys, headUnits, x && 'head'),
      ]
      versions.push({
        version,
        on:
          !y ? 'base'
          : !x ? 'head'
          : 'both',
        ...(x ? { base: xs.map(n => n.id) } : undefined),
        ...(y ? { head: ys.map(n => n.id) } : undefined),
        ...(!y ? stored(base, xs)
        : !x ? stored(head, ys)
        : undefined),
        ...(!x && y ?
          { artifact: artifactOf(head, y, tables.origins) }
        : undefined),
        ...(instances.length ? { instances } : undefined),
      })
      // the instances of a new version that say another thing than
      // the first one, whose values `artifact` holds
      if (!x && y) {
        for (const z of ys.slice(1)) {
          for (const c of compareContent(
            y,
            tupleOf(head, y),
            z,
            tupleOf(head, z),
          )) {
            if (
              c.storedOnly ||
              c.field === 'dev' ||
              c.field === 'optional'
            ) {
              continue
            }
            inconsistencies.push({
              side: 'head',
              kind: 'artifact',
              id: z.id,
              package: refOf(z),
              field: c.field,
              ...(c.to === undefined ? undefined : { found: c.to }),
            })
          }
        }
      }
      if (x && y) {
        both.set(version, {
          base: onlyBase,
          head: onlyHead,
          first: [x, y],
        })
      }
    }

    // replacements: by the slots that moved, then one by name
    const out = new Set([...bv.keys()].filter(v => !hv.has(v)))
    const inn = new Set([...hv.keys()].filter(v => !bv.has(v)))
    const weights = new Map<
      string,
      { from: string; to: string; n: number }
    >()
    // (a pin can name a version that stays: it is never paired)
    const weigh = (from: string, to: string, n: number) => {
      const k = JSON.stringify([from, to])
      const w = weights.get(k) ?? { from, to, n: 0 }
      w.n += n
      weights.set(k, w)
    }
    const mine = pairs.get(key) ?? []
    for (const p of mine) {
      if (p.kind === 'version' && p.continues) {
        weigh(
          identityOf(p.base).version,
          identityOf(p.head).version,
          p.via.length,
        )
      }
    }
    for (const [from, to] of pins.get(key) ?? []) weigh(from, to, 1)
    const replacements: Replacement[] = []
    const replace = (
      from: string,
      to: string,
      pairedBy: Replacement['pairedBy'],
    ) => {
      out.delete(from)
      inn.delete(to)
      replacements.push({
        from,
        to,
        ...movementOf(kind, from, to),
        pairedBy,
      })
    }
    for (const { from, to } of [...weights.values()].sort(
      (a, b) =>
        b.n - a.n ||
        byVersion(a.from, b.from) ||
        byVersion(a.to, b.to),
    )) {
      if (out.has(from) && inn.has(to)) replace(from, to, 'slot')
    }
    const from = one(out)
    const to = one(inn)
    if (
      from !== undefined &&
      to !== undefined &&
      kind === 'registry' &&
      satisfies(to, `^${from}`, true)
    ) {
      replace(from, to, 'name')
    }
    replacements.sort((a, b) => byCodeUnit(a.from, b.from))
    added += inn.size
    removed += out.size
    replaced += replacements.length

    // moves: the pairs under other ids that continue; retargets: those
    // that do not
    const entry = (version: string) =>
      versions.find(v => v.version === version)
    const moves: SlotMove[] = []
    const retargets: SlotMove[] = []
    const differs = new Set<string>()
    for (const p of mine) {
      const { base: x, head: y } = p
      const from = identityOf(x).version
      const to = identityOf(y).version
      const dependencies = (
        p.continues ? p.slots.map(slotChange)
        : p.kind === 'instance' ? instanceSlots(x, y)
        : []).sort(bySlot)
      if (p.kind === 'instance' && p.continues) {
        if (compare(x, y) || dependencies.length) differs.add(from)
        // the version entry says it: one instance left, one came
        const ends = both.get(from)
        if (
          !dependencies.length &&
          (!p.via.length ||
            (ends?.base.length === 1 && ends.head.length === 1))
        ) {
          continue
        }
      }
      const rows = new Set<number>()
      const consumers = new Map<string, Consumer>()
      for (const { parent, name: slot } of p.via) {
        if (parent.base.importer) {
          rows.add(importers.indexOf(importerPath(parent.base.id)))
          rows.add(importers.indexOf(importerPath(parent.head.id)))
          continue
        }
        const eb = parent.base.edgesOut.get(slot)
        const eh = parent.head.edgesOut.get(slot)
        const c: Consumer = refOf(parent.head)
        const was = identityOf(parent.base).version
        if (was !== c.version) c.was = was
        if (slot !== name) c.as = slot
        if (
          eb?.type.startsWith('peer') &&
          eh?.type.startsWith('peer')
        ) {
          c.peer = true
        }
        if (p.kind === 'version' && outside(eh, to)) c.outside = true
        consumers.set(JSON.stringify(c), c)
      }
      const move: SlotMove = {
        from,
        to,
        ...(entry(from)?.base?.length === 1 ?
          undefined
        : { base: x.id }),
        ...(entry(to)?.head?.length === 1 ?
          undefined
        : { head: y.id }),
        ...((
          from === to ||
          replacements.some(r => r.from === from && r.to === to)
        ) ?
          undefined
        : { movement: movementOf(kind, from, to) }),
        ...(rows.size ?
          { importers: tables.sets.add([...rows]) }
        : undefined),
        ...(consumers.size ?
          {
            consumers: [...consumers]
              .sort(
                ([ak, a], [bk, b]) =>
                  byCodeUnit(a.name, b.name) ||
                  byCodeUnit(a.version, b.version) ||
                  byCodeUnit(ak, bk),
              )
              .map(([, c]) => c),
          }
        : undefined),
        ...(dependencies.length ? { dependencies } : undefined),
      }
      ;(p.continues ? moves : retargets).push(move)
    }

    // an instance nothing continued is compared with the first
    // instance of the other side, for what its artifact is; re-keyed:
    // as many instances under other ids, and nothing else differs
    const rekeyed: string[] = []
    for (const [version, { base: xs, head: ys, first }] of both) {
      for (const x of xs) {
        if (!continued.has(x) && compare(x, first[1], true)) {
          differs.add(version)
        }
      }
      for (const y of ys) {
        if (!continued.has(y) && compare(first[0], y, true)) {
          differs.add(version)
        }
      }
      if (
        xs.length &&
        xs.length === ys.length &&
        !differs.has(version) &&
        bag(xs.map(n => payload(tupleOf(base, n)))) ===
          bag(ys.map(n => payload(tupleOf(head, n)))) &&
        bag(xs.map(slotList)) === bag(ys.map(slotList))
      ) {
        rekeyed.push(version)
      }
    }

    const dependencies = same
      .get(key)
      ?.sort((a, b) => byCodeUnit(a.id, b.id))
    if (
      !versions.length &&
      !replacements.length &&
      !retargets.length &&
      !dependencies
    ) {
      continue
    }
    const label =
      kind === 'registry' ? undefined : (
        (labelOf(head, hv) ?? labelOf(base, bv))
      )
    packages.push({
      ...(kind === 'registry' ? undefined : { kind }),
      name,
      ...(label === undefined ? undefined : { label }),
      ...(versions.length ? { versions } : undefined),
      ...(replacements.length ? { replacements } : undefined),
      ...(moves.length ? { moves: moves.sort(byMove) } : undefined),
      ...(retargets.length ?
        { retargets: retargets.sort(byMove) }
      : undefined),
      ...(rekeyed.length ? { rekeyed } : undefined),
      ...(dependencies ? { dependencies } : undefined),
    })
  }
  packages.sort(
    (a, b) =>
      byCodeUnit(a.kind ?? '', b.kind ?? '') ||
      byCodeUnit(a.name, b.name),
  )

  // a version on both sides whose content changed counts as changed
  const content = diffContent(base, head, compared)
  const changed = new Set<string>()
  for (const { field, storedOnly, members } of content) {
    if (storedOnly || field === 'dev' || field === 'optional')
      continue
    for (const { kind = 'registry', name, version } of members) {
      const key = `${kind} ${name}`
      if (
        baseUnits.get(key)?.has(version) &&
        headUnits.get(key)?.has(version)
      ) {
        changed.add(JSON.stringify([key, version]))
      }
    }
  }

  return {
    packages,
    content,
    inconsistencies,
    totals: { added, removed, changed: replaced + changed.size },
  }
}

const instancesOf = (units: Units, node: Node) => {
  const { key, version } = identityOf(node)
  return units.get(key)?.get(version)
}

const DEV_OR_OPTIONAL = LockfileNodeFlagDev | LockfileNodeFlagOptional

/**
 * The dev and optional flags the instances of a version store, and the
 * names of the bins they declare.
 */
const stored = (side: LockfileSide, nodes: Node[]) => {
  const flagged = (bit: number) => {
    const ids = nodes
      .filter(n => {
        const flags: unknown = tupleOf(side, n)[0]
        return (Number(flags) | 0) & bit
      })
      .map(n => n.id)
    return (
      !ids.length ? undefined
      : ids.length === nodes.length ? (true as const)
      : ids
    )
  }
  const dev = flagged(LockfileNodeFlagDev)
  const optional = flagged(LockfileNodeFlagOptional)
  const bins = [
    ...new Set(
      nodes.flatMap(n => Object.keys(tupleOf(side, n)[8] ?? {})),
    ),
  ].sort(byCodeUnit)
  return {
    ...(dev ? { dev } : undefined),
    ...(optional ? { optional } : undefined),
    ...(bins.length ? { bins } : undefined),
  }
}

/**
 * What the record of a node says: for a registry package, its registry
 * url, interned in `origins`, its format, and its url only when it is
 * not where that registry serves the version.
 */
const artifactOf = (
  side: LockfileSide,
  node: Node,
  origins: Table<string>,
): Artifact => {
  const t = tupleOf(side, node)
  const flags: unknown = t[0]
  const bits = Number(flags) | 0
  const { kind, name, version } = identityOf(node)
  // the url the record stores, else the one it loads from
  const url = typeof t[3] === 'string' ? t[3] : node.resolved
  let registry: Artifact | undefined
  let usual = false
  if (kind === 'registry' && url) {
    const { origin, file, format } = tarball(url, name)
    const own = `/-/${name.slice(name.lastIndexOf('/') + 1)}-${version}`
    usual =
      format === formatOf(bits) &&
      [name, name.replace('/', '%2f'), name.replace('/', '%2F')].some(
        n => file === n + own,
      )
    registry = { origin: origins.add(origin), format: formatOf(bits) }
  }
  return {
    ...registry,
    ...(typeof t[2] === 'string' ? { integrity: t[2] } : undefined),
    ...(url && !usual ? { resolved: url } : undefined),
    ...(t[8] ? { bins: ordered(t[8]) } : undefined),
    ...(t[7] ? { platform: ordered(t[7]) } : undefined),
    ...(t[4] == null ? undefined : { location: t[4] }),
    ...(t[10] == null ? undefined : { typeTarget: t[10] }),
    ...((
      flags != null &&
      flags !== (bits & (registry ? KNOWN_FLAGS : DEV_OR_OPTIONAL))
    ) ?
      { flags }
    : undefined),
  }
}

/** the record of a node: every node but an importer has one */
const tupleOf = (side: LockfileSide, node: Node) =>
  Reflect.get(side.data.nodes, node.id)

const push = <T>(map: Map<string, T[]>, key: string, value: T) => {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

const byID = (nodes: Node[] = []) =>
  [...nodes].sort((a, b) => byCodeUnit(a.id, b.id))

const one = (set: Set<string>) =>
  set.size === 1 ? [...set][0] : undefined

/** a set of importer rows as a key whose code-unit order is theirs */
export const setKey = (rows: number[]) =>
  rows
    .sort((a, b) => a - b)
    .map(r => String(r).padStart(9, '0'))
    .join(',')

/** a tuple as JSON, without the `null` slots that pad its end */
const payload = (tuple: LockfileNode) => {
  let end: number = tuple.length
  while (tuple[end - 1] === null) end--
  return String(stable(tuple.slice(0, end)))
}

/** the same values in any order */
const bag = (values: string[]) =>
  JSON.stringify(values.sort(byCodeUnit))

/** the name a lockfile stores for a package that is not from a registry */
const labelOf = (side: LockfileSide, versions: Map<string, Node[]>) =>
  [...versions.values()]
    .flat()
    .map(n => tupleOf(side, n)[1])
    .filter(n => typeof n === 'string')
    .sort(byCodeUnit)[0]

/** semver order where both are versions, else code-unit order */
const byVersion = (a: string, b: string) => {
  const x = parse(a)
  const y = parse(b)
  return (x && y && x.compare(y)) || byCodeUnit(a, b)
}

/** the consumer's spec is a range the version does not satisfy */
const outside = (edge: Edge | undefined, version: string) => {
  const range = edge?.spec.final.range
  const v = parse(version)
  return !!range && !!v && !range.test(v)
}

/** a slot names its targets when they are two packages */
const slotChange = ({ name, base, head }: SlotDiff): SlotChange => {
  const bare =
    !!base?.to &&
    !!head?.to &&
    identityOf(base.to).key === identityOf(head.to).key
  return {
    name,
    ...(base ? { from: slotSide(base, bare) } : undefined),
    ...(head ? { to: slotSide(head, bare) } : undefined),
  }
}

const bySlot = (a: SlotChange, b: SlotChange) =>
  byCodeUnit(a.name, b.name)

/** (moves between the same two versions leave their ids out alike) */
const byMove = (a: SlotMove, b: SlotMove) =>
  byCodeUnit(a.from, b.from) ||
  byCodeUnit(a.to, b.to) ||
  byCodeUnit(`${a.base} ${a.head}`, `${b.base} ${b.head}`)
