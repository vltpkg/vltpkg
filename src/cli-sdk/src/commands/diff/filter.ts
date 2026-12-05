import type { DepID } from '@vltpkg/dep-id'
import { parse } from '@vltpkg/dss-parser'
import { error } from '@vltpkg/error-cause'
import type { Graph, LockfileDiffTypes } from '@vltpkg/graph'
import { Query } from '@vltpkg/query'
import type { SecurityArchiveLike } from '@vltpkg/security-archive'
import type { NodeLike } from '@vltpkg/types'
import { escapeUntrusted as esc } from './escape.ts'

type SelectedIDs = LockfileDiffTypes.SelectedIDs

export type FilterFlags = {
  scope?: string
  target?: string
}

/**
 * `--scope` and `--target` as given on the command line, checked: each
 * is a query of the query language, with nothing in it this command
 * cannot answer from two lockfiles.
 */
export const filterFlags = (
  flags: FilterFlags,
): FilterFlags | undefined => {
  const filter: FilterFlags = {}
  for (const key of ['scope', 'target'] as const) {
    const value = flags[key]
    if (value === undefined) continue
    const usage = (message: string) =>
      error(message, { code: 'EUSAGE', found: `--${key}` })
    if (!value.trim()) throw usage(`--${key} needs a query`)
    // the grammar check of the query language, then its pseudo-classes
    const pseudos: string[] = []
    parse(value).walkPseudos(p => {
      pseudos.push(p.value)
    })
    if (pseudos.includes(':scripts')) {
      throw usage(
        `--${key} cannot use :scripts: it reads installed manifests, which a lockfile does not hold`,
      )
    }
    filter[key] = value
  }
  return filter.scope === undefined && filter.target === undefined ?
      undefined
    : filter
}

/** whether a query of the filter reads advisories */
export const needsAdvisories = (filter?: FilterFlags) =>
  [filter?.scope, filter?.target].some(
    q => q !== undefined && Query.hasSecuritySelectors(q),
  )

/**
 * Runs a filter on the graph of each side, so that what the diff
 * removes is matched on base. A scope selects its matches and
 * everything they depend on, with the importers among them; a target
 * selects its matches; both select what both do. A query that reads
 * advisories reads them from `archive`.
 */
export const selectSides = async (
  graphs: { base: Graph; head: Graph },
  { scope, target }: FilterFlags,
  archive?: SecurityArchiveLike,
): Promise<{ selected: SelectedIDs; importers?: SelectedIDs }> => {
  const side = async (graph: Graph) => {
    const query = new Query({
      // copies: a search adds to the edges it is given
      nodes: new Set<NodeLike>(graph.nodes.values()),
      edges: new Set(graph.edges),
      importers: new Set(graph.importers),
      securityArchive: archive,
    })
    const search = async (q: string) =>
      (
        await query.search(q, {
          signal: new AbortController().signal,
          strict: true,
        })
      ).nodes
    let selected = new Set<DepID>(graph.nodes.keys())
    let found = 0
    let importers: Set<DepID> | undefined
    if (scope !== undefined) {
      const matches = await search(scope)
      found = matches.length
      selected = closure(matches)
      importers = new Set(
        [...graph.importers]
          .map(n => n.id)
          .filter(id => selected.has(id)),
      )
    }
    if (target !== undefined) {
      const hits = new Set((await search(target)).map(n => n.id))
      selected = new Set([...selected].filter(id => hits.has(id)))
    }
    return { found, selected, importers }
  }
  const base = await side(graphs.base)
  const head = await side(graphs.head)
  // a gate would pass on a scope that is nowhere
  if (scope !== undefined && !base.found && !head.found) {
    throw error(
      `--scope matches no package in either lockfile: ${esc(scope)}`,
      { code: 'EUSAGE', found: '--scope' },
    )
  }
  return {
    selected: { base: base.selected, head: head.selected },
    ...(base.importers &&
      head.importers && {
        importers: { base: base.importers, head: head.importers },
      }),
  }
}

/** the given nodes and everything they depend on, at any depth */
const closure = (nodes: NodeLike[]) => {
  const seen = new Set(nodes)
  for (const node of seen) {
    for (const edge of node.edgesOut.values()) {
      if (edge.to) seen.add(edge.to)
    }
  }
  return new Set([...seen].map(n => n.id))
}
