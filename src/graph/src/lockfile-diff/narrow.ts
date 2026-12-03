import type { DepID } from '@vltpkg/dep-id'
import type { Graph } from '../graph.ts'
import { importerPath } from '../lockfile/load-standalone.ts'
import type { Node } from '../node.ts'
import { identityOf } from './identity.ts'
import { setKey, table } from './packages.ts'
import type {
  ContentMember,
  Filter,
  LockfileDiff,
  Matched,
  PackageChange,
  PackageRef,
  SelectedIDs,
} from './types.ts'

type SideName = keyof SelectedIDs

/**
 * A copy of the result of `lockfileDiff()` cut down to what a filter
 * selected, given the node ids it matched in the graph of each side.
 * An entry is kept when an instance it names on base was selected in
 * the base graph, or one on head in the head graph, and says which
 * (`matched`): a package by the instances of its versions, of its
 * dependency changes and of the ends of its moves and retargets; a
 * dependency edit by what it resolves to; a workspace by its importer;
 * a content change by its members, of which only the selected ones
 * stay, and so do the `devOnly` versions selected on either side. With
 * `importers` (the importers inside a scope, on each side), every list
 * of importers is cut down to those. `differs`, `totals`, `options`,
 * `unclassified`, `inconsistencies` and `brings` stay those of the
 * whole lockfiles.
 */
export const narrowLockfileDiff = (
  diff: LockfileDiff,
  graphs: { base: Graph; head: Graph },
  {
    scope,
    target,
    selected,
    importers,
  }: {
    scope?: string
    target?: string
    selected: SelectedIDs
    importers?: SelectedIDs
  },
): LockfileDiff => {
  const {
    schemaVersion,
    base,
    head,
    differs,
    filter: _filter,
    ...rest
  } = structuredClone(diff)
  const hit = (side: SideName, id?: DepID) =>
    !!id && selected[side].has(id)
  let units: Record<SideName, Map<string, DepID[]>> | undefined
  /** the instances of a `name@version` on a side */
  const instances = (side: SideName, key: string, version: string) =>
    (units ??= {
      base: unitsOf(graphs.base),
      head: unitsOf(graphs.head),
    })[side].get(JSON.stringify([key, version]))
  /** an instance of a `name@version` was selected on a side */
  const picked = (side: SideName, key: string, version: string) =>
    !!instances(side, key, version)?.some(id => hit(side, id))
  const byPath = (graph: Graph) =>
    new Map<string | undefined, Node>(
      [...graph.importers].map(n => [importerPath(n.id), n]),
    )
  const importerAt = {
    base: byPath(graphs.base),
    head: byPath(graphs.head),
  }
  const at = (side: SideName, row: number) =>
    importerAt[side].get(diff.importers[row])
  /** a row of `importers` is inside the scope, on a side or either */
  const inScope = (row: number, side?: SideName): boolean => {
    if (!side) return inScope(row, 'base') || inScope(row, 'head')
    const id = at(side, row)?.id
    return !importers || (!!id && importers[side].has(id))
  }
  /** the rows of a set that are inside the scope */
  const rowsIn = (index: number, side?: SideName) =>
    diff.sets[index]?.filter(r => inScope(r, side))
  const sets = table(setKey)
  /** the rows of a set inside the scope, interned, if any */
  const cut = (index: number, side?: SideName) => {
    const rows = rowsIn(index, side)
    return rows?.length ? sets.add(rows) : undefined
  }

  const packages = rest.packages.flatMap(p => {
    const { versions = [], replacements = [] } = p
    const named = (side: SideName) =>
      [
        ...versions.flatMap(v => v[side] ?? []),
        ...(p.dependencies ?? []).map(d => d.id),
        ...endsOf(p).map(m => m[side]),
      ].some(id => hit(side, id)) ||
      // the end of a replacement with no version entry: a git
      // dependency locked to another commit at the same id
      replacements.some(r => {
        const version = side === 'base' ? r.from : r.to
        return (
          !versions.some(v => v.version === version) &&
          picked(side, keyOf(p), version)
        )
      })
    const matched = matchOf(named('base'), named('head'))
    if (!matched) return []
    eachSet(p, cut)
    return [{ ...p, matched }]
  })
  const dependencies = rest.dependencies.flatMap(d => {
    const rows = rowsIn(d.importers)
    const to = (side: SideName) =>
      !!rows?.some(r =>
        hit(side, at(side, r)?.edgesOut.get(d.name)?.to?.id),
      )
    const matched = matchOf(to('base'), to('head'))
    return matched && rows ?
        [{ ...d, importers: sets.add(rows), matched }]
      : []
  })
  const workspaces = rest.workspaces.flatMap(w => {
    const on = (side: SideName, path: string) =>
      hit(side, importerAt[side].get(path)?.id)
    const matched =
      w.change === 'moved' ?
        matchOf(on('base', w.from), on('head', w.to))
      : matchOf(
          w.change === 'removed' && on('base', w.path),
          w.change === 'added' && on('head', w.path),
        )
    return matched ? [{ ...w, matched }] : []
  })
  const content = rest.content.flatMap(c => {
    const onBase = (m: ContentMember) =>
      hit('base', 'id' in m ? m.id : m.base)
    const onHead = (m: ContentMember) =>
      hit('head', 'id' in m ? m.id : m.head)
    const members = c.members.filter(m => onBase(m) || onHead(m))
    const matched = matchOf(
      members.some(onBase),
      members.some(onHead),
    )
    return matched ? [{ ...c, members, matched }] : []
  })

  // the sets in use, in the order the whole result has them
  const { values, final } = sets.finish()
  for (const d of dependencies) d.importers = final(d.importers)
  for (const p of packages) eachSet(p, final)

  // name@version units, as `lockfileDiff()` counts its totals
  const totals = { added: 0, removed: 0, changed: 0 }
  for (const { versions = [], replacements = [] } of packages) {
    for (const { on, version } of versions) {
      if (on === 'both') continue
      const end = replacements.some(
        r => (on === 'head' ? r.to : r.from) === version,
      )
      if (!end) totals[on === 'head' ? 'added' : 'removed']++
    }
    totals.changed += replacements.length
  }
  const changed = new Set<string>()
  for (const { field, storedOnly, members } of content) {
    if (storedOnly || field === 'dev' || field === 'optional')
      continue
    for (const m of members) {
      const key = keyOf(m)
      if (
        instances('base', key, m.version) &&
        instances('head', key, m.version)
      ) {
        changed.add(JSON.stringify([key, m.version]))
      }
    }
  }
  totals.changed += changed.size

  const devOnly: NonNullable<LockfileDiff['devOnly']> = {}
  for (const side of ['base', 'head'] as const) {
    const refs = rest.devOnly?.[side]?.filter(
      r =>
        picked('base', keyOf(r), r.version) ||
        picked('head', keyOf(r), r.version),
    )
    if (refs?.length) devOnly[side] = refs
  }
  if (devOnly.base || devOnly.head) rest.devOnly = devOnly
  else delete rest.devOnly

  const filter: Filter = {
    ...(scope === undefined ? undefined : { scope }),
    ...(target === undefined ? undefined : { target }),
    kept: packages.length,
    of: diff.packages.length,
    head: [
      ...packages,
      ...dependencies,
      ...workspaces,
      ...content,
    ].filter(e => e.matched !== 'base').length,
    totals,
  }
  return {
    schemaVersion,
    base,
    head,
    differs,
    filter,
    ...rest,
    sets: values,
    workspaces,
    dependencies,
    content,
    packages,
  }
}

const matchOf = (
  base: boolean,
  head: boolean,
): Matched | undefined =>
  base && head ? 'both'
  : head ? 'head'
  : base ? 'base'
  : undefined

/** `<kind> <name>`, as `identityOf()` keys a package */
const keyOf = ({ kind, name }: Omit<PackageRef, 'version'>) =>
  `${kind ?? 'registry'} ${name}`

/** the instance ids of each `name@version` of a graph */
const unitsOf = (graph: Graph) => {
  const units = new Map<string, DepID[]>()
  for (const n of graph.nodes.values()) {
    if (n.importer) continue
    const { key, version } = identityOf(n)
    const unit = JSON.stringify([key, version])
    units.set(unit, [...(units.get(unit) ?? []), n.id])
  }
  return units
}

const endsOf = (p: PackageChange) => [
  ...(p.moves ?? []),
  ...(p.retargets ?? []),
]

/**
 * Puts each importer set index of a package entry through `f`, with
 * the side the set is of (either, for a move). An index `f` gives
 * nothing for is left out, and so is a `direct` or `reach` with no side
 * left.
 */
const eachSet = (
  p: PackageChange,
  f: (index: number, side?: SideName) => number | undefined,
) => {
  for (const v of p.versions ?? []) {
    for (const key of ['direct', 'reach'] as const) {
      const was = v[key]
      if (!was) continue
      const now: { base?: number; head?: number } = {}
      for (const side of ['base', 'head'] as const) {
        const i =
          was[side] === undefined ? undefined : f(was[side], side)
        if (i !== undefined) now[side] = i
      }
      if (now.base === undefined && now.head === undefined)
        delete v[key]
      else v[key] = now
    }
  }
  for (const m of endsOf(p)) {
    const i = m.importers === undefined ? undefined : f(m.importers)
    if (i === undefined) delete m.importers
    else m.importers = i
  }
}
