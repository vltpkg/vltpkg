/**
 * `vlt audit` end to end with the real DSS query engine: only the graph
 * loader and the security archive are stubbed. Each scenario is one
 * package with the given alerts, audited at every level.
 */
import { mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { baseDepID } from '@vltpkg/dep-id'
import * as Graph from '@vltpkg/graph'
import { PackageJson } from '@vltpkg/package-json'
import { Query } from '@vltpkg/query'
import * as SecurityArchiveModule from '@vltpkg/security-archive'
import { Spec } from '@vltpkg/spec'
import { PathScurry } from 'path-scurry'
import { auditQuery } from '@vltpkg/audit'
// not exported: the alert types the audit reports
import { alertKinds } from '../../audit/src/alerts.ts'
import type { DepID } from '@vltpkg/dep-id'
import type { AuditResult, SeverityLevel } from '@vltpkg/audit'
import type { Test } from 'tap'
import type { LoadedConfig } from '../src/config/index.ts'

t.teardown(() => {
  process.exitCode = 0
})

const specOptions = {
  registry: 'https://registry.npmjs.org/',
  registries: { npm: 'https://registry.npmjs.org/' },
}
const mainManifest = { name: 'my-project', version: '1.0.0' }
const dir = t.testdir({
  'package.json': JSON.stringify(mainManifest),
  node_modules: { '.vlt': {} },
})

let graph: Graph.Graph
const reports = new Map<DepID, { score: object; alerts: unknown[] }>()
const archive = {
  get: (id: DepID) => reports.get(baseDepID(id)),
  has: (id: DepID) => reports.has(baseDepID(id)),
  set: () => {},
  delete: () => {},
  clear: () => {},
}

const Command = await t.mockImport<
  typeof import('../src/commands/audit.ts')
>('../src/commands/audit.ts', {
  '@vltpkg/graph': t.createMock(Graph, {
    actual: { load: () => graph },
  }),
  '@vltpkg/security-archive': {
    ...SecurityArchiveModule,
    SecurityArchive: { start: async () => archive },
  },
})

/**
 * Lay out the `node_modules` links vlt would make for the root, and
 * nothing else but dot entries.
 */
const linkInstall = (g: Graph.Graph) => {
  const modules = resolve(dir, 'node_modules')
  for (const entry of readdirSync(modules)) {
    if (!entry.startsWith('.')) {
      rmSync(resolve(modules, entry), { recursive: true })
    }
  }
  for (const { name, to } of g.mainImporter.edgesOut.values()) {
    if (!to) continue
    const target = resolve(dir, to.location)
    const link = resolve(dir, 'node_modules', name)
    mkdirSync(target, { recursive: true })
    rmSync(link, { force: true })
    symlinkSync(target, link)
  }
}

/** A project with one dependency per entry, each with these alerts. */
const project = (packages: Record<string, unknown[]>) => {
  graph = new Graph.Graph({
    projectRoot: dir,
    ...specOptions,
    mainManifest,
  })
  reports.clear()
  for (const [name, alerts] of Object.entries(packages)) {
    const node = graph.placePackage(
      graph.mainImporter,
      'prod',
      Spec.parse(name, '^1.0.0', specOptions),
      { name, version: '1.0.0' },
    )!
    reports.set(baseDepID(node.id), { score: {}, alerts })
  }
  linkInstall(graph)
}

const levels = ['low', 'medium', 'high', 'critical'] as const

/** Audit at every level: what is reported, and the exit codes. */
const atEveryLevel = async (t: Test) => {
  const runs: {
    result: AuditResult
    exitCode: typeof process.exitCode
  }[] = []
  for (const level of levels) {
    const values: Record<string, unknown> = {
      view: 'json',
      'audit-level': level,
    }
    process.exitCode = 0
    const result = await Command.command({
      options: {
        projectRoot: dir,
        packageJson: new PackageJson(),
        scurry: new PathScurry(dir),
        ...specOptions,
        'default-registry-alias': 'npm',
        signal: new AbortController().signal,
      },
      positionals: [],
      values,
      get: (key: string) => values[key],
      explicit: values,
    } as unknown as LoadedConfig)
    runs.push({ result, exitCode: process.exitCode })
    process.exitCode = 0
  }
  const [first] = runs
  for (const { result } of runs) {
    t.strictSame(
      result.summary,
      first!.result.summary,
      'the report is the same at every level',
    )
  }
  const reported: Record<string, SeverityLevel> = {}
  for (const [severity, pkgs] of Object.entries(
    first!.result.summary,
  )) {
    for (const pkg of pkgs)
      reported[pkg.name] = severity as SeverityLevel
  }
  return { reported, exitCodes: runs.map(r => r.exitCode) }
}

const alert = (
  type: string,
  severity: unknown,
  extra: Record<string, unknown> = {},
) => ({
  key: `${type}-${String(severity)}`,
  type,
  severity,
  category:
    type.includes('CVE') ? 'vulnerability' : 'supplyChainRisk',
  ...extra,
})

t.test(
  'the discovery query finds every reported alert type',
  async t => {
    const packages: Record<string, unknown[]> = {}
    for (const type of alertKinds.keys()) {
      packages[`pkg-${type.toLowerCase()}`] = [alert(type, 'low')]
    }
    project(packages)
    const query = new Query({
      nodes: new Set(graph.nodes.values()),
      edges: new Set(graph.edges),
      importers: graph.importers,
      securityArchive:
        archive as unknown as SecurityArchiveModule.SecurityArchiveLike,
    })
    const { nodes } = await query.search(auditQuery, {
      signal: new AbortController().signal,
    })
    t.strictSame(
      nodes.map(n => n.name).sort(),
      Object.keys(packages).sort(),
    )
    const { reported } = await atEveryLevel(t)
    t.strictSame(
      Object.keys(reported).sort(),
      Object.keys(packages).sort(),
    )
  },
)

t.test(
  'what the query matches but the audit does not report',
  async t => {
    project({
      // `:severity()` also selects any alert filed under vulnerability
      anomaly: [
        alert('gptAnomaly', 'critical', {
          category: 'vulnerability',
        }),
      ],
      'ignored-heuristic': [
        alert('gptSecurity', 'critical', { action: 'ignore' }),
        alert('deprecated', 'high'),
      ],
      'ignored-squat': [
        alert('gptDidYouMean', 'critical', { action: 'ignore' }),
      ],
      squatting: [alert('squatting', 'critical')],
      troll: [alert('troll', 'critical')],
    })
    t.strictSame(await atEveryLevel(t), {
      reported: {},
      exitCodes: [0, 0, 0, 0],
    })
  },
)

t.test('a typosquat the feed warns about', async t => {
  project({
    lodahs: [alert('gptDidYouMean', 'low', { action: 'warn' })],
  })
  t.strictSame(await atEveryLevel(t), {
    reported: { lodahs: 'low' },
    exitCodes: [1, 0, 0, 0],
  })
})

t.test('an actively exploited high CVE', async t => {
  project({
    kev: [
      alert('cve', 'high', {
        props: {
          lastPublish: '',
          kevs: [{ cveID: 'CVE-2026-0001' }],
        },
      }),
    ],
  })
  t.strictSame(
    await atEveryLevel(t),
    { reported: { kev: 'high' }, exitCodes: [1, 1, 1, 0] },
    'printed at every level, fails at the levels it reaches',
  )
})

t.test('malware is critical whatever the feed says', async t => {
  for (const severity of ['low', 'middle', 'high', undefined, 'x']) {
    for (const action of ['warn', 'ignore']) {
      project({
        evil: [alert('malware', severity, { action })],
        'gpt-evil': [alert('gptMalware', severity, { action })],
      })
      t.strictSame(
        await atEveryLevel(t),
        {
          reported: { evil: 'critical', 'gpt-evil': 'critical' },
          exitCodes: [1, 1, 1, 1],
        },
        `severity ${severity}, action ${action}`,
      )
    }
  }
})

t.test(
  'vulnerabilities are reported whatever the action',
  async t => {
    project({
      crit: [alert('criticalCVE', 'critical', { action: 'ignore' })],
    })
    t.strictSame(await atEveryLevel(t), {
      reported: { crit: 'critical' },
      exitCodes: [1, 1, 1, 1],
    })
  },
)

t.test(
  'unexpected severity spellings never lower a grade',
  async t => {
    project({
      // not the feed's spellings: the level the type implies
      upper: [alert('cve', 'CRITICAL')],
      moderate: [alert('cve', 'moderate')],
      lower: [alert('criticalCVE', 'LOW')],
      middle: [alert('mildCVE', 'middle')],
      empty: [alert('criticalCVE', '')],
      missing: [alert('criticalCVE', undefined)],
      number: [alert('criticalCVE', 3)],
      proto: [alert('criticalCVE', 'constructor')],
      'proto-malware': [alert('malware', '__proto__')],
      'heuristic-odd': [alert('gptSecurity', 'severe')],
    })
    t.strictSame(await atEveryLevel(t), {
      reported: {
        upper: 'high',
        moderate: 'high',
        lower: 'critical',
        middle: 'medium',
        empty: 'critical',
        missing: 'critical',
        number: 'critical',
        proto: 'critical',
        'proto-malware': 'critical',
        'heuristic-odd': 'critical',
      },
      exitCodes: [1, 1, 1, 1],
    })
  },
)

t.test('AI-flagged findings at their stated grade', async t => {
  project({
    security: [alert('gptSecurity', 'critical')],
    potential: [alert('potentialVulnerability', 'low')],
  })
  t.strictSame(await atEveryLevel(t), {
    reported: { security: 'critical', potential: 'low' },
    exitCodes: [1, 1, 1, 1],
  })
})

t.test('a deprecation does not raise the grade', async t => {
  project({
    vue: [
      alert('mildCVE', 'low'),
      alert('deprecated', 'middle'),
      alert('gptAnomaly', 'high'),
    ],
  })
  t.strictSame(await atEveryLevel(t), {
    reported: { vue: 'low' },
    exitCodes: [1, 0, 0, 0],
  })
})
