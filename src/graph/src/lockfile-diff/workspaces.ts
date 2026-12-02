import { splitDepID } from '@vltpkg/dep-id'
import { resolvedCommit } from '../git-pin.ts'
import type { Graph } from '../graph.ts'
import { importerPath } from '../lockfile/load-standalone.ts'
import type { Node } from '../node.ts'
import { byCodeUnit } from './complete.ts'
import type {
  PackageRef,
  WorkspaceChange,
  WorkspaceSlot,
} from './types.ts'

/**
 * The importers on one side only, each with its dependencies. One
 * removed and one added importer with the same dependencies, which no
 * other removed or added importer has, are one workspace that moved.
 * An absent side has no importers.
 */
export const workspacesDiff = (
  base: Graph,
  head: Graph,
  absent: { base: boolean; head: boolean },
): WorkspaceChange[] => {
  const importers = (graph: Graph, isAbsent: boolean) =>
    new Map(isAbsent ? [] : [...graph.importers].map(n => [n.id, n]))
  const baseImporters = importers(base, absent.base)
  const headImporters = importers(head, absent.head)
  const removed = new Set(
    [...baseImporters.values()].filter(n => !headImporters.has(n.id)),
  )
  const added = new Set(
    [...headImporters.values()].filter(n => !baseImporters.has(n.id)),
  )

  const res: WorkspaceChange[] = []
  const to = unique(added)
  for (const [signature, x] of unique(removed)) {
    const y = to.get(signature)
    if (!x || !y) continue
    removed.delete(x)
    added.delete(y)
    const name = nameOf(y)
    res.push({
      change: 'moved',
      from: importerPath(x.id),
      to: importerPath(y.id),
      inferred: true,
      ...(name && name === nameOf(x) ? { name } : undefined),
      slots: slotsOf(y),
    })
  }
  for (const [change, nodes] of [
    ['removed', removed],
    ['added', added],
  ] as const) {
    for (const node of nodes) {
      const name = nameOf(node)
      res.push({
        change,
        path: importerPath(node.id),
        ...(name ? { name } : undefined),
        slots: slotsOf(node),
      })
    }
  }
  const at = (w: WorkspaceChange) => ('path' in w ? w.path : w.to)
  return res.sort((a, b) => byCodeUnit(at(a), at(b)))
}

/**
 * The importer's name, left out when it is the last segment of its
 * path: what a graph loaded from a lockfile alone calls an importer
 * nothing names.
 */
const nameOf = (node: Node) => {
  const path = importerPath(node.id)
  return (
      node.name === node.id ||
        node.name === path.slice(path.lastIndexOf('/') + 1)
    ) ?
      undefined
    : node.name
}

const slotsOf = (node: Node): WorkspaceSlot[] =>
  [...node.edgesOut.values()]
    .map(e => ({
      name: e.name,
      type: e.type,
      spec: e.spec.bareSpec,
      ...(e.to ?
        { target: refOf(e.to) }
      : { unresolved: true as const }),
    }))
    .sort((a, b) => byCodeUnit(a.name, b.name))

/**
 * Importers by their edges as the lockfile stores them, `null` for
 * edges two importers share. An importer with no edges is left out.
 */
const unique = (nodes: Set<Node>) => {
  const res = new Map<string, Node | null>()
  for (const node of nodes) {
    const signature = [...node.edgesOut.values()]
      .map(
        e =>
          `${e.name} ${e.type} ${e.spec.bareSpec} ${e.to?.id ?? 'MISSING'}`,
      )
      .sort(byCodeUnit)
      .join('\n')
    if (signature)
      res.set(signature, res.has(signature) ? null : node)
  }
  return res
}

/** a package read from its id, never from the name a lockfile stores */
const refOf = ({ id, resolved }: Node): PackageRef => {
  const [type, first, second] = splitDepID(id)
  switch (type) {
    case 'registry': {
      const at = second.lastIndexOf('@')
      return at > 0 ?
          { name: second.slice(0, at), version: second.slice(at + 1) }
        : { name: second, version: '' }
    }
    case 'git':
      return {
        kind: type,
        name: first,
        version: resolvedCommit(resolved) ?? second,
      }
    default:
      return { kind: type, name: first, version: '' }
  }
}
