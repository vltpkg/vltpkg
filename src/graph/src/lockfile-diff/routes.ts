import type { DepID } from '@vltpkg/dep-id'
import type { DependencyTypeShort } from '@vltpkg/types'
import type { Edge } from '../edge.ts'
import type { Graph } from '../graph.ts'
import type { Node } from '../node.ts'
import { slotSpec } from './correspond.ts'
import { byCodeUnit, identityOf } from './identity.ts'
import { redactResult } from './redact.ts'

/** One step of a route: a dependency slot and what it resolves to. */
export type RouteHop = {
  /** the dependency's name in its dependent */
  name: string
  type: DependencyTypeShort
  /** the spec as the lockfile stores it */
  spec: string
  id: DepID
  version: string
}

/** How one importer comes to depend on a package. */
export type Route = {
  /** the id of the importer the route starts at */
  importer: DepID
  /** from the importer's own dependency down to the package */
  hops: RouteHop[]
}

/**
 * Why a package is in the lockfile, in the shape `npm explain` prints:
 * for every importer that reaches the node with the given id, one
 * shortest route of dependency slots down to it. Among routes of the
 * same length the one whose slot names sort first is taken. Sorted by
 * importer id, with no url credentials; empty for an id the graph
 * does not have.
 */
export const routes = (graph: Graph, id: DepID): Route[] => {
  const target = graph.nodes.get(id)
  if (!target) return []

  // how far each node is from the target, walking the edges backwards
  const dist = new Map<Node, number>([[target, 0]])
  for (let level = [target], d = 1; level.length; d++) {
    const next: Node[] = []
    for (const node of level) {
      for (const { from } of node.edgesIn) {
        if (dist.has(from)) continue
        dist.set(from, d)
        next.push(from)
      }
    }
    level = next
  }

  const res: Route[] = []
  for (const importer of graph.importers) {
    const steps = dist.get(importer)
    if (!steps) continue
    const hops: RouteHop[] = []
    for (let at = importer, left = steps - 1; left >= 0; left--) {
      // (a node has one slot per name)
      let best: [Edge, Node] | undefined
      for (const e of at.edgesOut.values()) {
        if (!e.to || dist.get(e.to) !== left) continue
        if (!best || e.name < best[0].name) best = [e, e.to]
      }
      /* c8 ignore next - the distance says there is a way down */
      if (!best) break
      const [edge, to] = best
      hops.push({
        name: edge.name,
        type: edge.type,
        spec: slotSpec(edge),
        id: to.id,
        version: identityOf(to).version,
      })
      at = to
    }
    res.push({ importer: importer.id, hops })
  }
  return redactResult(
    res.sort((a, b) => byCodeUnit(a.importer, b.importer)),
  )
}
