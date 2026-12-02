import { splitDepID } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { resolvedCommit } from '../git-pin.ts'
import type { LockfileData } from '../lockfile/types.ts'
import type { Node } from '../node.ts'
import type {
  Inconsistency,
  PackageKind,
  PackageRef,
} from './types.ts'

/**
 * What a package is, read from its id: neither the name a lockfile
 * stores next to the id nor the registry it was resolved from is part
 * of it.
 */
export type Identity = {
  /** `<kind> <name>`: the package, whatever its version */
  key: string
  kind: PackageKind
  /** the package name; for git the remote, else the path or url */
  name: string
  /**
   * The registry version; for git the commit it is locked to, else
   * its committish; empty for directories, tarball urls and workspaces.
   */
  version: string
  /** the registry alias of a registry id */
  registry?: string
}

/** the identity of an id, given the url a lockfile resolves it to */
export const identityOfID = (
  id: DepID,
  resolved?: string,
): Identity => {
  const [type, first, second] = splitDepID(id)
  switch (type) {
    case 'registry': {
      const at = second.lastIndexOf('@')
      const name = at > 0 ? second.slice(0, at) : second
      return {
        key: `registry ${name}`,
        kind: type,
        name,
        version: at > 0 ? second.slice(at + 1) : '',
        registry: first,
      }
    }
    case 'git':
      return {
        key: `git ${first}`,
        kind: type,
        name: first,
        version: resolvedCommit(resolved) ?? second,
      }
    default:
      return {
        key: `${type} ${first}`,
        kind: type,
        name: first,
        version: '',
      }
  }
}

const seen = new WeakMap<Node, Identity>()

export const identityOf = (node: Node): Identity => {
  const cached = seen.get(node)
  if (cached) return cached
  const res = identityOfID(node.id, node.resolved)
  seen.set(node, res)
  return res
}

/** a package read from its id, never from the name a lockfile stores */
export const refOf = (node: Node): PackageRef => {
  const { kind, name, version } = identityOf(node)
  return kind === 'registry' ?
      { name, version }
    : { kind, name, version }
}

/** code-unit order: the same on every machine, whatever the locale */
export const byCodeUnit = (a: string, b: string) =>
  a < b ? -1
  : a > b ? 1
  : 0

/**
 * The registry records of one side whose stored name is not the name
 * in their id, sorted by id.
 */
export const nameInconsistencies = (
  side: Inconsistency['side'],
  data: LockfileData,
): Inconsistency[] => {
  const res: Inconsistency[] = []
  for (const [id, tuple] of Object.entries(data.nodes)) {
    const found = tuple[1]
    if (typeof found !== 'string') continue
    const { kind, name, version } = identityOfID(id as DepID)
    if (kind === 'registry' && name !== found) {
      res.push({
        side,
        kind: 'name',
        id: id as DepID,
        package: { name, version },
        found,
      })
    }
  }
  return res.sort((a, b) => byCodeUnit(a.id, b.id))
}
