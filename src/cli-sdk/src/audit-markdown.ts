import {
  auditFails,
  incompleteReason,
  packageLabel,
  severityOrder,
} from './audit-helpers.ts'
import {
  capDoc,
  doc,
  kv,
  MAX_INLINE,
  table,
  val,
} from './markdown.ts'
import type {
  AuditFinding,
  AuditPackage,
  AuditResult,
} from './audit-helpers.ts'

/** packages named one by one on a list line */
const MAX_LIST = 20
/** findings named per package */
const MAX_FINDINGS = 5

const plural = (count: number, one: string) =>
  `${count} ${one}${count === 1 ? '' : 's'}`

/** a list of packages, cut to {@link MAX_LIST} */
const names = (items: string[]): string | undefined => {
  if (items.length === 0) return undefined
  const shown = items.slice(0, MAX_LIST).map(i => val(i))
  const more = items.length - shown.length
  return [...shown, ...(more > 0 ? [`and ${more} more`] : [])].join(
    ', ',
  )
}

const kindName: Record<AuditFinding['kind'], string> = {
  malware: 'malware',
  vulnerability: 'vulnerability',
  'possible-vulnerability': 'possible vulnerability',
  typosquat: 'possible typosquat',
}

const findingText = (f: AuditFinding): string =>
  [
    `${kindName[f.kind]}${f.aiFlagged ? ' (AI-flagged)' : ''}`,
    f.severity,
    f.cve,
    f.ghsa,
    f.exploited && 'actively exploited',
    f.alternatePackage && `did you mean ${f.alternatePackage}?`,
  ]
    .filter(Boolean)
    .join(' ')

const findingsCell = (pkg: AuditPackage): string => {
  const shown = pkg.findings.slice(0, MAX_FINDINGS).map(findingText)
  const more = pkg.findings.length - shown.length
  return [...shown, ...(more > 0 ? [`and ${more} more`] : [])].join(
    '; ',
  )
}

const routeCell = (pkg: AuditPackage): string | undefined => {
  if (!pkg.path) return undefined
  const more = pkg.pathCount - 1
  const others =
    pkg.pathCountTruncated ?
      ` (and ${more > 0 ? `${more}+` : 'possibly'} more)`
    : more > 0 ? ` (and ${more} more)`
    : ''
  return `${pkg.path}${others}`
}

/** Where the rows a cut markdown report lost are. */
const auditRest =
  'narrow the audit with --target or -w, or use --view=human for every finding and fix'

/**
 * The `markdown` view of `vlt audit`, for an agent to read: the verdict
 * first, with what made the audit incomplete, then one table row per
 * package with findings, most severe first. It is cut to `MAX_DOC`
 * like every markdown view, keeping whole lines from the top under a
 * `truncated:` line, so a long table loses its last rows, the least
 * severe; the note points to the human view, the one with every
 * finding and fix (the json view has no fixes).
 */
export const auditMarkdown = (
  result: AuditResult,
): string | undefined => {
  const packages = severityOrder.flatMap(s => result.summary[s])
  const counts = severityOrder
    .filter(s => result.summary[s].length > 0)
    .map(s => `${result.summary[s].length} ${s}`)
    .join(', ')
  const issues =
    result.total > 0 ?
      `${plural(result.total, 'package')} with security issues (${counts})`
    : '0 packages with security issues'
  const md = doc(
    kv([
      [
        'result',
        `${auditFails(result) ? 'fail' : 'pass'}, ${issues}`,
      ],
      ['audit level', result.auditLevel],
      ['workspaces', result.workspaces && names(result.workspaces)],
      ['target', result.target && val(result.target)],
      ['incomplete', incompleteReason(result)],
      ['no security data', names(result.noData)],
      ['audited', plural(result.scannedCount, 'package')],
      ['not audited', names(result.notAudited)],
      ['bundled dependencies not audited in', names(result.bundled)],
    ]),
    packages.length > 0 &&
      table(
        ['severity', 'package', 'direct', 'findings', 'fix', 'via'],
        packages.map(pkg => [
          pkg.severity,
          val(packageLabel(pkg), MAX_INLINE),
          pkg.direct ? 'yes' : 'no',
          findingsCell(pkg),
          pkg.remediation?.join('; '),
          routeCell(pkg),
        ]),
      ),
  )
  return md && capDoc(md, auditRest)
}
