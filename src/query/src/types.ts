import type { EdgeLike, NodeLike } from '@vltpkg/types'
import type {
  SecurityArchiveLike,
  PackageScore,
} from '@vltpkg/security-archive'
import type { DepID } from '@vltpkg/dep-id'
import type { PartPseudoName, PostcssNode } from '@vltpkg/dss-parser'

export type HostContextsMapResult = {
  initialEdges: EdgeLike[]
  initialNodes: NodeLike[]
  edges: EdgeLike[]
  nodes: NodeLike[]
  securityArchive: SecurityArchiveLike | undefined
}

export type HostContextsMap = Map<
  string,
  () => Promise<HostContextsMapResult>
>

export type Specificity = {
  idCounter: number
  commonCounter: number
}

export type GraphSelectionState = {
  nodes: Set<NodeLike>
  edges: Set<EdgeLike>
}

/**
 * Callback that returns changed file paths for a given
 * commitish reference. Used by the :diff() pseudo selector.
 * The returned paths should be relative to the project root.
 */
export type DiffFilesProvider = (commitish: string) => Set<string>

/**
 * Callback that compares the project's lockfile with the lockfile at
 * a given commitish reference. It returns the ids of the packages that
 * are new, or that have a dependency that resolves differently. It
 * returns `undefined` when there is no lockfile to compare with.
 * Used by the :affected() pseudo selector.
 */
export type DiffLockfileProvider = (
  commitish: string,
) => Promise<ReadonlySet<DepID> | undefined>

/**
 * Callback that returns the `authorization` header value to use when
 * fetching data from a registry URL, e.g. by the :outdated() pseudo
 * selector. Keeps the browser-safe query package free of any direct
 * keychain / registry-client dependency.
 */
export type GetAuthHeader = (
  url: string,
) => Promise<string | undefined>

/**
 * Whether an installed package ships agent skills; for `:skills`.
 * Keeps fs out of this package.
 */
export type HasSkills = (node: NodeLike) => Promise<boolean>

/**
 * One top-level selector of a query and the nodes it matched. `name`
 * and `patterns` are set when it ends in a part selector, e.g.
 * `#a:skill(x, y*)`.
 */
export type QueryPart<N = QueryResponseNode> = {
  name?: PartPseudoName
  /** as typed, `*` = glob; for matching only, never paths */
  patterns?: string[]
  nodes: N[]
}

export type ParserState = {
  cancellable: () => Promise<void>
  collect: GraphSelectionState
  comment: string
  current: PostcssNode
  diffFiles?: DiffFilesProvider
  diffLockfile?: DiffLockfileProvider
  getAuthHeader?: GetAuthHeader
  hasSkills?: HasSkills
  hostContexts?: HostContextsMap
  importers: Set<NodeLike>
  initial: GraphSelectionState
  /**
   * set once loose mode ignores an invalid part of the selector being
   * walked, see `ignoreInvalid()`
   */
  invalid?: boolean
  loose?: boolean
  next?: PostcssNode
  prev?: PostcssNode
  result?: NodeLike[]
  signal: AbortSignal
  walk: ParserFn
  partial: GraphSelectionState
  /** set by `:skill()`, read and cleared by `walk()` */
  part?: Pick<QueryPart, 'name' | 'patterns'>
  /** one entry per top-level selector, only when opted in */
  parts?: QueryPart<NodeLike>[]
  /** part selectors this consumer allows */
  partSelectors?: ReadonlySet<PartPseudoName>
  retries: number
  securityArchive: SecurityArchiveLike | undefined
  scopeIDs?: DepID[]
  specificity: Specificity
}

export type QueryResponse = {
  edges: QueryResponseEdge[]
  nodes: QueryResponseNode[]
  importers: QueryResponseNode[]
  comment: string
  specificity: Specificity
  /**
   * one entry per top-level selector, only with `partSelectors` and
   * a non-empty query
   */
  parts?: QueryPart[]
}

export type QueryResponseEdge = Omit<EdgeLike, 'from' | 'to'> & {
  from: QueryResponseNode
  to?: QueryResponseNode
}

export type QueryResponseNode = Omit<
  NodeLike,
  'edgesIn' | 'edgesOut'
> & {
  edgesIn: Set<QueryResponseEdge>
  edgesOut: Map<string, QueryResponseEdge>
  insights: Insights
  toJSON: () => Pick<
    QueryResponseNode,
    | 'id'
    | 'name'
    | 'version'
    | 'location'
    | 'importer'
    | 'manifest'
    | 'projectRoot'
    | 'integrity'
    | 'resolved'
    | 'dev'
    | 'optional'
    | 'insights'
    | 'confused'
  >
}

export type Insights = {
  abandoned?: boolean
  confused?: boolean
  cve?: `CVE-${string}`[]
  cwe?: `CWE-${string}`[]
  debug?: boolean
  deprecated?: boolean
  dynamic?: boolean
  entropic?: boolean
  env?: boolean
  eval?: boolean
  fs?: boolean
  license?: LicenseInsights
  malware?: boolean
  minified?: boolean
  native?: boolean
  network?: boolean
  obfuscated?: boolean
  scanned: boolean
  score?: PackageScore
  scripts?: boolean
  severity?: SeverityInsights
  shell?: boolean
  shrinkwrap?: boolean
  squat?: SquatInsights
  suspicious?: boolean
  tracker?: boolean
  trivial?: boolean
  undesirable?: boolean
  unknown?: boolean
  unmaintained?: boolean
  unpopular?: boolean
  unstable?: boolean
  vuln?: VulnInsights
}

export type LicenseInsights = {
  unlicensed: boolean
  misc: boolean
  restricted: boolean
  ambiguous: boolean
  copyleft: boolean
  unknown: boolean
  none: boolean
  exception: boolean
}

export type LeveledInsights = {
  low: boolean
  medium: boolean
  high: boolean
  critical: boolean
}

export type SeverityInsights = LeveledInsights
export type VulnInsights = LeveledInsights

export type SquatInsights = {
  medium: boolean
  critical: boolean
}

export type ParserFn = (opt: ParserState) => Promise<ParserState>

export type ParsedSelectorToken = PostcssNode & {
  token: string
}
