import { basename } from 'node:path'
import { splitDepID } from '@vltpkg/dep-id'
import { defaultRegistryName } from '@vltpkg/spec'
import type { EdgeLike, NodeLike } from '@vltpkg/types'
import type { LoadedConfig } from './config/index.ts'
import {
  MAX_DOC,
  MAX_INLINE,
  clean,
  code,
  compare,
  fence,
  pkgId,
  projectLabel,
  truncated,
} from './markdown.ts'

/** what `vlt ls` and `vlt query` return, as far as this view reads it */
export type GraphMarkdownResult = {
  edges: EdgeLike[]
  nodes: NodeLike[]
  importers: Set<NodeLike>
}

const NO_DEPENDENTS =
  "truncated: dependents omitted; `vlt query '#<name>'` lists who depends on one package"
const NARROW =
  "narrow the query, eg `vlt query '[name^=a]'` (names that start with a), `vlt query ':root > *'` (direct dependencies)"
const DIRECT_ONLY = "direct dependencies; `vlt query '*'` lists all"
/** a result with more rows than this prints no `path:` lines */
const MAX_PATH_ROWS = 10
/** the rank of a dependent that is neither the project nor a workspace */
const PACKAGE = 2

type Dependent = {
  rank: number
  name: string
  version: string
  text: string
}

type Row = {
  name: string
  version: string
  /** `name@version [flags]`, or `name (missing)` */
  head: string
  /** unset for a dependency that is missing */
  node?: NodeLike
  dependents: Dependent[]
  /** edges into the package that are not in the result */
  others: number
}

/**
 * The `markdown` view of `vlt ls` and `vlt query`: a line of counts,
 * then the matched packages in a `text` fence. `query` is the query the
 * user gave, if any.
 *
 * `vlt ls` with no names, `--target` or `--scope` lists each direct
 * dependency under the project or workspace that declares it, unless
 * that does not fit. Anything else is one row per matched package with
 * its dependents.
 *
 * Over {@link MAX_DOC} characters it drops the paths, then the
 * dependents, then the last lines, and says so in `truncated:` lines.
 */
export const graphMarkdownView = (
  result: GraphMarkdownResult,
  conf: LoadedConfig,
  query?: string,
): string => {
  const direct =
    conf.command === 'list' && !query && !conf.get('scope')
  const { edges, nodes, absent } = selection(result)
  const rows = buildRows(edges, nodes)
  const matching =
    query ? ` match ${code(clean(query, { max: MAX_INLINE }))}` : ''
  const root = [...result.importers][0]?.graph.mainImporter
  const project =
    root ?
      projectLabel(root.manifest ?? undefined, root.projectRoot)
    : projectLabel(
        conf.options.packageJson.maybeRead(conf.options.projectRoot),
        conf.options.projectRoot,
      )
  if (!rows.length && !edges.length) {
    return query ?
        `0 packages${matching}`
      : `${project}: 0 packages, 0 edges`
  }

  const missing = rows.filter(r => !r.node).length
  const summary = [
    `${project}: ${matchedCounts(rows)}, ${count(edges.length, 'edge')}${matching}`,
    direct ? DIRECT_ONLY : '',
    absent ?
      `${count(absent, 'optional or peer edge')} not installed (counted, not listed)`
    : '',
    missing ?
      `${count(missing, 'dependency', 'dependencies')} missing, listed as (missing)`
    : '',
  ].filter(Boolean)
  // the fence is empty when only absent edges matched
  const render = (notes: string[], lines: string[]): string =>
    [
      [...summary, ...notes].join('\n'),
      fence(lines.join('\n'), 'text'),
    ]
      .filter(Boolean)
      .join('\n\n')

  const forward = direct && importerRows(edges, nodes)
  if (forward) {
    const grouped = render([], forward)
    if (grouped.length <= MAX_DOC) return grouped
  }
  if (rows.length <= MAX_PATH_ROWS) {
    const traced = render(
      [],
      rows.flatMap(row => [fullRow(row), ...pathLine(row)]),
    )
    if (traced.length <= MAX_DOC) return traced
  }
  const full = render([], rows.map(fullRow))
  if (full.length <= MAX_DOC) return full

  // names only, each once: a name@version can have one row per install
  const names = [...new Set(rows.map(r => r.head))]
  const brief = render([NO_DEPENDENTS], names)
  if (brief.length <= MAX_DOC) return brief

  const cut = (kept: number): string =>
    render(
      [
        truncated(kept, names.length, 'lines shown', NARROW),
        NO_DEPENDENTS,
      ],
      names.slice(0, kept),
    )
  // the most names that fit
  let lo = 0
  let hi = names.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (cut(mid).length <= MAX_DOC) lo = mid
    else hi = mid - 1
  }
  return cut(lo)
}

const count = (n: number, one: string, many = `${one}s`): string =>
  `${n} ${n === 1 ? one : many}`

/**
 * `5 packages`, with the project and the workspaces named after it
 * when they matched: `5 packages, the project and 2 workspaces`.
 */
const matchedCounts = (rows: Row[]): string => {
  const nodes = rows.flatMap(r => r.node ?? [])
  const project = nodes.some(n => n.mainImporter)
  const workspaces = nodes.filter(
    n => n.importer && !n.mainImporter,
  ).length
  const packages = nodes.length - workspaces - Number(project)
  return [
    packages || packages === nodes.length ?
      count(packages, 'package')
    : '',
    project ? 'the project' : '',
    workspaces ? count(workspaces, 'workspace') : '',
  ]
    .filter(Boolean)
    .join(', ')
    .replace(/, ([^,]+)$/, ' and $1')
}

/**
 * The edges and importers the human view highlights: walking down from
 * the importers of the result, so that `--scope` narrows it too.
 */
const selection = ({
  edges,
  nodes,
  importers,
}: GraphMarkdownResult): {
  edges: EdgeLike[]
  /** matched importers that no selected edge points to */
  nodes: NodeLike[]
  /** selected optional and peer edges with nothing installed */
  absent: number
} => {
  const matchedEdges = new Set(edges)
  const matchedNodes = new Set(nodes)
  const selected: EdgeLike[] = []
  const seen = new Set(importers)
  for (const node of seen) {
    // a dependency on a workspace hides its workspace edge, as in the
    // human view
    const out = new Map([
      ...(node.workspaces ?? []),
      ...node.edgesOut,
    ])
    for (const edge of out.values()) {
      if (
        matchedEdges.has(edge) &&
        (!edge.to || matchedNodes.has(edge.to))
      ) {
        selected.push(edge)
      }
      if (edge.to) seen.add(edge.to)
    }
  }
  const targets = new Set(selected.map(e => e.to))
  return {
    edges: selected,
    nodes: [...importers].filter(
      n => matchedNodes.has(n) && !targets.has(n),
    ),
    absent: selected.filter(e => !e.to && !isRequired(e)).length,
  }
}

/** a dependency that has to be installed: not optional, not a peer */
const isRequired = (edge: EdgeLike): boolean =>
  edge.type === 'prod' || edge.type === 'dev'

/** one row per package, by name then version */
const buildRows = (edges: EdgeLike[], nodes: NodeLike[]): Row[] => {
  const selected = new Set(edges)
  const rows = new Map<NodeLike | string, Row>()
  const rowOf = (node: NodeLike): Row => {
    let row = rows.get(node)
    if (!row) {
      row = {
        name: nodeName(node),
        version: clean(node.version),
        head: nodeHead(node),
        node,
        dependents: [],
        others: 0,
      }
      for (const edge of node.edgesIn) {
        if (!selected.has(edge)) row.others++
      }
      rows.set(node, row)
    }
    return row
  }

  for (const edge of edges) {
    if (edge.to) {
      rowOf(edge.to).dependents.push(dependent(edge))
    } else if (isRequired(edge)) {
      const name = clean(edge.name, { max: MAX_INLINE })
      const head = `${name} (missing)`
      const row = rows.get(head) ?? {
        name,
        version: '',
        head,
        dependents: [],
        others: 0,
      }
      rows.set(head, row)
      row.dependents.push(dependent(edge))
    }
  }
  for (const node of nodes) rowOf(node)

  const sorted = [...rows.values()].sort(
    (a, b) =>
      compare(a.name, b.name) ||
      compare(a.version, b.version) ||
      compare(a.head, b.head),
  )
  // the project first, then workspaces, then packages
  for (const { dependents } of sorted) {
    dependents.sort(
      (a, b) =>
        a.rank - b.rank ||
        compare(a.name, b.name) ||
        compare(a.version, b.version) ||
        compare(a.text, b.text),
    )
  }
  return sorted
}

/**
 * Each importer's dependencies indented under it: the project first,
 * then its workspaces by directory, `name at dir`. An importer that is
 * itself in the result is named `name@version`. Nothing when an edge
 * starts at another package, or a matched importer lists nothing.
 */
const importerRows = (
  edges: EdgeLike[],
  nodes: NodeLike[],
): string[] | undefined => {
  const groups = new Map<NodeLike, EdgeLike[]>()
  for (const edge of edges) {
    if (!edge.from.importer) return undefined
    // counted, not listed
    if (!edge.to && !isRequired(edge)) continue
    const group = groups.get(edge.from)
    if (group) group.push(edge)
    else groups.set(edge.from, [edge])
  }
  if (!nodes.every(n => groups.has(n))) return undefined

  const matched = new Set([...nodes, ...edges.map(e => e.to)])
  return [...groups]
    .sort(
      ([a], [b]) =>
        Number(b.mainImporter) - Number(a.mainImporter) ||
        compare(pathOf(a), pathOf(b)),
    )
    .flatMap(([importer, group]) => {
      const name =
        matched.has(importer) ?
          nodeLabel(importer)
        : nodeName(importer)
      const children = group
        .map(edge => {
          const { to } = edge
          const details = edgeDetails(edge)
          if (!to) {
            const missing = clean(edge.name, { max: MAX_INLINE })
            return {
              name: missing,
              version: '',
              text: `${missing} (missing, ${details})`,
            }
          }
          // an importer with a line of its own is not flagged
          return {
            name: nodeName(to),
            version: clean(to.version),
            text: `${nodeHead(to, groups.has(to))} (${details})`,
          }
        })
        .sort(
          (a, b) =>
            compare(a.name, b.name) ||
            compare(a.version, b.version) ||
            compare(a.text, b.text),
        )
      return [
        importer.mainImporter ? name : (
          `${name} at ${pathOf(importer)}`
        ),
        ...children.map(c => `  ${c.text}`),
      ]
    })
}

/**
 * `head <- dependent (range type), ..., +N other dependents`, or
 * `head (+N other dependents)` when none is listed
 */
const fullRow = ({ head, dependents, others }: Row): string => {
  const more = others ? `+${count(others, 'other dependent')}` : ''
  if (!dependents.length) return more ? `${head} (${more})` : head
  const list = dependents.map(d => d.text)
  return `${head} <- ${[...list, more].filter(Boolean).join(', ')}`
}

/**
 * `  path: project > a@1.0.0 > name@version`, for a package that no
 * listed dependent ties to the project or a workspace
 */
const pathLine = ({ node, dependents }: Row): string[] => {
  if (!node || node.importer) return []
  if (dependents.some(d => d.rank < PACKAGE)) return []
  const path = shortestPath(node)
  return path ? [`  path: ${path}`] : []
}

/**
 * One shortest chain from an importer down to the package, over the
 * whole graph: a walk up `edgesIn`, one level at a time, each level
 * sorted so that ties go to the first name in code-unit order.
 */
const shortestPath = (target: NodeLike): string | undefined => {
  // each dependent, linked to the package it leads down to
  const down = new Map<NodeLike, NodeLike | undefined>([
    [target, undefined],
  ])
  let level = [target]
  while (level.length) {
    const next: NodeLike[] = []
    for (const node of level) {
      for (const { from } of node.edgesIn) {
        if (down.has(from)) continue
        down.set(from, node)
        next.push(from)
      }
    }
    level = next.sort(
      (a, b) =>
        compare(nodeLabel(a), nodeLabel(b)) || compare(a.id, b.id),
    )
    const start = level.find(n => n.importer)
    if (start) {
      const path = [nodeName(start)]
      for (let n = down.get(start); n; n = down.get(n)) {
        path.push(nodeLabel(n))
      }
      return path.join(' > ')
    }
  }
  return undefined
}

/** the name, or the project's directory when the project has none */
const nodeName = (node: NodeLike): string =>
  clean(
    node.mainImporter ?
      node.manifest?.name || basename(node.projectRoot)
    : node.name,
    { max: MAX_INLINE },
  )

/** `name@version`, after the registry name when it is not the default */
const nodeLabel = (node: NodeLike): string => {
  const [type, registry] = splitDepID(node.id)
  const prefix =
    type === 'registry' && registry !== defaultRegistryName ?
      `${clean(registry, { max: MAX_INLINE })}:`
    : ''
  return `${prefix}${pkgId(nodeName(node), node.version)}`
}

/** a workspace's directory, from the project root */
const pathOf = (node: NodeLike): string =>
  clean(node.location, { max: MAX_INLINE })
    .replaceAll('\\', '/')
    .replace(/^\.\//, '')

/**
 * `name@version [flags]`, the flags only when set. `listed` leaves out
 * the flag of an importer that has a line of its own.
 */
const nodeHead = (node: NodeLike, listed = false): string => {
  const [type] = splitDepID(node.id)
  const flags = [
    node.importer && listed ? ''
    : node.mainImporter ? 'root'
    : node.importer ? `workspace ${pathOf(node)}`
    : type === 'registry' ? ''
    : type,
    node.manifest?.deprecated ? 'deprecated' : '',
  ].filter(Boolean)
  const label = nodeLabel(node)
  return flags.length ? `${label} [${flags.join(', ')}]` : label
}

/**
 * `range type`: the type is left out for `prod`, and an alias prints
 * its whole spec, `alias@npm:name@range`.
 */
const edgeDetails = (edge: EdgeLike): string => {
  const { from, to, name, spec, type } = edge
  const range = clean(spec.bareSpec, { max: MAX_INLINE })
  const what =
    to && to.name !== name ?
      `${clean(name, { max: MAX_INLINE })}@${range}`
    : range
  return (
    // the project's virtual edge to each of its workspaces
    from.workspaces?.get(name) === edge ? 'workspace'
    : type === 'prod' ? what
    : `${what} ${type}`
  )
}

/**
 * `label (range type)`: importers by name, other packages by
 * `name@version`.
 */
const dependent = (edge: EdgeLike): Dependent => {
  const { from } = edge
  return {
    rank:
      from.mainImporter ? 0
      : from.importer ? 1
      : PACKAGE,
    name: nodeName(from),
    version: clean(from.version),
    text: `${from.importer ? nodeName(from) : nodeLabel(from)} (${edgeDetails(edge)})`,
  }
}
