import type { Edge } from '../edge.ts'
import { importerPath } from '../lockfile/load-standalone.ts'
import {
  LockfileNodeFlagDev,
  LockfileNodeFlagOptional,
} from '../lockfile/types.ts'
import type { OptionsChange } from '../lockfile/types.ts'
import type { Node } from '../node.ts'
import { claimsOf, complete } from './complete.ts'
import { correspond } from './correspond.ts'
import { dependencyChanges } from './dependencies.ts'
import {
  byCodeUnit,
  identityOf,
  nameInconsistencies,
  refOf,
} from './identity.ts'
import { optionsDiff } from './options.ts'
import { packagesDiff, setKey, table } from './packages.ts'
import type { Table } from './packages.ts'
import {
  reach,
  reachedWithout,
  rowsOf,
  under,
  unionOf,
  viaOf,
} from './reach.ts'
import { redactResult } from './redact.ts'
import type {
  ContentChange,
  DependencyChange,
  Inconsistency,
  LockfileDiff,
  LockfileSide,
  PackageChange,
  PackageRef,
  Side,
  SlotSide,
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
  const rowOf = (n: Node) => importerPaths.indexOf(importerPath(n.id))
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
  const { changes, edges } = dependencyChanges(corr, rowOf, sets)
  // the importers added or removed are edits too
  for (const { base: x, head: y } of corr.importers) {
    if (x && !y) edges.base.push(...x.edgesOut.values())
    if (y && !x) edges.head.push(...y.edgesOut.values())
  }
  const reached = {
    base: reachOf(base, baseImporters, edges.base, importerPaths),
    head: reachOf(head, headImporters, edges.head, importerPaths),
  }
  const brought = placeVersions(packages, reached, sets, rowOf)
  const brings = (
    side: 'base' | 'head',
    name: string,
    s?: SlotSide,
  ) =>
    (s?.target &&
      brought.get(`${side} ${name} ${s.target.version}`)) ??
    0
  const dependencies: DependencyChange[] = changes.map(d => ({
    ...d,
    brings: {
      added: brings('head', d.name, d.to),
      removed: brings('base', d.name, d.from),
    },
  }))
  const options = optionsDiff(base.data, head.data).map(o => {
    const packages = moved(o, content)
    return packages ? { ...o, packages } : o
  })

  // the interned tables in their final order
  const finalSets = sets.finish()
  const finalOrigins = origins.finish()
  const final = (s?: { base?: number; head?: number }) => {
    if (s?.base !== undefined) s.base = finalSets.final(s.base)
    if (s?.head !== undefined) s.head = finalSets.final(s.head)
  }
  for (const d of dependencies) {
    d.importers = finalSets.final(d.importers)
  }
  for (const p of packages) {
    for (const m of [...(p.moves ?? []), ...(p.retargets ?? [])]) {
      if (m.importers !== undefined) {
        m.importers = finalSets.final(m.importers)
      }
    }
    for (const v of p.versions ?? []) {
      if (v.artifact?.origin !== undefined) {
        v.artifact.origin = finalOrigins.final(v.artifact.origin)
      }
      final(v.direct)
      final(v.reach)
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
      ...nameInconsistencies('head', head.data),
      ...inconsistencies,
      ...flagInconsistencies(base, head, reached),
    ].sort(
      (a, b) => byCodeUnit(a.side, b.side) || byCodeUnit(a.id, b.id),
    ),
    options,
    workspaces,
    dependencies,
    content,
    ...devOnlyOf(reached),
    packages,
  }
  return redactResult(result)
}

/**
 * The versions that importers reach on both sides, and only through
 * dev dependencies on one side, under that side.
 */
const devOnlyOf = (reached: { base: Reached; head: Reached }) => {
  const versions = ({ graph, reach, prod }: Reached) => {
    const res = new Map<string, { ref: PackageRef; prod: boolean }>()
    for (const node of graph.nodes.values()) {
      if (node.importer || !reach.get(node)) continue
      const { kind, name, version } = identityOf(node)
      const k = JSON.stringify([kind, name, version])
      const v = res.get(k) ?? { ref: refOf(node), prod: false }
      v.prod ||= prod.has(node)
      res.set(k, v)
    }
    return res
  }
  const head = versions(reached.head)
  const devOnly: { base?: PackageRef[]; head?: PackageRef[] } = {}
  for (const [k, b] of [...versions(reached.base)].sort(
    ([, { ref: x }], [, { ref: y }]) =>
      byCodeUnit(x.kind ?? '', y.kind ?? '') ||
      byCodeUnit(x.name, y.name) ||
      byCodeUnit(x.version, y.version),
  )) {
    const h = head.get(k)
    if (h && h.prod !== b.prod) {
      ;(devOnly[b.prod ? 'head' : 'base'] ??= []).push(b.ref)
    }
  }
  return devOnly.base || devOnly.head ? { devOnly } : undefined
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

/** What one side's edges say: who reaches what, and through what. */
type Reached = ReturnType<typeof reachOf>

/**
 * The reach of one side's importers (rows are the result's
 * `importers`) and of its direct dependencies (one row per name and
 * version), the direct dependency each node hangs under (of the edited
 * ones, and of all), and what is reached without dev, or without
 * optional, dependencies.
 */
const reachOf = (
  { graph }: LockfileSide,
  importers: Node[],
  edited: Edge[],
  paths: string[],
) => {
  const rows = paths.map(p =>
    importers.filter(n => importerPath(n.id) === p),
  )
  const direct: Edge[] = []
  const ways = new Map<string, Node[]>()
  for (const importer of importers) {
    for (const e of importer.edgesOut.values()) {
      direct.push(e)
      if (!e.to || e.to.importer) continue
      const key = `${e.name} ${identityOf(e.to).version}`
      const starts = ways.get(key)
      if (starts) starts.push(e.to)
      else ways.set(key, [e.to])
    }
  }
  return {
    graph,
    reach: reach(graph, rows),
    ways: reach(graph, [...ways.values()]),
    tiers: { edited: under(edited), any: under(direct) },
    prod: reachedWithout(graph, new Set(['dev'])),
    required: reachedWithout(
      graph,
      new Set(['optional', 'peerOptional']),
    ),
  }
}

/**
 * Says of every version entry, per side, which importers depend on it
 * and which reach it, whether only dev or optional dependencies do,
 * and for a version on one side only what it hangs under. Returns how
 * many added and removed versions hang under each edit, keyed by side,
 * name and version.
 */
const placeVersions = (
  packages: PackageChange[],
  reached: { base: Reached; head: Reached },
  sets: Table<number[]>,
  rowOf: (importer: Node) => number,
) => {
  const brought = new Map<string, number>()
  for (const { versions = [], replacements = [] } of packages) {
    for (const v of versions) {
      for (const side of ['base', 'head'] as const) {
        const ids = v[side]
        if (!ids) continue
        const r = reached[side]
        const nodes = ids
          .map(id => r.graph.nodes.get(id))
          .filter(n => n !== undefined)
        const reachRows = rowsOf(unionOf(r.reach, nodes))
        if (!reachRows.length) continue
        ;(v.reach ??= {})[side] = sets.add(reachRows)
        const directRows = new Set<number>()
        for (const n of nodes) {
          for (const e of n.edgesIn) {
            if (e.from.importer) directRows.add(rowOf(e.from))
          }
        }
        if (directRows.size) {
          ;(v.direct ??= {})[side] = sets.add([...directRows])
        }
        if (!nodes.some(n => r.prod.has(n))) {
          ;(v.devOnly ??= {})[side] = true
        }
        if (!nodes.some(n => r.required.has(n))) {
          ;(v.optionalOnly ??= {})[side] = true
        }
        if (v.on !== side) continue
        const via = viaOf(
          r.tiers,
          nodes,
          rowsOf(unionOf(r.ways, nodes)).length,
        )
        if (!via) continue
        v.via = via
        const end = replacements.some(x =>
          side === 'base' ? x.from === v.version : x.to === v.version,
        )
        if (!via.edit || end) continue
        const key = `${side} ${via.name} ${via.version}`
        brought.set(key, (brought.get(key) ?? 0) + 1)
      }
    }
  }
  return brought
}

/**
 * The records whose stored dev or optional flag the edges contradict:
 * an importer reaches them without a dependency of that kind. Only ids
 * on one side, and ids on both sides whose stored or derived flag
 * changed; once per side, package and flag, with the first id.
 */
const flagInconsistencies = (
  base: LockfileSide,
  head: LockfileSide,
  reached: { base: Reached; head: Reached },
) => {
  const found = new Map<string, Inconsistency & { kind: 'flag' }>()
  const stored = ({ data }: LockfileSide, id: Node['id']) =>
    Number(data.nodes[id]?.[0]) | 0
  for (const [side, s, o] of [
    ['base', base, head],
    ['head', head, base],
  ] as const) {
    const r = reached[side]
    const other = reached[side === 'base' ? 'head' : 'base']
    for (const node of r.graph.nodes.values()) {
      if (node.importer) continue
      const twin = other.graph.nodes.get(node.id)
      for (const [flag, bit, set, otherSet] of [
        ['dev', LockfileNodeFlagDev, r.prod, other.prod],
        [
          'optional',
          LockfileNodeFlagOptional,
          r.required,
          other.required,
        ],
      ] as const) {
        if (!(stored(s, node.id) & bit) || !set.has(node)) continue
        // on both sides, and the flag did not change
        if (
          twin &&
          stored(o, node.id) & bit &&
          (otherSet.has(twin) || !other.reach.get(twin))
        ) {
          continue
        }
        const { key, version } = identityOf(node)
        const k = `${side} ${key} ${version} ${flag}`
        const had = found.get(k)
        if (had && byCodeUnit(had.id, node.id) < 0) continue
        found.set(k, {
          side,
          id: node.id,
          package: refOf(node),
          kind: 'flag',
          found: flag,
        })
      }
    }
  }
  return [...found.values()].sort((a, b) =>
    byCodeUnit(a.found, b.found),
  )
}
