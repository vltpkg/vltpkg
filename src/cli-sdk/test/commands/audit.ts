import {
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, resolve } from 'node:path'
import t from 'tap'
import { baseDepID, joinDepIDTuple, splitDepID } from '@vltpkg/dep-id'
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
  SecurityArchiveRefreshOptions,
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
const startCalls: SecurityArchiveRefreshOptions[] = []
const loadCalls: Graph.ActualLoadOptions[] = []
let modifiers:
  Pick<Graph.GraphModifier, 'importerEdgeModifier'> | undefined
const stderr: string[] = []
let startError: unknown = undefined
// load the graph from the project directory, as the command does
let realLoad = false

const archive = {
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
    GraphModifier: { maybeLoad: () => modifiers },
    actual: {
      load: (options: Graph.ActualLoadOptions) => {
        loadCalls.push(options)
        return realLoad ? Graph.actual.load(options) : graph
      },
    },
  }),
  '@vltpkg/security-archive': {
    ...SecurityArchiveModule,
    SecurityArchive: {
      async start(options: SecurityArchiveRefreshOptions) {
        startCalls.push(options)
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- a rejection that is not an Error is part of the test
        if (startError !== undefined) throw startError
        return archive
      },
    },
  },
  '../../src/output.ts': {
    stdout: () => {},
    stderr: (...args: unknown[]) => stderr.push(args.join(' ')),
  },
})

/**
 * Lay out the `node_modules` links of the graph's importers, as a vlt
 * install would: each one leads to the package the graph placed.
 */
const linkInstall = (dir: string, g: Graph.Graph) => {
  for (const importer of g.importers) {
    for (const { name, to, type } of importer.edgesOut.values()) {
      if (!to || type === 'peer' || type === 'peerOptional') continue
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
  packageInfo?: { packument: (spec: Spec) => Promise<unknown> }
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
  loadCalls.length = 0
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
  const empty = t.testdir({ node_modules: { '.vlt': {} } })
  await t.rejects(run({ dir: empty }), {
    message: `No package.json found in ${empty}`,
    cause: { code: 'EUSAGE' },
  })
})

t.test('refuses a project vlt did not install', async t => {
  reset()
  const notInstalled = t.testdir({
    'package.json': JSON.stringify(mainManifest),
  })
  graph = newGraph(notInstalled)
  await t.rejects(run({ dir: notInstalled }), {
    message: /No vlt install found/,
    cause: { code: 'EQUERY' },
  })
  const byNpm = t.testdir({
    'package.json': JSON.stringify(mainManifest),
    node_modules: { lodash: { 'package.json': '{}' } },
  })
  await t.rejects(run({ dir: byNpm }), {
    message: /No vlt install found/,
  })
  t.strictSame(startCalls, [], 'never reaches the feed')
})

t.test('refuses an install another client changed', async t => {
  reset()
  const dir = installed(t)
  const declares = (dependencies: Record<string, string>) => {
    graph = new Graph.Graph({
      projectRoot: dir,
      ...specOptions,
      mainManifest: { ...mainManifest, dependencies },
    })
    place(graph.mainImporter, 'ms', [], '^2.1.3')
  }
  declares({ ms: '^2.1.3' })
  t.equal(
    (await run({ dir })).exitCode,
    0,
    'audits what vlt installed',
  )
  startCalls.length = 0

  // npm switched the project to other dependencies, keeping vlt's
  // hidden lockfile in place
  declares({ lodash: '4.17.15' })
  await t.rejects(run({ dir }), {
    message:
      'package.json does not match the installed dependencies: lodash@4.17.15 is not installed\n\n  run `vlt install` before running `vlt audit`',
    cause: { code: 'EQUERY', path: dir },
  })
  declares({ ms: '^2.1.4' })
  await t.rejects(run({ dir }), { message: /ms@\^2\.1\.4 is not/ })
  t.strictSame(startCalls, [], 'never reaches the feed')

  // optional and peer dependencies may be left out of an install
  graph = new Graph.Graph({
    projectRoot: dir,
    ...specOptions,
    mainManifest: {
      ...mainManifest,
      optionalDependencies: { fsevents: '^2.0.0' },
      peerDependencies: { react: '^19.0.0' },
    },
  })
  await t.resolves(run({ dir }))
  // and an installed peer dependency is not looked for in node_modules
  graph.placePackage(
    graph.mainImporter,
    'peer',
    Spec.parse('react', '^19.0.0', specOptions),
    { name: 'react', version: '19.0.0' },
  )
  await t.resolves(run({ dir, link: false }))

  // npm replaced what vlt linked, package.json unchanged
  declares({ ms: '^2.1.3' })
  linkInstall(dir, graph)
  rmSync(resolve(dir, 'node_modules/ms'))
  mkdirSync(resolve(dir, 'node_modules/ms'))
  await t.rejects(run({ dir, link: false }), {
    message:
      'node_modules/ms is not the package vlt installed\n\n  run `vlt install` before running `vlt audit`',
    cause: { code: 'EQUERY', path: dir },
  })
  rmSync(resolve(dir, 'node_modules/ms'), { recursive: true })
  await t.rejects(run({ dir, link: false }), {
    message: /^node_modules\/ms is not/,
  })

  // a modifier sets the spec of an edge it governs
  const governs = (value: string) => ({
    importerEdgeModifier: () => ({ value }) as Graph.ModifierEntry,
  })
  declares({ ms: '^2.1.4' })
  modifiers = governs('^2.1.4')
  await t.resolves(run({ dir }))
  // but a dependency it governs must still be installed
  graph = new Graph.Graph({
    projectRoot: dir,
    ...specOptions,
    mainManifest: { ...mainManifest, dependencies: { ms: '^2.1.4' } },
  })
  graph.placePackage(
    graph.mainImporter,
    'prod',
    Spec.parse('ms', '^2.1.4', specOptions),
  )
  await t.rejects(run({ dir }), {
    message: /ms@\^2\.1\.4 is not installed/,
  })
  graph.edges.clear()
  graph.mainImporter.edgesOut.clear()
  await t.rejects(run({ dir }), {
    message: /ms@\^2\.1\.4 is not installed/,
  })
  // unless a `-` modifier removes it
  modifiers = governs('-')
  await t.resolves(run({ dir }))
  modifiers = undefined
})

t.test('refuses a dependency missing from node_modules', async t => {
  reset()
  // no hidden lockfile: the graph is read from node_modules, where a
  // declared dependency that is not there loads as an edge to nothing
  const declares = (manifest: Record<string, unknown>) =>
    installed(t, {
      'package.json': JSON.stringify({
        ...mainManifest,
        ...manifest,
      }),
    })
  realLoad = true
  t.teardown(() => {
    realLoad = false
  })
  t.equal(
    (
      await run({
        dir: declares({
          optionalDependencies: { fsevents: '^2.0.0' },
        }),
        link: false,
      })
    ).exitCode,
    0,
    'an optional dependency may be left out',
  )
  await t.rejects(
    run({
      dir: declares({ dependencies: { ms: '^2.1.3' } }),
      link: false,
    }),
    {
      message:
        'package.json does not match the installed dependencies: ms@^2.1.3 is not installed\n\n  run `vlt install` before running `vlt audit`',
      cause: { code: 'EQUERY' },
    },
  )
  await t.rejects(
    run({
      dir: declares({ devDependencies: { tap: '^21.0.0' } }),
      link: false,
    }),
    { message: /: tap@\^21\.0\.0 is not installed/ },
    'a dev dependency too',
  )
})

t.test('stops when the command is cancelled', async t => {
  reset()
  const dir = installed(t)
  graph = newGraph(dir)
  place(graph.mainImporter, 'ms', [])
  const controller = new AbortController()
  controller.abort(new Error('cancelled'))
  await t.rejects(
    run({ dir, options: { signal: controller.signal } }),
    {
      message: 'cancelled',
    },
  )
})

t.test('refuses a workspace another client changed', async t => {
  reset()
  const dir = installed(t, {
    'vlt.json': JSON.stringify({ workspaces: ['packages/*'] }),
    packages: {
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.0.0',
          dependencies: { lodash: '4.17.15' },
        }),
      },
    },
  })
  t.chdir(dir)
  unload()
  const monorepo = Monorepo.load(dir)
  graph = newGraph(dir, monorepo)
  await t.rejects(run({ dir, monorepo }), {
    message: /^packages\/a\/package\.json does not match/,
  })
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
    stderr.length = 0
    for (const failure of [
      new Error('Failed to fetch security data'),
      new Error('Unexpected token \x1b[8m in JSON'),
      'boom',
    ]) {
      startError = failure
      const { result, exitCode } = await run({ dir })
      t.equal(exitCode, 1, 'the audit is incomplete')
      t.strictSame(result.noData, ['clean@1.0.0', 'unknown@1.0.0'])
      t.equal(result.scannedCount, 0)
    }
    startError = undefined
    t.strictSame(stderr, [
      'Warning: could not fetch security data: Failed to fetch security data',
      'Warning: could not fetch security data: Unexpected token [8m in JSON',
      'Warning: could not fetch security data: boom',
    ])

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

t.test('a mirror that bare names resolve through', async t => {
  reset()
  const dir = installed(t)
  const mirror = 'https://mirror.example/'
  const opts = {
    registries: { ...specOptions.registries, mirror },
    'default-registry-alias': 'mirror',
  }
  graph = new Graph.Graph({ projectRoot: dir, ...opts, mainManifest })
  graph.placePackage(
    graph.mainImporter,
    'prod',
    Spec.parse('lodash', '^1.0.0', opts),
    { name: 'lodash', version: '1.0.0' },
  )
  const { result, exitCode } = await run({ dir, options: opts })
  t.equal(exitCode, 1)
  t.equal(result.notAuditedRegistry, mirror)
  const viaRegistry = await run({
    dir,
    options: { registry: mirror, registries: {} },
  })
  t.equal(viaRegistry.result.notAuditedRegistry, mirror)

  // the config at audit time does not name the mirror, the install did
  const hidden = (options: unknown) =>
    writeFileSync(
      resolve(dir, 'node_modules/.vlt-lock.json'),
      JSON.stringify({ options }),
    )
  hidden({ registry: mirror })
  t.equal((await run({ dir })).result.notAuditedRegistry, mirror)
  hidden({
    'default-registry-alias': 'mirror',
    registries: { mirror },
  })
  t.equal((await run({ dir })).result.notAuditedRegistry, mirror)
  for (const options of [
    { 'default-registry-alias': 'mirror' },
    {},
    undefined,
  ]) {
    hidden(options)
    t.equal(
      (await run({ dir })).result.notAuditedRegistry,
      undefined,
      'nothing recorded',
    )
  }
  writeFileSync(resolve(dir, 'node_modules/.vlt-lock.json'), 'nope')
  t.equal((await run({ dir })).result.notAuditedRegistry, undefined)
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

  const all = await run({ dir })
  t.equal(all.exitCode, 1)
  t.equal(all.result.scannedCount, 2)
  const prod = await run({ dir, values: { target: ':prod' } })
  t.equal(prod.exitCode, 0, 'the dev dependency is left out')
  t.equal(prod.result.scannedCount, 1)
  t.equal(prod.result.total, 0)
  t.equal(prod.result.target, ':prod', 'the report names the query')
  t.match(
    Command.views.human(prod.result),
    'only packages selected by --target :prod',
  )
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
  t.strictSame(stderr, [])
  const typo = await run({ dir, values: { target: '#lodahs' } })
  t.equal(typo.result.scannedCount, 0)
  t.strictSame(stderr, [
    'Warning: --target #lodahs selects no installed package',
  ])
  stderr.length = 0
  await run({
    dir,
    values: { target: '#lodahs', scope: ':prod', loglevel: 'silent' },
  })
  t.strictSame(stderr, [], 'neither warns at --loglevel=silent')
  const devOnly = await run({ dir, values: { target: ':dev' } })
  t.strictSame(
    devOnly.result.summary.critical.map(p => [p.name, p.path]),
    [['dev-dep', 'my-project > dev-dep']],
  )
})

t.test('checks the fix it recommends', async t => {
  reset()
  const dir = installed(t)
  graph = newGraph(dir)
  const cve = {
    key: 'c',
    type: 'cve',
    severity: 'high',
    props: {
      vulnerableVersionRange: '< 1.0.1',
      firstPatchedVersionIdentifier: '1.0.1',
    },
  } as unknown as PackageAlert
  const vuln = place(graph.mainImporter, 'vuln', [cve])
  // another package depends on it too, so `vlt update` is checked
  const holder = place(graph.mainImporter, 'holder', [])
  graph.addEdge(
    'prod',
    Spec.parse('vuln', '^1.0.0', specOptions),
    holder,
    vuln,
  )
  // a registry package reached only through a git dependency has no
  // registry to look its versions up in
  const [, registry] = splitDepID(vuln.id)
  const odd = graph.addNode(
    joinDepIDTuple(['registry', registry, 'odd@1.0.0']),
    { name: 'odd', version: '1.0.0' },
  )
  graph.addEdge(
    'prod',
    Spec.parse('odd', 'github:a/odd', specOptions),
    graph.mainImporter,
    odd,
  )
  reports.set(baseDepID(odd.id), {
    alerts: [cve],
  } as unknown as PackageReportData)
  const target = joinDepIDTuple(['registry', registry, 'vuln@1.0.2'])
  reports.set(target, { alerts: [] } as unknown as PackageReportData)

  const asked: string[] = []
  const packageInfo = {
    packument: async (spec: Spec) => {
      asked.push(String(spec))
      return {
        name: 'vuln',
        'dist-tags': { latest: '1.0.2' },
        versions: {
          '1.0.0': { name: 'vuln', version: '1.0.0' },
          '1.0.1': {
            name: 'vuln',
            version: '1.0.1',
            deprecated: 'bad release',
          },
          '1.0.2': { name: 'vuln', version: '1.0.2' },
        },
      }
    },
  }
  const json = await run({ dir, packageInfo })
  t.strictSame(asked, [], 'the json view prints no remediation')
  t.equal(startCalls.length, 1)
  t.equal(json.result.summary.high[1]?.remediation, undefined)
  startCalls.length = 0
  const { result } = await run({
    dir,
    packageInfo,
    values: { view: 'human' },
  })
  t.strictSame(
    result.summary.high.map(p => [p.name, p.remediation]),
    [
      ['odd', undefined],
      [
        'vuln',
        [
          'fix: vlt install vuln@1.0.2',
          'reachable: 1.0.2 is allowed by every other dependent, `vlt update vuln` installs 1.0.2',
        ],
      ],
    ],
  )
  t.strictSame(asked, ['vuln@^1.0.0'])
  const exact = await run({
    dir,
    packageInfo,
    values: { view: 'human' },
    options: { 'save-exact': true },
  })
  t.strictSame(
    exact.result.summary.high[1]?.remediation,
    result.summary.high[1]?.remediation,
    'save-exact saves the version itself',
  )
  startCalls.splice(3)
  t.equal(
    startCalls.length,
    3,
    'the audit, the candidate, and what vlt update installs',
  )
  for (const call of startCalls.slice(1)) {
    t.strictSame(
      call.nodes.map(n => [n.id, n.name, n.version]),
      [[target, 'vuln', '1.0.2']],
      'looked up in the feed',
    )
    t.equal(call.revalidate, 'blocking')
  }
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

  const audit = async (values: Record<string, unknown>) => {
    // the configured monorepo only has the selected workspaces, the
    // way the config loads it
    const selected = Monorepo.load(dir, {
      load: {
        paths: values.workspace as string[] | undefined,
        groups: values['workspace-group'] as string[] | undefined,
      },
    })
    const { result, exitCode } = await run({
      dir,
      values,
      monorepo: selected,
    })
    const r = result
    t.equal(
      loadCalls.at(-1)?.monorepo?.size,
      3,
      'the graph has every workspace',
    )
    return {
      exitCode,
      reported: Object.values(r.summary)
        .flat()
        .map(
          p =>
            `${p.name}:${p.direct ? 'direct' : 'transitive'}:${p.path}`,
        ),
      scanned: r.scannedCount,
    }
  }

  t.strictSame(await audit({}), {
    exitCode: 1,
    reported: ['evil:direct:a > evil'],
    scanned: 2,
  })
  t.strictSame(await audit({ workspace: ['packages/b'] }), {
    exitCode: 0,
    reported: [],
    scanned: 1,
  })
  t.strictSame(await audit({ workspace: ['packages/a'] }), {
    exitCode: 1,
    reported: ['evil:direct:a > evil'],
    scanned: 1,
  })
  t.strictSame(
    await audit({ workspace: ['packages/c'] }),
    {
      exitCode: 1,
      reported: ['evil:transitive:c > a > evil'],
      scanned: 2,
    },
    'what a selected workspace depends on is audited too, through the unselected workspace',
  )
  t.strictSame(await audit({ 'workspace-group': ['packages'] }), {
    exitCode: 1,
    reported: ['evil:direct:a > evil'],
    scanned: 2,
  })
  await t.rejects(
    run({ dir, values: { workspace: ['nope'] }, monorepo }),
    {
      message: 'No matching workspaces found',
      cause: { code: 'EUSAGE', found: ['nope'] },
    },
  )
  await t.rejects(
    run({ dir, values: { 'workspace-group': ['nope'] }, monorepo }),
    { cause: { found: ['nope'] } },
  )
})
