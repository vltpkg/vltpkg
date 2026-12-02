import { importerPath } from '../lockfile/load-standalone.ts'
import { claimsOf, complete } from './complete.ts'
import { correspond } from './correspond.ts'
import { nameInconsistencies } from './identity.ts'
import { optionsDiff } from './options.ts'
import { packagesDiff } from './packages.ts'
import { redactResult } from './redact.ts'
import type { LockfileDiff, LockfileSide, Side } from './types.ts'
import { workspacesDiff } from './workspaces.ts'

/**
 * What differs between two lockfiles. `differs` and `unclassified`
 * come from a complete comparison of the two files, so a difference
 * that no entry of the result names is still listed. An absent side
 * is an empty lockfile with no importers. The result is plain data in
 * a fixed order, whatever the key order of the lockfiles, and holds no
 * url credentials.
 */
export const lockfileDiff = (
  base: LockfileSide,
  head: LockfileSide,
  sides: { base: Side; head: Side },
): LockfileDiff => {
  const absent = { base: sides.base.absent, head: sides.head.absent }
  const importers = (side: LockfileSide, isAbsent: boolean) =>
    isAbsent ? [] : [...side.graph.importers]
  const baseImporters = importers(base, absent.base)
  const headImporters = importers(head, absent.head)
  const paths = new Set(
    [...baseImporters, ...headImporters].map(n => importerPath(n.id)),
  )
  const root = paths.delete('.') ? ['.'] : []
  const importerPaths = [...root, ...[...paths].sort()]
  const count = (records: object) => Object.keys(records).length
  const options = optionsDiff(base.data, head.data)
  const workspaces = workspacesDiff(baseImporters, headImporters)
  const { packages, content, sets, totals } = packagesDiff(
    base,
    head,
    correspond(base.graph, head.graph, absent),
    importerPaths,
  )
  const { differs, unclassified } = complete(
    base.data,
    head.data,
    absent,
    claimsOf(base.data, head.data, absent, {
      options,
      workspaces,
      content,
      packages,
    }),
  )
  const result: LockfileDiff = {
    schemaVersion: 1,
    base: { ...sides.base },
    head: { ...sides.head },
    differs,
    totals: {
      ...totals,
      entries: {
        base: count(base.data.nodes),
        head: count(head.data.nodes),
      },
      edges: {
        base: count(base.data.edges),
        head: count(head.data.edges),
      },
      importers: {
        base: baseImporters.length,
        head: headImporters.length,
      },
    },
    importers: importerPaths,
    sets,
    unclassified,
    inconsistencies: [
      ...nameInconsistencies('base', base.data),
      ...nameInconsistencies('head', head.data),
    ],
    options,
    workspaces,
    content,
    packages,
  }
  return redactResult(result)
}
