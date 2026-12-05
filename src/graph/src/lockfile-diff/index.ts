import { importerPath } from '../lockfile/load-standalone.ts'
import type { OptionsChange } from '../lockfile/types.ts'
import { claimsOf, complete } from './complete.ts'
import { correspond } from './correspond.ts'
import { dependencyChanges } from './dependencies.ts'
import { byCodeUnit, nameInconsistencies } from './identity.ts'
import { optionsDiff } from './options.ts'
import { packagesDiff, setKey, table } from './packages.ts'
import { redactResult } from './redact.ts'
import type {
  ContentChange,
  LockfileDiff,
  LockfileSide,
  Side,
} from './types.ts'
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
  const workspaces = workspacesDiff(baseImporters, headImporters)
  const corr = correspond(base.graph, head.graph, absent)
  const sets = table(setKey)
  // (urls that differ only in their credentials are one origin)
  const origins = table<string>(redactResult)
  const { packages, content, inconsistencies, totals } = packagesDiff(
    base,
    head,
    corr,
    importerPaths,
    { sets, origins },
  )
  const dependencies = dependencyChanges(
    corr,
    n => importerPaths.indexOf(importerPath(n.id)),
    sets,
  )
  const options = optionsDiff(base.data, head.data).map(o => {
    const packages = moved(o, content)
    return packages ? { ...o, packages } : o
  })

  // the interned tables in their final order
  const finalSets = sets.finish()
  const finalOrigins = origins.finish()
  for (const d of dependencies) {
    d.importers = finalSets.final(d.importers)
  }
  for (const p of packages) {
    for (const m of [...(p.moves ?? []), ...(p.retargets ?? [])]) {
      if (m.importers !== undefined) {
        m.importers = finalSets.final(m.importers)
      }
    }
    for (const { artifact } of p.versions ?? []) {
      if (artifact?.origin !== undefined) {
        artifact.origin = finalOrigins.final(artifact.origin)
      }
    }
  }

  const { differs, unclassified } = complete(
    base.data,
    head.data,
    absent,
    claimsOf(base.data, head.data, absent, {
      importers: importerPaths,
      sets: finalSets.values,
      options,
      workspaces,
      dependencies,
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
    sets: finalSets.values,
    origins: finalOrigins.values,
    unclassified,
    inconsistencies: [
      ...nameInconsistencies('base', base.data),
      ...[
        ...nameInconsistencies('head', head.data),
        ...inconsistencies,
      ].sort((a, b) => byCodeUnit(a.id, b.id)),
    ],
    options,
    workspaces,
    dependencies,
    content,
    packages,
  }
  return redactResult(result)
}

const REGISTRY_SECTIONS = new Set([
  'registry',
  'registries',
  'scoped-registries',
  'jsr-registries',
])

/**
 * The packages (`name@version`) whose registry url moved the way a
 * registry option entry did: from its old url to its new one, or for
 * an entry on one side only, from or to its url.
 */
const moved = (
  { section, from, to }: OptionsChange,
  content: ContentChange[],
) => {
  if (!REGISTRY_SECTIONS.has(section)) return 0
  const slash = (url?: string) =>
    url === undefined || url.endsWith('/') ? url : `${url}/`
  const units = new Set<string>()
  for (const c of content) {
    if (
      c.field !== 'origin' ||
      (from !== undefined && c.from !== slash(from)) ||
      (to !== undefined && c.to !== slash(to))
    ) {
      continue
    }
    for (const { kind, name, version } of c.members) {
      units.add(JSON.stringify([kind, name, version]))
    }
  }
  return units.size
}
