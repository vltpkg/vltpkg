import type { DepID } from '@vltpkg/dep-id'
import { importerPath, routes } from '@vltpkg/graph'
import type {
  Graph,
  LockfileDiff,
  LockfileDiffTypes,
} from '@vltpkg/graph'
import { escapeUntrusted as esc } from './escape.ts'
import { changeText, movementWords, pkgText } from './text-direct.ts'
import { listedText } from './text-transitive.ts'
import { cmp, pathText, plural, short } from './text.ts'
import type { TextOptions, TextRow, TextSection } from './text.ts'

type PackageChange = LockfileDiffTypes.PackageChange

/**
 * One line per way down from the workspaces to an instance, in the
 * shape `npm explain` prints, with the workspaces that take it.
 */
const routeLines = (graph: Graph, id: DepID, all: boolean) => {
  const ways = new Map<string, string[]>()
  for (const { importer, hops } of routes(graph, id)) {
    const way = hops
      .map(
        h =>
          `${esc(h.name)}@${esc(h.spec)}` +
          (h.type === 'prod' ? '' : ` (${h.type})`) +
          (h.version ? ` → ${short(h.version)}` : ''),
      )
      .join(' > ')
    ways.set(way, [
      ...(ways.get(way) ?? []),
      pathText(importerPath(importer)),
    ])
  }
  return [...ways]
    .sort(([a], [b]) => cmp(a, b))
    .map(([way, paths]) => {
      const who =
        paths.length === 1 ? String(paths[0])
        : all ? `${paths.length} workspaces (${paths.join(', ')})`
        : `${paths.length} workspaces`
      return `${who}: ${way}`
    })
}

/** a version in a header, `it` for a directory dependency */
const at = (version: string) => short(version) || 'it'

/**
 * The instances an entry names, by version, then by each side whose
 * graph holds them (the side the entry names when neither does).
 */
const instancesOf = (
  p: PackageChange,
  graphs: { base: Graph; head: Graph },
) => {
  const versions = new Map<
    string,
    { base: Set<DepID>; head: Set<DepID> }
  >()
  const add = (
    version: string,
    side: 'base' | 'head',
    ids: (DepID | undefined)[] = [],
  ) => {
    const v = versions.get(version) ?? {
      base: new Set<DepID>(),
      head: new Set<DepID>(),
    }
    versions.set(version, v)
    for (const id of ids) {
      if (!id) continue
      const on = (['base', 'head'] as const).filter(s =>
        graphs[s].nodes.has(id),
      )
      for (const s of on.length ? on : [side]) v[s].add(id)
    }
  }
  for (const v of p.versions ?? []) {
    add(v.version, 'base', v.base)
    add(v.version, 'head', v.head)
  }
  for (const m of [...(p.moves ?? []), ...(p.retargets ?? [])]) {
    add(m.from, 'base', [m.base])
    add(m.to, 'head', [m.head])
  }
  for (const d of p.dependencies ?? []) {
    add(d.version, 'base', [d.id])
    add(d.version, 'head', [d.id])
  }
  return [...versions].sort(([a], [b]) => cmp(a, b))
}

/**
 * `In full`: everything the diff and the two graphs say about each of
 * the given entries. Its routes from the workspaces on each side, the
 * dependency changes of each move, the dependencies of an instance
 * compared with nothing and the artifact of a version new on head.
 */
export const inFullSection = (
  diff: LockfileDiff,
  entries: PackageChange[],
  graphs: { base: Graph; head: Graph },
  { all = false }: TextOptions = {},
): TextSection => {
  const row = (p: PackageChange): TextRow => {
    const kind = pkgText({ ...p, version: '' })
    const name = p.label ? `${esc(p.label)} (${kind})` : kind
    const moved = (p.replacements ?? [])
      .map(
        r =>
          `${short(r.from)} → ${short(r.to)} ` +
          `(${movementWords(r, { ...p, version: r.from })})`,
      )
      .join(', ')
    const sub: string[] = []
    const say = (head: string, lines: string[]) =>
      sub.push(head, ...lines.map(l => `  ${l}`))

    for (const [version, ids] of instancesOf(p, graphs)) {
      const every = [...new Set([...ids.base, ...ids.head])].sort(cmp)
      for (const [i, id] of every.entries()) {
        for (const side of ['base', 'head'] as const) {
          if (!ids[side].has(id)) continue
          const other = side === 'base' ? 'head' : 'base'
          const lines = routeLines(graphs[side], id, all)
          // an instance on both sides with the same routes is said once
          const both =
            ids[other].has(id) &&
            lines.join('\n') ===
              routeLines(graphs[other], id, all).join('\n')
          if (both && side === 'head') continue
          say(
            at(version) +
              (every.length > 1 ?
                `, instance ${i + 1} of ${every.length}`
              : '') +
              (both ? ' is on both sides'
              : side === 'base' ? ' was on base'
              : ' is on head') +
              (lines.length ? ', reached by' : (
                ', and no workspace reaches it'
              )),
            lines,
          )
        }
      }
    }

    for (const m of [...(p.moves ?? []), ...(p.retargets ?? [])]) {
      if (!m.dependencies) continue
      say(
        m.from === m.to ?
          `dependencies of ${at(m.from)}, between two instances`
        : `dependencies, ${at(m.from)} → ${at(m.to)}`,
        m.dependencies.map(changeText),
      )
    }
    for (const d of p.dependencies ?? []) {
      say(
        `dependencies of ${at(d.version)}`,
        d.changes.map(changeText),
      )
    }
    for (const v of p.versions ?? []) {
      for (const g of v.instances ?? []) {
        say(
          `dependencies of ${at(v.version)} on ` +
            (g.side ?? (v.on === 'base' ? 'base' : 'head')) +
            (g.ids ? ` (${plural(g.ids.length, 'instance')})` : ''),
          g.slots.map(listedText),
        )
      }
      const a = v.artifact
      if (!a) continue
      const from =
        a.origin === undefined ? undefined : diff.origins[a.origin]
      const bins = Object.entries(a.bins ?? {})
        .sort(([x], [y]) => cmp(x, y))
        .map(([bin, path]) => `${esc(bin)} → ${esc(path)}`)
      say(
        `artifact of ${at(v.version)}`,
        [
          from === undefined ? '' : `from ${esc(from)}`,
          a.format ? `format .${a.format}` : '',
          a.resolved === undefined ?
            ''
          : `resolved ${esc(a.resolved)}`,
          a.integrity === undefined ?
            'no integrity recorded'
          : `integrity ${esc(a.integrity)}`,
          bins.length ? `bins ${bins.join(', ')}` : '',
        ].filter(Boolean),
      )
    }
    return { cells: moved ? [name, moved] : [name], sub }
  }
  return { title: 'In full', rows: entries.map(row) }
}
