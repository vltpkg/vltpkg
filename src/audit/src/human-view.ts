import { styleText as utilStyleText } from 'node:util'
import { severityOrder } from './alerts.ts'
import { capList, packageLabel, plural } from './result.ts'
import type { FindingKind, SeverityLevel } from './alerts.ts'
import type { AuditFinding } from './findings.ts'
import type { AuditResult } from './result.ts'

const styleText = (
  format: Parameters<typeof utilStyleText>[0],
  s: string,
) => utilStyleText(format, s, { validateStream: false })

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
