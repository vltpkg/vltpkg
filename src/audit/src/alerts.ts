import type { PackageAlert } from '@vltpkg/security-archive'

/**
 * The DSS query `vlt audit` finds flagged packages with. It selects
 * every alert type in `alertKinds` at any level; which of a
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
export const severityRank: Record<SeverityLevel, number> = {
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

export const aiFlaggedTypes = new Set([
  'gptMalware',
  'gptSecurity',
  'gptDidYouMean',
])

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
export const statedSeverity = (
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
