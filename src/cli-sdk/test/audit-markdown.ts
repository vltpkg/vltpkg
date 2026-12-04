import t from 'tap'
import { auditMarkdown } from '../src/audit-markdown.ts'
import type {
  AuditPackage,
  AuditResult,
} from '../src/audit-helpers.ts'

const pkg = (
  name: string,
  over: Partial<AuditPackage> = {},
): AuditPackage => ({
  name,
  version: '1.0.0',
  severity: 'high',
  direct: true,
  path: `my-project > ${name}`,
  pathCount: 1,
  pathCountTruncated: false,
  findings: [{ kind: 'vulnerability', severity: 'high' }],
  ...over,
})

const result = (over: Partial<AuditResult> = {}): AuditResult => ({
  auditLevel: 'low',
  summary: { critical: [], high: [], medium: [], low: [] },
  total: 0,
  directCount: 0,
  indirectCount: 0,
  scannedCount: 3,
  noData: [],
  notAudited: [],
  bundled: [],
  ...over,
})

t.test('clean', async t => {
  t.equal(
    auditMarkdown(result()),
    [
      'result: pass, 0 packages with security issues',
      'audit level: low',
      'audited: 3 packages',
    ].join('\n'),
  )
})

t.test('findings, incomplete first', async t => {
  const findings = Array.from({ length: 7 }, (_, i) => ({
    kind: 'vulnerability' as const,
    severity: 'low' as const,
    cve: `CVE-2026-000${i}`,
  }))
  const md = auditMarkdown(
    result({
      summary: {
        critical: [
          pkg('evil', {
            severity: 'critical',
            direct: false,
            path: 'my-project > a > evil',
            pathCount: 3,
            findings: [
              {
                kind: 'malware',
                severity: 'critical',
                aiFlagged: true,
              },
            ],
          }),
        ],
        high: [
          pkg('lodash', {
            findings: [
              {
                kind: 'vulnerability',
                severity: 'high',
                cve: 'CVE-2026-4800',
                ghsa: 'GHSA-r5fr-rjxr-66jc',
                exploited: true,
              },
            ],
            remediation: [
              'fix: vlt install lodash@4.18.1',
              'blocked: 4.18.1 is not allowed by x (4.17.15)',
            ],
          }),
        ],
        medium: [
          pkg('lodahs', {
            severity: 'medium',
            pathCountTruncated: true,
            findings: [
              {
                kind: 'typosquat',
                severity: 'medium',
                alternatePackage: 'lodash',
              },
            ],
          }),
        ],
        low: [
          pkg('many', {
            severity: 'low',
            path: undefined,
            pathCount: 0,
            findings,
          }),
          pkg('few', {
            severity: 'low',
            pathCount: 2,
            pathCountTruncated: true,
          }),
        ],
      },
      total: 5,
      noData: ['unknown@1.0.0'],
      notAudited: Array.from(
        { length: 22 },
        (_, i) => `local${i}@1.0.0`,
      ),
      bundled: ['npm@6.14.4'],
    }),
  )
  t.matchSnapshot(md)
  t.match(md, /^result: fail, 5 packages with security issues/)
  t.match(md, '\nincomplete: no security data for 1 package\n')
  t.match(md, 'and 2 more')
  t.match(md, 'and 2 more\n', 'findings cut too')
})

t.test('a --target query', async t => {
  t.match(
    auditMarkdown(result({ target: ':prod' })),
    '\naudit level: low\ntarget: :prod\n',
  )
})

t.test('one of each', async t => {
  t.match(
    auditMarkdown(
      result({
        scannedCount: 1,
        total: 1,
        summary: {
          critical: [],
          high: [pkg('one')],
          medium: [],
          low: [],
        },
      }),
    ),
    /^result: fail, 1 package with security issues \(1 high\)\n.*\naudited: 1 package\n/,
  )
})

t.test('a mirror that is not audited', async t => {
  const mirror = {
    notAudited: ['lodash@1.0.0'],
    notAuditedRegistry: 'https://mirror.example/',
  }
  t.match(
    auditMarkdown(result(mirror)),
    'incomplete: packages from https://mirror.example/ are not audited',
  )
  t.match(
    auditMarkdown(result({ auditLevel: 'none', ...mirror })),
    /^result: pass/,
  )
})

t.test('every package gets a row', async t => {
  const high = Array.from({ length: 53 }, (_, i) => pkg(`p${i}`))
  const md = auditMarkdown(
    result({
      summary: { critical: [], high, medium: [], low: [] },
      total: high.length,
    }),
  )
  t.equal(
    md?.split('\n').filter(line => line.startsWith('|high|')).length,
    53,
  )
  t.match(md, '|high|p52@1.0.0|')
  t.notMatch(md, 'truncated:')
})

t.test('a report too long for one document', async t => {
  const high = Array.from({ length: 400 }, (_, i) =>
    pkg(`package-${i}`, {
      remediation: [`fix: vlt install p${i}@^2.0.0`],
    }),
  )
  const md = auditMarkdown(
    result({
      summary: { critical: [], high, medium: [], low: [] },
      total: high.length,
    }),
  )
  // the json view has no fixes, so the note points elsewhere
  t.match(
    md,
    /^truncated: \d+ of \d+ lines; narrow the audit with --target or -w, or use --view=human for every finding and fix\n\nresult: fail/,
  )
  t.notMatch(md, '--view=json')
})

t.test('a selection of workspaces', async t => {
  t.match(
    auditMarkdown(result({ workspaces: ['apps/a', 'apps/b'] })),
    '\naudit level: low\nworkspaces: apps/a, apps/b\n',
  )
})
