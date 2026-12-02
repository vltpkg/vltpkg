import type { DepID } from '@vltpkg/dep-id'
import { diff, parse, satisfies } from '@vltpkg/semver'
import type { Edge } from '../edge.ts'
import type { Node } from '../node.ts'
import { slotSpec, unitOf } from './correspond.ts'
import type {
  Correspondence,
  NodePair,
  SlotDiff,
} from './correspond.ts'
import { byCodeUnit, identityOf, refOf } from './identity.ts'
import type { Table } from './packages.ts'
import type {
  DependencyChange,
  ListedSlot,
  Movement,
  PackageKind,
  SlotChange,
  SlotSide,
} from './types.ts'

/**
 * One side of a slot, with what it resolves to unless `bare`: both
 * sides then resolve to one package, whose move names the slot.
 */
export const slotSide = (edge: Edge, bare = false): SlotSide => ({
  type: edge.type,
  spec: slotSpec(edge),
  ...(bare ? undefined
  : edge.to ? { target: refOf(edge.to) }
  : { unresolved: true }),
})

/** direction and size of a move between two registry versions */
export const movementOf = (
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

const byName = (a: { name: string }, b: { name: string }) =>
  byCodeUnit(a.name, b.name)

/**
 * The slots of two instances of one version that differ in type, spec
 * or the package version they resolve to. Each side says what it
 * resolves to: nothing below the two was compared.
 */
export const instanceSlots = (x: Node, y: Node): SlotChange[] => {
  const stored = (e?: Edge) =>
    e && `${e.type} ${slotSpec(e)} ${e.to ? unitOf(e.to) : ''}`
  const res: SlotChange[] = []
  for (const name of new Set([
    ...x.edgesOut.keys(),
    ...y.edgesOut.keys(),
  ])) {
    const eb = x.edgesOut.get(name)
    const eh = y.edgesOut.get(name)
    if (stored(eb) === stored(eh)) continue
    res.push({
      name,
      ...(eb ? { from: slotSide(eb) } : undefined),
      ...(eh ? { to: slotSide(eh) } : undefined),
    })
  }
  return res.sort(byName)
}

/**
 * Instances grouped by their dependency slots, each slot with what it
 * resolves to and, when `several` says the lockfile has several
 * instances of that version, the id of the one it resolves to.
 * Instances with no slots are left out. Groups are in the order of
 * their first instance.
 */
export const listedSlots = (
  nodes: Node[],
  several: (target: Node) => boolean,
) => {
  const groups = new Map<
    string,
    { ids: DepID[]; slots: ListedSlot[] }
  >()
  for (const node of nodes) {
    if (!node.edgesOut.size) continue
    const slots = [...node.edgesOut.values()]
      .map((e): ListedSlot => ({
        name: e.name,
        ...slotSide(e),
        ...(e.to && several(e.to) ? { id: e.to.id } : undefined),
      }))
      .sort(byName)
    const key = JSON.stringify(slots)
    const group = groups.get(key)
    if (group) group.ids.push(node.id)
    else groups.set(key, { ids: [node.id], slots })
  }
  return [...groups.values()]
}

/**
 * The edits to the dependencies of every importer that is on both
 * sides, grouped across the importers that made the same edit: the
 * slots the walk found to differ, those that resolve to another version
 * of the same package, and a git dependency locked to another commit
 * under the same id. Also returns the edges of the edits, per side.
 */
export const dependencyChanges = (
  corr: Correspondence,
  /** the importer's index in the result's `importers` */
  rowOf: (importer: Node) => number,
  sets: Table<number[]>,
) => {
  const edits = new Map<NodePair, Map<string, SlotDiff>>()
  const edit = (p: NodePair, name: string) => {
    let slots = edits.get(p)
    if (!slots) edits.set(p, (slots = new Map<string, SlotDiff>()))
    slots.set(name, {
      name,
      base: p.base.edgesOut.get(name),
      head: p.head.edgesOut.get(name),
    })
  }
  const importer = (p: NodePair) =>
    p.base.importer && p.base.id === p.head.id
  for (const p of corr.pairs) {
    if (importer(p)) {
      for (const { name } of p.slots) edit(p, name)
      for (const [name, eb] of p.base.edgesOut) {
        const to = p.head.edgesOut.get(name)?.to
        if (
          eb.to &&
          to?.id === eb.to.id &&
          identityOf(eb.to).version !== identityOf(to).version
        ) {
          edit(p, name)
        }
      }
    } else if (p.kind === 'version') {
      for (const { parent, name } of p.via) {
        if (importer(parent)) edit(parent, name)
      }
    }
  }

  const grouped = new Map<
    string,
    {
      change: Omit<DependencyChange, 'importers' | 'brings'>
      rows: number[]
    }
  >()
  const edges: { base: Edge[]; head: Edge[] } = { base: [], head: [] }
  for (const [p, slots] of edits) {
    for (const s of slots.values()) {
      if (s.base) edges.base.push(s.base)
      if (s.head) edges.head.push(s.head)
      const change = directChange(s)
      const key = JSON.stringify(change)
      const group = grouped.get(key)
      if (group) group.rows.push(rowOf(p.head))
      else grouped.set(key, { change, rows: [rowOf(p.head)] })
    }
  }
  const changes = [...grouped]
    .sort(
      ([ka, a], [kb, b]) =>
        byCodeUnit(a.change.name, b.change.name) ||
        byCodeUnit(ka, kb),
    )
    .map(([, { change, rows }]) => ({
      ...change,
      importers: sets.add(rows),
    }))
  return { changes, edges }
}

/** an importer's slot: each side says what it resolves to */
const directChange = ({
  name,
  base,
  head,
}: SlotDiff): Omit<DependencyChange, 'importers' | 'brings'> => {
  const movement = versionsOf(base?.to, head?.to)
  return {
    name,
    ...(base ? { from: slotSide(base) } : undefined),
    ...(head ? { to: slotSide(head) } : undefined),
    ...(movement ? { movement } : undefined),
  }
}

/** how two nodes relate, when they are one package at two versions */
const versionsOf = (x?: Node, y?: Node) => {
  if (!x || !y) return undefined
  const a = identityOf(x)
  const b = identityOf(y)
  return a.key === b.key && a.version !== b.version ?
      movementOf(a.kind, a.version, b.version)
    : undefined
}
