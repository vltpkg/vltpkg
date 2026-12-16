import { Spec } from '@vltpkg/spec'
import type { SpecOptions } from '@vltpkg/spec'
import { PackageJson } from '@vltpkg/package-json'
import { unload } from '@vltpkg/vlt-json'
import {
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { PathScurry } from 'path-scurry'
import t from 'tap'
import type { PackageInfoClient } from '@vltpkg/package-info'
import { Graph } from '../../src/graph.ts'
import { save } from '../../src/lockfile/save.ts'
import { load as loadVirtual } from '../../src/lockfile/load.ts'
import type { AddImportersDependenciesMap } from '../../src/dependencies.ts'
import type { InstallOptions } from '../../src/install.ts'

// Reproduces vltpkg/vltpkg#1580: lockfile node/edge registry references
// should not flip back to npm after a re-load and re-save when a custom
// registry is configured in vlt.json.

t.test(
  'custom registry survives save -> load -> save round-trip',
  async t => {
    const specOptions: SpecOptions = {
      registry: 'https://registry.vlt.io/npm/',
    }
    const mainManifest = {
      name: 'my-project',
      version: '1.0.0',
      dependencies: {
        foo: '^1.0.0',
      },
    }
    const projectRoot = t.testdir({ 'vlt.json': '{}' })
    t.chdir(projectRoot)
    unload('project')

    const graph = new Graph({
      ...specOptions,
      projectRoot,
      mainManifest,
    })
    graph
      .placePackage(
        graph.mainImporter,
        'prod',
        Spec.parse('foo', '^1.0.0', specOptions),
        {
          name: 'foo',
          version: '1.0.0',
          dist: {
            integrity: 'sha512-deadbeef==',
            // Many registries (incl. proxies) return the upstream
            // npmjs.org tarball URL even when serving the manifest
            // themselves. Ensure this is faithfully round-tripped.
            tarball: 'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz',
          },
        },
      )
      ?.setResolved()

    save({ ...specOptions, graph })
    const first = readFileSync(
      resolve(projectRoot, 'vlt-lock.json'),
      'utf8',
    )

    // Re-load the lockfile and re-save with the same options.
    const reloaded = loadVirtual({
      ...specOptions,
      projectRoot,
      mainManifest,
    })
    save({ ...specOptions, graph: reloaded })
    const second = readFileSync(
      resolve(projectRoot, 'vlt-lock.json'),
      'utf8',
    )

    t.equal(
      second,
      first,
      'second save should be byte-identical to first save',
    )
  },
)

t.test(
  'two installs in a row preserve custom registry references',
  async t => {
    const fooManifest = {
      name: 'foo',
      version: '1.0.0',
      dist: {
        integrity: 'sha512-deadbeef==',
        // Registry proxies frequently rewrite (or pass through)
        // tarball URLs; cover both cases here by using a URL that
        // does NOT live on the configured custom registry.
        tarball: 'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz',
      },
    }

    const packageInfo = {
      async manifest(spec: Spec) {
        if (spec.name === 'foo') return fooManifest
        return null
      },
      async extract(spec: Spec) {
        return { resolved: '', spec }
      },
      prefetchResolve: () => () => {},
    } as unknown as PackageInfoClient

    const projectRoot = t.testdir({
      'package.json': JSON.stringify({
        name: 'my-project',
        version: '1.0.0',
        dependencies: { foo: '^1.0.0' },
      }),
      'vlt.json': '{}',
    })
    t.chdir(projectRoot)
    unload('project')

    const customRegistry = 'https://registry.vlt.io/npm/'

    const options = {
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
      packageInfo,
      allowScripts: ':not(*)',
      registry: customRegistry,
      lockfileOnly: true,
    } as unknown as InstallOptions

    const { install } = await import('../../src/install.ts')

    await install(options, new Map() as AddImportersDependenciesMap)

    const first = readFileSync(
      resolve(projectRoot, 'vlt-lock.json'),
      'utf8',
    )
    t.match(
      first,
      /registry\.vlt\.io/,
      'first install lockfile mentions the custom registry',
    )

    // wipe the hidden lockfile to make sure the second install
    // doesn't take any actual-graph shortcuts that paper over the bug
    const hidden = resolve(projectRoot, 'node_modules/.vlt-lock.json')
    if (existsSync(hidden)) rmSync(hidden)

    // fresh options - simulate a brand new `vlt install` invocation
    const options2 = {
      ...options,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
    } as unknown as InstallOptions

    await install(options2, new Map() as AddImportersDependenciesMap)

    const second = readFileSync(
      resolve(projectRoot, 'vlt-lock.json'),
      'utf8',
    )

    t.equal(
      second,
      first,
      'second install should produce an identical lockfile',
    )
    t.match(
      second,
      /registry\.vlt\.io/,
      'second install lockfile still mentions the custom registry',
    )
  },
)

t.test('no configured registry', async t => {
  const mainManifest = {
    name: 'my-project',
    version: '1.0.0',
    dependencies: { foo: '^1.0.0' },
  }
  const projectRoot = t.testdir({ 'vlt.json': '{}' })
  t.chdir(projectRoot)
  unload('project')

  const graph = new Graph({ projectRoot, mainManifest })
  t.equal(
    graph.mainImporter.options.registry,
    undefined,
    'no registry is filled in',
  )
  graph
    .placePackage(
      graph.mainImporter,
      'prod',
      Spec.parse('foo', '^1.0.0'),
      {
        name: 'foo',
        version: '1.0.0',
        dist: {
          integrity: 'sha512-deadbeef==',
          tarball: 'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz',
        },
      },
    )
    ?.setResolved()

  save({ graph })
  const data = JSON.parse(
    readFileSync(resolve(projectRoot, 'vlt-lock.json'), 'utf8'),
  ) as {
    options: Record<string, unknown>
    nodes: Record<string, unknown[]>
  }
  t.notOk(
    'registry' in data.options,
    'no registry recorded in the lockfile',
  )
  // nothing can reconstruct the tarball url on load, so it has to be
  // persisted for every node -- see formatNodes()
  t.equal(
    data.nodes['~npm~foo@1.0.0']?.[3],
    'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz',
    'resolved is persisted when there is no registry to elide it against',
  )

  const reloaded = loadVirtual({ projectRoot, mainManifest })
  t.equal(
    reloaded.nodes.get('~npm~foo@1.0.0')?.resolved,
    'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz',
    'resolved survives the round-trip',
  )
  const first = readFileSync(
    resolve(projectRoot, 'vlt-lock.json'),
    'utf8',
  )
  save({ graph: reloaded })
  t.equal(
    readFileSync(resolve(projectRoot, 'vlt-lock.json'), 'utf8'),
    first,
    'second save is byte-identical',
  )
})

t.test('built-in npm mirror round-trips', async t => {
  const mirror = 'https://registry.vlt.io/upstream/npm/'
  // the built-in aliases, written out so this fails without the
  // built-in `npm` mirror
  const specOptions: SpecOptions = {
    registries: { gh: 'https://npm.pkg.github.com/', npm: mirror },
  }
  const mainManifest = {
    name: 'my-project',
    version: '1.0.0',
    dependencies: { foo: '^1.0.0' },
  }
  const projectRoot = t.testdir({ 'vlt.json': '{}' })
  t.chdir(projectRoot)
  unload('project')

  const graph = new Graph({
    ...specOptions,
    projectRoot,
    mainManifest,
  })
  graph
    .placePackage(
      graph.mainImporter,
      'prod',
      Spec.parse('foo', '^1.0.0', specOptions),
      {
        name: 'foo',
        version: '1.0.0',
        dist: {
          integrity: 'sha512-deadbeef==',
          tarball: `${mirror}foo/-/foo-1.0.0.tgz`,
        },
      },
    )
    ?.setResolved()
  save({ ...specOptions, graph })
  const first = readFileSync(
    resolve(projectRoot, 'vlt-lock.json'),
    'utf8',
  )
  const data = JSON.parse(first) as {
    options: Record<string, unknown>
    nodes: Record<string, unknown[]>
  }
  t.strictSame(data.options, {}, 'the built-in is not recorded')
  t.equal(
    data.nodes['~npm~foo@1.0.0']?.[3],
    `${mirror}foo/-/foo-1.0.0.tgz`,
    'resolved at the mirror',
  )

  const reloaded = loadVirtual({
    ...specOptions,
    projectRoot,
    mainManifest,
  })
  t.strictSame(reloaded.optionsChanges, [], 'no options change')
  save({ ...specOptions, graph: reloaded })
  t.equal(
    readFileSync(resolve(projectRoot, 'vlt-lock.json'), 'utf8'),
    first,
    'second save is byte-identical',
  )

  // the CLI defaults `registry` to the npm alias URL, and says so
  const cliOptions = {
    ...specOptions,
    registry: mirror,
    registryIsDefault: true,
  }
  save({ ...cliOptions, graph })
  t.equal(
    readFileSync(resolve(projectRoot, 'vlt-lock.json'), 'utf8'),
    first,
    'the defaulted registry is not recorded',
  )
  const fromCli = loadVirtual({
    ...cliOptions,
    projectRoot,
    mainManifest,
  })
  t.strictSame(fromCli.optionsChanges, [], 'nor is it a change')
  save({ ...cliOptions, graph: fromCli })
  t.equal(
    readFileSync(resolve(projectRoot, 'vlt-lock.json'), 'utf8'),
    first,
    'and a CLI round-trip is byte-identical',
  )
})

t.test(
  'a lockfile made on the built-in npm mirror, installed with an account registries.npm',
  async t => {
    const mirror = 'https://registry.vlt.io/upstream/npm/'
    const acct = 'https://registry.vlt.io/acme/npm/'
    const gh = 'https://npm.pkg.github.com/'
    // tarballs live on the registry the spec resolves through
    const packageInfo = {
      async manifest(spec: Spec) {
        const { name, registry } = spec.final
        return {
          name,
          version: '1.0.0',
          dist: {
            integrity: 'sha512-deadbeef==',
            tarball: `${registry}${name}/-/${name}-1.0.0.tgz`,
          },
        }
      },
      async extract(spec: Spec) {
        return { resolved: '', spec }
      },
      prefetchResolve: () => () => {},
    } as unknown as PackageInfoClient

    const projectRoot = t.testdir({
      'package.json': JSON.stringify({
        name: 'my-project',
        version: '1.0.0',
        dependencies: { foo: '^1.0.0' },
      }),
      'vlt.json': '{}',
    })
    t.chdir(projectRoot)
    unload('project')
    const lockfile = resolve(projectRoot, 'vlt-lock.json')
    const { install } = await import('../../src/install.ts')
    const run = (npm: string, extra: Partial<InstallOptions> = {}) =>
      install(
        {
          projectRoot,
          scurry: new PathScurry(projectRoot),
          packageJson: new PackageJson(),
          packageInfo,
          allowScripts: ':not(*)',
          // the built-in aliases, written out so this fails without
          // the built-in `npm` mirror
          registries: { gh, npm },
          lockfileOnly: true,
          ...extra,
        },
        new Map() as AddImportersDependenciesMap,
      )

    // made on the default
    await run(mirror)
    const first = readFileSync(lockfile, 'utf8')
    t.strictSame(
      (JSON.parse(first) as { options: unknown }).options,
      {},
      'the built-in is not recorded',
    )

    // the CLI defaults `registry` to the npm alias URL, and says so
    await run(mirror, { registry: mirror, registryIsDefault: true })
    t.equal(
      readFileSync(lockfile, 'utf8'),
      first,
      'the defaulted registry is not recorded',
    )

    await run(acct, { frozenLockfile: true })
    t.equal(
      readFileSync(lockfile, 'utf8'),
      first,
      'a frozen install leaves it unchanged',
    )

    await run(acct, {
      frozenLockfile: true,
      registry: acct,
      registryIsDefault: true,
    })
    t.equal(
      readFileSync(lockfile, 'utf8'),
      first,
      'so does one with the defaulted registry',
    )

    await run(acct)
    t.equal(
      readFileSync(lockfile, 'utf8'),
      first,
      'an install that resolves nothing new leaves it unchanged',
    )

    // a new dependency resolves through the account registries.npm
    writeFileSync(
      resolve(projectRoot, 'package.json'),
      JSON.stringify({
        name: 'my-project',
        version: '1.0.0',
        dependencies: { foo: '^1.0.0', bar: '^1.0.0' },
      }),
    )
    await run(acct)
    const data = JSON.parse(readFileSync(lockfile, 'utf8')) as {
      options: unknown
      nodes: Record<string, unknown[]>
    }
    t.strictSame(
      data.options,
      { registries: { npm: acct } },
      'pinned once a node resolves through it',
    )
    t.equal(
      data.nodes['~npm~bar@1.0.0']?.[3],
      `${acct}bar/-/bar-1.0.0.tgz`,
      'the new node is at the account registry',
    )
    t.equal(
      data.nodes['~npm~foo@1.0.0']?.[3],
      `${mirror}foo/-/foo-1.0.0.tgz`,
      'the locked node is still at the mirror',
    )
  },
)
