import type { DepID } from '@vltpkg/dep-id'
import type { LockfileData } from '@vltpkg/graph'
import type { DiffLockfileProvider } from '@vltpkg/query'

/**
 * Returns the ids of the packages that only the `head` lockfile has,
 * and of the packages that have a dependency the two lockfiles record
 * differently.
 */
export const changedLockfileIDs = (
  base: LockfileData,
  head: LockfileData,
): Set<DepID> => {
  const ids = new Set<DepID>()
  for (const id of Object.keys(head.nodes) as DepID[]) {
    if (!Object.hasOwn(base.nodes, id)) ids.add(id)
  }
  // An edge key is the id of the dependent, a space, and the name of
  // the dependency. The value holds the type, the spec and the id the
  // dependency resolves to.
  const dependent = (key: string) =>
    key.slice(0, key.indexOf(' ')) as DepID
  const baseEdges: Record<string, string> = base.edges
  const headEdges: Record<string, string> = head.edges
  for (const [key, value] of Object.entries(headEdges)) {
    if (baseEdges[key] !== value) ids.add(dependent(key))
  }
  // A dependency that was dropped also changes its dependent.
  for (const key of Object.keys(baseEdges)) {
    if (!Object.hasOwn(headEdges, key)) ids.add(dependent(key))
  }
  return ids
}

/**
 * Creates a {@link DiffLockfileProvider} that reads the two lockfiles
 * a commitish names the way `vlt diff lockfile` does: `<a>` compares
 * that commit with the working tree, `<a>..<b>` compares two commits,
 * and `<a>...<b>` starts from their merge base.
 * @param {string} projectRoot - The absolute path to the
 *   project root directory.
 * @returns {DiffLockfileProvider} A function that takes a
 *   commitish and returns the ids of the packages a lockfile change
 *   touched, or `undefined` when a side has no lockfile.
 */
export const createDiffLockfileProvider = (
  projectRoot: string,
): DiffLockfileProvider => {
  // Cache results per commitish to avoid repeated git calls
  const cache = new Map<
    string,
    Promise<ReadonlySet<DepID> | undefined>
  >()

  const read = async (commitish: string) => {
    // This is loaded here so that commands only pay for the diff
    // sources when a query uses `:affected()`.
    const { readSides } = await import('./commands/diff/sources.ts')
    const { base, head } = await readSides([commitish], {
      projectRoot,
      cwd: projectRoot,
    })
    // A project that does not commit its lockfile has nothing to
    // compare, so only file changes count for it.
    if (base.info.absent || head.info.absent) return undefined
    return changedLockfileIDs(base.data, head.data)
  }

  return (commitish: string) => {
    const cached = cache.get(commitish)
    if (cached) return cached
    const result = read(commitish)
    cache.set(commitish, result)
    return result
  }
}
