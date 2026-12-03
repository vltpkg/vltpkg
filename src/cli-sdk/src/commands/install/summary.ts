import type { Diff, Node, UpToDate } from '@vltpkg/graph'

/**
 * The add / change / remove lists of an install: a package name that is
 * both added and removed is a change, and removed nodes that were never
 * on disk are left out. `nodes` holds the node behind each `add` and
 * `change` entry; entries replayed from `upToDate` have none.
 */
export const installSummary = (i: {
  diff?: Diff
  upToDate?: UpToDate
}) => {
  const added = i.diff?.nodes.add ?? new Set()
  const deleted = i.diff?.nodes.delete ?? new Set()
  // The actual (from) graph represents what was on disk before the install.
  // Used to filter out optional deps that were never installed (e.g.
  // platform-specific binaries). These end up in the delete set via
  // optionalFail but should not be reported as removals.
  const actual = i.diff?.from
  const nodes = new Map<object, Node>()

  // Build a map of deleted nodes by name for detecting changes
  const deletedByName = new Map<
    string,
    { name: string; version?: string }
  >()
  for (const node of deleted) {
    if (node.importer) continue
    // Skip nodes that were never on disk — these are optional deps
    // that failed during install (e.g. wrong platform) and were moved
    // to the delete set by optionalFail.
    if (actual && !actual.nodes.has(node.id)) continue
    deletedByName.set(node.name, {
      name: node.name,
      version: node.version,
    })
  }

  const add: { name: string; version?: string }[] =
    i.upToDate?.add.map(([name, version]) => ({ name, version })) ??
    []
  const change: {
    name: string
    from?: string
    to?: string
  }[] = []
  for (const node of added) {
    if (node.importer) continue
    const prev = deletedByName.get(node.name)
    if (prev) {
      // Package exists in both add and delete = changed
      const entry = {
        name: node.name,
        from: prev.version,
        to: node.version,
      }
      change.push(entry)
      nodes.set(entry, node)
      deletedByName.delete(node.name)
    } else {
      const entry = { name: node.name, version: node.version }
      add.push(entry)
      nodes.set(entry, node)
    }
  }

  // Remaining deleted nodes that weren't matched = pure removals
  const remove = [...deletedByName.values()]

  return { add, change, remove, nodes }
}

const diffs = new WeakMap<object, Diff>()

/**
 * Keep the diff of an install next to a result that does not carry it,
 * for the markdown view. The result, and what other views print of it,
 * stays as it is.
 */
export const withDiff = <R extends object>(
  result: R,
  diff?: Diff,
): R => {
  if (diff) diffs.set(result, diff)
  return result
}

/** The diff kept with {@link withDiff}, if any. */
export const diffOf = (result: object): Diff | undefined =>
  diffs.get(result)
