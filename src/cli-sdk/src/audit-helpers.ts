import { styleText as utilStyleText } from 'node:util'
import { baseDepID, splitDepID } from '@vltpkg/dep-id'
import {
  countDependencyPaths,
  getDependencyPaths,
  getDependents,
} from '@vltpkg/graph'
import { usesNpmRegistry } from '@vltpkg/security-archive'
import { parse, parseRange } from '@vltpkg/semver'
import { safeText, safeUrl } from './safe-text.ts'
import type { DepID } from '@vltpkg/dep-id'
import type { Dependent, Node, SubgraphOptions } from '@vltpkg/graph'
import type {
  PackageAlert,
  PackageReportData,
} from '@vltpkg/security-archive'
import type { Range, Version } from '@vltpkg/semver'
import type { Spec } from '@vltpkg/spec'

const styleText = (
  format: Parameters<typeof utilStyleText>[0],
  s: string,
) => utilStyleText(format, s, { validateStream: false })

/**
 * The DSS query `vlt audit` finds flagged packages with. It selects
 * every alert type in {@link alertKinds} at any level; which of a
 * matched package's alerts are reported is then decided per alert.
 */
export const auditQuery =
  ':malware, :vuln(<=low), :severity(<=low), :squat'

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

/** The longest package name the npm registry accepts. */
const maxNameLength = 214

/**
 * npm's package-name grammar, at most {@link maxNameLength} characters
 * long. Names end up in copy-pasteable commands.
 */
const packageNamePattern =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/
const isPackageName = (name: string): boolean =>
  name.length <= maxNameLength && packageNamePattern.test(name)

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
    isPackageName(alternatePackage)
  ) {
    finding.alternatePackage = alternatePackage
  }
  return finding
}

/**
 * An advisory's affected range, one semver range per alternative, or
 * undefined when any alternative cannot be read. Advisories write
 * comparators with a space after the operator, separate alternatives
 * with `;`, and sometimes list versions with `,`:
 * `>= 4.0.0 < 4.17.21; >= 5.0.0 < 5.0.1`, `= 3.0.0, 4.0.0`.
 *
 * A comma is read as one more alternative. Where a comma means "and"
 * instead (`>= 1.0.0, < 1.1.12`), that makes the range wider, so it can
 * only keep a fix from being offered, never offer a wrong one.
 */
const advisoryRanges = (text: unknown): Range[] | undefined => {
  if (typeof text !== 'string') return undefined
  const ranges: Range[] = []
  for (const part of text.split(/[;,]/)) {
    const alternative = part.trim().replace(/(<=|>=|<|>|=)\s+/g, '$1')
    if (!alternative) continue
    const range = parseRange(alternative)
    if (!range) return undefined
    ranges.push(range)
  }
  return ranges.length > 0 ? ranges : undefined
}

/**
 * Where the search for a fix starts: the highest version an advisory
 * names as its first patched one, and every affected range the fix
 * must stay out of.
 */
type FixFloor = { floor: Version; ranges: Range[] }

/**
 * The {@link FixFloor} for a package's vulnerabilities, when each one
 * names a patched version and a readable range, and the highest of the
 * patched versions is above the installed one.
 */
const fixFloor = (
  installed: string | undefined,
  vulnerabilities: PackageAlert[],
): FixFloor | undefined => {
  let floor: Version | undefined
  const ranges: Range[] = []
  for (const alert of vulnerabilities) {
    const props: Record<string, unknown> =
      isRecord(alert.props) ? alert.props : {}
    const patched = parseVersion(props.firstPatchedVersionIdentifier)
    const affected = advisoryRanges(props.vulnerableVersionRange)
    if (!patched || !affected) return undefined
    if (!floor || patched.greaterThan(floor)) floor = patched
    ranges.push(...affected)
  }
  const current = parseVersion(installed)
  if (!floor || (current && !floor.greaterThan(current))) {
    return undefined
  }
  return { floor, ranges }
}

/**
 * The lowest published release at or above the floor that is not
 * deprecated and is outside every affected range.
 */
const lowestSafe = (
  published: ReadonlyMap<string, boolean>,
  { floor, ranges }: FixFloor,
): Version | undefined => {
  let best: Version | undefined
  for (const [text, deprecated] of published) {
    const version = deprecated ? undefined : parseVersion(text)
    if (
      !version ||
      version.prerelease ||
      version.lessThan(floor) ||
      (best && !version.lessThan(best)) ||
      ranges.some(range => version.satisfies(range))
    ) {
      continue
    }
    best = version
  }
  return best
}

/** A reported alert, with the kind and severity it is reported at. */
type Reported = {
  alert: PackageAlert
  kind: FindingKind
  severity: SeverityLevel
}

/**
 * The alerts of a report that `vlt audit` reports, an alert listed
 * more than once (the same type and key) kept once, at its most severe
 * copy; and every vulnerability alert, copies included, for the fix.
 */
const reportedAlerts = (
  report: PackageReportData | undefined,
): { findings: Reported[]; vulnerabilities: PackageAlert[] } => {
  const alerts: unknown[] =
    Array.isArray(report?.alerts) ? report.alerts : []
  const findings: Reported[] = []
  const vulnerabilities: PackageAlert[] = []
  const byKey = new Map<string, Reported>()
  for (const alert of alerts) {
    if (!isAlert(alert)) continue
    const kind = alertKind(alert)
    if (!kind) continue
    if (kind === 'vulnerability') vulnerabilities.push(alert)
    const reported = {
      alert,
      kind,
      severity: alertSeverity(alert, kind),
    }
    if (typeof alert.key !== 'string' || !alert.key) {
      findings.push(reported)
      continue
    }
    const key = `${alert.type}\0${alert.key}`
    const kept = byKey.get(key)
    if (!kept) {
      byKey.set(key, reported)
      findings.push(reported)
    } else if (
      severityRank[reported.severity] < severityRank[kept.severity]
    ) {
      byKey.set(key, reported)
      findings[findings.indexOf(kept)] = reported
    }
  }
  return { findings, vulnerabilities }
}

/** Malware and typosquats are not fixed by another version. */
const fixable = (findings: Reported[]) =>
  findings.every(f => f.kind !== 'malware' && f.kind !== 'typosquat')

/**
 * What checking a fix needs from outside the graph. A lookup that
 * fails, or answers undefined, means no fix is recommended.
 */
export type FixLookup = {
  /**
   * The published versions of the package `node` is a copy of, each
   * mapped to whether it is deprecated.
   */
  versions: (
    node: Node,
  ) => Promise<ReadonlyMap<string, boolean> | undefined>
  /**
   * The version an install resolves `range` to, for the package `node`
   * is a copy of: what `vlt update` moves a dependent to.
   */
  resolve: (node: Node, range: string) => Promise<string | undefined>
  /**
   * The security report of `version` of the package each `node` is a
   * copy of, in order; undefined where there is none.
   */
  reports: (
    wanted: { node: Node; version: string }[],
  ) => Promise<(PackageReportData | undefined)[]>
}

/**
 * How many candidates a fix search checks against the feed, per
 * package, before it gives up.
 */
export const maxFixRounds = 3

export type FindFixTargetsOptions = {
  /** the audited importers: the project, or the selected workspaces */
  importers: Iterable<Node>
  /** the audited packages; importers among them are skipped */
  nodes: Iterable<Node>
  /** limits dependents to the audited part of the graph */
  subgraph?: SubgraphOptions
  /** the base ids of the packages the discovery query matched */
  flagged: Set<DepID>
  archive: AuditArchive
  lookup: FixLookup
  /**
   * What `vlt install` saves before a version (`save-prefix`, or
   * nothing with `save-exact`). Defaults to `^`.
   */
  savePrefix?: string
}

/** A checked version to recommend for a flagged package. */
export type FixTarget = {
  version: Version
  /**
   * What the `fix:` lines install for the importers that declare the
   * package, and save: `${savePrefix}${version}` when the version it
   * resolves to was checked like `version`, else `version` itself.
   */
  range: string
  /**
   * What `vlt update` installs once the `fix:` lines have run, when
   * every dependent other than the importers that declare the package
   * allows `version` and each of these versions was checked like it:
   * for those dependents, and for {@link FixTarget.range}.
   */
  update?: Version[]
  /**
   * What `vlt update` installs with no `fix:` line before it, the
   * importers keeping the ranges they declare, when each of these
   * versions was checked like `version`.
   */
  updateOnly?: Version[]
}

/** The packages among `nodes` by base dep id, importers left out. */
const groupsOf = (nodes: Iterable<Node>): Map<DepID, Node[]> => {
  const groups = new Map<DepID, Node[]>()
  for (const node of nodes) {
    if (node.importer) continue
    const id = baseDepID(node.id)
    const group = groups.get(id) ?? []
    group.push(node)
    groups.set(id, group)
  }
  return groups
}

/** Who declares each direct dependency, by its base dep id. */
const declarationsOf = (
  importers: Iterable<Node>,
): Map<DepID, Declaration[]> => {
  const declarations = new Map<DepID, Declaration[]>()
  for (const importer of importers) {
    for (const edge of importer.edgesOut.values()) {
      if (!edge.to) continue
      const id = baseDepID(edge.to.id)
      const list = declarations.get(id) ?? []
      list.push({ importer, name: edge.name, spec: edge.spec })
      declarations.set(id, list)
    }
  }
  return declarations
}

/**
 * The dependents of a package other than the importers that declare
 * it: their copies stay where they are after a `vlt install` of the
 * package.
 */
const otherDependents = (
  group: Node[],
  declared: Declaration[],
  { within }: SubgraphOptions,
): Dependent[] => {
  const declaring = new Set(declared.map(d => d.importer))
  return group
    .flatMap(n => getDependents(n, { within }))
    .filter(d => !declaring.has(d.node))
}

/**
 * Whether `vlt update <name>` re-resolves every copy in `group`. It
 * selects the copies that an edge of that name leads to (`#<name>`),
 * so it misses one that only aliases lead to.
 */
const updateReaches = (group: Node[]): boolean =>
  group.every(n => [...n.edgesIn].some(e => e.name === n.name))

/** Whether `version` satisfies a declared range. */
const allows = (range: string, version: Version): boolean => {
  const parsed = parseRange(range)
  return !!parsed && version.satisfies(parsed)
}

/**
 * The version to recommend, by base dep id, for every flagged package
 * whose findings a newer version can fix: vulnerabilities, with no
 * malware or typosquat among them.
 *
 * The candidate is the lowest published release at or above every
 * advisory's first patched version, outside every affected range, and
 * not deprecated. It is then looked up in the feed: when it has
 * vulnerabilities of its own the search goes on above them, at most
 * {@link maxFixRounds} candidates in all. A candidate with any other
 * finding, one the feed has no data for, or a lookup that fails ends
 * the search with no fix, so a recommended version is never one the
 * audit would flag.
 *
 * What a `fix:` line saves is `${savePrefix}${version}` when the
 * version that range resolves to is checked the same way, else the
 * version itself. When every other dependent allows the version, the
 * versions `vlt update` would move them to are checked the same way,
 * since they are usually newer than the one recommended; and when the
 * ranges already declared resolve to checked versions, `vlt update`
 * alone is the fix. With a selection of workspaces there is no
 * `vlt update` check: it would also move the unselected ones.
 */
export const findFixTargets = async ({
  importers,
  nodes,
  subgraph = {},
  flagged,
  archive,
  lookup,
  savePrefix = '^',
}: FindFixTargetsOptions): Promise<Map<DepID, FixTarget>> => {
  // the range ends up in a command to paste into a shell: a prefix that
  // is not a range operator, from any config, is not printed
  const prefix = savePrefixes.has(savePrefix) ? savePrefix : '^'
  type Search = FixFloor & { id: DepID; node: Node; group: Node[] }
  const groups = groupsOf(nodes)
  let searches: Search[] = []
  for (const [id, group] of groups) {
    const [node] = group as [Node, ...Node[]]
    if (
      !flagged.has(id) ||
      !usesNpmRegistry(node) ||
      // a graph modifier chooses its version: neither command moves it
      group.some(n => [...n.edgesIn].some(e => e.spec.overridden))
    ) {
      continue
    }
    const { findings, vulnerabilities } = reportedAlerts(
      archive.get(id),
    )
    if (!fixable(findings)) continue
    const floor = fixFloor(node.version, vulnerabilities)
    if (floor) searches.push({ ...floor, id, node, group })
  }

  const found = new Map<DepID, Search & { version: Version }>()
  const published = new Map<
    DepID,
    Promise<ReadonlyMap<string, boolean> | undefined>
  >()
  const publishedOf = ({ id, node }: Search) => {
    let versions = published.get(id)
    if (!versions) {
      versions = lookup.versions(node).catch(() => undefined)
      published.set(id, versions)
    }
    return versions
  }
  /** feed reports for these versions, or none when the lookup fails */
  const reportsOf = (wanted: { node: Node; version: Version }[]) =>
    lookup
      .reports(
        wanted.map(({ node, version }) => ({
          node,
          version: String(version),
        })),
      )
      .catch(() => [])
  for (
    let round = 0;
    round < maxFixRounds && searches.length > 0;
    round++
  ) {
    const candidates: (Search & { version: Version })[] = []
    const versions = await Promise.all(searches.map(publishedOf))
    for (const [i, search] of searches.entries()) {
      const versionsOf = versions[i]
      const version = versionsOf && lowestSafe(versionsOf, search)
      if (version) candidates.push({ ...search, version })
    }
    if (candidates.length === 0) break
    const reports = await reportsOf(candidates)
    searches = []
    for (const [i, candidate] of candidates.entries()) {
      const report = reports[i]
      if (!report) continue
      const { findings, vulnerabilities } = reportedAlerts(report)
      if (findings.length === 0) {
        found.set(candidate.id, candidate)
        continue
      }
      if (findings.some(f => f.kind !== 'vulnerability')) continue
      const next = fixFloor(
        String(candidate.version),
        vulnerabilities,
      )
      if (next) {
        searches.push({
          ...candidate,
          floor: next.floor,
          ranges: [...candidate.ranges, ...next.ranges],
        })
      }
    }
  }

  const targets = new Map<DepID, FixTarget>()
  const declarations = declarationsOf(importers)
  // versions an install or `vlt update` would pick, to look up in the
  // feed together; each plan holds the ones it needs clean
  type Plan = {
    id: DepID
    node: Node
    target: FixTarget
    install?: { range: string; pick: Version }
    update?: Version[]
    updateOnly?: Version[]
  }
  const plans: Plan[] = []
  const wanted = new Map<string, { node: Node; version: Version }>()
  const want = (node: Node, version: Version) =>
    wanted.set(`${baseDepID(node.id)}\0${version}`, { node, version })
  for (const [id, search] of found) {
    const { node, group, version, ranges } = search
    const target: FixTarget = { version, range: String(version) }
    targets.set(id, target)
    const plan: Plan = { id, node, target }
    plans.push(plan)
    const versionsOf = await publishedOf(search)
    // published, not deprecated, no older than the recommended version
    // and outside every advisory range
    const safe = (v: Version | undefined): v is Version =>
      !!v &&
      versionsOf?.get(String(v)) === false &&
      !v.lessThan(version) &&
      !ranges.some(range => v.satisfies(range))
    /** what an install picks for each range, when all are safe */
    const picks = async (
      list: string[],
    ): Promise<Version[] | undefined> => {
      const resolved = await Promise.all(
        [...new Set(list)].map(range =>
          lookup.resolve(node, range).catch(() => undefined),
        ),
      )
      const versions = new Map<string, Version | undefined>(
        resolved.map(r => [String(r), parseVersion(r)]),
      )
      const all = [...versions.values()]
      return all.every(safe) ? all : undefined
    }
    const declaredBy = declarations.get(id) ?? []
    const others = otherDependents(group, declaredBy, subgraph).map(
      d => d.range,
    )
    if (declaredBy.length > 0) {
      // the version itself, or what the range a `fix:` line saves
      // resolves to when that is checked too
      const range = `${prefix}${version}`
      const [pick] = (await picks([range])) ?? []
      if (pick?.equals(version)) target.range = range
      else if (pick) {
        plan.install = { range, pick }
        want(node, pick)
      }
    }
    if (subgraph.importers || !updateReaches(group)) continue
    // `vlt update` alone: every range, as declared, resolves to a
    // version checked like the recommended one
    const declaredRanges = declaredBy.map(d =>
      plainDeclaration(d, node.name) ? declaredRange(d) : '',
    )
    if (
      declaredRanges.length > 0 &&
      declaredRanges.every(Boolean) &&
      others.every(range => range !== undefined)
    ) {
      plan.updateOnly = await picks([...declaredRanges, ...others])
      plan.updateOnly?.forEach(v => want(node, v))
    }
    // after the `fix:` lines: every other dependent allows the version
    if (
      others.length > 0 &&
      others.every(
        (range): range is string =>
          range !== undefined && allows(range, version),
      )
    ) {
      plan.update = await picks(others)
      plan.update?.forEach(v => want(node, v))
    }
  }
  const lookups = [...wanted.values()]
  const reports = lookups.length > 0 ? await reportsOf(lookups) : []
  const clean = new Set<string>()
  for (const [i, { node, version }] of lookups.entries()) {
    const report = reports[i]
    if (report && reportedAlerts(report).findings.length === 0) {
      clean.add(`${baseDepID(node.id)}\0${version}`)
    }
  }
  const allClean = (node: Node, versions: Version[]) =>
    versions.every(v => clean.has(`${baseDepID(node.id)}\0${v}`))
  const sorted = (versions: Version[]) =>
    [...new Map(versions.map(v => [String(v), v])).values()].sort(
      (a, b) => a.compare(b),
    )
  for (const {
    id,
    node,
    target,
    install,
    update,
    updateOnly,
  } of plans) {
    // what the declaring importers end up with after the `fix:` lines
    let installed = declarations.has(id) ? [target.version] : []
    if (install && allClean(node, [install.pick])) {
      target.range = install.range
      installed = [install.pick]
    }
    if (update && allClean(node, update)) {
      target.update = sorted([...update, ...installed])
    }
    if (updateOnly && allClean(node, updateOnly)) {
      target.updateOnly = sorted(updateOnly)
    }
  }
  return targets
}

/** At most `max` items, then "and N more". */
const capList = (items: string[], max: number): string[] =>
  items.length > max ?
    [...items.slice(0, max), `and ${items.length - max} more`]
  : items

const workspacePath = /^[\w@./-]+$/

/**
 * Whether moving from `installed` to `target` leaves the range a caret
 * would allow, i.e. a new major version (or minor or patch below 1.0.0)
 * that may break its users.
 */
const crossesMajor = (
  installed: string | undefined,
  target: Version,
): boolean => {
  const range = parseRange(`^${String(installed)}`)
  return !range || !target.satisfies(range)
}

/**
 * The `save-prefix` values a `fix:` line uses: range operators. `""`
 * is `save-exact`.
 */
const savePrefixes = new Set(['^', '~', '>=', '=', ''])

/**
 * The range package.json declares, as `vlt update` reads it: a `""`
 * declaration is saved in the lockfile as the range the install
 * found, but stays any version.
 */
const declaredRange = ({ importer, name, spec }: Declaration) => {
  const { manifest } = importer
  for (const section of [
    manifest?.dependencies,
    manifest?.devDependencies,
    manifest?.optionalDependencies,
    manifest?.peerDependencies,
  ]) {
    const declared = section?.[name]
    if (declared !== undefined) return declared.trim()
  }
  return spec.bareSpec.trim()
}

/**
 * Whether a command can safely change a declaration of `name`: a
 * registry range or tag under the package's own name, not an alias
 * (which would gain a second dependency), not a `catalog:` or
 * `workspace:` spec (which it would replace), and not one declared as
 * both a dev and a peer dependency (`vlt install` drops the peer one).
 */
const plainDeclaration = (
  { importer, name: declared, spec }: Declaration,
  name: string,
): boolean => {
  const { manifest } = importer
  return (
    declared === name &&
    spec.type === 'registry' &&
    !spec.subspec &&
    !(
      manifest?.devDependencies?.[name] !== undefined &&
      manifest.peerDependencies?.[name] !== undefined
    )
  )
}

/**
 * The `vlt install` commands that move a direct dependency to `range`,
 * one per importer that declares it, the project root first: one
 * command naming several workspaces can change the type of a
 * dependency they declare differently. None when one of them declares
 * it in a way the command would get wrong ({@link plainDeclaration}).
 */
const installFix = (
  name: string,
  declarations: Declaration[],
  range: string,
  major: boolean,
): string[] | undefined => {
  if (
    !isPackageName(name) ||
    !declarations.every(d => plainDeclaration(d, name))
  ) {
    return undefined
  }
  const fix = major ? 'fix (semver-major)' : 'fix'
  // a shell reads `>` as a redirection
  const spec =
    /[<>]/.test(range) ? `"${name}@${range}"` : `${name}@${range}`
  let root: string | undefined
  const workspaces: string[] = []
  for (const importer of new Set(declarations.map(d => d.importer))) {
    if (importer.mainImporter) {
      root = `${fix}: vlt install ${spec}`
      continue
    }
    const path = importer.location.replace(/^\.\//, '')
    if (!workspacePath.test(path)) return undefined
    workspaces.push(`${fix}: vlt install -w ${path} ${spec}`)
  }
  return [...(root ? [root] : []), ...workspaces.sort()]
}

/**
 * What the dependents of a package say about `target`: which of them
 * must change, else that every one of them allows it, `every` naming
 * them. With `command`, the line names what `vlt update` installs, and
 * is left out when that was not checked. Undefined when there are no
 * dependents, or when one declares no range and none blocks it: then
 * nothing can be said for all of them.
 */
const dependentsFix = (
  name: string,
  dependents: Dependent[],
  { version, update }: FixTarget,
  every: string,
  command: boolean,
): string | undefined => {
  // keyed by what is declared, not by its printed form, which is cut
  // to length: two ranges that print alike must both be checked
  const ranged = new Map<string, { entry: string; range: string }>()
  let unknown = false
  for (const { name: dependent, range } of dependents) {
    if (range === undefined) {
      unknown = true
      continue
    }
    const key = JSON.stringify([dependent, range])
    if (!ranged.has(key)) {
      const entry = `${safeText(dependent, 128)} (${safeText(range, 64)})`
      ranged.set(key, { entry, range })
    }
  }
  const blocked = [
    ...new Set(
      [...ranged.values()]
        .filter(({ range }) => !allows(range, version))
        .map(({ entry }) => entry),
    ),
  ].sort()
  if (blocked.length > 0) {
    return `blocked: ${version} is not allowed by ${capList(blocked, 5).join(', ')}`
  }
  // a dependent with no range (a git or file spec, say) may not allow
  // the version either
  if (unknown || ranged.size === 0) return undefined
  if (!command) return `reachable: ${version} is allowed by ${every}`
  return update ?
      `reachable: ${version} is allowed by ${every}, \`vlt update ${name}\` installs ${update.join(' and ')}`
    : undefined
}

/**
 * The remediation lines for a flagged package moving to `target`. A
 * direct dependency gets its `vlt install` commands, then what its
 * other dependents say, since their copies stay where they are; a
 * transitive one gets what its dependents say. None when something
 * cannot be said safely.
 */
const remediationFor = (
  group: Node[],
  declared: Declaration[],
  target: FixTarget,
  subgraph: SubgraphOptions,
): string[] | undefined => {
  const [node] = group as [Node, ...Node[]]
  const dependents = otherDependents(group, declared, subgraph)
  // with a selection of workspaces, the dependents it holds are all
  // that was checked, and `vlt update` would reach past them
  const selection =
    subgraph.importers ? ' in the audited selection' : ''
  const command =
    !subgraph.importers &&
    isPackageName(node.name) &&
    updateReaches(group)
  if (declared.length === 0) {
    const line = dependentsFix(
      node.name,
      dependents,
      target,
      `every dependent${selection}`,
      command,
    )
    return line ? [line] : undefined
  }
  // every declared range already reaches a checked version: nothing
  // to save, and every copy moves at once
  if (command && target.updateOnly) {
    const major = target.updateOnly.some(v =>
      crossesMajor(node.version, v),
    )
    return [
      `${major ? 'fix (semver-major)' : 'fix'}: vlt update ${node.name} (installs ${target.updateOnly.join(' and ')})`,
    ]
  }
  const install = installFix(
    node.name,
    declared,
    target.range,
    crossesMajor(node.version, target.version),
  )
  if (!install || dependents.length === 0) return install
  const line = dependentsFix(
    node.name,
    dependents,
    target,
    `every other dependent${selection}`,
    command,
  )
  return line ? [...install, line] : undefined
}

export type AuditPackage = {
  name: string
  version: string
  /** the other names it is installed under, through `npm:` aliases */
  aliases?: string[]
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
  /**
   * What to do about it, one line each, when that can be said safely
   * (human view)
   */
  remediation?: string[]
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
  /**
   * A registry that is not the npm registry or `registries.npm`, and
   * that packages a bare name led to came from: what `registry` or
   * `default-registry-alias` pointed at when they were installed. A
   * mirror the feed is not asked about, so the audit is incomplete.
   */
  notAuditedRegistry?: string
  /** audited packages that ship bundled dependencies */
  bundled: string[]
  /** the `--target` query that chose the audited packages */
  target?: string
  /**
   * The selected workspaces, by path, when the audit covers only them
   * and what they depend on (`--workspace`, `--workspace-group`, the
   * directory it runs in, or vlt.json config)
   */
  workspaces?: string[]
}

/** The archive lookups the audit needs. */
export type AuditArchive = {
  has: (depId: DepID) => boolean
  get: (depId: DepID) => PackageReportData | undefined
}

/** A direct dependency declaration: who declares it, under what name. */
type Declaration = { importer: Node; name: string; spec: Spec }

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
  /**
   * The checked version to recommend, by base dep id, from
   * {@link findFixTargets}. Packages without one get no remediation.
   */
  targets?: ReadonlyMap<DepID, FixTarget>
  /** called for diagnostics, e.g. an alert severity nobody knows */
  warn?: (message: string) => void
}

const withSlash = (url: string) =>
  url.endsWith('/') ? url : `${url}/`

/**
 * Whether a dependency spec leaves the registry to the config: a
 * semver range or dist-tag, also through a `catalog:`, with no
 * registry named (`<alias>:`, `registry:<url>#`) and no scoped
 * registry for its scope.
 */
const leavesRegistryToConfig = (spec: Spec): boolean => {
  for (let s: Spec | undefined = spec; s; s = s.subspec) {
    if (s.namedRegistry || s.bareSpec.startsWith('registry:')) {
      return false
    }
  }
  return spec.final.type === 'registry' && !spec.final.scopeRegistry
}

/**
 * Where a registry package came from, to print, when a bare name led
 * to it: the registry `registry` or `default-registry-alias` pointed
 * at when it was installed, whatever the config and the hidden
 * lockfile say now. Its dep id keeps the URL, or the alias name.
 */
const bareNameRegistry = (group: Node[]): string | undefined => {
  const [node] = group as [Node, ...Node[]]
  const [type, registry] = splitDepID(node.id)
  if (
    type !== 'registry' ||
    !group.some(n =>
      [...n.edgesIn].some(e => leavesRegistryToConfig(e.spec)),
    )
  ) {
    return undefined
  }
  const url =
    /^https?:\/\//.test(registry) ? registry : (
      node.options.registries?.[registry]
    )
  return url ?
      displayUrl(withSlash(url))
    : `the ${safeText(registry, 64)} registry`
}

/** A registry URL to print: no credentials, query or fragment. */
const displayUrl = (url: string): string => {
  try {
    const { origin, pathname } = new URL(url)
    return safeText(`${origin}${pathname}`, 256)
  } catch {
    return 'a registry with an invalid URL'
  }
}

const label = (node: Node) => {
  const version = safeText(node.version, 64)
  const name = safeText(node.name, maxNameLength)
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
  targets,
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

  const declarations = declarationsOf(importers)
  const groups = groupsOf(nodes)

  for (const [id, group] of groups) {
    const [node] = group as [Node, ...Node[]]
    if (!usesNpmRegistry(node)) {
      result.notAudited.push(label(node))
      result.notAuditedRegistry ??= bareNameRegistry(group)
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

    const findings: AuditFinding[] = []
    for (const { alert, kind, severity } of reportedAlerts(report)
      .findings) {
      if (kind !== 'malware' && !statedSeverity(alert)) {
        warn(
          `${label(node)}: unrecognized severity ${JSON.stringify(safeText(alert.severity, 32))} on a ${safeText(alert.type, 64)} alert, using ${severity}`,
        )
      }
      findings.push(toFinding(alert, kind))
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
      name: safeText(node.name, maxNameLength),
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
    const aliases = new Set<string>()
    for (const n of group) {
      for (const edge of n.edgesIn) {
        if (
          edge.name !== n.name &&
          (!subgraph.within || subgraph.within.has(edge.from))
        ) {
          aliases.add(safeText(edge.name, maxNameLength))
        }
      }
    }
    if (aliases.size > 0) pkg.aliases = [...aliases].sort()
    const target = targets?.get(id)
    const remediation =
      target && remediationFor(group, declared, target, subgraph)
    if (remediation) pkg.remediation = remediation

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
 * Whether the audit is incomplete: a package the feed should know had
 * no data, or packages came from a registry that bare names resolve
 * through and the feed is not asked about.
 */
export const auditIncomplete = (result: AuditResult): boolean =>
  result.noData.length > 0 || result.notAuditedRegistry !== undefined

/** Why the audit is incomplete, when it is. */
export const incompleteReason = (
  result: AuditResult,
): string | undefined => {
  const reasons: string[] = []
  if (result.noData.length > 0) {
    reasons.push(
      `no security data for ${plural(result.noData.length, 'package')}`,
    )
  }
  if (result.notAuditedRegistry) {
    reasons.push(
      `packages from ${result.notAuditedRegistry} are not audited`,
    )
  }
  return reasons.length > 0 ? reasons.join('; ') : undefined
}

/**
 * Whether the audit fails: a finding at or above the audit level, or
 * an incomplete audit. `none` never fails.
 */
export const auditFails = (result: AuditResult): boolean => {
  const level = result.auditLevel
  if (level === 'none') return false
  if (auditIncomplete(result)) return true
  return severityOrder
    .slice(0, severityRank[level] + 1)
    .some(severity => result.summary[severity].length > 0)
}

/**
 * The JSON view: the result without what only the human view shows
 * (remediation text, AI-flagged labels), with whether the audit is
 * {@link auditIncomplete} up front. Once released this shape is API,
 * so it only carries what was agreed on.
 */
export const auditJSON = (result: AuditResult) => {
  const { auditLevel, summary, ...rest } = result
  return {
    auditLevel,
    incomplete: auditIncomplete(result),
    summary: Object.fromEntries(
      severityOrder.map(severity => [
        severity,
        summary[severity].map(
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
    ...rest,
  }
}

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

/**
 * A header line per flagged package, most severe first, then its
 * findings, the remediation when there is one, and a route to it:
 *
 *     high  brace-expansion@1.1.11
 *             vulnerability: high  CVE-2025-5889  GHSA-v6h2-p8h4-qcjw
 *               brace-expansion Regular Expression Denial of Service
 *               affects < 1.1.12 -- patched in 1.1.12
 *             reachable: 1.1.12 is allowed by every dependent, `vlt update brace-expansion` installs 1.1.12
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
        `${colorizeBySeverity(severity, severity.padEnd(width), colors)}  ${packageLabel(pkg)}`,
      )
      for (const finding of pkg.findings) {
        const name = `${kindLabel[finding.kind]}${finding.aiFlagged ? ' (AI-flagged)' : ''}`
        lines.push(
          `${indent}${[`${name}: ${finding.severity}`, ...findingRefs(finding, colors)].join('  ')}`,
        )
        for (const line of findingDetails(finding)) {
          lines.push(`${indent}  ${line}`)
        }
      }
      for (const line of pkg.remediation ?? []) {
        lines.push(`${indent}${line}`)
      }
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

/** `name@version`, and the alias names it is installed under */
export const packageLabel = (pkg: AuditPackage): string =>
  `${pkg.name}@${pkg.version}${pkg.aliases ? ` (as ${pkg.aliases.join(', ')})` : ''}`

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

const incompleteLines = (result: AuditResult): string[] => [
  ...(result.noData.length > 0 ?
    listLines(
      `audit incomplete: no security data for ${plural(result.noData.length, 'package')}:`,
      result.noData,
    )
  : []),
  ...(result.notAuditedRegistry ?
    [
      `audit incomplete: packages from ${result.notAuditedRegistry} are not audited; set \`registries.npm\` to it and run \`vlt install\` if it only mirrors the public npm registry, or run \`vlt update\` to install them again from the registry configured now`,
    ]
  : []),
]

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
  const incomplete = incompleteLines(result)
  if (result.total > 0) {
    // one push per row: a long report has more rows than a call can
    // take as arguments
    for (const row of formatAuditRows(result, colors)) lines.push(row)
    lines.push('')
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
  } else if (incomplete.length > 0) {
    lines.push(...incomplete)
  } else {
    lines.push('0 packages with security issues')
  }

  lines.push(`${plural(result.scannedCount, 'package')} audited`)
  if (result.workspaces) {
    lines.push(
      `only ${result.workspaces.length === 1 ? 'workspace' : 'workspaces'} ${capList(result.workspaces, 10).join(', ')} and what ${result.workspaces.length === 1 ? 'it depends' : 'they depend'} on`,
    )
  }
  if (result.target) {
    lines.push(`only packages selected by --target ${result.target}`)
  }
  if (incomplete.length > 0 && result.total > 0) {
    lines.push(...incomplete)
  }
  if (result.notAudited.length > 0) {
    lines.push(
      ...listLines(
        `${plural(result.notAudited.length, 'package')} not audited (not from the npm registry or \`registries.npm\`):`,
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
