import { styleText as utilStyleText } from 'node:util'
import { baseDepID } from '@vltpkg/dep-id'
import {
  countDependencyPaths,
  getDependencyPaths,
  getDependents,
} from '@vltpkg/graph'
import { usesNpmRegistry } from '@vltpkg/security-archive'
import { parse, parseRange } from '@vltpkg/semver'
import { safeText, safeUrl } from './safe-text.ts'
import type { DepID } from '@vltpkg/dep-id'
import type { Node, SubgraphOptions } from '@vltpkg/graph'
import type {
  PackageAlert,
  PackageReportData,
} from '@vltpkg/security-archive'
import type { Version } from '@vltpkg/semver'

const styleText = (
  format: Parameters<typeof utilStyleText>[0],
  s: string,
) => utilStyleText(format, s, { validateStream: false })

/**
 * The DSS query `vlt audit` finds flagged packages with. It selects
 * every alert type in {@link alertKinds}; which of a matched package's
 * alerts are reported is then decided per alert.
 */
export const auditQuery =
  ':malware, :vulnerable, :severity(<=low), :squat'

export type SeverityLevel = 'critical' | 'high' | 'medium' | 'low'

/** Severity levels, most severe first. */
export const severityOrder: readonly SeverityLevel[] = [
  'critical',
  'high',
  'medium',
  'low',
]

// lower is more severe, as in the query engine's own scale
const severityRank: Record<SeverityLevel, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
}

/**
 * The `--audit-level` threshold: the lowest severity that makes the
 * command exit 1, or `none` to never fail on findings.
 */
export type AuditLevel = SeverityLevel | 'none'

/**
 * Map an `--audit-level` value onto an {@link AuditLevel}. npm spells
 * medium `moderate` and has an `info` level below `low`; the feed has no
 * informational grade, so `info` behaves as `low`.
 */
export const asAuditLevel = (value: unknown): AuditLevel => {
  switch (value) {
    case 'none':
    case 'critical':
    case 'high':
    case 'medium':
      return value
    case 'moderate':
      return 'medium'
    default:
      return 'low'
  }
}

/**
 * What a reported finding is. Every other alert type the feed sends is
 * out of scope for `vlt audit` (it stays reachable through `vlt query`
 * selectors) and never affects a package's severity.
 */
export type FindingKind =
  'malware' | 'vulnerability' | 'possible-vulnerability' | 'typosquat'

/** The alert types `vlt audit` reports, by kind. */
export const alertKinds: ReadonlyMap<string, FindingKind> = new Map([
  ['malware', 'malware'],
  ['gptMalware', 'malware'],
  ['cve', 'vulnerability'],
  ['mildCVE', 'vulnerability'],
  ['mediumCVE', 'vulnerability'],
  ['highCVE', 'vulnerability'],
  ['criticalCVE', 'vulnerability'],
  ['potentialVulnerability', 'possible-vulnerability'],
  ['gptSecurity', 'possible-vulnerability'],
  ['didYouMean', 'typosquat'],
  ['gptDidYouMean', 'typosquat'],
])

const aiFlaggedTypes = new Set([
  'gptMalware',
  'gptSecurity',
  'gptDidYouMean',
])

const isAlert = (o: unknown): o is PackageAlert =>
  typeof o === 'object' &&
  o !== null &&
  typeof (o as { type?: unknown }).type === 'string'

/**
 * The kind of finding an alert is reported as, or undefined when it is
 * not reported.
 *
 * Malware and vulnerabilities are always reported. The feed marks the
 * AI-flagged heuristics `action: "ignore"` when its own review found
 * nothing, so possible vulnerabilities and typosquats honour that
 * verdict; it never applies to the other two kinds.
 */
export const alertKind = (
  alert: PackageAlert,
): FindingKind | undefined => {
  const kind = alertKinds.get(alert.type)
  if (kind === 'malware' || kind === 'vulnerability') return kind
  return alert.action === 'ignore' ? undefined : kind
}

/**
 * The level the feed states for an alert, when it is one of the four.
 * The feed spells medium `middle`. Any other value, `CRITICAL` or
 * `moderate` included, is not trusted to mean a level.
 */
const statedSeverity = (
  alert: PackageAlert,
): SeverityLevel | undefined => {
  const severity: unknown = alert.severity
  switch (severity) {
    case 'low':
      return 'low'
    case 'middle':
    case 'medium':
      return 'medium'
    case 'high':
      return 'high'
    case 'critical':
      return 'critical'
  }
  return undefined
}

/** The level a type name implies, as `:severity()` reads it. */
const typeImpliedLevel = new Map<string, SeverityLevel>([
  ['criticalCVE', 'critical'],
  ['highCVE', 'high'],
  ['cve', 'high'],
  ['mediumCVE', 'medium'],
  ['potentialVulnerability', 'medium'],
  ['mildCVE', 'low'],
])

/**
 * The severity of a reported alert. Malware is always critical. Any
 * other alert takes the level the feed states; when that is missing or
 * unrecognized, the level its type name implies, and critical when the
 * type implies none. An unexpected value must never lower a grade.
 */
export const alertSeverity = (
  alert: PackageAlert,
  kind: FindingKind,
): SeverityLevel =>
  kind === 'malware' ? 'critical' : (
    (statedSeverity(alert) ??
    typeImpliedLevel.get(alert.type) ??
    'critical')
  )

/**
 * One reported alert. Every field is derived from the feed answer and
 * checked: ids match their published formats, versions parse, text is
 * scrubbed for terminal output.
 */
export type AuditFinding = {
  kind: FindingKind
  severity: SeverityLevel
  /** the feed found this by AI analysis rather than a published report */
  aiFlagged?: true
  cve?: string
  ghsa?: string
  url?: string
  title?: string
  cvss?: number
  cwes?: string[]
  /** the affected version range, as the advisory states it */
  affects?: string
  /** the first version the advisory says is not affected */
  patched?: string
  /** listed in CISA's Known Exploited Vulnerabilities catalog */
  exploited?: true
  /** for typosquats, the package that was probably meant */
  alternatePackage?: string
}

const cvePattern = /^CVE-\d{4}-\d{4,}$/
const ghsaPattern = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/
const cwePattern = /^CWE-\d+$/

/**
 * npm's package-name grammar. Names end up in copy-pasteable commands.
 */
const validPackageName =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/

const isRecord = (o: unknown): o is Record<string, unknown> =>
  typeof o === 'object' && o !== null

const parseVersion = (value: unknown): Version | undefined =>
  typeof value === 'string' ? parse(value) : undefined

const toFinding = (
  alert: PackageAlert,
  kind: FindingKind,
): AuditFinding => {
  const finding: AuditFinding = {
    kind,
    severity: alertSeverity(alert, kind),
  }
  if (aiFlaggedTypes.has(alert.type)) finding.aiFlagged = true
  const props: unknown = alert.props
  if (!isRecord(props)) return finding

  const { cveId, ghsaId } = props
  if (typeof cveId === 'string' && cvePattern.test(cveId)) {
    finding.cve = cveId
  }
  if (typeof ghsaId === 'string' && ghsaPattern.test(ghsaId)) {
    finding.ghsa = ghsaId
  }
  const url = safeUrl(props.url)
  if (url) finding.url = url
  const title = safeText(props.title, 200)
  if (title) finding.title = title
  const score = isRecord(props.cvss) ? props.cvss.score : undefined
  if (
    typeof score === 'number' &&
    Number.isFinite(score) &&
    score > 0 &&
    score <= 10
  ) {
    finding.cvss = score
  }
  const cwes = new Set<string>()
  for (const cwe of Array.isArray(props.cwes) ? props.cwes : []) {
    const id = isRecord(cwe) ? cwe.id : undefined
    if (typeof id === 'string' && cwePattern.test(id)) cwes.add(id)
  }
  if (cwes.size > 0) finding.cwes = [...cwes]
  if (typeof props.vulnerableVersionRange === 'string') {
    const affects = safeText(props.vulnerableVersionRange, 200)
    if (affects) finding.affects = affects
  }
  // the parsed version, never the feed's string: the parser tolerates
  // surrounding whitespace and a `v` or `=` prefix
  const patched = parseVersion(props.firstPatchedVersionIdentifier)
  if (patched) finding.patched = String(patched)
  if (Array.isArray(props.kevs) && props.kevs.length > 0) {
    finding.exploited = true
  }
  const { alternatePackage } = props
  if (
    kind === 'typosquat' &&
    typeof alternatePackage === 'string' &&
    validPackageName.test(alternatePackage)
  ) {
    finding.alternatePackage = alternatePackage
  }
  return finding
}

/**
 * An advisory's affected range as a semver range. Advisories write
 * comparators with a space after the operator and separate
 * alternatives with `;`: `>= 4.0.0 < 4.17.21; >= 5.0.0 < 5.0.1`.
 */
const advisoryRange = (text: unknown) => {
  if (typeof text !== 'string') return undefined
  const alternatives = text
    .split(';')
    .map(a => a.trim().replace(/(<=|>=|<|>|=)\s+/g, '$1'))
    .filter(Boolean)
  return alternatives.length > 0 ?
      parseRange(alternatives.join(' || '))
    : undefined
}

/**
 * The version that fixes every vulnerability on a package, when there
 * is one to recommend: each vulnerability names its first patched
 * version, the highest of those is a release (not a prerelease) above
 * the installed version, and no advisory's range includes it.
 */
const fixVersion = (
  installed: string | undefined,
  vulnerabilities: PackageAlert[],
): Version | undefined => {
  let target: Version | undefined
  const ranges: unknown[] = []
  for (const alert of vulnerabilities) {
    const props: Record<string, unknown> =
      isRecord(alert.props) ? alert.props : {}
    const version = parseVersion(props.firstPatchedVersionIdentifier)
    if (!version) return undefined
    if (!target || version.greaterThan(target)) target = version
    ranges.push(props.vulnerableVersionRange)
  }
  const current = parseVersion(installed)
  if (
    !target ||
    target.prerelease ||
    (current && !target.greaterThan(current))
  ) {
    return undefined
  }
  for (const text of ranges) {
    const range = advisoryRange(text)
    if (!range || target.satisfies(range)) return undefined
  }
  return target
}

/** At most `max` items, then "and N more". */
const capList = (items: string[], max: number): string[] =>
  items.length > max ?
    [...items.slice(0, max), `and ${items.length - max} more`]
  : items

const workspacePath = /^[\w@./-]+$/

/**
 * The `vlt install` command that moves a direct dependency to `target`,
 * when one command does it: every importer that depends on it declares
 * it under its own name (an alias would gain a second dependency), and
 * they are either the project root or only workspaces.
 */
const installFix = (
  name: string,
  declarations: Declaration[],
  target: Version,
): string | undefined => {
  if (
    !validPackageName.test(name) ||
    declarations.some(d => d.name !== name)
  ) {
    return undefined
  }
  const importers = new Set(declarations.map(d => d.importer))
  const atRoot = [...importers].filter(i => i.mainImporter)
  if (atRoot.length > 0) {
    return atRoot.length === importers.size ?
        `fix: vlt install ${name}@${target}`
      : undefined
  }
  const flags: string[] = []
  for (const importer of importers) {
    const path = importer.location.replace(/^\.\//, '')
    if (!workspacePath.test(path)) return undefined
    flags.push(`-w ${path}`)
  }
  return `fix: vlt install ${flags.sort().join(' ')} ${name}@${target}`
}

/**
 * Whether the dependents of a transitive package already allow
 * `target`, so `vlt update` reaches it, or which of them must change.
 */
const dependentsFix = (
  name: string,
  nodes: Node[],
  target: Version,
  { within }: SubgraphOptions,
): string | undefined => {
  const ranged = new Map<string, string>()
  for (const node of nodes) {
    for (const { name: dependent, range } of getDependents(node, {
      within,
    })) {
      if (range === undefined) continue
      const entry = `${safeText(dependent, 128)} (${safeText(range, 64)})`
      if (!ranged.has(entry)) ranged.set(entry, range)
    }
  }
  if (ranged.size === 0) return undefined
  const blocked = [...ranged]
    .filter(([, range]) => {
      const parsed = parseRange(range)
      return !parsed || !target.satisfies(parsed)
    })
    .map(([entry]) => entry)
    .sort()
  if (blocked.length === 0) {
    return validPackageName.test(name) ?
        `reachable: ${target} is allowed by every dependent, run \`vlt update ${name}\``
      : `reachable: ${target} is allowed by every dependent`
  }
  return `blocked: ${target} is not allowed by ${capList(blocked, 5).join(', ')}`
}

export type AuditPackage = {
  name: string
  version: string
  /** the most severe of its findings */
  severity: SeverityLevel
  /** declared by one of the audited importers */
  direct: boolean
  /** one route from an importer, for context */
  path?: string
  /** how many routes reach it */
  pathCount: number
  /** `pathCount` is a floor: counting stopped at its bound */
  pathCountTruncated: boolean
  /** most severe first */
  findings: AuditFinding[]
  /** what to do about it, when that can be said safely (human view) */
  remediation?: string
}

export type AuditResult = {
  auditLevel: AuditLevel
  /** flagged packages by their most severe finding */
  summary: Record<SeverityLevel, AuditPackage[]>
  /** how many packages have findings */
  total: number
  directCount: number
  indirectCount: number
  /** packages the feed had data for */
  scannedCount: number
  /** packages the feed should know and had no data for */
  noData: string[]
  /** packages that cannot be audited: not from the npm registry */
  notAudited: string[]
  /** audited packages that ship bundled dependencies */
  bundled: string[]
}

/** The archive lookups the audit needs. */
export type AuditArchive = {
  has: (depId: DepID) => boolean
  get: (depId: DepID) => PackageReportData | undefined
}

/** A direct dependency declaration: who declares it, under what name. */
type Declaration = { importer: Node; name: string }

export type BuildAuditOptions = {
  auditLevel: AuditLevel
  /** the audited importers: the project, or the selected workspaces */
  importers: Iterable<Node>
  /** the audited packages; importers among them are skipped */
  nodes: Iterable<Node>
  /**
   * Limits routes, path counts and dependents to the audited part of
   * the graph, e.g. a selection of workspaces. Defaults to the whole
   * graph.
   */
  subgraph?: SubgraphOptions
  /** the base ids of the packages the discovery query matched */
  flagged: Set<DepID>
  archive: AuditArchive
  /** called for diagnostics, e.g. an alert severity nobody knows */
  warn?: (message: string) => void
}

const label = (node: Node) => {
  const version = safeText(node.version, 64)
  const name = safeText(node.name, 128)
  return version ? `${name}@${version}` : name
}

const hasBundled = (node: Node) => {
  const manifest = node.manifest as
    | (Record<string, unknown> & { bundleDependencies?: unknown })
    | undefined
  const bundled =
    manifest?.bundleDependencies ?? manifest?.bundledDependencies
  return (
    bundled === true || (Array.isArray(bundled) && bundled.length > 0)
  )
}

/**
 * Build the audit result: classify every package by what is known
 * about it, then turn the alerts of the flagged ones into findings.
 *
 * Packages are keyed by their base dep id, so one installed in several
 * peer contexts is counted and reported once.
 */
export const buildAuditResult = ({
  auditLevel,
  importers,
  nodes,
  subgraph = {},
  flagged,
  archive,
  warn = () => {},
}: BuildAuditOptions): AuditResult => {
  const result: AuditResult = {
    auditLevel,
    summary: { critical: [], high: [], medium: [], low: [] },
    total: 0,
    directCount: 0,
    indirectCount: 0,
    scannedCount: 0,
    noData: [],
    notAudited: [],
    bundled: [],
  }

  const declarations = new Map<DepID, Declaration[]>()
  for (const importer of importers) {
    for (const edge of importer.edgesOut.values()) {
      if (!edge.to) continue
      const id = baseDepID(edge.to.id)
      const list = declarations.get(id) ?? []
      list.push({ importer, name: edge.name })
      declarations.set(id, list)
    }
  }

  const groups = new Map<DepID, Node[]>()
  for (const node of nodes) {
    if (node.importer) continue
    const id = baseDepID(node.id)
    const group = groups.get(id) ?? []
    group.push(node)
    groups.set(id, group)
  }

  for (const [id, group] of groups) {
    const [node] = group as [Node, ...Node[]]
    if (!usesNpmRegistry(node)) {
      result.notAudited.push(label(node))
      continue
    }
    const report = archive.has(id) ? archive.get(id) : undefined
    if (!report) {
      result.noData.push(label(node))
      continue
    }
    result.scannedCount++
    if (hasBundled(node)) result.bundled.push(label(node))
    if (!flagged.has(id)) continue

    const alerts = Array.isArray(report.alerts) ? report.alerts : []
    const findings: AuditFinding[] = []
    const vulnerabilities: PackageAlert[] = []
    const seen = new Set<string>()
    let fixable = true
    for (const alert of alerts as unknown[]) {
      if (!isAlert(alert)) continue
      const kind = alertKind(alert)
      if (!kind) continue
      // the same alert listed twice is one finding
      if (typeof alert.key === 'string' && alert.key) {
        const id = `${alert.type}\0${alert.key}`
        if (seen.has(id)) continue
        seen.add(id)
      }
      if (kind !== 'malware' && !statedSeverity(alert)) {
        warn(
          `${label(node)}: unrecognized severity ${JSON.stringify(safeText(alert.severity, 32))} on a ${safeText(alert.type, 64)} alert, using ${alertSeverity(alert, kind)}`,
        )
      }
      findings.push(toFinding(alert, kind))
      if (kind === 'vulnerability') vulnerabilities.push(alert)
      if (kind === 'malware' || kind === 'typosquat') fixable = false
    }
    if (findings.length === 0) continue
    findings.sort(
      (a, b) => severityRank[a.severity] - severityRank[b.severity],
    )
    const [worst] = findings as [AuditFinding, ...AuditFinding[]]

    const declared = declarations.get(id) ?? []
    const direct = declared.length > 0
    let pathCount = 0
    let pathCountTruncated = false
    for (const n of group) {
      const count = countDependencyPaths(n, subgraph)
      pathCount += count.count
      pathCountTruncated ||= count.truncated
    }
    const pkg: AuditPackage = {
      name: safeText(node.name, 128),
      version: safeText(node.version, 64),
      severity: worst.severity,
      direct,
      path: safeText(
        getDependencyPaths(node, { ...subgraph, maxPaths: 1 })
          .paths[0],
        512,
      ),
      pathCount,
      pathCountTruncated,
      findings,
    }
    if (!pkg.path) delete pkg.path
    const target =
      fixable && vulnerabilities.length > 0 ?
        fixVersion(node.version, vulnerabilities)
      : undefined
    if (target) {
      const remediation =
        direct ?
          installFix(node.name, declared, target)
        : dependentsFix(node.name, group, target, subgraph)
      if (remediation) pkg.remediation = remediation
    }

    result.summary[pkg.severity].push(pkg)
    result.total++
    if (direct) result.directCount++
    else result.indirectCount++
  }

  const byLabel = (a: AuditPackage, b: AuditPackage) => {
    const [x, y] = [
      `${a.name}@${a.version}`,
      `${b.name}@${b.version}`,
    ]
    return Number(x > y) - Number(x < y)
  }
  for (const severity of severityOrder) {
    result.summary[severity].sort(byLabel)
  }
  result.noData.sort()
  result.notAudited.sort()
  result.bundled.sort()
  return result
}

/**
 * Whether the audit fails: a finding at or above the audit level, or
 * a package the feed should know but had no data for. `none` never
 * fails.
 */
export const auditFails = (result: AuditResult): boolean => {
  const level = result.auditLevel
  if (level === 'none') return false
  if (result.noData.length > 0) return true
  return severityOrder
    .slice(0, severityRank[level] + 1)
    .some(severity => result.summary[severity].length > 0)
}

/**
 * The JSON view: the result without what only the human view shows
 * (remediation text, bundled dependencies, AI-flagged labels). Once
 * released this shape is API, so it only carries what was agreed on.
 */
export const auditJSON = ({
  bundled: _,
  ...result
}: AuditResult) => ({
  ...result,
  summary: Object.fromEntries(
    severityOrder.map(severity => [
      severity,
      result.summary[severity].map(
        ({ remediation: _, findings, ...pkg }) => ({
          ...pkg,
          findings: findings.map(
            ({ aiFlagged: _, ...finding }) => finding,
          ),
        }),
      ),
    ]),
  ) as Record<
    SeverityLevel,
    (Omit<AuditPackage, 'remediation' | 'findings'> & {
      findings: Omit<AuditFinding, 'aiFlagged'>[]
    })[]
  >,
})

const severityFormat: Record<
  SeverityLevel,
  Parameters<typeof utilStyleText>[0]
> = {
  critical: 'redBright',
  high: 'red',
  medium: 'yellow',
  low: 'dim',
}

const colorizeBySeverity = (
  severity: SeverityLevel,
  text: string,
  colors?: boolean,
): string =>
  colors ? styleText(severityFormat[severity], text) : text

const kindLabel: Record<FindingKind, string> = {
  malware: 'malware',
  vulnerability: 'vulnerability',
  'possible-vulnerability': 'possible vulnerability',
  typosquat: 'possible typosquat',
}

// what a package with findings of each kind is called in the counts
const kindCountLabel: Record<FindingKind, string> = {
  malware: 'malware',
  vulnerability: 'vulnerable',
  'possible-vulnerability': 'possibly vulnerable',
  typosquat: 'typosquat',
}

// distinct from the severity palette: these label what was found, not
// how bad it is
const kindFormat: Record<
  FindingKind,
  Parameters<typeof utilStyleText>[0]
> = {
  malware: 'magenta',
  vulnerability: 'cyan',
  'possible-vulnerability': 'cyan',
  typosquat: 'blue',
}

/**
 * `text` as a clickable OSC 8 terminal hyperlink to `url` when
 * `enabled`, else followed by the url. Every url here is built from an
 * id that matched its published format, or passed `safeUrl`.
 */
const hyperlink = (
  text: string,
  url: string,
  enabled?: boolean,
): string =>
  enabled ?
    `\x1b]8;;${url}\x1b\\${styleText('underline', text)}\x1b]8;;\x1b\\`
  : `${text} (${url})`

const advisoriesUrl = 'https://github.com/advisories/'

const findingRefs = (
  finding: AuditFinding,
  colors?: boolean,
): string[] => {
  const refs: string[] = []
  if (finding.cve) {
    refs.push(
      hyperlink(
        finding.cve,
        `https://nvd.nist.gov/vuln/detail/${finding.cve}`,
        colors,
      ),
    )
  }
  if (finding.ghsa) {
    refs.push(
      hyperlink(
        finding.ghsa,
        `https://github.com/advisories/${finding.ghsa}`,
        colors,
      ),
    )
  } else if (finding.url?.startsWith(advisoriesUrl)) {
    // the feed's own link, only when it is an advisory page (after url
    // normalization), labelled with the host it really goes to
    refs.push(
      hyperlink(new URL(finding.url).host, finding.url, colors),
    )
  }
  if (finding.cvss) refs.push(`CVSS ${finding.cvss}`)
  for (const cwe of finding.cwes ?? []) {
    refs.push(
      hyperlink(
        cwe,
        `https://cwe.mitre.org/data/definitions/${cwe.slice(4)}.html`,
        colors,
      ),
    )
  }
  if (finding.exploited) {
    refs.push(
      colors ?
        styleText(['red', 'bold'], 'actively exploited')
      : 'actively exploited',
    )
  }
  return refs
}

const findingDetails = (finding: AuditFinding): string[] => {
  const lines: string[] = []
  if (finding.title) lines.push(finding.title)
  const versions: string[] = []
  if (finding.affects) versions.push(`affects ${finding.affects}`)
  if (finding.patched) versions.push(`patched in ${finding.patched}`)
  if (versions.length > 0) lines.push(versions.join(' -- '))
  if (finding.alternatePackage) {
    lines.push(`did you mean ${finding.alternatePackage}?`)
  }
  return lines
}

/** Findings rendered per package; the rest are counted. */
export const maxFindingsPerPackage = 50

/**
 * A header line per flagged package, most severe first, then its
 * findings, the remediation when there is one, and a route to it:
 *
 *     high  brace-expansion@1.1.11
 *             vulnerability: high  CVE-2025-5889  GHSA-v6h2-p8h4-qcjw
 *               brace-expansion Regular Expression Denial of Service
 *               affects < 1.1.12 -- patched in 1.1.12
 *             reachable: 1.1.12 is allowed by every dependent, run `vlt update brace-expansion`
 *             via my-project > minimatch > brace-expansion
 */
const formatAuditRows = (
  result: AuditResult,
  colors?: boolean,
): string[] => {
  const width = Math.max(
    ...severityOrder
      .filter(severity => result.summary[severity].length > 0)
      .map(severity => severity.length),
  )
  const indent = ' '.repeat(width + 4)
  const lines: string[] = []
  for (const severity of severityOrder) {
    for (const pkg of result.summary[severity]) {
      if (lines.length > 0) lines.push('')
      lines.push(
        `${colorizeBySeverity(severity, severity.padEnd(width), colors)}  ${pkg.name}@${pkg.version}`,
      )
      const shown = pkg.findings.slice(0, maxFindingsPerPackage)
      for (const finding of shown) {
        const name = `${kindLabel[finding.kind]}${finding.aiFlagged ? ' (AI-flagged)' : ''}`
        lines.push(
          `${indent}${[`${name}: ${finding.severity}`, ...findingRefs(finding, colors)].join('  ')}`,
        )
        for (const line of findingDetails(finding)) {
          lines.push(`${indent}  ${line}`)
        }
      }
      const hidden = pkg.findings.length - shown.length
      if (hidden > 0) {
        lines.push(
          `${indent}and ${hidden} more finding${hidden === 1 ? '' : 's'}`,
        )
      }
      if (pkg.remediation) lines.push(`${indent}${pkg.remediation}`)
      if (pkg.path) {
        const more = pkg.pathCount - 1
        const others =
          pkg.pathCountTruncated ?
            ` (and ${more > 0 ? `${more}+` : 'possibly'} more paths)`
          : more > 0 ? ` (and ${plural(more, 'more path')})`
          : ''
        lines.push(`${indent}via ${pkg.path}${others}`)
      }
    }
  }
  return lines
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`

/** Packages with findings of each kind, in kind order. */
const kindCountsLine = (
  result: AuditResult,
  colors?: boolean,
): string => {
  const counts = new Map<FindingKind, number>()
  for (const severity of severityOrder) {
    for (const pkg of result.summary[severity]) {
      for (const kind of new Set(pkg.findings.map(f => f.kind))) {
        counts.set(kind, (counts.get(kind) ?? 0) + 1)
      }
    }
  }
  return (Object.keys(kindLabel) as FindingKind[])
    .filter(kind => counts.has(kind))
    .map(kind => {
      const text = `${counts.get(kind)} ${kindCountLabel[kind]}`
      return colors ? styleText(kindFormat[kind], text) : text
    })
    .join(', ')
}

const listLines = (heading: string, items: string[]): string[] => [
  heading,
  ...capList(items, 10).map(item => `  ${item}`),
]

const incompleteLines = (result: AuditResult): string[] =>
  listLines(
    `audit incomplete: no security data for ${plural(result.noData.length, 'package')}:`,
    result.noData,
  )

/**
 * The human view. Findings first and the summary last, so the counts
 * are on screen when a long report ends; then what was audited and
 * what was not, always.
 */
export const formatAuditSummary = (
  result: AuditResult,
  { colors }: { colors?: boolean } = {},
): string => {
  const lines: string[] = []
  const incomplete = result.noData.length > 0
  if (result.total > 0) {
    lines.push(...formatAuditRows(result, colors), '')
    lines.push(
      plural(result.total, 'package') + ' with security issues',
    )
    lines.push(kindCountsLine(result, colors))
    lines.push(
      severityOrder
        .filter(severity => result.summary[severity].length > 0)
        .map(severity =>
          colorizeBySeverity(
            severity,
            `${result.summary[severity].length} ${severity}`,
            colors,
          ),
        )
        .join(', '),
    )
    const exploited = severityOrder
      .flatMap(severity => result.summary[severity])
      .filter(pkg => pkg.findings.some(f => f.exploited)).length
    if (exploited > 0) {
      const text = `${exploited} actively exploited`
      lines.push(colors ? styleText(['red', 'bold'], text) : text)
    }
    lines.push(
      `${plural(result.directCount, 'direct dependency', 'direct dependencies')}, ${result.indirectCount} transitive`,
    )
    lines.push('')
  } else if (incomplete) {
    lines.push(...incompleteLines(result))
  } else {
    lines.push('0 packages with security issues')
  }

  lines.push(`${plural(result.scannedCount, 'package')} audited`)
  if (incomplete && result.total > 0) {
    lines.push(...incompleteLines(result))
  }
  if (result.notAudited.length > 0) {
    lines.push(
      ...listLines(
        `${plural(result.notAudited.length, 'package')} not audited (not from the npm registry):`,
        result.notAudited,
      ),
    )
  }
  if (result.bundled.length > 0) {
    lines.push(
      `bundled dependencies are not audited: ${capList(result.bundled, 10).join(', ')}`,
    )
  }
  return lines.join('\n')
}
