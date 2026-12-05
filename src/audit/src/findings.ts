import { parse } from '@vltpkg/semver'
import { aiFlaggedTypes, alertSeverity } from './alerts.ts'
import { safeText, safeUrl } from './safe-text.ts'
import type { PackageAlert } from '@vltpkg/security-archive'
import type { Version } from '@vltpkg/semver'
import type { FindingKind, SeverityLevel } from './alerts.ts'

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
export const maxNameLength = 214

/**
 * npm's package-name grammar, at most {@link maxNameLength} characters
 * long. Names end up in copy-pasteable commands.
 */
const packageNamePattern =
  /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/
export const isPackageName = (name: string): boolean =>
  name.length <= maxNameLength && packageNamePattern.test(name)

export const isRecord = (o: unknown): o is Record<string, unknown> =>
  typeof o === 'object' && o !== null

export const parseVersion = (value: unknown): Version | undefined =>
  typeof value === 'string' ? parse(value) : undefined

export const toFinding = (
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
