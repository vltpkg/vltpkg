import {
  mkdirSync,
  readdirSync,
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
const loadCalls: Graph.ActualLoadOptions[] = []
let modifiers:
  Pick<Graph.GraphModifier, 'importerEdgeModifier'> | undefined
const stderr: string[] = []
let startError: unknown = undefined
// load the graph from the project directory, as the command does
let realLoad = false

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
  // an installed peer dependency vlt left unlinked passes
  graph.placePackage(
    graph.mainImporter,
    'peer',
    Spec.parse('react', '^19.0.0', specOptions),
    { name: 'react', version: '19.0.0' },
  )
  await t.resolves(run({ dir, link: false }))
  // but not one another client put a package of its own in place of
  await t.resolves(run({ dir }))
  rmSync(resolve(dir, 'node_modules/react'))
  mkdirSync(resolve(dir, 'node_modules/react'))
  await t.rejects(run({ dir, link: false }), {
    message: /^node_modules\/react is not the package vlt installed/,
  })
  rmSync(resolve(dir, 'node_modules/react'), { recursive: true })

  // npm replaced what vlt linked, package.json unchanged
  declares({ ms: '^2.1.3' })
  linkInstall(dir, graph)
  rmSync(resolve(dir, 'node_modules/ms'))
  mkdirSync(resolve(dir, 'node_modules/ms'))
  await t.rejects(run({ dir, link: false }), {
    message:
      'node_modules/ms is not the package vlt installed\n\n  remove node_modules and run `vlt install` before running `vlt audit`',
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

t.test('refuses packages another client added', async t => {
  reset()
  const dir = installed(t)
  const declares = (manifest: Record<string, unknown>) => {
    graph = new Graph.Graph({
      projectRoot: dir,
      ...specOptions,
      mainManifest: { ...mainManifest, ...manifest },
    })
    place(graph.mainImporter, 'ms', [], '^2.1.3')
    linkInstall(dir, graph)
  }
  const refusal = (
    name: string,
    advice = 'remove it, or remove node_modules and run `vlt install`, before running `vlt audit`',
  ) =>
    `node_modules/${name} is not a package vlt installed\n\n  ${advice}`
  const reinstall = 'run `vlt install` before running `vlt audit`'
  declares({ dependencies: { ms: '^2.1.3' } })
  // dot entries and plain files are tools' files, not packages
  writeFileSync(
    resolve(dir, 'node_modules/__ngcc_entry_points__.json'),
    '{}',
  )
  mkdirSync(resolve(dir, 'node_modules/.bin'))
  mkdirSync(resolve(dir, 'node_modules/.cache/tool'), {
    recursive: true,
  })
  mkdirSync(resolve(dir, 'node_modules/@scope/.cache'), {
    recursive: true,
  })
  t.equal((await run({ dir, link: false })).exitCode, 0)

  // a bare `npm install` added real directories next to vlt's links
  mkdirSync(resolve(dir, 'node_modules/tap'))
  await t.rejects(run({ dir, link: false }), {
    message: refusal('tap'),
    cause: { code: 'EQUERY', path: dir },
  })
  rmSync(resolve(dir, 'node_modules/tap'), { recursive: true })
  mkdirSync(resolve(dir, 'node_modules/@types/node'), {
    recursive: true,
  })
  await t.rejects(run({ dir, link: false }), {
    message: refusal('@types/node'),
  })
  rmSync(resolve(dir, 'node_modules/@types'), { recursive: true })

  // `npm install -O minimist` declares it and puts it in node_modules,
  // where vlt left nothing
  for (const type of ['optionalDependencies', 'peerDependencies']) {
    declares({
      dependencies: { ms: '^2.1.3' },
      [type]: { minimist: '0.0.8' },
    })
    t.equal(
      (await run({ dir, link: false })).exitCode,
      0,
      `a ${type} entry vlt left out`,
    )
    mkdirSync(resolve(dir, 'node_modules/minimist'))
    await t.rejects(
      run({ dir, link: false }),
      { message: refusal('minimist', reinstall) },
      `a ${type} entry another client installed`,
    )
  }
  // a link that leads nowhere is something in its place too
  rmSync(resolve(dir, 'node_modules/minimist'), { recursive: true })
  symlinkSync(
    resolve(dir, 'nowhere'),
    resolve(dir, 'node_modules/minimist'),
  )
  await t.rejects(run({ dir, link: false }), {
    message: refusal('minimist', reinstall),
  })

  // an optional dependency declared otherwise than the graph has it
  graph = new Graph.Graph({
    projectRoot: dir,
    ...specOptions,
    mainManifest: {
      ...mainManifest,
      optionalDependencies: { fsevents: '^2.0.0' },
    },
  })
  graph.addEdge(
    'optional',
    Spec.parse('fsevents', '^1.0.0', specOptions),
    graph.mainImporter,
  )
  await t.rejects(run({ dir }), {
    message: /: fsevents@\^2\.0\.0 is not installed/,
  })
})

t.test('a dependency declared as ""', async t => {
  reset()
  const dir = installed(t)
  const declares = (spec: string) => {
    graph = new Graph.Graph({
      projectRoot: dir,
      ...specOptions,
      mainManifest: { ...mainManifest, dependencies: { wrappy: '' } },
    })
    place(graph.mainImporter, 'wrappy', [], spec)
  }
  // installed as any version, the edge keeps the range it found
  declares('^1.0.2')
  t.equal((await run({ dir })).exitCode, 0)
  // but no other kind of dependency stands in for it
  declares('github:npm/wrappy')
  await t.rejects(run({ dir }), {
    message: /: wrappy@ is not installed/,
  })
})

t.test('refuses a dependency installed as another type', async t => {
  reset()
  const dir = installed(t)
  const declares = (
    manifest: Record<string, unknown>,
    type: Graph.Edge['type'],
    name = 'minimist',
  ) => {
    graph = new Graph.Graph({
      projectRoot: dir,
      ...specOptions,
      mainManifest: { ...mainManifest, ...manifest },
    })
    graph.placePackage(
      graph.mainImporter,
      type,
      Spec.parse(name, '^1.0.0', specOptions),
      { name, version: '1.0.0' },
    )
  }
  // `vlt install -P minimist@^1.0.0` on a dev dependency moves it to
  // dependencies, and the edge stays a dev one: `:prod` would miss it
  declares({ dependencies: { minimist: '^1.0.0' } }, 'dev')
  await t.rejects(run({ dir }), {
    message:
      'package.json does not match the installed dependencies: minimist is declared as a production dependency, installed as a dev dependency\n\n  remove node_modules and run `vlt install` before running `vlt audit`',
    cause: { code: 'EQUERY', path: dir },
  })
  t.strictSame(startCalls, [], 'never reaches the feed')
  declares(
    {
      peerDependencies: { react: '^1.0.0' },
      peerDependenciesMeta: { react: { optional: true } },
    },
    'peer',
    'react',
  )
  await t.rejects(run({ dir }), {
    message:
      /: react is declared as an optional peer dependency, installed as a peer dependency\n/,
  })

  // a name listed under two types is installed as the one vlt places
  // it with, as declared
  declares(
    {
      dependencies: { minimist: '^1.0.0' },
      optionalDependencies: { minimist: '^1.0.0' },
    },
    'optional',
  )
  await t.resolves(run({ dir }))
  declares(
    {
      devDependencies: { minimist: '^1.0.0' },
      peerDependencies: { minimist: '^1.0.0' },
    },
    'dev',
  )
  await t.resolves(run({ dir }))
})

t.test('refuses a package another tool linked in', async t => {
  reset()
  const advice =
    'remove node_modules and run `vlt install` before running `vlt audit`'
  // `npm link minimist`: a link to a folder outside vlt's store, which
  // with no hidden lockfile loads with the id its package.json gives it
  const linked = (dependencies: Record<string, string>) => {
    const dir = installed(t, {
      'package.json': JSON.stringify({
        ...mainManifest,
        dependencies,
      }),
      local: {
        'package.json': JSON.stringify({
          name: 'minimist',
          version: '1.2.8',
        }),
      },
    })
    symlinkSync(
      resolve(dir, 'local'),
      resolve(dir, 'node_modules/minimist'),
    )
    return dir
  }
  realLoad = true
  t.teardown(() => {
    realLoad = false
  })
  for (const [dependencies, what] of [
    [{ minimist: '^1.2.8' }, 'declared'],
    [{}, 'undeclared'],
  ] as const) {
    await t.rejects(
      run({ dir: linked(dependencies), link: false }),
      {
        message: `node_modules/minimist is not a package vlt installed\n\n  ${advice}`,
        cause: { code: 'EQUERY' },
      },
      what,
    )
  }
  // a `file:` dependency is linked where it is, and not audited
  const { result } = await run({
    dir: linked({ minimist: 'file:./local' }),
    link: false,
  })
  t.equal(result.scannedCount, 0)
  t.match(result.notAudited, [/^minimist@1\.2\.8/])
  realLoad = false

  // the walk saves where the link led in a new hidden lockfile, and
  // the next load reads it from there
  const dir = installed(t)
  graph = newGraph(dir)
  const outside = place(graph.mainImporter, 'minimist')
  outside.location = './local'
  await t.rejects(run({ dir }), {
    message: `node_modules/minimist is not a package vlt installed\n\n  ${advice}`,
  })
  // named by the link leading to it, wherever that is
  graph = newGraph(dir)
  const a = place(graph.mainImporter, 'a')
  place(a, 'b').location = './local'
  await t.rejects(run({ dir }), {
    message: `node_modules/.vlt/${a.id}/node_modules/b is not a package vlt installed\n\n  ${advice}`,
  })
  graph = newGraph(dir)
  graph.addNode(
    undefined,
    { name: 'orphan', version: '1.0.0' },
    Spec.parse('orphan', '^1.0.0', specOptions),
  ).location = './orphan'
  await t.rejects(run({ dir }), {
    message: /^\.\/orphan is not a package vlt installed\n/,
  })
})

t.test('reads declarations as the install did', async t => {
  reset()
  const dir = installed(t)
  // `vlt install --registries npmjs=…`: the alias is in the hidden
  // lockfile, which the graph is loaded with, not in the config
  const opts = {
    ...specOptions,
    registries: {
      ...specOptions.registries,
      npmjs: 'https://registry.npmjs.org/',
    },
  }
  graph = new Graph.Graph({
    projectRoot: dir,
    ...opts,
    mainManifest: {
      ...mainManifest,
      dependencies: { 'lodash-b': 'npmjs:lodash@4.17.21' },
    },
  })
  const node = graph.placePackage(
    graph.mainImporter,
    'prod',
    Spec.parse('lodash-b', 'npmjs:lodash@4.17.21', opts),
    { name: 'lodash', version: '4.17.21' },
  )!
  reports.set(baseDepID(node.id), {
    alerts: [],
  } as unknown as PackageReportData)
  const { exitCode, result } = await run({ dir })
  t.equal(exitCode, 0)
  t.equal(result.scannedCount, 1)

  // a declaration no options can read is a refusal, not a crash
  graph = new Graph.Graph({
    projectRoot: dir,
    ...specOptions,
    mainManifest: {
      ...mainManifest,
      dependencies: { x: 'nope:x@1' },
    },
  })
  await t.rejects(run({ dir }), {
    message:
      /^package\.json declares a dependency vlt cannot read: .+\n\n {2}run `vlt install` before running `vlt audit`$/,
    cause: { code: 'EQUERY', path: dir },
  })
  // with no hidden lockfile, loading the graph reads it with the config
  realLoad = true
  t.teardown(() => {
    realLoad = false
  })
  const walked = installed(t, {
    'package.json': JSON.stringify({
      ...mainManifest,
      dependencies: { 'lodash-b': 'npmjs:lodash@4.17.21' },
    }),
  })
  await t.rejects(run({ dir: walked, link: false }), {
    message:
      /^could not load the installed dependencies: .+\n\n {2}run `vlt install` before running `vlt audit`$/,
    cause: { code: 'EQUERY', path: walked },
  })
  realLoad = false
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

t.test('a workspace with nothing installed', async t => {
  reset()
  // it has no node_modules at all
  const dir = installed(t, {
    'vlt.json': JSON.stringify({ workspaces: ['packages/*'] }),
    packages: {
      e: {
        'package.json': JSON.stringify({
          name: 'e',
          version: '1.0.0',
        }),
      },
    },
  })
  t.chdir(dir)
  unload()
  const monorepo = Monorepo.load(dir)
  graph = newGraph(dir, monorepo)
  t.equal((await run({ dir, monorepo, link: false })).exitCode, 0)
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
      'Warning: could not get security data: Failed to fetch security data',
      'Warning: could not get security data: Unexpected token [8m in JSON',
      'Warning: could not get security data: boom',
    ])

    // the feed did not answer in time: what it left out has no data
    stderr.length = 0
    archive.timedOut = true
    t.equal((await run({ dir })).exitCode, 1)
    t.strictSame(stderr, [
      'Warning: the security data request timed out, set VLT_SECURITY_ARCHIVE_TIMEOUT=<ms> to wait longer',
    ])
    t.strictSame(
      startCalls.at(-1),
      {
        nodes: startCalls.at(-1)?.nodes,
        revalidate: 'blocking',
        quiet: true,
      },
      'the audit prints its own warnings',
    )
    archive.timedOut = false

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

t.test('a mirror that bare names resolved through', async t => {
  reset()
  const dir = installed(t)
  const mirror = 'https://mirror.example/'
  // installed with the mirror as the registry bare names resolve
  // through, keyed by its url
  const installedWith = (
    options: Record<string, unknown>,
    bareSpec = '^1.0.0',
  ) => {
    const opts = { ...specOptions, ...options }
    graph = new Graph.Graph({
      projectRoot: dir,
      ...opts,
      mainManifest: {
        ...mainManifest,
        dependencies: { lodash: bareSpec },
      },
    })
    const node = graph.placePackage(
      graph.mainImporter,
      'prod',
      Spec.parse('lodash', bareSpec, opts),
      { name: 'lodash', version: '1.0.0' },
    )!
    return splitDepID(node.id)[1]
  }
  t.equal(installedWith({ registry: mirror }), mirror)
  // and audited with a config, and a hidden lockfile, that no longer
  // name it: the install that wrote them kept the mirror's packages
  const { result, exitCode } = await run({ dir })
  t.equal(exitCode, 1)
  t.equal(result.notAuditedRegistry, mirror)
  t.strictSame(result.notAudited, ['lodash@1.0.0'])

  // or by the alias the default pointed at (another range: dep ids
  // are memoized by spec and registry url)
  t.equal(
    installedWith(
      {
        registry: undefined,
        registries: { ...specOptions.registries, mirror },
        'default-registry-alias': 'mirror',
      },
      '1.x',
    ),
    'mirror',
  )
  t.equal((await run({ dir })).result.notAuditedRegistry, mirror)

  // a dependency that names its registry did not take the default
  installedWith({}, `registry:${mirror}#lodash@^1.0.0`)
  const named = await run({ dir })
  t.equal(named.exitCode, 0)
  t.equal(named.result.notAuditedRegistry, undefined)
  t.strictSame(named.result.notAudited, ['lodash@1.0.0'])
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
  await run({
    dir,
    values: { target: ':prod', scope: ':prod', loglevel: 'silent' },
  })
  t.strictSame(stderr, [], 'no warning at --loglevel=silent')

  // a target that selects nothing is most likely mistyped
  for (const target of ['#lodahs', ':root']) {
    await t.rejects(run({ dir, values: { target } }), {
      message: '--target selects no installed package',
      cause: { code: 'EUSAGE', found: target },
    })
  }
  // what is audited cannot depend on the security data
  startCalls.length = 0
  for (const target of [':scanned', ':prod:not(:malware)']) {
    await t.rejects(run({ dir, values: { target } }), {
      message:
        '--target cannot use security selectors: what is audited must not depend on the security data',
      cause: { code: 'EUSAGE', found: target },
    })
  }
  t.strictSame(startCalls, [], 'refused before the feed')

  const devOnly = await run({ dir, values: { target: ':dev' } })
  t.strictSame(
    startCalls[0]?.nodes.map(n => n.name),
    ['dev-dep'],
    'only the targeted packages are looked up',
  )
  t.strictSame(
    devOnly.result.summary.critical.map(p => [p.name, p.path]),
    [['dev-dep', 'my-project > dev-dep']],
  )
})

t.test('checks the fix it recommends', async t => {
  reset()
  const dir = installed(t)
  const cve = {
    key: 'c',
    type: 'cve',
    severity: 'high',
    props: {
      vulnerableVersionRange: '< 1.0.1',
      firstPatchedVersionIdentifier: '1.0.1',
    },
  } as unknown as PackageAlert
  let vuln: Graph.Node
  // the project declares it as `declared`, and another package depends
  // on it too, so `vlt update` is checked
  const declares = (declared: string) => {
    graph = newGraph(dir)
    vuln = place(graph.mainImporter, 'vuln', [cve], declared)
    const holder = place(graph.mainImporter, 'holder', [])
    graph.addEdge(
      'prod',
      Spec.parse('vuln', '^1.0.0', specOptions),
      holder,
      vuln,
    )
  }
  declares('1.0.0')
  // a registry package reached only through a git dependency has no
  // registry to look its versions up in
  const [, registry] = splitDepID(vuln!.id)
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
  const signals: AbortSignal[] = []
  const packageInfo = {
    packument: async (
      spec: Spec,
      { signal }: { signal: AbortSignal },
    ) => {
      asked.push(String(spec))
      signals.push(signal)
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
  const human = async (options: Record<string, unknown> = {}) =>
    (
      await run({
        dir,
        packageInfo,
        values: { view: 'human' },
        options,
      })
    ).result.summary.high.map(p => [p.name, p.remediation])
  // a pinned declaration: the fix saves a range that resolves to the
  // checked version, as `vlt install vuln@^1.0.2` saves it
  t.strictSame(await human(), [
    ['odd', undefined],
    [
      'vuln',
      [
        'fix: vlt install vuln@^1.0.2',
        'reachable: 1.0.2 is allowed by every other dependent, `vlt update vuln` installs 1.0.2',
      ],
    ],
  ])
  t.strictSame(asked, ['vuln@1.0.0'])
  t.equal(signals[0]?.aborted, false, 'the lookup has a deadline')
  startCalls.splice(3)
  t.equal(
    startCalls.length,
    3,
    'the audit, the candidate, and what the commands install',
  )
  for (const call of startCalls.slice(1)) {
    t.strictSame(
      call.nodes.map(n => [n.id, n.name, n.version]),
      [[target, 'vuln', '1.0.2']],
      'looked up in the feed',
    )
    t.equal(call.revalidate, 'blocking')
    t.equal(call.quiet, true)
  }
  t.strictSame(
    (await human({ 'save-exact': true }))[1],
    [
      'vuln',
      [
        'fix: vlt install vuln@1.0.2',
        'reachable: 1.0.2 is allowed by every other dependent, `vlt update vuln` installs 1.0.2',
      ],
    ],
    'save-exact saves the version itself',
  )

  // a range that already allows a checked version: `vlt update` alone
  // moves every copy, and the declaration keeps its range
  for (const declared of ['^1.0.0', '*', 'latest']) {
    declares(declared)
    t.strictSame(
      (await human())[0],
      ['vuln', ['fix: vlt update vuln (installs 1.0.2)']],
      declared,
    )
  }

  // a lookup that fails, or gets no answer in time, means no fix, and
  // one warning that says so
  stderr.length = 0
  const failing = (
    packument: typeof packageInfo.packument,
  ): Promise<unknown> =>
    run({
      dir,
      packageInfo: { packument },
      values: { view: 'human' },
    })
  await failing(async () => {
    throw new Error('registry down')
  })
  const warning = (why: string) =>
    `Warning: could not look up every fix (${why}), a package may show no fix where there is one`
  t.strictSame(stderr, [warning('registry down')])
  stderr.length = 0
  const { timeout } = AbortSignal
  AbortSignal.timeout = () => timeout.call(AbortSignal, 10)
  // a pending request keeps the process up, the deadline's timer not
  const pending = setTimeout(() => {}, 10_000)
  await failing(
    (_, { signal }) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () =>
          reject(new Error('aborted', { cause: signal.reason })),
        )
      }),
  )
  AbortSignal.timeout = timeout
  clearTimeout(pending)
  t.strictSame(stderr, [warning('no answer within 30 seconds')])

  // the feed: failing, timing out, or asked after the deadline
  stderr.length = 0
  await failing(async (spec, options) => {
    startError = 'feed down'
    return packageInfo.packument(spec, options)
  })
  startError = undefined
  await failing(async (spec, options) => {
    archive.timedOut = true
    return packageInfo.packument(spec, options)
  })
  archive.timedOut = false
  const { now } = Date
  await failing(async (spec, options) => {
    Date.now = () => now() + 60_000
    return packageInfo.packument(spec, options)
  })
  Date.now = now
  t.strictSame(stderr, [
    warning('feed down'),
    warning('the security data request timed out'),
    warning('no answer within 30 seconds'),
  ])
  stderr.length = 0
  await run({
    dir,
    packageInfo: {
      packument: async () => {
        throw new Error('registry down')
      },
    },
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
    t.strictSame(
      r.workspaces,
      values.workspace || values['workspace-group'] ?
        ['packages/a', 'packages/b', 'packages/c'].filter(w =>
          [...selected.filter(values)].some(ws => ws.path === w),
        )
      : undefined,
      'the report names the selection',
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
  // a mistyped value next to a good one is not quietly dropped
  await t.rejects(
    run({
      dir,
      values: { workspace: ['packages/a', 'packages/nope'] },
      monorepo,
    }),
    { cause: { code: 'EUSAGE', found: ['packages/nope'] } },
  )
  await t.rejects(
    run({
      dir,
      values: { workspace: ['packages/a'], 'workspace-group': ['x'] },
      monorepo,
    }),
    { cause: { found: ['x'] } },
  )
  await t.rejects(run({ dir, values: { workspace: [] }, monorepo }), {
    message: 'No matching workspaces found',
    cause: { found: [] },
  })
  await t.rejects(
    run({ dir, values: { 'workspace-group': [] }, monorepo }),
    { cause: { found: [] } },
  )

  const { result } = await run({
    dir,
    values: { workspace: ['packages/a'] },
    monorepo,
  })
  t.match(
    Command.views.human(result),
    '\n1 package audited\nonly workspace packages/a and what it depends on',
  )
  t.match(
    Command.views.markdown(result),
    '\nworkspaces: packages/a\n',
  )

  // a package outside the store is named by a link the audit covers
  const linked = place(ws('a'), 'linked')
  graph.addEdge(
    'prod',
    Spec.parse('linked', '^1.0.0', specOptions),
    ws('b'),
    linked,
  )
  linked.location = './elsewhere'
  await t.rejects(
    run({ dir, values: { workspace: ['packages/b'] }, monorepo }),
    {
      message:
        /^packages\/b\/node_modules\/linked is not a package vlt installed\n/,
    },
  )
})

t.test('a narrowed audit checks what it loads from', async t => {
  reset()
  const manifest = (name: string) =>
    JSON.stringify({ name, version: '1.0.0' })
  const dir = installed(t, {
    'vlt.json': JSON.stringify({
      workspaces: {
        packages: ['packages/*'],
        plugins: ['packages/a/plugins/*'],
      },
    }),
    packages: {
      a: {
        'package.json': manifest('a'),
        plugins: { one: { 'package.json': manifest('one') } },
      },
      ab: { 'package.json': manifest('ab') },
      b: { 'package.json': manifest('b') },
      c: { 'package.json': manifest('c') },
      d: { 'package.json': manifest('d') },
    },
  })
  t.chdir(dir)
  unload()
  const monorepo = Monorepo.load(dir)
  t.strictSame(
    [...monorepo].map(ws => ws.path).sort(),
    [
      'packages/a',
      'packages/a/plugins/one',
      'packages/ab',
      'packages/b',
      'packages/c',
      'packages/d',
    ],
    'a workspace nested in another',
  )
  // the root declares what it does not have: an install made before
  // that edit, which only the root's own audit is about
  graph = new Graph.Graph({
    projectRoot: dir,
    ...specOptions,
    mainManifest: {
      ...mainManifest,
      dependencies: { abbrev: '1.1.1' },
    },
    monorepo,
  })
  const ws = (path: string) =>
    graph.nodes.get(joinDepIDTuple(['workspace', path]))!
  // c depends on the nested workspace, not on the one it is nested in
  graph.addEdge(
    'prod',
    Spec.parse('one', 'workspace:*', specOptions),
    ws('packages/c'),
    ws('packages/a/plugins/one'),
  )
  // b depends on d's directory through `file:`, not as a workspace
  const fileSpec = Spec.parse('d', 'file:../d', specOptions)
  const fileDep = graph.addNode(
    joinDepIDTuple(['file', 'packages/d']),
    { name: 'd', version: '1.0.0' },
    fileSpec,
  )
  fileDep.location = './packages/d'
  graph.addEdge('prod', fileSpec, ws('packages/b'), fileDep)
  linkInstall(dir, graph)
  const audit = async (workspace: string) =>
    (
      await run({
        dir,
        values: { workspace: [workspace] },
        monorepo,
        link: false,
      })
    ).exitCode
  const refusal = (where: string) => ({
    message: `${where} is not a package vlt installed\n\n  remove it, or remove node_modules and run \`vlt install\`, before running \`vlt audit\``,
    cause: { code: 'EQUERY', path: dir },
  })
  await t.rejects(run({ dir, monorepo, link: false }), {
    message: /^package\.json does not match .*abbrev@1\.1\.1/,
  })
  const all = [
    'packages/a',
    'packages/a/plugins/one',
    'packages/ab',
    'packages/b',
    'packages/c',
    'packages/d',
  ]
  for (const w of all) t.equal(await audit(w), 0, `${w} as installed`)

  // `npm install --no-save` at the root: every workspace loads from the
  // root's node_modules
  mkdirSync(resolve(dir, 'node_modules/minimist'))
  for (const w of all) {
    await t.rejects(audit(w), refusal('node_modules/minimist'), w)
  }
  rmSync(resolve(dir, 'node_modules/minimist'), { recursive: true })

  // in a workspace's node_modules: what is nested in it loads from it,
  // also when reached through another workspace, the rest does not
  mkdirSync(resolve(dir, 'packages/a/node_modules/minimist'))
  for (const w of [
    'packages/a',
    'packages/a/plugins/one',
    'packages/c',
  ]) {
    await t.rejects(
      audit(w),
      refusal('packages/a/node_modules/minimist'),
      w,
    )
  }
  for (const w of ['packages/ab', 'packages/b']) {
    t.equal(await audit(w), 0, `${w} beside it`)
  }
  rmSync(resolve(dir, 'packages/a/node_modules/minimist'), {
    recursive: true,
  })

  // a `file:` dependency loads from the node_modules of its directory
  mkdirSync(resolve(dir, 'packages/d/node_modules/minimist'))
  for (const w of ['packages/b', 'packages/d']) {
    await t.rejects(
      audit(w),
      refusal('packages/d/node_modules/minimist'),
      w,
    )
  }
  t.equal(await audit('packages/c'), 0)
})

t.test('workspace selection with no workspaces', async t => {
  reset()
  const dir = installed(t)
  graph = newGraph(dir)
  place(graph.mainImporter, 'evil', [{ type: 'malware' }])
  // the root must not be audited in place of what was asked for
  await t.rejects(
    run({ dir, values: { workspace: ['packages/a'] } }),
    {
      message: 'No matching workspaces found',
      cause: { code: 'EUSAGE', found: ['packages/a'] },
    },
  )
  await t.rejects(
    run({ dir, values: { 'workspace-group': ['packages'] } }),
    { cause: { code: 'EUSAGE', found: ['packages'] } },
  )
  await t.rejects(run({ dir, values: { workspace: [] } }), {
    message: 'No matching workspaces found',
    cause: { code: 'EUSAGE', found: [] },
  })
  t.strictSame(startCalls, [], 'never reaches the feed')
})
