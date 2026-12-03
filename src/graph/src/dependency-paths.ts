import { isNode } from './node.ts'
import type { NodeLike } from '@vltpkg/types'
import type { Node } from './node.ts'

/**
 * Default cap on how many distinct paths
 * {@link getDependencyPaths} will return.
 */
const defaultMaxPaths = 5

/**
 * Default ceiling on nodes visited per call. Only reached in graphs
 * where the walk cannot make progress -- see {@link getDependencyPaths}.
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
   * Stop after visiting this many nodes, whether or not any path was
   * found. Defaults to 1000.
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
   * True when the walk stopped before exhausting the graph, so there
   * are routes not listed in `paths`. Callers reporting a count must
   * say so -- "reached by 5 paths" for a package actually reached by
   * forty understates the problem.
   */
  truncated: boolean
}

/**
 * The shortest route from a route-starting importer down to `node`, by
 * a breadth-first walk up that visits each node once, so it is bounded
 * by the size of the graph whatever its shape. `spent` says the walk
 * ran out of `maxVisits` first.
 */
const shortestRoute = (
  node: Node,
  subgraph: SubgraphOptions,
  maxVisits: number,
): { route?: string; spent: boolean } => {
  // each reached node, mapped to the node below it on its route
  const below = new Map<Node, Node | undefined>([[node, undefined]])
  const reached = new Set<string>([node.id])
  let visits = 0
  // the array iterator reads the length on every step, so nodes pushed
  // during the loop are visited in turn
  const queue = [node]
  for (const current of queue) {
    if (++visits > maxVisits) return { spent: true }
    const { top, parents } = parentsOf(current, subgraph, id =>
      reached.has(id),
    )
    if (top) {
      if (current === node) return { spent: false }
      const names: string[] = []
      for (let n: Node | undefined = current; n; n = below.get(n)) {
        names.push(n.name)
      }
      return { route: names.join(' > '), spent: false }
    }
    for (const parent of parents) {
      reached.add(parent.id)
      below.set(parent, current)
      queue.push(parent)
    }
  }
  return { spent: false }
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
 * The first route is a shortest one, found by a breadth-first walk
 * that visits each node once. Further routes come from a depth-first
 * walk over distinct routes, shortest first among those it found.
 *
 * Returns no paths for anything that isn't a {@link Node}, and for a
 * node that is itself an importer (it has no route to report).
 *
 * Two independent bounds, because `maxPaths` alone does not bound the
 * work. Cycles terminate via the per-branch ancestor set, but a
 * strongly connected cluster with no route up to any importer -- which
 * a lockfile-loaded graph can contain -- dead-ends on that check
 * without ever recording a path, so the `maxPaths` early return never
 * fires while the walk enumerates every simple path inside the
 * cluster. `maxVisits` is what actually caps that case, for each of
 * the two walks.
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

  const shortest = shortestRoute(node, subgraph, maxVisits)
  // a walk that ran its course without a route proves there is none
  if (!shortest.route && !shortest.spent) {
    return { paths: [], truncated: false }
  }
  if (shortest.route && maxPaths === 1) {
    return { paths: [shortest.route], truncated: true }
  }

  const found: string[] = []
  let visits = 0

  // one shared trail and ancestor set, mutated on the way down and
  // restored on the way back up: copying both per edge cost O(depth)
  // per visit, making a single branch O(depth^2)
  const trail: string[] = [node.name]
  const seen = new Set<string>([node.id])

  const done = () => found.length >= maxPaths || visits > maxVisits

  const walk = (current: Node): void => {
    if (done() || ++visits > maxVisits) return
    const { top, parents } = parentsOf(current, subgraph, id =>
      seen.has(id),
    )
    if (top) {
      if (trail.length > 1) {
        // trail is leaf-to-root while walking, so reverse to render
        found.push([...trail].reverse().join(' > '))
      }
      return
    }
    for (const from of parents) {
      trail.push(from.name)
      seen.add(from.id)
      walk(from)
      seen.delete(from.id)
      trail.pop()
      if (done()) return
    }
  }

  walk(node)
  const depth = (path: string) => path.split(' > ').length
  const paths = [
    ...new Set([
      ...(shortest.route ? [shortest.route] : []),
      ...found.sort((a, b) => depth(a) - depth(b)),
    ]),
  ].slice(0, maxPaths)
  return { paths, truncated: done() || paths.length >= maxPaths }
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
