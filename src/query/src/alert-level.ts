import type { PackageAlert } from '@vltpkg/security-archive'

/**
 * How the security selectors and the node insights grade an alert, in
 * one place, so `:severity()` agrees with `insights.severity` and
 * `:vuln()` with `insights.vuln`.
 *
 * A level is a number, lower being more severe: 0 critical, 1 high,
 * 2 medium, 3 low.
 */
export type AlertLevel = 0 | 1 | 2 | 3

/** The level each severity the feed may state stands for. */
const statedLevels = new Map<string, AlertLevel>([
  ['critical', 0],
  ['high', 1],
  // the feed's spelling of medium
  ['middle', 2],
  ['medium', 2],
  ['low', 3],
])

/**
 * The level a type name implies, for alerts that arrive without a
 * usable `severity` field. Several type names encode a grade
 * (`mildCVE`, `mediumCVE`, `criticalCVE`), which is a better fallback
 * than a fixed default.
 */
const typeImpliedLevels = new Map<string, AlertLevel>([
  ['criticalCVE', 0],
  ['highCVE', 1],
  ['cve', 1],
  ['mediumCVE', 2],
  ['potentialVulnerability', 2],
  ['gptSecurity', 2],
  ['mildCVE', 3],
  ['gptAnomaly', 3],
])

/**
 * The alert types `:malware` and `insights.malware` match: Socket's
 * confirmed malware, and the AI-flagged kind.
 */
export const malwareAlertTypes: ReadonlySet<string> = new Set([
  'malware',
  'gptMalware',
])

/** CVE-bearing alert types, i.e. the feed's Vulnerability category. */
const cveAlertTypes = new Set([
  'cve',
  'mildCVE',
  'mediumCVE',
  'highCVE',
  'criticalCVE',
  'potentialVulnerability',
])

/**
 * `:vuln` also covers the AI-flagged findings, which the feed files
 * under supply-chain risk rather than vulnerability.
 */
const vulnAlertTypes = new Set([
  ...cveAlertTypes,
  'gptSecurity',
  'gptAnomaly',
])

/**
 * An alert's level: the severity it states, else the level its type
 * name implies. Socket assigns every alert one of four severities, so
 * the severity field -- not the type name -- is the axis to grade on:
 * keying off type names left the types nobody had listed (`mediumCVE`,
 * `highCVE`) with no level at all.
 */
const alertLevel = (alert: PackageAlert): AlertLevel | undefined =>
  statedLevels.get(alert.severity) ??
  typeImpliedLevels.get(alert.type)

/**
 * The level `:severity()` and `insights.severity` grade an alert at:
 * only alerts in the Vulnerability category have one.
 */
export const severityLevel = (
  alert: PackageAlert,
): AlertLevel | undefined =>
  (
    cveAlertTypes.has(alert.type) ||
    alert.category === 'vulnerability'
  ) ?
    alertLevel(alert)
  : undefined

/**
 * The level `:vuln()` and `insights.vuln` grade an alert at:
 * vulnerabilities, the AI-flagged security findings, and any alert
 * that carries a CVE id.
 */
export const vulnLevel = (
  alert: PackageAlert,
): AlertLevel | undefined =>
  vulnAlertTypes.has(alert.type) || alert.props?.cveId ?
    alertLevel(alert)
  : undefined
