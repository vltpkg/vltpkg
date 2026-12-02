import type { DependencyTypeShort } from '@vltpkg/types'
import type { Edge } from '../edge.ts'
import type { Graph } from '../graph.ts'
import type { Node } from '../node.ts'
import { identityOf } from './identity.ts'
import type { Via } from './types.ts'

/** For every node of a graph, the rows that reach it, one bit each. */
export type Reach = Map<Node, bigint>

type Slot = { out: Slot[]; bits: bigint; seen: boolean }

/** a step of a depth-first walk: a node, its edges left, the one above */
type Frame = { slot: Slot; out: Iterator<Slot>; up?: Frame }

/**
 * Which rows reach each node of a graph. A row reaches its own nodes
 * and everything they depend on, through workspaces too. The bits are
 * pushed along the edges in dependency order, again while a cycle
 * still adds some, so the cost is edges x rows whatever the number of
 * rows that reach each node.
 */
export const reach = (graph: Graph, rows: Node[][]): Reach => {
  const slots = new Map<Node, Slot>()
  for (const node of graph.nodes.values()) {
    slots.set(node, { out: [], bits: 0n, seen: false })
  }
  for (const [node, slot] of slots) {
    for (const e of node.edgesOut.values()) {
      const to = e.to && slots.get(e.to)
      if (to) slot.out.push(to)
    }
  }

  // a depth-first post-order from the rows: reversed, a node comes
  // after every node that leads to it, but inside a cycle
  const order: Slot[] = []
  rows.forEach((starts, row) => {
    for (const node of starts) {
      const start = slots.get(node)
      if (!start) continue
      start.bits |= 1n << BigInt(row)
      if (start.seen) continue
      start.seen = true
      let top: Frame | undefined = {
        slot: start,
        out: start.out.values(),
      }
      while (top) {
        const next: IteratorResult<Slot> = top.out.next()
        if (next.done) {
          order.push(top.slot)
          top = top.up
        } else if (!next.value.seen) {
          next.value.seen = true
          top = {
            slot: next.value,
            out: next.value.out.values(),
            up: top,
          }
        }
      }
    }
  })
  order.reverse()
  for (let changed = true; changed;) {
    changed = false
    for (const from of order) {
      for (const to of from.out) {
        const bits = to.bits | from.bits
        if (bits !== to.bits) {
          to.bits = bits
          changed = true
        }
      }
    }
  }
  return new Map([...slots].map(([node, { bits }]) => [node, bits]))
}

/** the rows that reach any of the nodes, as bits */
export const unionOf = (r: Reach, nodes: Iterable<Node>) => {
  let bits = 0n
  for (const node of nodes) bits |= r.get(node) ?? 0n
  return bits
}

/** the rows whose bit is set, ascending */
export const rowsOf = (bits: bigint) => {
  const rows: number[] = []
  const binary = bits.toString(2)
  for (let row = 0; row < binary.length; row++) {
    if (binary.charAt(binary.length - 1 - row) === '1') rows.push(row)
  }
  return rows
}

/** The direct dependency a node hangs under, and how far below it. */
export type Under = {
  depth: number
  /** the dependency's name in its importer */
  name: string
  /** the version the dependency resolves to */
  version: string
  /** `<name>\0<version>`, what ties are broken by */
  key: string
}

/**
 * For every package node reachable from the given importer edges, the
 * nearest of them above it. Among edges at the same distance the one
 * whose name, then version, sorts first is taken, whatever the order
 * of the lockfile.
 */
export const under = (edges: Iterable<Edge>) => {
  const res = new Map<Node, Under>()
  let level = new Map<Node, Under>()
  const offer = (into: Map<Node, Under>, node: Node, u: Under) => {
    const had = into.get(node)
    if (!had || u.key < had.key) into.set(node, u)
  }
  for (const e of edges) {
    if (!e.to || e.to.importer) continue
    const { version } = identityOf(e.to)
    offer(level, e.to, {
      depth: 0,
      name: e.name,
      version,
      key: `${e.name}\0${version}`,
    })
  }
  while (level.size) {
    for (const [node, u] of level) res.set(node, u)
    const next = new Map<Node, Under>()
    for (const [node, u] of level) {
      for (const e of node.edgesOut.values()) {
        if (!e.to || e.to.importer || res.has(e.to)) continue
        offer(next, e.to, { ...u, depth: u.depth + 1 })
      }
    }
    level = next
  }
  return res
}

/**
 * The nearest direct dependency an edit touched above any of the
 * nodes, else the nearest of any, with how many of the `ways` (the
 * direct dependencies that lead to the nodes) are others. Nothing when
 * the nodes are themselves a direct dependency.
 */
export const viaOf = (
  tiers: { edited: Map<Node, Under>; any: Map<Node, Under> },
  nodes: Node[],
  ways: number,
): Via | undefined => {
  for (const [map, edit] of [
    [tiers.edited, true],
    [tiers.any, false],
  ] as const) {
    let best: Under | undefined
    for (const node of nodes) {
      const u = map.get(node)
      if (
        u &&
        (!best ||
          u.depth < best.depth ||
          (u.depth === best.depth && u.key < best.key))
      ) {
        best = u
      }
    }
    if (!best) continue
    if (!best.depth) return undefined
    return {
      name: best.name,
      version: best.version,
      ...(edit ? { edit } : undefined),
      ...(ways > 1 ? { more: ways - 1 } : undefined),
    }
  }
  return undefined
}

/** every node an importer reaches without crossing an edge of `skip` */
export const reachedWithout = (
  graph: Graph,
  skip: ReadonlySet<DependencyTypeShort>,
) => {
  const seen = new Set<Node>(graph.importers)
  const stack = [...seen]
  for (let node = stack.pop(); node; node = stack.pop()) {
    for (const e of node.edgesOut.values()) {
      if (!e.to || skip.has(e.type) || seen.has(e.to)) continue
      seen.add(e.to)
      stack.push(e.to)
    }
  }
  return seen
}
