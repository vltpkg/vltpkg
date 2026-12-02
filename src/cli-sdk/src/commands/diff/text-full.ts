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

/** the instances an entry names, by version, then side */
const instancesOf = (p: PackageChange) => {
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
    for (const id of ids) if (id) v[side].add(id)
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

    for (const [version, ids] of instancesOf(p)) {
      const v = short(version) || 'it'
      for (const side of ['base', 'head'] as const) {
        const other = side === 'base' ? 'head' : 'base'
        const list = [...ids[side]].sort(cmp)
        for (const [i, id] of list.entries()) {
          const lines = routeLines(graphs[side], id, all)
          // an instance on both sides with the same routes is said once
          const both =
            ids[other].has(id) &&
            lines.join('\n') ===
              routeLines(graphs[other], id, all).join('\n')
          if (both && side === 'head') continue
          say(
            v +
              (list.length > 1 ?
                `, instance ${i + 1} of ${list.length}`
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
          `dependencies of ${short(m.from)}, between two instances`
        : `dependencies, ${short(m.from)} → ${short(m.to)}`,
        m.dependencies.map(changeText),
      )
    }
    for (const d of p.dependencies ?? []) {
      say(
        `dependencies of ${short(d.version)}`,
        d.changes.map(changeText),
      )
    }
    for (const v of p.versions ?? []) {
      const at = short(v.version) || 'it'
      for (const g of v.instances ?? []) {
        say(
          `dependencies of ${at} on ` +
            (g.side ?? (v.on === 'base' ? 'base' : 'head')) +
            (g.ids ? ` (${plural(g.ids.length, 'instance')})` : ''),
          g.slots.map(listedText),
        )
      }
      const a = v.artifact
      if (!a) continue
      const bins = Object.entries(a.bins ?? {})
        .sort(([x], [y]) => cmp(x, y))
        .map(([bin, path]) => `${esc(bin)} → ${esc(path)}`)
      say(
        `artifact of ${at}`,
        [
          a.origin === undefined ?
            ''
          : `from ${esc(String(diff.origins[a.origin]))}`,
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
