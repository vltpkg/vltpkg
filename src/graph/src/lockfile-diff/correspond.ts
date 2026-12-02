import { error } from '@vltpkg/error-cause'
import type { Edge } from '../edge.ts'
import type { Graph } from '../graph.ts'
import { importerPath } from '../lockfile/load-standalone.ts'
import type { Node } from '../node.ts'
import { byCodeUnit, identityOf } from './identity.ts'
import { workspacesDiff } from './workspaces.ts'

/**
 * How the two nodes of a pair relate:
 * - `same`: one id, or one importer (also when it moved)
 * - `instance`: one package at one version under another id
 * - `version`: one package at another version (for git, another commit)
 * - `other`: another package altogether
 */
export type PairKind = 'same' | 'instance' | 'version' | 'other'

/**
 * A dependency slot that differs between the two nodes of a pair: on
 * one side only, in type or spec, resolved on one side only, or
 * resolved to another package. A slot whose targets are the same
 * package at another version or instance is in the `via` of that pair.
 */
export type SlotDiff = {
  name: string
  base?: Edge
  head?: Edge
}

/**
 * Two nodes in the same place of the two graphs: one importer, one id,
 * or the targets of one dependency slot of a pair that was walked.
 */
export type NodePair = {
  base: Node
  head: Node
  kind: PairKind
  /**
   * The head node takes the place of the base node, so their slots are
   * compared: the same id; or another instance whose base id is gone
   * from head and whose head id is new; or another version whose base
   * version is gone from head and whose head version is new. A pair
   * that does not continue is a slot that moved onto something that
   * was already locked, or off something that stays.
   */
  continues: boolean
  /**
   * The slots that lead from a walked pair to this one, when the two
   * ids differ. Empty for an instance pair made after the walk because
   * no slot led to it: a move without consumers.
   */
  via: { parent: NodePair; name: string }[]
  slots: SlotDiff[]
}

export type ImporterMatch = {
  base?: Node
  head?: Node
  /** the workspace moved to another path */
  moved: boolean
}

export type Correspondence = {
  importers: ImporterMatch[]
  pairs: NodePair[]
}

/**
 * Walks both graphs together from the importers down, slot by slot,
 * so that a version is paired with the one its dependency slot moved
 * to. The walk also starts at every id on both sides. Each pair is
 * made and walked once, and only when it continues.
 *
 * The instances of a version that are each on one side only and that
 * nothing continued are paired after the walk: one on each side, else
 * those with the same slots, else in id order. Such a pair is walked
 * like any other.
 *
 * More pairs than twice the number of nodes of both graphs is an
 * error, never a truncated result.
 */
export const correspond = (
  base: Graph,
  head: Graph,
  /** a side that is not there: none of its nodes is compared */
  absent: { base?: boolean; head?: boolean } = {},
): Correspondence => {
  const importers = matchImporters(
    absent.base ? [] : [...base.importers],
    absent.head ? [] : [...head.importers],
  )
  const pairs: NodePair[] = []
  if (absent.base || absent.head) return { importers, pairs }

  const moved = new Map<Node, Node>()
  for (const m of importers) {
    if (m.moved && m.base && m.head) moved.set(m.base, m.head)
  }
  const units = (graph: Graph) =>
    new Set([...graph.nodes.values()].map(unitOf))
  const baseUnits = units(base)
  const headUnits = units(head)
  const cap = 2 * (base.nodes.size + head.nodes.size)
  const continued = new Set<Node>()
  const made = new Map<Node, Map<Node, NodePair>>()
  const queue: NodePair[] = []

  const classify = (
    x: Node,
    y: Node,
  ): Pick<NodePair, 'kind' | 'continues'> => {
    if (x.importer || y.importer) {
      return (
          x.importer &&
            y.importer &&
            (x.id === y.id || moved.get(x) === y)
        ) ?
          { kind: 'same', continues: true }
        : { kind: 'other', continues: false }
    }
    if (x.id === y.id) return { kind: 'same', continues: true }
    const a = identityOf(x)
    const b = identityOf(y)
    if (a.key !== b.key) return { kind: 'other', continues: false }
    return a.version === b.version ?
        {
          kind: 'instance',
          continues: !head.nodes.has(x.id) && !base.nodes.has(y.id),
        }
      : {
          kind: 'version',
          continues:
            !headUnits.has(unitOf(x)) && !baseUnits.has(unitOf(y)),
        }
  }

  const pair = (x: Node, y: Node) => {
    let row = made.get(x)
    if (!row) made.set(x, (row = new Map<Node, NodePair>()))
    let p = row.get(y)
    if (!p) {
      if (pairs.length === cap) {
        throw error(
          'The two lockfiles are too different to compare slot by slot',
          { code: 'EINVAL', max: cap },
        )
      }
      p = { base: x, head: y, ...classify(x, y), via: [], slots: [] }
      row.set(y, p)
      pairs.push(p)
      if (p.continues) {
        queue.push(p)
        if (x.id !== y.id) continued.add(x).add(y)
      }
    }
    return p
  }

  const walk = (p: NodePair) => {
    const { base: x, head: y } = p
    const names = new Set([
      ...x.edgesOut.keys(),
      ...y.edgesOut.keys(),
    ])
    for (const name of [...names].sort(byCodeUnit)) {
      const eb = x.edgesOut.get(name)
      const eh = y.edgesOut.get(name)
      let differs = stored(eb) !== stored(eh) || !eb?.to !== !eh?.to
      if (eb?.to && eh?.to) {
        const target = pair(eb.to, eh.to)
        if (eb.to.id !== eh.to.id) {
          target.via.push({ parent: p, name })
          if (target.kind === 'other') differs = true
        }
      }
      if (differs) p.slots.push({ name, base: eb, head: eh })
    }
  }

  let next = 0
  const drain = () => {
    while (next < queue.length) {
      const p = queue[next++]
      if (p) walk(p)
    }
  }

  for (const { base: x, head: y } of importers) {
    if (x && y) pair(x, y)
  }
  drain()
  for (const [id, x] of base.nodes) {
    const y = head.nodes.get(id)
    if (y) pair(x, y)
  }
  drain()

  // the instances of a version on both sides that no slot led to
  const loose = new Map<string, { base: Node[]; head: Node[] }>()
  const collect = (
    graph: Graph,
    other: Graph,
    side: 'base' | 'head',
  ) => {
    const otherUnits = side === 'base' ? headUnits : baseUnits
    for (const n of graph.nodes.values()) {
      const unit = unitOf(n)
      if (
        n.importer ||
        continued.has(n) ||
        other.nodes.has(n.id) ||
        !otherUnits.has(unit)
      ) {
        continue
      }
      let entry = loose.get(unit)
      if (!entry) loose.set(unit, (entry = { base: [], head: [] }))
      entry[side].push(n)
    }
  }
  collect(base, head, 'base')
  collect(head, base, 'head')
  for (const unit of [...loose.keys()].sort(byCodeUnit)) {
    const entry = loose.get(unit) as { base: Node[]; head: Node[] }
    // a pair walked for an earlier version may have continued some
    const left = (nodes: Node[]) =>
      nodes.filter(n => !continued.has(n)).sort(byNodeID)
    const xs = left(entry.base)
    const ys = left(entry.head)
    const bySlots = new Map<string, Node[]>()
    for (const y of ys) {
      const k = slotList(y)
      bySlots.set(k, [...(bySlots.get(k) ?? []), y])
    }
    const rest: Node[] = []
    for (const x of xs) {
      const y = bySlots.get(slotList(x))?.shift()
      if (y) {
        pair(x, y)
        ys.splice(ys.indexOf(y), 1)
      } else rest.push(x)
    }
    rest.forEach((x, i) => {
      const y = ys[i]
      if (y) pair(x, y)
    })
    drain()
  }

  return { importers, pairs }
}

/** the spec of a slot as the lockfile stores it */
export const slotSpec = (edge: Edge) => edge.spec.bareSpec || '*'

/** the type and spec of a slot, undefined when it is not there */
const stored = (edge?: Edge) =>
  edge && `${edge.type} ${slotSpec(edge)}`

/**
 * Importers by id, then the moves the workspace comparison infers; the
 * rest are on one side only.
 */
const matchImporters = (
  base: Node[],
  head: Node[],
): ImporterMatch[] => {
  const res: ImporterMatch[] = []
  const matched = new Set<Node>()
  const match = (x: Node, y: Node, moved: boolean) => {
    res.push({ base: x, head: y, moved })
    matched.add(x).add(y)
  }
  const headByID = new Map(head.map(n => [n.id, n]))
  for (const x of base) {
    const y = headByID.get(x.id)
    if (y) match(x, y, false)
  }
  const at = (nodes: Node[], path: string) =>
    nodes.find(n => importerPath(n.id) === path)
  for (const w of workspacesDiff(base, head)) {
    if (w.change !== 'moved') continue
    const x = at(base, w.from)
    const y = at(head, w.to)
    if (x && y) match(x, y, true)
  }
  for (const x of base) {
    if (!matched.has(x)) res.push({ base: x, moved: false })
  }
  for (const y of head) {
    if (!matched.has(y)) res.push({ head: y, moved: false })
  }
  return res
}

/** one package at one version, whatever the instance */
export const unitOf = (node: Node) => {
  const { key, version } = identityOf(node)
  return `${key}\0${version}`
}

const byNodeID = (a: Node, b: Node) => byCodeUnit(a.id, b.id)

/** every slot of a node with the package version it resolves to */
export const slotList = (node: Node) =>
  [...node.edgesOut.values()]
    .map(
      e =>
        `${e.name} ${e.type} ${slotSpec(e)} ${e.to ? unitOf(e.to) : ''}`,
    )
    .sort(byCodeUnit)
    .join('\n')
