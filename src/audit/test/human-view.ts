import t from 'tap'
import { Spec } from '@vltpkg/spec'
import { formatAuditSummary } from '../src/human-view.ts'
import {
  alert,
  audit,
  controlBytes,
  cve,
  newGraph,
  place,
  placeOther,
} from './fixtures/audit.ts'
import type { Node } from '@vltpkg/graph'
import type { AuditResult } from '../src/result.ts'

t.test('formatAuditSummary', async t => {
  t.test('a selection of workspaces', async t => {
    const result = await audit(newGraph(), new Map())
    t.equal(
      formatAuditSummary({
        ...result,
        workspaces: ['apps/a', 'apps/b'],
      }),
      [
        '0 packages with security issues',
        '0 packages audited',
        'only workspaces apps/a, apps/b and what they depend on',
      ].join('\n'),
    )
    t.match(
      formatAuditSummary({ ...result, workspaces: ['apps/a'] }),
      '\nonly workspace apps/a and what it depends on',
    )
  })
  t.test('clean', async t => {
    const graph = newGraph()
    const pkg = place(graph, graph.mainImporter, 'pkg', '1.0.0')
    t.equal(
      formatAuditSummary(await audit(graph, new Map([[pkg, []]]))),
      '0 packages with security issues\n1 package audited',
    )
  })

  t.test('a --target query', async t => {
    const graph = newGraph()
    const pkg = place(graph, graph.mainImporter, 'pkg', '1.0.0')
    const result = await audit(graph, new Map([[pkg, []]]))
    result.target = ':prod'
    t.equal(
      formatAuditSummary(result),
      [
        '0 packages with security issues',
        '1 package audited',
        'only packages selected by --target :prod',
      ].join('\n'),
    )
  })

  t.test('clean, with what was not audited', async t => {
    const graph = newGraph()
    const nodes = Array.from({ length: 12 }, (_, i) =>
      place(graph, graph.mainImporter, `p${i}`, '1.0.0', {
        manifest: { bundleDependencies: ['x'] },
      }),
    )
    for (let i = 0; i < 11; i++) {
      placeOther(graph, `local${i}`, { version: '1.0.0' })
    }
    t.matchSnapshot(
      formatAuditSummary(
        await audit(graph, new Map(nodes.map(n => [n, []]))),
      ),
    )
  })

  t.test('incomplete', async t => {
    const graph = newGraph()
    const pkg = place(graph, graph.mainImporter, 'pkg', '1.0.0')
    place(graph, graph.mainImporter, 'unknown', '1.0.0')
    const clean = await audit(graph, new Map([[pkg, []]]))
    t.equal(
      formatAuditSummary(clean),
      [
        'audit incomplete: no security data for 1 package:',
        '  unknown@1.0.0',
        '1 package audited',
      ].join('\n'),
      'the incomplete line replaces the clean headline',
    )
    const flagged = await audit(
      graph,
      new Map([[pkg, [alert('malware')]]]),
    )
    t.matchSnapshot(formatAuditSummary(flagged))
  })

  t.test('packages from an unaudited default registry', async t => {
    const result = await audit(newGraph(), new Map())
    t.match(
      formatAuditSummary({
        ...result,
        notAuditedRegistry: 'https://mirror.example/npm',
      }),
      'audit incomplete: packages from https://mirror.example/npm are not audited',
    )
  })

  t.test('findings', async t => {
    const graph = newGraph()
    const direct = place(graph, graph.mainImporter, 'direct', '1.0.0')
    const mid = place(graph, graph.mainImporter, 'mid', '1.0.0')
    const deep = place(graph, mid, 'deep', '1.0.0')
    graph.addEdge('prod', Spec.parse('deep@^1.0.0'), direct, deep)
    const squat = place(graph, graph.mainImporter, 'lodahs', '1.0.0')
    const many = place(graph, graph.mainImporter, 'many', '1.0.0')
    const result = await audit(
      graph,
      new Map<Node, unknown[]>([
        [
          direct,
          [
            cve(
              'CVE-2026-0001',
              {
                ghsaId: 'GHSA-xxjr-mmjv-4gpg',
                cvss: { score: 9.8 },
                cwes: [{ id: 'CWE-79' }],
                title: 'Bad thing',
                kevs: [{}],
              },
              { severity: 'critical' },
            ),
            alert('gptSecurity', {
              severity: 'middle' as 'medium',
              props: {
                lastPublish: '',
                url: 'https://socket.dev/npm/package/direct',
              },
            }),
          ],
        ],
        [
          deep,
          [
            cve('CVE-2026-0002', {
              vulnerableVersionRange: '< 1.0.1',
              url: 'https://github.com/advisories/GHSA-x',
            }),
          ],
        ],
        [
          squat,
          [
            alert('didYouMean', {
              severity: 'middle' as 'medium',
              props: {
                lastPublish: '',
                alternatePackage: 'lodash',
                url: 'https://github.com/advisories/../../evil-org/repo',
              },
            }),
          ],
        ],
        [
          many,
          Array.from({ length: 52 }, (_, i) =>
            alert('mildCVE', {
              severity: 'low',
              props: { lastPublish: '', title: `finding ${i}` },
            }),
          ),
        ],
      ]),
    )
    const plain = formatAuditSummary(result)
    t.matchSnapshot(plain, 'without colors')
    t.strictSame(controlBytes(plain), [])
    t.match(plain, 'finding 0\n', 'every finding is printed')
    t.match(plain, 'finding 51\n', 'every finding is printed')
    t.notMatch(plain, /more findings?\n/, 'none is counted instead')

    const colored = formatAuditSummary(result, { colors: true })
    t.match(
      colored,
      '\x1b]8;;https://nvd.nist.gov/vuln/detail/CVE-2026-0001\x1b\\',
    )
    t.match(
      colored,
      '\x1b]8;;https://github.com/advisories/GHSA-x\x1b\\',
      'a feed advisory url is linked, labelled with its host',
    )
    t.notMatch(colored, 'socket.dev', 'other feed urls are not')
    t.notMatch(colored, 'evil-org', 'checked after normalization')
  })

  t.test('more rows than one call takes as arguments', async t => {
    // two lines per finding: 300,000 rows, past V8's argument limit
    const findings = Array.from({ length: 150_000 }, (_, i) => ({
      kind: 'vulnerability' as const,
      severity: 'low' as const,
      title: `finding ${i}`,
    }))
    const result: AuditResult = {
      auditLevel: 'low',
      summary: {
        critical: [],
        high: [],
        medium: [],
        low: [
          {
            name: 'big',
            version: '1.0.0',
            severity: 'low',
            direct: true,
            pathCount: 1,
            pathCountTruncated: false,
            findings,
          },
        ],
      },
      total: 1,
      directCount: 1,
      indirectCount: 0,
      scannedCount: 1,
      noData: [],
      notAudited: [],
      bundled: [],
    }
    t.match(formatAuditSummary(result), 'finding 149999\n')
  })

  t.test('truncated path count', async t => {
    const graph = newGraph()
    const pkg = place(graph, graph.mainImporter, 'pkg', '1.0.0')
    const result = await audit(
      graph,
      new Map([[pkg, [alert('malware')]]]),
    )
    const [found] = result.summary.critical
    found!.pathCountTruncated = true
    t.match(
      formatAuditSummary(result),
      'via my-project > pkg (and possibly more paths)',
    )
    found!.pathCount = 3
    t.match(
      formatAuditSummary(result),
      'via my-project > pkg (and 2+ more paths)',
    )
    found!.pathCountTruncated = false
    found!.pathCount = 2
    t.match(
      formatAuditSummary(result),
      'via my-project > pkg (and 1 more path)\n',
    )
    found!.pathCount = 3
    t.match(
      formatAuditSummary(result),
      'via my-project > pkg (and 2 more paths)\n',
    )
  })
})
