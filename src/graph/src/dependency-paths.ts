import { isNode } from './node.ts'
import type { NodeLike } from '@vltpkg/types'
import type { Node } from './node.ts'

/**
 * Default cap on how many distinct paths
 * {@link getDependencyPaths} will return.
 */
const defaultMaxPaths = 5

/**
 * Default ceiling on the steps {@link getDependencyPaths} takes down
 * routes per call. Only reached in graphs with far more routes than
 * are worth listing.
 */
const defaultMaxVisits = 1000

/**
 * Default ceiling on nodes visited by {@link countDependencyPaths}.
 * Higher than `defaultMaxVisits` because counting builds no
 * strings, so the per-visit cost is a set insert and a decrement.
 */
const defaultMaxCountVisits = 50_000

/**
 * Limits a walk up from a node to part of the graph, e.g. what a
 * selection of workspaces depends on.
 */
export type SubgraphOptions = {
  /**
   * Only follow edges from these nodes. Defaults to every node.
   */
  within?: ReadonlySet<NodeLike>
  /**
   * Where a route starts. Defaults to every importer. An importer
   * left out is walked through like any other dependent, e.g. a
   * workspace that a selected workspace depends on.
   */
  importers?: ReadonlySet<NodeLike>
}

export type DependencyPathsOptions = SubgraphOptions & {
  /**
   * Stop after collecting this many paths. Defaults to 5.
   */
  maxPaths?: number
  /**
   * Stop after this many steps down routes, whether or not any path
   * was found. Defaults to 1000.
   */
  maxVisits?: number
}

/**
 * The nodes a walk up from `current` continues to, each once (two edges
 * can share a `from` node), skipping those `skip` says were already
 * taken on this route. Empty when `current` is the top of a route: a
 * route-starting importer, or a node with no dependent to go on to.
 */
const parentsOf = (
  current: Node,
  { within, importers }: SubgraphOptions,
  skip: (id: string) => boolean,
): { top: boolean; parents: Node[] } => {
  if (importers ? importers.has(current) : current.importer) {
    return { top: true, parents: [] }
  }
  const parents = new Map<string, Node>()
  let inside = 0
  for (const { from } of current.edgesIn) {
    if (within && !within.has(from)) continue
    inside++
    if (!skip(from.id) && !parents.has(from.id)) {
      parents.set(from.id, from)
    }
  }
  return { top: inside === 0, parents: [...parents.values()] }
}

export type DependencyPaths = {
  /** Distinct routes, most direct first, at most `maxPaths` of them. */
  paths: string[]
  /**
   * True when there are routes not listed in `paths`, or may be: more
   * than `maxPaths` of them, or the walk ran out of `maxVisits` first.
   * Callers reporting a count must say so -- "reached by 5 paths" for
   * a package actually reached by forty understates the problem.
   */
  truncated: boolean
}

/**
 * The nodes that lead up from `node` to the start of a route, each
 * mapped to its distance from `node`, and the route starts among them
 * with theirs.
 * A breadth-first walk up that visits each node once, so it is bounded
 * by the size of the graph whatever its shape.
 */
const ancestorsOf = (
  node: Node,
  subgraph: SubgraphOptions,
): { distance: Map<Node, number>; tops: [Node, number][] } => {
  const distance = new Map<Node, number>([[node, 0]])
  const reached = new Set<string>([node.id])
  const tops: [Node, number][] = []
  // the array iterator reads the length on every step, so nodes pushed
  // during the loop are visited in turn
  const queue: [Node, number][] = [[node, 0]]
  for (const [current, d] of queue) {
    const { top, parents } = parentsOf(current, subgraph, id =>
      reached.has(id),
    )
    if (top) {
      if (current !== node) tops.push([current, d])
      continue
    }
    for (const parent of parents) {
      reached.add(parent.id)
      distance.set(parent, d + 1)
      queue.push([parent, d + 1])
    }
  }
  return { distance, tops }
}

/** A route being walked down from its start, one node per step. */
type Step = { node: Node; length: number; prev?: Step }

const onRoute = (step: Step, node: Node): boolean => {
  for (let s: Step | undefined = step; s; s = s.prev) {
    if (s.node === node) return true
  }
  return false
}

const routeOf = (step: Step): Node[] => {
  const route: Node[] = []
  for (let s: Step | undefined = step; s; s = s.prev) {
    route.unshift(s.node)
  }
  return route
}

const withVersion = (node: Node) =>
  node.importer ?
    node.name
  : [node.name, node.version].filter(Boolean).join('@')

/**
 * Each route rendered as `'importer > ... > node'`. Two distinct
 * routes read the same when they go through two copies of a package
 * (two versions of it, or one installed twice for different peers):
 * those are told apart by version, and failing that by node id.
 */
const renderRoutes = (routes: Node[][]): string[] => {
  const rendered = routes.map(route => ({
    route,
    text: route.map(n => n.name).join(' > '),
  }))
  for (const label of [withVersion, (n: Node) => n.id]) {
    const counts = new Map<string, number>()
    for (const { text } of rendered) {
      counts.set(text, (counts.get(text) ?? 0) + 1)
    }
    for (const r of rendered) {
      if (counts.get(r.text) !== 1) {
        r.text = r.route.map(label).join(' > ')
      }
    }
  }
  return rendered.map(r => r.text)
}

/**
 * Every distinct route from an importer down to `node`, each rendered
 * as `'importer > ... > node'`, most direct first.
 *
 * Answers "why is this installed", and answers it completely: a shared
 * package is typically pulled in by several dependents, so reporting a
 * single route understates the problem. Acting on one printed parent
 * can leave the package installed via all the others.
 *
 * A breadth-first walk up from `node` finds where routes can start and
 * how far each node on the way is from `node`. Routes are then walked
 * down from their starts, always continuing the one that can end
 * shortest, so they come out shortest first and only the steps that
 * lead to `node` are taken. Routes are told apart by the nodes they go
 * through, so two edges from one dependent to `node` (an alias and the
 * plain name) make one route, as {@link countDependencyPaths} counts
 * them.
 *
 * Returns no paths for anything that isn't a {@link Node}, and for a
 * node that is itself an importer (it has no route to report).
 *
 * `maxVisits` caps the steps of the walk down. A cycle ends a route on
 * the per-route check that no node repeats, but a densely connected
 * graph can hold far more routes than are worth listing, and the steps
 * that dead-end on that check still count.
 */
export const getDependencyPaths = (
  node: unknown,
  {
    maxPaths = defaultMaxPaths,
    maxVisits = defaultMaxVisits,
    ...subgraph
  }: DependencyPathsOptions = {},
): DependencyPaths => {
  if (!isNode(node) || maxPaths < 1) {
    return { paths: [], truncated: false }
  }
  const { distance, tops } = ancestorsOf(node, subgraph)
  const starts = new Set(tops.map(([top]) => top))

  // steps by the length of the shortest route they can be part of;
  // that never drops from one step to the next, so `low` only rises
  const queue: Step[][] = []
  let low = Infinity
  const push = (step: Step, d: number) => {
    const at = step.length + d
    const bucket = (queue[at] ??= [])
    bucket.push(step)
    low = Math.min(low, at)
  }
  // pushed in reverse, as each list is taken from its end
  for (const [top, d] of [...tops].reverse()) {
    push({ node: top, length: 0 }, d)
  }

  const routes: Node[][] = []
  let visits = 0
  let spent = false
  while (low < queue.length && routes.length <= maxPaths) {
    const step = queue[low]?.pop()
    if (!step) {
      low++
      continue
    }
    if (++visits > maxVisits) {
      spent = true
      break
    }
    if (step.node === node) {
      routes.push(routeOf(step))
      continue
    }
    // each child once: two edges (an alias and the plain name) can
    // lead to the same node
    const next = new Map<Node, number>()
    for (const { to } of step.node.edgesOut.values()) {
      // a dangling edge leads nowhere
      if (!to) continue
      const d = distance.get(to)
      if (
        d === undefined ||
        starts.has(to) ||
        next.has(to) ||
        onRoute(step, to)
      ) {
        continue
      }
      next.set(to, d)
    }
    for (const [to, d] of [...next].reverse()) {
      push({ node: to, length: step.length + 1, prev: step }, d)
    }
  }
  return {
    paths: renderRoutes(routes.slice(0, maxPaths)),
    truncated: spent || routes.length > maxPaths,
  }
}

export type DependencyPathCount = {
  /** How many distinct routes were counted. */
  count: number
  /**
   * True when counting stopped at `maxVisits`, so `count` is a floor
   * rather than the total. Render it as `N+`, never as `N`.
   */
  truncated: boolean
}

/**
 * How many distinct routes reach `node`, without building any of them.
 *
 * Reporting a count is the common case -- a package reached forty ways
 * doesn't want forty lines in a summary -- and skipping the string
 * building makes it cheap enough to afford a far higher visit ceiling
 * than {@link getDependencyPaths}, so the number is much more often
 * exact.
 */
export const countDependencyPaths = (
  node: unknown,
  {
    maxVisits = defaultMaxCountVisits,
    ...subgraph
  }: SubgraphOptions & { maxVisits?: number } = {},
): DependencyPathCount => {
  if (!isNode(node)) return { count: 0, truncated: false }

  let count = 0
  let visits = 0
  let depth = 0
  const seen = new Set<string>([node.id])
  const spent = () => visits > maxVisits

  const walk = (current: Node): void => {
    if (++visits > maxVisits) return

    // Two edges can share a `from` node. Because `seen` is restored
    // after each child, the second such edge would walk the identical
    // route again and count it twice, so parentsOf lists each parent
    // once.
    const { top, parents } = parentsOf(current, subgraph, id =>
      seen.has(id),
    )
    if (top) {
      if (depth > 0) count++
      return
    }
    for (const from of parents) {
      seen.add(from.id)
      depth++
      walk(from)
      depth--
      seen.delete(from.id)
      if (spent()) return
    }
  }

  walk(node)
  return { count, truncated: spent() }
}

/**
 * A package that depends on some node, paired with the version range
 * it declares for it.
 */
export type Dependent = {
  /** the dependent package's name */
  name: string
  /** the dependent itself */
  node: Node
  /**
   * The range the dependent declares, e.g. `^1.1.7`, read through an
   * alias (`npm:foo@^1.1.7` declares `^1.1.7`). Undefined when the edge
   * carries no parsable range (a git or file specifier, say), which
   * means the range tells you nothing about which published versions
   * are acceptable.
   */
  range?: string
}
/**
 * Every package that depends on `node`, with the range each one
 * declares. With `within`, only the dependents among those nodes.
 *
 * Whether a fix is reachable turns on these ranges: a dependent that
 * declares `^1.1.7` will resolve to a patched `1.1.17` on the next
 * install, whereas one that pins `1.1.16` has to widen its range
 * first. That is answerable from the local graph -- no registry
 * involved -- but only if the declared range is available, which is
 * why it lives here next to the path walk.
 */
export const getDependents = (
  node: unknown,
  { within }: Pick<SubgraphOptions, 'within'> = {},
): Dependent[] => {
  if (!isNode(node)) return []

  const dependents: Dependent[] = []
  for (const edge of node.edgesIn) {
    if (within && !within.has(edge.from)) continue
    // an alias declares its range on the spec it stands for
    const { semver, range } = edge.spec.final
    dependents.push({
      name: edge.from.name,
      node: edge.from,
      // prefer the range as written (`^1.1.7`) over the parsed form,
      // which stringifies to its expanded comparators
      // (`>=1.1.7 <2.0.0-0`) and reads far less like the manifest
      range:
        semver ? semver
        : range ? String(range)
        : undefined,
    })
  }
  return dependents
}
