import { mkdirSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import t from 'tap'
import { baseDepID, joinDepIDTuple } from '@vltpkg/dep-id'
import * as Graph from '@vltpkg/graph'
import { PackageJson } from '@vltpkg/package-json'
import * as SecurityArchiveModule from '@vltpkg/security-archive'
import { Spec } from '@vltpkg/spec'
import { unload } from '@vltpkg/vlt-json'
import { Monorepo } from '@vltpkg/workspaces'
import { PathScurry } from 'path-scurry'
import type { DepID } from '@vltpkg/dep-id'
import type {
  PackageAlert,
  PackageReportData,
} from '@vltpkg/security-archive'
import type { Test } from 'tap'
import type { LoadedConfig } from '../../src/config/index.ts'

// the command sets process.exitCode, which would fail the suite
t.teardown(() => {
  process.exitCode = 0
})

const specOptions = {
  registry: 'https://registry.npmjs.org/',
  registries: { npm: 'https://registry.npmjs.org/' },
}

const mainManifest = { name: 'my-project', version: '1.0.0' }

/** A project directory with a vlt install in it. */
const installed = (t: Test, files: Record<string, unknown> = {}) =>
  t.testdir({
    'package.json': JSON.stringify(mainManifest),
    node_modules: { '.vlt': {} },
    ...files,
  })

let graph: Graph.Graph
const reports = new Map<DepID, PackageReportData>()
type StartOptions = Parameters<
  typeof SecurityArchiveModule.SecurityArchive.start
>[0]
const startCalls: StartOptions[] = []
const stderr: string[] = []
let startError: unknown = undefined

const archive = {
  timedOut: false,
  get: (id: DepID) => reports.get(baseDepID(id)),
  has: (id: DepID) => reports.has(baseDepID(id)),
  set: () => {},
  delete: () => {},
  clear: () => {},
}

const Command = await t.mockImport<
  typeof import('../../src/commands/audit.ts')
>('../../src/commands/audit.ts', {
  '@vltpkg/graph': t.createMock(Graph, {
    GraphModifier: { maybeLoad: () => undefined },
    actual: {
      load: () => graph,
    },
  }),
  '@vltpkg/security-archive': {
    ...SecurityArchiveModule,
    SecurityArchive: {
      async start(options: StartOptions) {
        startCalls.push(options)
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- a rejection that is not an Error is part of the test
        if (startError !== undefined) throw startError
        return archive
      },
    },
  },
  // the fix lookups' own client hands its requests to the one the test
  // gives, with the signal it was made with
  '@vltpkg/package-info': {
    PackageInfoClient: class {
      #options: {
        signal: AbortSignal
        packageInfo: {
          packument: (
            spec: Spec,
            options: { signal: AbortSignal },
          ) => Promise<unknown>
        }
      }
      constructor(options: never) {
        this.#options = options
      }
      packument(spec: Spec) {
        const { packageInfo, signal } = this.#options
        return packageInfo.packument(spec, { signal })
      }
    },
  },
  '../../src/output.ts': {
    stdout: () => {},
    stderr: (...args: unknown[]) => stderr.push(args.join(' ')),
  },
})

/**
 * Lay out the `node_modules` links of the graph's importers, as a vlt
 * install would: each one leads to the package the graph placed, and
 * nothing else is there but dot entries.
 */
const linkInstall = (dir: string, g: Graph.Graph) => {
  for (const importer of g.importers) {
    const modules = resolve(dir, importer.location, 'node_modules')
    mkdirSync(modules, { recursive: true })
    for (const entry of readdirSync(modules)) {
      if (!entry.startsWith('.')) {
        rmSync(resolve(modules, entry), { recursive: true })
      }
    }
    for (const { name, to } of importer.edgesOut.values()) {
      if (!to) continue
      const target = resolve(dir, to.location)
      const link = resolve(
        dir,
        importer.location,
        'node_modules',
        name,
      )
      mkdirSync(target, { recursive: true })
      mkdirSync(dirname(link), { recursive: true })
      rmSync(link, { force: true })
      symlinkSync(target, link)
    }
  }
}

const newGraph = (projectRoot: string, monorepo?: Monorepo) =>
  new Graph.Graph({
    projectRoot,
    ...specOptions,
    mainManifest,
    monorepo,
  })

const place = (
  from: Graph.Node,
  name: string,
  alerts?: Partial<PackageAlert>[],
  spec = '^1.0.0',
) => {
  const node = graph.placePackage(
    from,
    'prod',
    Spec.parse(name, spec, specOptions),
    { name, version: '1.0.0' },
  )!
  if (alerts) {
    reports.set(baseDepID(node.id), {
      id: node.id,
      name,
      version: '1.0.0',
      type: 'npm',
      alerts,
    } as unknown as PackageReportData)
  }
  return node
}

const run = async ({
  dir,
  values = {},
  positionals = [],
  monorepo,
  packageInfo,
  options = {},
  link = true,
  explicit,
}: {
  dir: string
  values?: Record<string, unknown>
  positionals?: string[]
  monorepo?: Monorepo
  packageInfo?: {
    packument: (
      spec: Spec,
      options: { signal: AbortSignal },
    ) => Promise<unknown>
  }
  options?: Record<string, unknown>
  link?: boolean
  explicit?: Record<string, unknown>
}) => {
  if (link) linkInstall(dir, graph)
  const v: Record<string, unknown> = { view: 'json', ...values }
  const conf = {
    options: {
      projectRoot: dir,
      packageJson: new PackageJson(),
      scurry: new PathScurry(dir),
      monorepo,
      packageInfo,
      registries: specOptions.registries,
      'default-registry-alias': 'npm',
      signal: new AbortController().signal,
      ...options,
    },
    positionals,
    values: v,
    get: (key: string) => v[key],
    // what came from the command line or the environment
    explicit: explicit ?? v,
  } as unknown as LoadedConfig
  process.exitCode = 0
  const result = await Command.command(conf)
  const exitCode = process.exitCode
  process.exitCode = 0
  return { result, exitCode }
}

const reset = () => {
  reports.clear()
  startCalls.length = 0
  stderr.length = 0
}

t.test('usage', async t => {
  t.matchSnapshot(Command.usage().usage())
})

t.test('usage errors', async t => {
  reset()
  const dir = installed(t)
  graph = newGraph(dir)
  for (const positional of ['fix', 'signatures', 'lodash']) {
    await t.rejects(run({ dir, positionals: [positional] }), {
      message: 'Unexpected argument',
      cause: { code: 'EUSAGE', found: positional },
    })
  }
})

t.test('audits the installed graph', async t => {
  reset()
  const dir = installed(t)
  graph = newGraph(dir)
  const clean = place(graph.mainImporter, 'clean', [])
  const unknown = place(graph.mainImporter, 'unknown')

  const incomplete = await run({ dir })
  t.equal(incomplete.exitCode, 1, 'a package without data fails')
  t.strictSame(incomplete.result.noData, ['unknown@1.0.0'])
  t.equal(startCalls.length, 1)
  t.equal(startCalls[0]?.revalidate, 'blocking', 'fresh data only')
  t.strictSame(
    new Set(startCalls[0]?.nodes),
    new Set(graph.nodes.values()),
  )
  t.strictSame(stderr, [], 'the json view says it itself')
  await run({ dir, values: { view: 'count' } })
  t.strictSame(
    stderr,
    ['Warning: audit incomplete: no security data for 1 package'],
    'a count warns on stderr',
  )
  stderr.length = 0
  const quiet = await run({
    dir,
    values: { view: 'count', loglevel: 'silent' },
  })
  t.equal(quiet.exitCode, 1)
  t.strictSame(stderr, [], 'unless --loglevel turns warnings off')
  t.match(
    Command.views.markdown(incomplete.result),
    'incomplete: no security data for 1 package',
  )
  stderr.length = 0
  startCalls.length = 0

  reports.set(baseDepID(unknown.id), {
    alerts: [],
  } as unknown as PackageReportData)
  const ok = await run({ dir })
  t.equal(ok.exitCode, 0)
  t.equal(ok.result.scannedCount, 2)

  reports.set(baseDepID(clean.id), {
    alerts: [{ key: 'm', type: 'malware', severity: 'low' }],
  } as unknown as PackageReportData)
  const flagged = await run({ dir })
  t.equal(flagged.exitCode, 1)
  const result = flagged.result
  t.strictSame(
    result.summary.critical.map(p => p.name),
    ['clean'],
  )
  t.equal(
    Command.views.human(result, {}),
    [
      'critical  clean@1.0.0',
      '            malware: critical',
      '            via my-project > clean',
      '',
      '1 package with security issues',
      '1 malware',
      '1 critical',
      '1 direct dependency, 0 transitive',
      '',
      '2 packages audited',
    ].join('\n'),
  )
  t.match(Command.views.human(result), 'malware: critical')
  t.equal(Command.views.count(result), 1)
  t.strictSame(Command.views.json(result).summary.critical[0], {
    name: 'clean',
    version: '1.0.0',
    severity: 'critical',
    direct: true,
    path: 'my-project > clean',
    pathCount: 1,
    pathCountTruncated: false,
    findings: [{ kind: 'malware', severity: 'critical' }],
  })

  t.test('audit levels', async t => {
    const at = async (level: string) =>
      (await run({ dir, values: { 'audit-level': level } })).exitCode
    reports.set(baseDepID(clean.id), {
      alerts: [{ key: 'c', type: 'cve', severity: 'middle' }],
    } as unknown as PackageReportData)
    t.equal(await at('info'), 1)
    t.equal(await at('low'), 1)
    t.equal(await at('moderate'), 1)
    t.equal(await at('medium'), 1)
    t.equal(await at('high'), 0)
    t.equal(await at('critical'), 0)
    t.equal(await at('none'), 0)
    const { result } = await run({
      dir,
      values: { 'audit-level': 'critical' },
    })
    t.equal(result.total, 1, 'the level does not filter the report')
    t.equal(result.auditLevel, 'critical')
  })

  t.test('verbose diagnostics', async t => {
    reports.set(baseDepID(clean.id), {
      alerts: [{ key: 'c', type: 'cve', severity: 'severe' }],
    } as unknown as PackageReportData)
    await run({ dir })
    t.strictSame(stderr, [])
    await run({ dir, values: { loglevel: 'verbose' } })
    t.strictSame(stderr, [
      'clean@1.0.0: unrecognized severity "severe" on a cve alert, using high',
    ])
  })

  t.test('security data that cannot be fetched', async t => {
    // a warning is a diagnostic, which --loglevel can turn off
    stderr.length = 0
    startError = new Error('Failed to fetch security data')
    for (const loglevel of ['silent', 'error']) {
      const { exitCode } = await run({ dir, values: { loglevel } })
      t.equal(
        exitCode,
        1,
        `still incomplete at --loglevel=${loglevel}`,
      )
    }
    startError = undefined
    t.strictSame(stderr, [], 'and nothing printed')
  })
})

t.test('--target chooses the audited packages', async t => {
  reset()
  const dir = installed(t)
  graph = newGraph(dir)
  place(graph.mainImporter, 'prod-dep', [])
  const dev = graph.placePackage(
    graph.mainImporter,
    'dev',
    Spec.parse('dev-dep', '^1.0.0', specOptions),
    { name: 'dev-dep', version: '1.0.0' },
  )!
  reports.set(baseDepID(dev.id), {
    alerts: [{ key: 'm', type: 'malware', severity: 'critical' }],
  } as unknown as PackageReportData)

  const prod = await run({ dir, values: { target: ':prod' } })
  t.match(Command.views.markdown(prod.result), '\ntarget: :prod\n')

  // only the command line and the environment choose packages
  const configured = await run({
    dir,
    values: { target: ':prod' },
    explicit: {},
  })
  t.equal(configured.result.scannedCount, 2)
  t.equal(configured.result.target, undefined)

  // a parent vlt process passes --scope on: ignored, with a warning
  const scoped = await run({ dir, values: { scope: ':prod' } })
  t.equal(scoped.result.scannedCount, 2)
  t.strictSame(stderr, [
    'Warning: vlt audit ignores --scope, use --target to choose the audited packages',
  ])
  stderr.length = 0
  await run({
    dir,
    values: { target: ':prod', scope: ':prod', loglevel: 'silent' },
  })
  t.strictSame(stderr, [], 'no warning at --loglevel=silent')
})

t.test('looks fixes up for the views that print them', async t => {
  reset()
  const dir = installed(t)
  graph = newGraph(dir)
  place(graph.mainImporter, 'vuln', [
    {
      key: 'c',
      type: 'cve',
      severity: 'high',
      props: {
        vulnerableVersionRange: '< 1.0.1',
        firstPatchedVersionIdentifier: '1.0.1',
      },
    } as unknown as PackageAlert,
  ])
  const asked: string[] = []
  const packageInfo = {
    packument: async (spec: Spec) => {
      asked.push(String(spec))
      throw new Error('registry down')
    },
  }
  for (const view of ['json', 'count']) {
    await run({ dir, packageInfo, values: { view } })
  }
  t.strictSame(asked, [], 'not for the views without remediation')
  for (const view of ['human', 'markdown', 'inspect']) {
    await run({ dir, packageInfo, values: { view } })
  }
  t.strictSame(asked, ['vuln@^1.0.0', 'vuln@^1.0.0', 'vuln@^1.0.0'])
  const warning =
    'Warning: could not look up every fix (registry down), a package may show no fix where there is one'
  t.strictSame(stderr, [warning, warning, warning])
  stderr.length = 0
  await run({
    dir,
    packageInfo,
    values: { view: 'human', loglevel: 'error' },
  })
  t.strictSame(stderr, [], 'a warning --loglevel can turn off')
})

t.test('workspaces', async t => {
  reset()
  const dir = installed(t, {
    'vlt.json': JSON.stringify({ workspaces: ['packages/*'] }),
    packages: {
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.0.0',
        }),
      },
      b: {
        'package.json': JSON.stringify({
          name: 'b',
          version: '1.0.0',
        }),
      },
      c: {
        'package.json': JSON.stringify({
          name: 'c',
          version: '1.0.0',
        }),
      },
    },
  })
  t.chdir(dir)
  unload()
  const monorepo = Monorepo.load(dir)
  graph = newGraph(dir, monorepo)
  const ws = (name: string) =>
    graph.nodes.get(
      joinDepIDTuple(['workspace', `packages/${name}`]),
    )!
  place(ws('a'), 'evil', [
    { key: 'm', type: 'malware', severity: 'critical' },
  ])
  place(ws('b'), 'clean', [])
  place(ws('c'), 'clean', [])
  graph.addEdge(
    'prod',
    Spec.parse('a', 'workspace:*', specOptions),
    ws('c'),
    ws('a'),
  )

  const { result } = await run({
    dir,
    values: { workspace: ['packages/a'] },
    monorepo,
  })
  t.match(
    Command.views.markdown(result),
    '\nworkspaces: packages/a\n',
  )
})
