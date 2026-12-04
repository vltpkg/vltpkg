import { diff, parse, satisfies } from '@vltpkg/semver'
import type { Edge } from '../edge.ts'
import type { Graph } from '../graph.ts'
import { importerPath } from '../lockfile/load-standalone.ts'
import type { LockfileNode } from '../lockfile/types.ts'
import type { Node } from '../node.ts'
import { stable } from './complete.ts'
import { compareContent, diffContent } from './content.ts'
import type { ComparedPair } from './content.ts'
import { slotList, slotSpec } from './correspond.ts'
import type {
  Correspondence,
  NodePair,
  SlotDiff,
} from './correspond.ts'
import { byCodeUnit, identityOf, refOf } from './identity.ts'
import type { Identity } from './identity.ts'
import type {
  Consumer,
  ContentField,
  LockfileSide,
  Movement,
  PackageChange,
  PackageKind,
  Replacement,
  SlotChange,
  SlotMove,
  SlotSide,
  VersionEntry,
} from './types.ts'

/** what an instance with no counterpart is compared on: its artifact */
const ARTIFACT = new Set<ContentField>([
  'name',
  'integrity',
  'origin',
  'format',
  'resolved',
  'commit',
  'bins',
  'platform',
])

/**
 * One entry per package that has a version on one side only, or whose
 * instances are under other ids, from the pairs of the slot walk: its
 * versions, the replacements among them, the moves between its
 * instances and the versions that were only re-keyed. Also returns the
 * content changes, those of instance pairs included, the importer sets
 * the moves point into, and the package totals.
 */
export const packagesDiff = (
  base: LockfileSide,
  head: LockfileSide,
  corr: Correspondence,
  /** the importer paths that sets index into */
  importers: string[],
) => {
  const known = new Map<string, Identity>()
  const unitsOf = (graph: Graph) => {
    const units = new Map<string, Map<string, Node[]>>()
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

  // pairs under other ids, and git ids locked to another commit
  const pairs = new Map<string, NodePair[]>()
  const pins = new Map<string, [string, string][]>()
  for (const p of corr.pairs) {
    const { base: x, head: y } = p
    if (x.importer || !p.continues) continue
    const { key, version } = identityOf(x)
    const to = identityOf(y).version
    if (x.id !== y.id) push(pairs, key, p)
    else if (to !== version) push(pins, key, [version, to])
  }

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
  const moveSets = new Map<SlotMove, string>()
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
      versions.push({
        version,
        on:
          !y ? 'base'
          : !x ? 'head'
          : 'both',
        ...(x ? { base: xs.map(n => n.id) } : undefined),
        ...(y ? { head: ys.map(n => n.id) } : undefined),
      })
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
      if (p.kind === 'version') {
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

    // moves: the pairs under other ids that continue
    const entry = (version: string) =>
      versions.find(v => v.version === version)
    const moves: SlotMove[] = []
    const continued = new Set<Node>()
    const differs = new Set<string>()
    for (const p of mine) {
      const { base: x, head: y } = p
      const from = identityOf(x).version
      const to = identityOf(y).version
      const dependencies = p.slots.map(slotChange).sort(bySlot)
      if (p.kind === 'instance') {
        continued.add(x).add(y)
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
        // its index into the sorted sets, set below
        ...(rows.size ? { importers: 0 } : undefined),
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
      if (rows.size) moveSets.set(move, setKey([...rows]))
      moves.push(move)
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

    if (!versions.length && !replacements.length) continue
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
      ...(rekeyed.length ? { rekeyed } : undefined),
    })
  }
  packages.sort(
    (a, b) =>
      byCodeUnit(a.kind ?? '', b.kind ?? '') ||
      byCodeUnit(a.name, b.name),
  )

  const keys = [...new Set(moveSets.values())].sort(byCodeUnit)
  for (const [move, k] of moveSets) move.importers = keys.indexOf(k)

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
    sets: keys.map(k => k.split(',').map(Number)),
    totals: { added, removed, changed: replaced + changed.size },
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
const setKey = (rows: number[]) =>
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

/** direction and size of a move between two registry versions */
const movementOf = (
  kind: PackageKind,
  from: string,
  to: string,
): Movement => {
  const a = kind === 'registry' ? parse(from) : undefined
  const b = parse(to)
  const releaseType = a && b && diff(a, b)
  if (!a || !b || !releaseType) return { direction: 'other' }
  const up = a.compare(b) < 0
  return {
    direction: up ? 'up' : 'down',
    releaseType,
    withinCaret: satisfies(
      up ? to : from,
      `^${up ? from : to}`,
      true,
    ),
  }
}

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

const slotSide = (edge: Edge, bare: boolean): SlotSide => ({
  type: edge.type,
  spec: slotSpec(edge),
  ...(bare ? undefined
  : edge.to ? { target: refOf(edge.to) }
  : { unresolved: true }),
})

const bySlot = (a: SlotChange, b: SlotChange) =>
  byCodeUnit(a.name, b.name)

/** (moves between the same two versions leave their ids out alike) */
const byMove = (a: SlotMove, b: SlotMove) =>
  byCodeUnit(a.from, b.from) ||
  byCodeUnit(a.to, b.to) ||
  byCodeUnit(`${a.base} ${a.head}`, `${b.base} ${b.head}`)
