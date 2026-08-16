import { joinDepIDTuple } from '@vltpkg/dep-id/browser'
import {
  parse,
  partPseudoNames,
  isPostcssNodeWithChildren,
  asPostcssNodeWithChildren,
  isSelectorNode,
  isPseudoNode,
  isIdentifierNode,
  isAttributeNode,
} from '@vltpkg/dss-parser'
import { attribute } from './attribute.ts'
import { combinator } from './combinator.ts'
import { id } from './id.ts'
import { pseudo, pseudoSelectorNames } from './pseudo.ts'
import { queryError, selectorText } from './error.ts'
import { ignoreInvalid } from './pseudo/helpers.ts'
import type { EdgeLike, NodeLike } from '@vltpkg/types'
import type { SecurityArchiveLike } from '@vltpkg/security-archive'
import type {
  PostcssNode,
  PostcssNodeWithChildren,
  PartPseudoName,
} from '@vltpkg/dss-parser'
import type {
  DiffFilesProvider,
  GetAuthHeader,
  HasSkills,
  HostContextsMap,
  ParsedSelectorToken,
  ParserState,
  ParserFn,
  QueryPart,
  QueryResponse,
  QueryResponseNode,
  QueryResponseEdge,
} from './types.ts'
import type { DepID } from '@vltpkg/dep-id'

export * from './types.ts'

export type SearchOptions = {
  signal: AbortSignal
  scopeIDs?: DepID[]
}

const noopFn = async (state: ParserState) => state
const partPseudos = new Set<string>(partPseudoNames)

/**
 * `.dev` and a bare `dev` are the two ways a css habit shows up in a
 * query. Neither is valid DSS, but the intent is usually a pseudo-class
 * of that name, and otherwise a package name.
 */
const unsupportedName = (state: ParserState) => {
  const text = selectorText(state.current)
  const name = text.replace(/^[.#]/, '')
  return queryError('Unsupported selector', state.current, {
    wanted:
      pseudoSelectorNames.has(name) && !partPseudos.has(name) ?
        `:${name}`
      : name ? `#${name}`
      : undefined,
  })
}

const selectors = {
  attribute,
  /* c8 ignore start -- dss-parser reports `.foo` as an escaped tag */
  class: async (state: ParserState) => {
    throw unsupportedName(state)
  },
  /* c8 ignore end */
  combinator,
  comment: async (state: ParserState) => {
    if (state.current.value && !state.comment) {
      const commentValue = state.current.value
      const cleanComment = commentValue
        .replace(/^\/\*/, '')
        .replace(/\*\/$/, '')
        .trim()
      state.comment = cleanComment
    }
    return state
  },
  id,
  nesting: noopFn,
  pseudo,
  root: noopFn,
  selector: async (state: ParserState) => {
    state.partial.nodes = new Set(state.initial.nodes)
    state.partial.edges = new Set(state.initial.edges)
    return state
  },
  string: async (state: ParserState) => {
    throw queryError('Unsupported selector', state.current)
  },
  tag: async (state: ParserState) => {
    if (state.current.value !== '{' && state.current.value !== '}') {
      throw unsupportedName(state)
    }
    return state
  },
  universal: noopFn,
}
const selectorsMap = new Map<string, ParserFn>(
  Object.entries(selectors),
)

export const walk = async (
  state: ParserState,
): Promise<ParserState> => {
  await state.cancellable()

  const parserFn = selectorsMap.get(state.current.type)

  if (!parserFn) {
    if (state.loose) {
      return ignoreInvalid(state)
    }

    throw queryError(
      `Missing parser for query node: ${state.current.type}`,
      state.current,
    )
  }
  state = await parserFn(state)

  // pseudo selectors handle their own sub selectors
  if (
    isPostcssNodeWithChildren(state.current) &&
    state.current.type !== 'pseudo'
  ) {
    const node: PostcssNodeWithChildren = asPostcssNodeWithChildren(
      state.current,
    )

    if (node.nodes.length) {
      for (let i = 0; i < node.nodes.length; i++) {
        const current = node.nodes[i]
        /* c8 ignore next -- impossible but TS doesn't know that */
        if (!current) continue

        const childState: ParserState = {
          ...state,
          current,
          next: node.nodes[i + 1],
          prev: node.nodes[i - 1],
        }
        state = await walk(childState)
      }
    }

    if (isSelectorNode(node)) {
      for (const edge of state.partial.edges) {
        state.collect.edges.add(edge)
      }
      for (const node of state.partial.nodes) {
        state.collect.nodes.add(node)
      }
      if (state.parts && node.parent?.type === 'root') {
        state.parts.push({
          ...state.part,
          nodes: [...state.partial.nodes],
        })
        delete state.part
      }
    }
  }
  return state
}

export type QueryOptions = {
  edges: Set<EdgeLike>
  nodes: Set<NodeLike>
  importers: Set<NodeLike>
  retries?: number
  securityArchive: SecurityArchiveLike | undefined
  hostContexts?: HostContextsMap
  diffFiles?: DiffFilesProvider
  getAuthHeader?: GetAuthHeader
  /** for `:skills`; unset: `:skills` throws */
  hasSkills?: HasSkills
  /** part selectors to allow, e.g. `['skill']`; others throw */
  partSelectors?: readonly PartPseudoName[]
}

// A list of known security selectors that rely on
// data from the security-archive in order to work
const securitySelectors = new Set([
  ':abandoned',
  ':confused',
  ':cve',
  ':cwe',
  ':debug',
  ':deprecated',
  ':dynamic',
  ':entropic',
  ':env',
  ':eval',
  ':fs',
  ':license',
  ':malware',
  ':minified',
  ':native',
  ':network',
  ':obfuscated',
  ':scanned',
  ':score',
  ':sev',
  ':severity',
  ':shell',
  ':shrinkwrap',
  ':squat',
  ':suspicious',
  ':tracker',
  ':trivial',
  ':undesirable',
  ':unknown',
  ':unmaintained',
  ':unpopular',
  ':unstable',
  ':vuln',
  ':vulnerable',
])

const setMethodToJSON = (node: QueryResponseNode) => {
  const { toJSON } = node
  const insights = node.insights
  node.toJSON = () => ({
    ...toJSON.call(node),
    insights,
  })
}

/**
 * The Query class is used to search the graph for nodes and edges
 * using the Dependency Selector Syntax (DSS).
 */
export class Query {
  #cache: Map<string, QueryResponse>
  #diffFiles: DiffFilesProvider | undefined
  #getAuthHeader: GetAuthHeader | undefined
  #hasSkills: HasSkills | undefined
  #edges: Set<EdgeLike>
  #nodes: Set<NodeLike>
  #importers: Set<NodeLike>
  #retries: number
  #securityArchive: SecurityArchiveLike | undefined
  #hostContexts: HostContextsMap | undefined
  #partSelectors: ReadonlySet<PartPseudoName>

  /**
   * Helper method to determine if a given query string is using any of
   * the known security selectors. This is useful so that operations can
   * skip hydrating the security archive if it's not needed.
   * Checks the pseudo-classes of the parsed query.
   */
  static hasSecuritySelectors(query: string): boolean {
    try {
      let found = false
      parse(query, { loose: true }).walkPseudos(node => {
        if (securitySelectors.has(node.value)) {
          found = true
          return false
        }
      })
      return found
    } catch {
      return false
    }
  }

  /**
   * Sorts an array of QueryResponse objects by specificity. Objects with
   * higher idCounter values come first, if idCounter values are equal,
   * then objects with higher commonCounter values come first. Otherwise,
   * the original order is preserved.
   */
  static specificitySort(
    responses: QueryResponse[],
  ): QueryResponse[] {
    return [...responses].sort((a, b) => {
      // First compare by idCounter (higher comes first)
      if (a.specificity.idCounter !== b.specificity.idCounter) {
        return b.specificity.idCounter - a.specificity.idCounter
      }

      // If idCounter values are equal, compare by commonCounter
      if (
        a.specificity.commonCounter !== b.specificity.commonCounter
      ) {
        return (
          b.specificity.commonCounter - a.specificity.commonCounter
        )
      }

      // If both counters are equal, preserve original order
      return 0
    })
  }

  constructor({
    edges,
    nodes,
    importers,
    retries,
    securityArchive,
    hostContexts,
    diffFiles,
    getAuthHeader,
    hasSkills,
    partSelectors,
  }: QueryOptions) {
    this.#partSelectors = new Set(partSelectors)
    this.#cache = new Map()
    this.#diffFiles = diffFiles
    this.#getAuthHeader = getAuthHeader
    this.#hasSkills = hasSkills
    this.#edges = edges
    this.#nodes = nodes
    this.#importers = importers
    this.#retries = retries ?? 3
    this.#securityArchive = securityArchive
    this.#hostContexts = hostContexts
  }

  #getQueryResponseEdges(_edges: Set<EdgeLike>): QueryResponseEdge[] {
    return Array.from(_edges) as QueryResponseEdge[]
  }

  #getQueryResponseNodes(_nodes: Set<NodeLike>): QueryResponseNode[] {
    const nodes = Array.from(_nodes) as QueryResponseNode[]
    for (const node of nodes) {
      const securityArchiveEntry = this.#securityArchive?.get(node.id)

      // if a security archive entry is not found then the insights object
      // should just be empty with scanned=false
      if (!securityArchiveEntry) {
        node.insights = {
          scanned: false,
        }

        setMethodToJSON(node)
        continue
      }

      // if a security archive entry is found then we can populate the insights
      // Build severity and category-based insights from the new alert structure
      const malwareAlerts = securityArchiveEntry.alerts.filter(
        a => a.category === 'malware',
      )
      const severityAlerts = securityArchiveEntry.alerts.filter(
        a => a.category === 'severity',
      )
      const squatAlerts = securityArchiveEntry.alerts.filter(
        a => a.category === 'squat',
      )
      const vulnAlerts = securityArchiveEntry.alerts.filter(
        a => a.category === 'vulnerability',
      )

      node.insights = {
        scanned: true,
        score: securityArchiveEntry.score,
        cve: securityArchiveEntry.alerts
          .map(i => i.props?.cveId)
          .filter(i => i !== undefined),
        cwe: Array.from(
          new Set(
            securityArchiveEntry.alerts
              .filter(i => i.props?.cveId)
              .flatMap(i => i.props?.cwes?.map(j => j.id)),
          ),
        ) as `CWE-${string}`[],
        malware:
          malwareAlerts.length > 0 ?
            {
              low: malwareAlerts.some(a => a.severity === 'low'),
              medium: malwareAlerts.some(a => a.severity === 'medium'),
              high: malwareAlerts.some(a => a.severity === 'high'),
              critical: malwareAlerts.some(a => a.severity === 'critical'),
            }
          : undefined,
        severity:
          severityAlerts.length > 0 ?
            {
              low: severityAlerts.some(a => a.severity === 'low'),
              medium: severityAlerts.some(a => a.severity === 'medium'),
              high: severityAlerts.some(a => a.severity === 'high'),
              critical: severityAlerts.some(a => a.severity === 'critical'),
            }
          : undefined,
        squat:
          squatAlerts.length > 0 ?
            {
              medium: squatAlerts.some(a => a.severity === 'medium'),
              critical: squatAlerts.some(a => a.severity === 'critical'),
            }
          : undefined,
        trivial: securityArchiveEntry.alerts.some(
          i => i.type === 'trivialPackage',
        ),
        unmaintained: securityArchiveEntry.alerts.some(
          i => i.type === 'unmaintained',
        ),
        unpopular: securityArchiveEntry.alerts.some(
          i => i.type === 'unpopularPackage',
        ),
        vuln:
          vulnAlerts.length > 0 ?
            {
              low: vulnAlerts.some(a => a.severity === 'low'),
              medium: vulnAlerts.some(a => a.severity === 'medium'),
              high: vulnAlerts.some(a => a.severity === 'high'),
              critical: vulnAlerts.some(a => a.severity === 'critical'),
            }
          : undefined,
      }

      setMethodToJSON(node)
    }
    return nodes
  }

  /**
   * Search the graph for nodes and edges that match the given query.
   */
  async search(
    query: string,
    {
      signal,
      scopeIDs = [joinDepIDTuple(['file', '.'])],
    }: SearchOptions,
  ): Promise<QueryResponse> {
    if (!query)
      return {
        edges: [],
        nodes: [],
        importers: [],
        comment: '',
        specificity: { idCounter: 0, commonCounter: 0 },
      }

    const cachedResult = this.#cache.get(query)
    if (cachedResult) {
      return cachedResult
    }

    const nodes = this.#nodes
    const edges = new Set(this.#edges)
    const importers = this.#importers

    // includes virtual workspace edges in the searched edges
    for (const importer of importers) {
      if (!importer.workspaces) continue
      for (const edge of importer.workspaces.values()) {
        edges.add(edge)
      }
    }

    // parse the query string into AST
    const current = parse(query, { loose: true })
    // set loose mode for the entire parse in case there are multiple selectors
    // so that using invalid pseudo selectors or other query language parser
    // errors won't throw an error,
    // e.g: `:root > *, #a, :foo` still returns results for `:root > ` and `#a`
    // while :foo is ignored
    const loose = asPostcssNodeWithChildren(current).nodes.length > 1
    // builds initial state and walks over it,
    // retrieving the collected result
    const {
      collect,
      comment,
      importers: stateResultImporters,
      parts,
      specificity,
    } = await walk({
      cancellable: async () => {
        await new Promise(resolve => {
          setTimeout(resolve, 0)
        })
        signal.throwIfAborted()
      },
      current,
      initial: {
        nodes: new Set(nodes),
        edges: new Set(edges),
      },
      collect: {
        nodes: new Set<NodeLike>(),
        edges: new Set<EdgeLike>(),
      },
      comment: '',
      diffFiles: this.#diffFiles,
      getAuthHeader: this.#getAuthHeader,
      hasSkills: this.#hasSkills,
      loose,
      importers,
      partial: { nodes, edges },
      ...(this.#partSelectors.size ?
        { parts: [], partSelectors: this.#partSelectors }
      : undefined),
      retries: this.#retries,
      signal,
      securityArchive: this.#securityArchive,
      scopeIDs,
      walk,
      specificity: { idCounter: 0, commonCounter: 0 },
      hostContexts: this.#hostContexts,
    })

    const res: QueryResponse = {
      edges: this.#getQueryResponseEdges(collect.edges),
      nodes: this.#getQueryResponseNodes(collect.nodes),
      importers: this.#getQueryResponseNodes(stateResultImporters),
      comment,
      specificity,
      // part nodes are a subset of `nodes`, already hydrated above
      ...(parts ? { parts: parts as QueryPart[] } : undefined),
    }
    this.#cache.set(query, res)
    return res
  }

  /**
   * Parses a query string in order to retrieve an array of tokens.
   */
  static getQueryTokens(query: string): ParsedSelectorToken[] {
    if (!query) return []

    const tokens: ParsedSelectorToken[] = []

    const ast = (q: string) => {
      try {
        return parse(q, { loose: true })
      } catch (_e) {
        return ast(q.slice(0, -1))
      }
    }

    const processNode = (node: PostcssNode) => {
      for (const key of selectorsMap.keys()) {
        if (node.type === key && node.type !== 'root') {
          let token = `${node.spaces.before}${node.value}${node.spaces.after}`

          if (isIdentifierNode(node)) {
            token = `${node.spaces.before}#${node.value}${node.spaces.after}`
          } else if (isSelectorNode(node)) {
            token = `${node.spaces.before},${node.spaces.after}`
          } else if (isAttributeNode(node)) {
            token = String(
              node.source?.start?.column &&
                node.source.end?.column &&
                `${node.spaces.before}${query.slice(node.source.start.column - 1, node.source.end.column)}${node.spaces.after}`,
            )
          }

          if (
            isPostcssNodeWithChildren(node) &&
            isPseudoNode(node) &&
            node.nodes.length
          ) {
            token = String(token.split('(')[0])
            token += '('
          }

          if (
            !isSelectorNode(node) ||
            node.parent?.nodes.indexOf(node) !== 0
          ) {
            tokens.push({
              ...node,
              token,
            } as ParsedSelectorToken)
          }
        }
      }
      if (isPostcssNodeWithChildren(node)) {
        for (const child of node.nodes) {
          processNode(child)
        }
        if (isPseudoNode(node) && node.nodes.length) {
          tokens.push({
            ...node,
            token: ')' + node.spaces.after,
            type: 'pseudo',
          } as ParsedSelectorToken)
        }
      }
    }

    processNode(ast(query))
    return tokens
  }
}
