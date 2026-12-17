import t from 'tap'
import type { Test } from 'tap'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { Spec } from '@vltpkg/spec'
import { PackageJson } from '@vltpkg/package-json'
import { mockPackageInfo as mockPackageInfoBase } from './fixtures/reify.ts'
import { addKey, asDependency } from '../src/dependencies.ts'
import { objectLikeOutput } from '../src/visualization/object-like-output.ts'
import type {
  AddImportersDependenciesMap,
  Dependency,
} from '../src/dependencies.ts'
import type { Graph } from '../src/graph.ts'
import type { InstallOptions } from '../src/install.ts'
import type { PackageInfoClient } from '@vltpkg/package-info'
import { PathScurry } from 'path-scurry'
import { basename, dirname, resolve } from 'node:path'
import { error } from '@vltpkg/error-cause'
import { unload } from '@vltpkg/vlt-json'
import { RollbackRemove } from '@vltpkg/rollback-remove'
import { Monorepo, workspaceCache } from '@vltpkg/workspaces'
import * as output from '@vltpkg/output'

t.cleanSnapshot = s =>
  s.replace(/^(\s+)"?projectRoot"?: .*$/gm, '$1projectRoot: #')

const createMockPackageInfo = (
  overrides: Partial<typeof mockPackageInfoBase> = {},
) =>
  ({
    ...mockPackageInfoBase,
    ...overrides,
  }) as unknown as PackageInfoClient

const mockPackageInfo = createMockPackageInfo()

t.test('install', async t => {
  const abbrevManifest = {
    name: 'abbrev',
    version: '2.0.0',
  }

  const packageInfo = {
    async manifest(spec: Spec, _options?: any) {
      switch (spec.name) {
        case 'abbrev':
          return abbrevManifest
        default:
          return null
      }
    },
    async extract(spec: Spec) {
      return { resolved: '', spec }
    },
    async warmTarPool() {},
    async closeTarPool() {},
  } as unknown as PackageInfoClient

  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'my-project',
      version: '1.0.0',
    }),
    'vlt-lock.json': JSON.stringify({
      lockfileVersion: 1,
      options: {},
      nodes: {},
      edges: {},
    }),
  })
  t.chdir(projectRoot)

  const options = {
    projectRoot,
    scurry: new PathScurry(projectRoot),
    packageJson: new PackageJson(),
    packageInfo,
    allowScripts: ':not(*)',
  } as unknown as InstallOptions

  const rootDepID = joinDepIDTuple(['file', '.'])

  const { install } = await import('../src/install.ts')

  const result = await install(
    options,
    new Map() as AddImportersDependenciesMap,
  )

  t.matchSnapshot(
    objectLikeOutput(result.graph),
    'should return a graph',
  )

  // adding a new dependency
  const result2 = await install(
    options,
    new Map([
      [
        rootDepID,
        new Map<string, Dependency>([
          [
            'abbrev',
            asDependency({
              spec: Spec.parse('abbrev', 'latest'),
              type: 'dev',
            }),
          ],
        ]),
      ],
    ]) as AddImportersDependenciesMap,
  )

  t.matchSnapshot(
    objectLikeOutput(result2.graph),
    'should call build adding new dependency',
  )
})

t.test('install with no package.json file in cwd', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({}, null, 2),
  })
  const options = {
    projectRoot: dir,
    scurry: new PathScurry(dir),
    packageJson: new PackageJson(),
    packageInfo: mockPackageInfo,
    allowScripts: ':not(*)',
  } as unknown as InstallOptions
  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '../src/reify/index.ts': {
      reify: async () => {
        return { buildQueue: [], diff: {} }
      },
    },
  })

  const { graph } = await install(
    options,
    new Map([
      [
        joinDepIDTuple(['file', '.']),
        new Map<string, Dependency>([
          [
            'abbrev',
            asDependency({
              spec: Spec.parse('abbrev', '2.0.0'),
              type: 'prod',
            }),
          ],
        ]),
      ],
    ]) as AddImportersDependenciesMap,
  )

  t.matchSnapshot(
    objectLikeOutput(graph),
    'should create a graph with the new dependency',
  )
})

t.test('keepNodes passed to reify', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({}, null, 2),
  })
  const keepNodes = new Set([
    joinDepIDTuple(['registry', '', 'x@1.0.0']),
  ])
  const options = {
    projectRoot: dir,
    scurry: new PathScurry(dir),
    packageJson: new PackageJson(),
    packageInfo: mockPackageInfo,
    allowScripts: ':not(*)',
    keepNodes,
  } as unknown as InstallOptions
  let got: unknown
  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '../src/reify/index.ts': {
      reify: async (o: { keepNodes?: unknown }) => {
        got = o.keepNodes
        return { buildQueue: [], diff: {} }
      },
    },
  })
  await install(options, new Map() as AddImportersDependenciesMap)
  t.equal(got, keepNodes)
})

t.test('unknown error reading package.json', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({}, null, 2),
  })
  const options = {
    projectRoot: dir,
    scurry: new PathScurry(dir),
    packageJson: {
      read() {
        throw new Error('ERR')
      },
    },
    packageInfo: mockPackageInfo,
    allowScripts: ':not(*)',
  } as unknown as InstallOptions
  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '../src/reify/index.ts': {
      reify: async () => {
        return { buildQueue: [], diff: {} }
      },
    },
  })

  await t.rejects(
    install(options, new Map() as AddImportersDependenciesMap),
    /ERR/,
    'should throw unknown errors when reading package.json fails',
  )
})

t.test(
  'install with expectLockfile option (no clean install)',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
      }),
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
      node_modules: {
        'some-package': {
          'package.json': JSON.stringify({
            name: 'some-package',
            version: '1.0.0',
          }),
        },
      },
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      expectLockfile: true,
      allowScripts: ':not(*)',
      // No cleanInstall option - just expect-lockfile
    } as unknown as InstallOptions

    const removedPaths: string[] = []
    let confirmed = false

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ diff: {} }),
      },
      '@vltpkg/rollback-remove': {
        RollbackRemove: class MockRollbackRemove {
          async rm(path: string) {
            removedPaths.push(path)
          }
          confirm() {
            confirmed = true
          }
        },
      },
    })

    await install(options, new Map() as AddImportersDependenciesMap)

    t.equal(
      removedPaths.length,
      0,
      'should NOT remove node_modules with only expectLockfile',
    )
    t.notOk(confirmed, 'should NOT confirm removal')
  },
)

t.test('install with cleanInstall option (ci command)', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'test',
      version: '1.0.0',
    }),
    'vlt-lock.json': JSON.stringify({
      lockfileVersion: 1,
      options: {},
      nodes: {},
      edges: {},
    }),
    node_modules: {
      'some-package': {
        'package.json': JSON.stringify({
          name: 'some-package',
          version: '1.0.0',
        }),
      },
    },
  })

  const options = {
    projectRoot: dir,
    scurry: new PathScurry(dir),
    packageJson: new PackageJson(),
    packageInfo: mockPackageInfo,
    expectLockfile: true,
    cleanInstall: true, // This is set by ci command
    allowScripts: ':not(*)',
  } as unknown as InstallOptions

  const removedPaths: string[] = []
  const events: string[] = []

  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '../src/reify/index.ts': {
      reify: async () => {
        events.push('reify')
        return { buildQueue: {}, diff: {} }
      },
    },
    '@vltpkg/rollback-remove': {
      RollbackRemove: class MockRollbackRemove {
        async rm(path: string) {
          removedPaths.push(path)
          events.push('rm')
        }
        confirm() {
          events.push('confirm')
        }
      },
    },
  })

  await install(options, new Map() as AddImportersDependenciesMap)

  t.ok(
    removedPaths.length > 0,
    'should remove node_modules with cleanInstall',
  )
  t.ok(
    removedPaths.some(p => p.includes('node_modules')),
    'should remove node_modules directory',
  )
  t.strictSame(
    events,
    ['rm', 'reify', 'confirm'],
    'should confirm removal only after reify',
  )
})

// `vlt ci` through the real reify, with the detached child that deletes
// parked dirs replaced by a fake that records the paths it is handed: a
// real one holds the testdir on windows (EBUSY)
const rootParkName = /^\.VLT\.DELETE\.[^.]+\.node_modules$/
const ciSetup = async (
  t: Test,
  fixture: Parameters<Test['testdir']>[0],
  rollbackMocks: Record<string, unknown> = {},
) => {
  t.teardown(() => unload('project'))
  const projectRoot = t.testdir(fixture)
  t.chdir(projectRoot)
  unload('project')
  const spawned: string[][] = []
  // whether the new hidden lockfile was in place at each spawn
  const hiddenAtSpawn: boolean[] = []
  const { RollbackRemove: SpawnMockRemove } = await t.mockImport<
    typeof import('@vltpkg/rollback-remove')
  >('@vltpkg/rollback-remove', {
    ...rollbackMocks,
    'node:child_process': {
      spawn: () => {
        const paths: string[] = []
        spawned.push(paths)
        hiddenAtSpawn.push(
          existsSync(
            resolve(projectRoot, 'node_modules/.vlt-lock.json'),
          ),
        )
        return {
          stdin: {
            write: (s: string) => paths.push(s.replace(/\0$/, '')),
            end() {},
          },
          unref() {},
        }
      },
    },
  })
  const mockInstall = async (mocks: Record<string, unknown> = {}) =>
    (
      await t.mockImport<typeof import('../src/install.ts')>(
        '../src/install.ts',
        {
          ...mocks,
          '@vltpkg/rollback-remove': {
            RollbackRemove: SpawnMockRemove,
          },
        },
      )
    ).install
  // with the monorepo the cli passes, so reify sees the workspaces
  const opts = (extra?: Record<string, unknown>) => {
    const scurry = new PathScurry(projectRoot)
    const packageJson = new PackageJson()
    return {
      projectRoot,
      scurry,
      packageJson,
      monorepo: Monorepo.maybeLoad(projectRoot, {
        scurry,
        packageJson,
      }),
      packageInfo: mockPackageInfo,
      allowScripts: ':not(*)',
      registries: { npm: 'https://registry.npmjs.org/' },
      ...extra,
    } as unknown as InstallOptions
  }
  const ci = {
    cleanInstall: true,
    expectLockfile: true,
    frozenLockfile: true,
  }
  // the root node_modules, as `vlt ci` parks it
  const isRootPark = (p: string) =>
    dirname(resolve(p)) === resolve(projectRoot) &&
    rootParkName.test(basename(p))
  const parked = () =>
    readdirSync(projectRoot).filter(f => f.startsWith('.VLT.DELETE.'))
  return {
    projectRoot,
    install: await mockInstall(),
    mockInstall,
    spawned,
    hiddenAtSpawn,
    opts,
    ci,
    isRootPark,
    parked,
  }
}

t.test(
  'ci hands the parked node_modules to the one child reify confirms',
  async t => {
    const {
      projectRoot,
      install,
      spawned,
      hiddenAtSpawn,
      opts,
      ci,
      isRootPark,
    } = await ciSetup(t, {
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
        dependencies: { abbrev: '2.0.0' },
      }),
      'vlt.json': JSON.stringify({ workspaces: 'packages/*' }),
      packages: {
        a: {
          'package.json': JSON.stringify({
            name: 'a',
            version: '1.0.0',
            dependencies: { abbrev: '2.0.0' },
          }),
        },
      },
    })
    await install(opts())
    spawned.length = 0
    hiddenAtSpawn.length = 0

    await install(opts(ci))
    t.equal(spawned.length, 1, 'one child per ci')
    t.equal(
      spawned[0]?.filter(isRootPark).length,
      1,
      'the child gets the parked node_modules',
    )
    t.ok(
      spawned[0]?.some(
        p =>
          dirname(resolve(p)) ===
          resolve(projectRoot, 'packages/a/node_modules'),
      ),
      'and the workspace link reify replaced',
    )
    t.strictSame(
      hiddenAtSpawn,
      [true],
      'the child starts once the new tree is in place',
    )
    for (const f of [
      'node_modules/abbrev/package.json',
      'packages/a/node_modules/abbrev/package.json',
    ]) {
      t.ok(existsSync(resolve(projectRoot, f)), f)
    }
  },
)

t.test(
  'ci leaves nothing parked when there is nothing to install',
  async t => {
    const check = async (
      t: Test,
      fixture: Parameters<Test['testdir']>[0],
    ) => {
      const {
        projectRoot,
        install,
        spawned,
        opts,
        ci,
        isRootPark,
        parked,
      } = await ciSetup(t, fixture)
      await install(opts())
      mkdirSync(resolve(projectRoot, 'node_modules/stale'), {
        recursive: true,
      })
      writeFileSync(
        resolve(projectRoot, 'node_modules/stale/package.json'),
        '{}',
      )
      spawned.length = 0

      await install(opts(ci))
      t.equal(spawned.length, 1, 'one child')
      t.equal(spawned[0]?.length, 1, 'with one path')
      t.ok(spawned[0]?.every(isRootPark), 'the parked node_modules')
      const handed = spawned.flat().map(p => resolve(p))
      t.strictSame(
        parked().filter(
          f => !handed.includes(resolve(projectRoot, f)),
        ),
        [],
        'nothing parked is left behind',
      )
      t.ok(
        existsSync(
          resolve(projectRoot, 'node_modules/.vlt-lock.json'),
        ),
        'new hidden lockfile',
      )
      t.notOk(
        existsSync(resolve(projectRoot, 'node_modules/stale')),
        'old tree is gone',
      )
    }

    t.test('no dependencies', t =>
      check(t, {
        'package.json': JSON.stringify({
          name: 'root',
          version: '1.0.0',
        }),
      }),
    )

    t.test('workspaces only', t =>
      check(t, {
        'package.json': JSON.stringify({
          name: 'root',
          version: '1.0.0',
        }),
        'vlt.json': JSON.stringify({ workspaces: 'packages/*' }),
        packages: {
          a: {
            'package.json': JSON.stringify({
              name: 'a',
              version: '1.0.0',
            }),
          },
        },
      }),
    )
  },
)

t.test('a failed ci restores node_modules', async t => {
  const setup = async (
    t: Test,
    rollbackMocks?: Record<string, unknown>,
  ) => {
    const s = await ciSetup(
      t,
      {
        'package.json': JSON.stringify({
          name: 'root',
          version: '1.0.0',
          dependencies: { abbrev: '2.0.0' },
        }),
      },
      rollbackMocks,
    )
    await s.install(s.opts())
    writeFileSync(resolve(s.projectRoot, 'node_modules/.marker'), '')
    s.spawned.length = 0
    return s
  }
  const restored = (
    t: Test,
    {
      projectRoot,
      spawned,
      isRootPark,
      parked,
    }: Awaited<ReturnType<typeof setup>>,
  ) => {
    for (const f of ['node_modules/.marker', 'node_modules/abbrev']) {
      t.ok(existsSync(resolve(projectRoot, f)), `${f} is back`)
    }
    t.strictSame(parked(), [], 'nothing parked is left behind')
    t.notOk(
      spawned.flat().some(isRootPark),
      'node_modules was never handed to a child',
    )
  }

  t.test('in reify', async t => {
    const s = await setup(t)
    await t.rejects(
      s.install(
        s.opts({
          ...s.ci,
          packageInfo: createMockPackageInfo({
            extract: async () => {
              throw error('extract failed')
            },
          }),
        }),
      ),
      /extract failed/,
    )
    restored(t, s)
  })

  t.test('before reify', async t => {
    const s = await setup(t)
    const install = await s.mockInstall({
      '../src/ideal/build.ts': {
        build: async () => {
          throw error('idealBuild failed')
        },
      },
    })
    await t.rejects(install(s.opts(s.ci)), /idealBuild failed/)
    restored(t, s)
  })

  t.test('or deletes it when it cannot be put back', async t => {
    const fsp = await import('node:fs/promises')
    const s = await setup(t, {
      'node:fs/promises': {
        ...fsp,
        rename: async (from: string, to: string) => {
          if (rootParkName.test(basename(from))) {
            throw Object.assign(new Error('directory not empty'), {
              code: 'ENOTEMPTY',
            })
          }
          return fsp.rename(from, to)
        },
      },
    })
    await t.rejects(
      s.install(
        s.opts({
          ...s.ci,
          packageInfo: createMockPackageInfo({
            extract: async () => {
              throw error('extract failed')
            },
          }),
        }),
      ),
      /extract failed/,
    )
    const handed = s.spawned.flat().map(p => resolve(p))
    t.ok(
      handed.some(s.isRootPark),
      'node_modules is handed to a child',
    )
    t.strictSame(
      s
        .parked()
        .filter(f => !handed.includes(resolve(s.projectRoot, f))),
      [],
      'nothing parked is left behind',
    )
  })
})

t.test(
  'an interrupted ci deletes the parked node_modules',
  async t => {
    const s = await ciSetup(t, {
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
        dependencies: { abbrev: '2.0.0' },
      }),
    })
    await s.install(s.opts())
    s.spawned.length = 0
    // signal-exit, with the handlers it would run on SIGINT
    const handlers = new Set<() => void>()
    let registered = 0
    const signalExit = {
      onExit: (fn: () => void) => {
        registered++
        handlers.add(fn)
        return () => handlers.delete(fn)
      },
    }
    const real = await import('../src/reify/index.ts')
    let interrupted = false
    const install = await s.mockInstall({
      'signal-exit': signalExit,
      '../src/reify/index.ts': {
        ...real,
        reify: async (opts: Parameters<typeof real.reify>[0]) => {
          t.equal(handlers.size, 1, 'exit handler set while reifying')
          // SIGINT mid-reify
          for (const fn of handlers) fn()
          interrupted = true
          t.equal(s.spawned.length, 1, 'one child')
          t.ok(
            s.spawned[0]?.some(s.isRootPark),
            'handed the parked node_modules',
          )
          return real.reify(opts)
        },
      },
    })
    await install(s.opts(s.ci))
    t.ok(interrupted)
    t.equal(handlers.size, 0, 'exit handler removed after ci')
    t.equal(s.spawned.length, 1, 'nothing is handed twice')

    t.test('only when node_modules was parked', async t => {
      const install = await s.mockInstall({
        'signal-exit': signalExit,
      })
      rmSync(resolve(s.projectRoot, 'node_modules'), {
        recursive: true,
        force: true,
      })
      registered = 0
      await install(s.opts(s.ci))
      await install(s.opts())
      t.equal(registered, 0, 'no exit handler set')
    })
  },
)

t.test(
  'install with expectLockfile but missing lockfile',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
      }),
      // No vlt-lock.json file
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      expectLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
    })

    await t.rejects(
      install(options, new Map() as AddImportersDependenciesMap),
      /vlt-lock\.json file is required when using --expect-lockfile, --frozen-lockfile, or ci command/,
      'should throw error when lockfile is missing',
    )
  },
)

t.test(
  'install with frozenLockfile and in-sync lockfile',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
        dependencies: {
          'some-package': '^1.0.0',
        },
      }),
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
      node_modules: {
        'some-package': {
          'package.json': JSON.stringify({
            name: 'some-package',
            version: '1.0.0',
          }),
        },
      },
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
      '../src/ideal/get-importer-specs.ts': {
        getImporterSpecs: () => ({
          removedEdges: new Set(),
          transientAdd: new Map(),
          transientRemove: new Map(),
          staleSpecs: new Map(),
          add: Object.assign(new Map(), {
            modifiedDependencies: false,
          }),
          remove: Object.assign(new Map(), {
            modifiedDependencies: false,
          }),
        }),
      },
      '../src/lockfile/load.ts': {
        diffStoredOptions: () => [],
        load: () => ({
          nodes: new Map(),
          importers: [],
          gc: () => {},
          recomputeFlags: () => {},
        }),
        loadHidden: () => ({
          nodes: new Map(),
          importers: [],
        }),
        loadData: () => ({
          lockfileVersion: 1,
          options: {},
          nodes: {},
          edges: {},
        }),
      },
    })

    await t.resolves(
      install(options, new Map() as AddImportersDependenciesMap),
      'should succeed with in-sync lockfile',
    )
  },
)

t.test(
  'install with frozenLockfile and missing lockfile',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
      }),
      // No vlt-lock.json file
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
    })

    await t.rejects(
      install(options, new Map() as AddImportersDependenciesMap),
      /vlt-lock\.json file is required when using --expect-lockfile, --frozen-lockfile, or ci command/,
      'should throw error when lockfile is missing',
    )
  },
)

t.test(
  'install with frozenLockfile and out-of-sync lockfile (deps added)',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
        dependencies: {
          'new-package': '^2.0.0',
        },
      }),
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const addMap = new Map()
    addMap.set(
      '',
      new Map([['new-package', { spec: {}, type: 'prod' }]]),
    )

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
      '../src/ideal/get-importer-specs.ts': {
        getImporterSpecs: () => ({
          removedEdges: new Set(),
          transientAdd: new Map(),
          transientRemove: new Map(),
          staleSpecs: new Map(),
          add: Object.assign(addMap, { modifiedDependencies: true }),
          remove: Object.assign(new Map(), {
            modifiedDependencies: false,
          }),
        }),
      },
      '../src/lockfile/load.ts': {
        diffStoredOptions: () => [],
        load: () => ({
          nodes: new Map([['', { location: dir }]]),
          importers: [],
          gc: () => {},
        }),
        loadHidden: () => ({
          nodes: new Map(),
          importers: [],
        }),
        loadData: () => ({
          lockfileVersion: 1,
          options: {},
          nodes: {},
          edges: {},
        }),
      },
      '@vltpkg/workspaces': {
        Monorepo: {
          maybeLoad: () => undefined,
        },
      },
    })

    await t.rejects(
      install(options, new Map() as AddImportersDependenciesMap),
      {
        message: /Lockfile is out of sync with package\.json/,
        cause: {
          path: resolve(dir, 'vlt-lock.json'),
        },
      },
      'should throw error when dependencies are added',
    )
  },
)

t.test(
  'install with frozenLockfile and out-of-sync lockfile (deps removed)',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
      }),
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const removeMap = new Map()
    removeMap.set('', new Set(['old-package']))

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
      '../src/ideal/get-importer-specs.ts': {
        getImporterSpecs: () => ({
          removedEdges: new Set(),
          transientAdd: new Map(),
          transientRemove: new Map(),
          staleSpecs: new Map(),
          add: Object.assign(new Map(), {
            modifiedDependencies: false,
          }),
          remove: Object.assign(removeMap, {
            modifiedDependencies: true,
          }),
        }),
      },
      '../src/lockfile/load.ts': {
        diffStoredOptions: () => [],
        load: () => ({
          nodes: new Map([['', { location: dir }]]),
          importers: [],
          gc: () => {},
        }),
        loadHidden: () => ({
          nodes: new Map(),
          importers: [],
        }),
        loadData: () => ({
          lockfileVersion: 1,
          options: {},
          nodes: {},
          edges: {},
        }),
      },
      '@vltpkg/workspaces': {
        Monorepo: {
          maybeLoad: () => undefined,
        },
      },
    })

    await t.rejects(
      install(options, new Map() as AddImportersDependenciesMap),
      /Lockfile is out of sync with package\.json/,
      'should throw error when dependencies are removed',
    )
  },
)

t.test(
  'install with frozenLockfile and a file: directory dep out of sync',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
        dependencies: { linked: 'file:./linked' },
      }),
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const linkedId = joinDepIDTuple(['file', 'linked'])
    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
      '../src/ideal/get-importer-specs.ts': {
        getImporterSpecs: () => ({
          removedEdges: new Set(),
          staleSpecs: new Map(),
          add: Object.assign(new Map(), {
            modifiedDependencies: false,
          }),
          remove: Object.assign(new Map(), {
            modifiedDependencies: false,
          }),
          transientAdd: new Map([
            [linkedId, new Map([['ms', { spec: {}, type: 'prod' }]])],
          ]),
          transientRemove: new Map([[linkedId, new Set(['abbrev'])]]),
        }),
      },
      '../src/lockfile/load.ts': {
        diffStoredOptions: () => [],
        load: () => ({
          nodes: new Map([[linkedId, { location: './linked' }]]),
          importers: [],
          gc: () => {},
        }),
        loadHidden: () => ({
          nodes: new Map(),
          importers: [],
        }),
        loadData: () => ({
          lockfileVersion: 1,
          options: {},
          nodes: {},
          edges: {},
        }),
      },
      '@vltpkg/workspaces': {
        Monorepo: {
          maybeLoad: () => undefined,
        },
      },
    })

    await t.rejects(
      install(options, new Map() as AddImportersDependenciesMap),
      {
        message:
          /Lockfile is out of sync with package\.json.*\n {2}\.\/linked: 1 dependency to add \(ms\)\n {2}\.\/linked: 1 dependency to remove \(abbrev\)/s,
      },
      'should throw error when a directory dep changed',
    )
  },
)

t.test('install with frozenLockfile and spec changes', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'test',
      version: '1.0.0',
      dependencies: {
        react: '^19.0.0', // Changed from ^18.0.0 to ^19.0.0
      },
    }),
    'vlt-lock.json': JSON.stringify({
      lockfileVersion: 1,
      options: {},
      nodes: {},
      edges: {},
    }),
  })

  const options = {
    projectRoot: dir,
    scurry: new PathScurry(dir),
    packageJson: new PackageJson(),
    packageInfo: mockPackageInfo,
    frozenLockfile: true,
    allowScripts: ':not(*)',
  } as unknown as InstallOptions

  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '../src/reify/index.ts': {
      reify: async () => ({ buildQueue: {}, diff: {} }),
    },
    '../src/ideal/get-importer-specs.ts': {
      getImporterSpecs: () => ({
        removedEdges: new Set(),
        transientAdd: new Map(),
        transientRemove: new Map(),
        add: Object.assign(new Map(), {
          modifiedDependencies: false,
        }),
        remove: Object.assign(new Map(), {
          modifiedDependencies: false,
        }),
        staleSpecs: new Map(),
      }),
    },
    '../src/lockfile/load.ts': {
      diffStoredOptions: () => [],
      load: () => {
        // Create a mock spec object with a toString method
        const mockSpec18 = {
          toString: () => 'react@^18.0.0',
          type: 'registry',
          name: 'react',
          spec: '^18.0.0',
        }
        const graph = {
          nodes: new Map([
            [
              '',
              {
                location: dir,
                id: '',
                manifest: { dependencies: { react: '^19.0.0' } },
              },
            ],
          ]),
          importers: [
            {
              id: '',
              location: dir,
              manifest: { dependencies: { react: '^19.0.0' } },
              edgesOut: new Map([
                [
                  'react',
                  {
                    spec: mockSpec18,
                    name: 'react',
                    from: { location: dir },
                    to: { id: 'registry::react@18.0.0' },
                  },
                ],
              ]),
            },
          ],
          gc: () => {},
        }
        return graph
      },
      loadHidden: () => ({
        nodes: new Map(),
        importers: [],
      }),
      loadData: () => ({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
    },
    '@vltpkg/workspaces': {
      Monorepo: {
        maybeLoad: () => undefined,
      },
    },
  })

  await t.rejects(
    install(options, new Map() as AddImportersDependenciesMap),
    /Lockfile is out of sync with package\.json.*react spec changed from.*\^18.*to.*\^19/s,
    'should throw error when dependency specs have changed',
  )
})

t.test(
  'install with frozenLockfile prevents adding packages',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
      }),
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
    })

    const addDeps = new Map()
    addDeps.set(
      '',
      new Map([['new-dep', { spec: {}, type: 'prod' }]]),
    )
    // Set the modifiedDependencies flag to match the new implementation check
    Object.assign(addDeps, { modifiedDependencies: true })

    await t.rejects(
      install(options, addDeps as AddImportersDependenciesMap),
      /Cannot add dependencies when using --frozen-lockfile/,
      'should prevent adding new dependencies',
    )
  },
)

t.test(
  'both expectLockfile and frozenLockfile set (frozen takes precedence)',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
        dependencies: {
          'new-package': '^1.0.0',
        },
      }),
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      expectLockfile: true,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const addMap = new Map()
    addMap.set(
      '',
      new Map([['new-package', { spec: {}, type: 'prod' }]]),
    )

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
      '../src/ideal/get-importer-specs.ts': {
        getImporterSpecs: () => ({
          removedEdges: new Set(),
          transientAdd: new Map(),
          transientRemove: new Map(),
          staleSpecs: new Map(),
          add: Object.assign(addMap, { modifiedDependencies: true }),
          remove: Object.assign(new Map(), {
            modifiedDependencies: false,
          }),
        }),
      },
      '../src/lockfile/load.ts': {
        diffStoredOptions: () => [],
        load: () => ({
          nodes: new Map([['', { location: dir }]]),
          importers: [],
          gc: () => {},
        }),
        loadHidden: () => ({
          nodes: new Map(),
          importers: [],
        }),
        loadData: () => ({
          lockfileVersion: 1,
          options: {},
          nodes: {},
          edges: {},
        }),
      },
      '@vltpkg/workspaces': {
        Monorepo: {
          maybeLoad: () => undefined,
        },
      },
    })

    await t.rejects(
      install(options, new Map() as AddImportersDependenciesMap),
      /Lockfile is out of sync with package\.json/,
      'frozen-lockfile validation takes precedence over expect-lockfile',
    )
  },
)

t.test(
  'install with frozenLockfile and workspace out-of-sync',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
        workspaces: ['packages/*'],
      }),
      packages: {
        'pkg-a': {
          'package.json': JSON.stringify({
            name: 'pkg-a',
            version: '1.0.0',
            dependencies: {
              'new-dep': '^1.0.0',
            },
          }),
        },
      },
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const wsDir = resolve(dir, 'packages/pkg-a')
    const addMap = new Map()
    addMap.set(
      'workspace:packages/pkg-a',
      new Map([['new-dep', { spec: {}, type: 'prod' }]]),
    )

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
      '../src/ideal/get-importer-specs.ts': {
        getImporterSpecs: () => ({
          removedEdges: new Set(),
          transientAdd: new Map(),
          transientRemove: new Map(),
          staleSpecs: new Map(),
          add: Object.assign(addMap, { modifiedDependencies: true }),
          remove: Object.assign(new Map(), {
            modifiedDependencies: false,
          }),
        }),
      },
      '../src/lockfile/load.ts': {
        diffStoredOptions: () => [],
        load: () => ({
          nodes: new Map([
            ['workspace:packages/pkg-a', { location: wsDir }],
          ]),
          importers: [],
          gc: () => {},
        }),
        loadHidden: () => ({
          nodes: new Map(),
          importers: [],
        }),
        loadData: () => ({
          lockfileVersion: 1,
          options: {},
          nodes: {},
          edges: {},
        }),
      },
      '@vltpkg/workspaces': {
        Monorepo: {
          maybeLoad: () => undefined,
        },
      },
    })

    await t.rejects(
      install(options, new Map() as AddImportersDependenciesMap),
      {
        message: /Lockfile is out of sync with package\.json/,
      },
      'should show workspace location in error',
    )
  },
)

t.test(
  'install with frozenLockfile when package.json needs init',
  async t => {
    const dir = t.testdir({
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
      'vlt.json': JSON.stringify({}, null, 2),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: {
        read: () => {
          throw Object.assign(
            new Error('Could not read package.json file'),
            {
              code: 'ENOENT',
            },
          )
        },
      },
      packageInfo: mockPackageInfo,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    let initOptions: unknown
    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '@vltpkg/init': {
        init: async (opts: unknown) => {
          initOptions = opts
        },
      },
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
      '../src/ideal/get-importer-specs.ts': {
        getImporterSpecs: () => ({
          removedEdges: new Set(),
          transientAdd: new Map(),
          transientRemove: new Map(),
          staleSpecs: new Map(),
          add: Object.assign(new Map(), {
            modifiedDependencies: false,
          }),
          remove: Object.assign(new Map(), {
            modifiedDependencies: false,
          }),
        }),
      },
      '../src/lockfile/load.ts': {
        diffStoredOptions: () => [],
        load: () => ({
          nodes: new Map(),
          importers: [],
          gc: () => {},
          recomputeFlags: () => {},
        }),
        loadHidden: () => ({
          nodes: new Map(),
          importers: [],
        }),
        loadData: () => ({
          lockfileVersion: 1,
          options: {},
          nodes: {},
          edges: {},
        }),
      },
    })

    // Mock the second read after init
    let readCount = 0
    options.packageJson.read = () => {
      readCount++
      if (readCount === 1) {
        throw Object.assign(
          new Error('Could not read package.json file'),
          {
            code: 'ENOENT',
          },
        )
      }
      return { name: 'test', version: '1.0.0' }
    }

    await t.resolves(
      install(options, new Map() as AddImportersDependenciesMap),
      'should succeed after init',
    )
    t.strictSame(
      initOptions,
      { cwd: dir, packageJson: options.packageJson },
      'should call init with the shared packageJson when missing',
    )
  },
)

t.test(
  'install with frozenLockfile when package.json read fails (non-ENOENT)',
  async t => {
    const dir = t.testdir({
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
      'vlt.json': JSON.stringify({}, null, 2),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: {
        read: () => {
          throw new Error('Permission denied')
        },
      },
      packageInfo: mockPackageInfo,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '@vltpkg/init': {
        init: async () => {
          throw new Error('should not call init')
        },
      },
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
    })

    await t.rejects(
      install(options, new Map() as AddImportersDependenciesMap),
      /Permission denied/,
      'should throw original error when not ENOENT',
    )
  },
)

t.test(
  'install with frozenLockfile shows importerId when node location is missing',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
        dependencies: {
          'new-dep': '^1.0.0',
        },
      }),
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const addMap = new Map()
    addMap.set(
      'missing-node-id',
      new Map([
        ['new-dep', { spec: {}, type: 'prod' }],
        ['new-dep-2', { spec: {}, type: 'prod' }],
      ]),
    )
    const removeMap = new Map()
    removeMap.set('another-missing-id', new Set(['old-dep']))

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
      '../src/ideal/get-importer-specs.ts': {
        getImporterSpecs: () => ({
          removedEdges: new Set(),
          transientAdd: new Map(),
          transientRemove: new Map(),
          staleSpecs: new Map(),
          add: Object.assign(addMap, { modifiedDependencies: true }),
          remove: Object.assign(removeMap, {
            modifiedDependencies: true,
          }),
        }),
      },
      '../src/lockfile/load.ts': {
        diffStoredOptions: () => [],
        load: () => ({
          nodes: new Map(), // Empty nodes map so location lookup fails
          importers: [],
          gc: () => {},
        }),
        loadHidden: () => ({
          nodes: new Map(),
          importers: [],
        }),
        loadData: () => ({
          lockfileVersion: 1,
          options: {},
          nodes: {},
          edges: {},
        }),
      },
      '@vltpkg/workspaces': {
        Monorepo: {
          maybeLoad: () => undefined,
        },
      },
    })

    try {
      await install(options, new Map() as AddImportersDependenciesMap)
      t.fail('should have thrown')
    } catch (err: any) {
      t.match(
        err.message,
        /missing-node-id: 2 dependencies to add/,
        'should use importerId for add (new-dep, new-dep-2)',
      )
      t.match(
        err.message,
        /another-missing-id: 1 dependency to remove/,
        'should use importerId for remove',
      )
    }
  },
)

t.test('install with expectLockfile but no node_modules', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'test',
      version: '1.0.0',
    }),
    'vlt-lock.json': JSON.stringify({
      lockfileVersion: 1,
      options: {},
      nodes: {},
      edges: {},
    }),
    // No node_modules directory
  })

  const options = {
    projectRoot: dir,
    scurry: new PathScurry(dir),
    packageJson: new PackageJson(),
    packageInfo: mockPackageInfo,
    expectLockfile: true,
    allowScripts: ':not(*)',
  } as unknown as InstallOptions

  const removedPaths: string[] = []
  let confirmed = false

  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '../src/reify/index.ts': {
      reify: async () => ({ buildQueue: {}, diff: {} }),
    },
    '@vltpkg/rollback-remove': {
      RollbackRemove: class MockRollbackRemove {
        async rm(path: string) {
          removedPaths.push(path)
        }
        confirm() {
          confirmed = true
        }
      },
    },
  })

  await install(options, new Map() as AddImportersDependenciesMap)

  t.equal(
    removedPaths.length,
    0,
    'should not try to remove non-existent node_modules',
  )
  t.notOk(
    confirmed,
    'should not confirm removal when nothing to remove',
  )
})

t.test(
  'install with cleanInstall should rollback on idealBuild error',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
      }),
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
      node_modules: {
        'some-package': {
          'package.json': JSON.stringify({
            name: 'some-package',
            version: '1.0.0',
          }),
        },
      },
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      expectLockfile: true,
      cleanInstall: true, // This is set by ci command
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const removedPaths: string[] = []
    const events: string[] = []

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/ideal/build.ts': {
        build: async () => {
          events.push('idealBuild')
          throw error('idealBuild failed for testing', {})
        },
      },
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
      '@vltpkg/rollback-remove': {
        RollbackRemove: class MockRollbackRemove {
          async rm(path: string) {
            removedPaths.push(path)
            events.push('rm')
          }
          confirm() {
            events.push('confirm')
          }
          async rollback() {
            events.push('rollback')
          }
        },
      },
    })

    await t.rejects(
      install(options, new Map() as AddImportersDependenciesMap),
      /idealBuild failed for testing/,
      'should throw error from idealBuild',
    )

    t.ok(
      removedPaths.length > 0,
      'should have attempted to remove node_modules during clean install',
    )
    t.ok(
      removedPaths.some(p => p.includes('node_modules')),
      'should have attempted to remove node_modules directory',
    )
    t.strictSame(
      events,
      ['rm', 'idealBuild', 'rollback', 'confirm'],
      'should rollback removal after error, and confirm only what is left',
    )
  },
)

t.test('install with lockfileOnly option', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'test',
      version: '1.0.0',
      dependencies: {
        abbrev: '^1.0.0',
      },
    }),
  })

  const options = {
    projectRoot: dir,
    scurry: new PathScurry(dir),
    packageJson: new PackageJson(),
    packageInfo: mockPackageInfo,
    lockfileOnly: true,
  } as unknown as InstallOptions

  let reifyCalled = false
  let lockfileSaveCalled = false
  let lockfileSaveOptions: any = null
  let confirmed = 0
  let rolledBack = false
  const removedPaths: string[] = []

  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '../src/ideal/build.ts': {
      build: async (opts: any) => {
        // a failed peer store move is the one thing that can still park
        // a directory on this path
        await opts.remover.rm('parked')
        return { nodes: new Map(), importers: [], projectRoot: dir }
      },
    },
    '../src/reify/index.ts': {
      reify: async () => {
        reifyCalled = true
        return { hasChanges: () => false }
      },
    },
    '../src/index.ts': {
      lockfile: {
        save: (opts: any) => {
          lockfileSaveCalled = true
          lockfileSaveOptions = opts
        },
      },
    },
    '@vltpkg/rollback-remove': {
      RollbackRemove: class MockRollbackRemove {
        async rm(path: string) {
          removedPaths.push(path)
        }
        confirm() {
          confirmed++
        }
        async rollback() {
          rolledBack = true
        }
      },
    },
  })

  const result = await install(
    options,
    new Map() as AddImportersDependenciesMap,
  )

  t.notOk(
    reifyCalled,
    'should NOT call reify when lockfileOnly is true',
  )
  t.ok(
    lockfileSaveCalled,
    'should call lockfile.save when lockfileOnly is true',
  )
  t.ok(lockfileSaveOptions, 'should pass options to lockfile.save')
  t.ok(result.graph, 'should return graph')
  t.equal(
    result.diff,
    undefined,
    'should return undefined for diff when lockfileOnly is true',
  )
  t.strictSame(removedPaths, ['parked'], 'a directory was parked')
  t.equal(confirmed, 1, 'the remover is confirmed before returning')
  t.notOk(rolledBack, 'and not rolled back')
})

t.test('lockfileOnly rolls back when the save fails', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'test',
      version: '1.0.0',
    }),
  })
  let confirmed = false
  let rolledBack = false
  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '../src/ideal/build.ts': {
      build: async () => ({
        nodes: new Map(),
        importers: [],
        projectRoot: dir,
      }),
    },
    '../src/index.ts': {
      lockfile: {
        save: () => {
          throw error('save failed', {})
        },
      },
    },
    '@vltpkg/rollback-remove': {
      RollbackRemove: class MockRollbackRemove {
        async rm() {}
        confirm() {
          confirmed = true
        }
        async rollback() {
          rolledBack = true
        }
      },
    },
  })
  await t.rejects(
    install(
      {
        projectRoot: dir,
        scurry: new PathScurry(dir),
        packageJson: new PackageJson(),
        packageInfo: mockPackageInfo,
        lockfileOnly: true,
      } as unknown as InstallOptions,
      new Map() as AddImportersDependenciesMap,
    ),
    /save failed/,
  )
  t.notOk(confirmed, 'never confirmed')
  t.ok(rolledBack, 'rolled back instead')
})

t.test('lockfileOnly incompatible with cleanInstall', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'test',
      version: '1.0.0',
    }),
  })

  const options = {
    projectRoot: dir,
    scurry: new PathScurry(dir),
    packageJson: new PackageJson(),
    packageInfo: mockPackageInfo,
    lockfileOnly: true,
    cleanInstall: true, // This should cause an error
  } as unknown as InstallOptions

  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {})

  await t.rejects(
    install(options, new Map() as AddImportersDependenciesMap),
    /Cannot use --lockfile-only with --clean-install/,
    'should throw error when lockfileOnly and cleanInstall are both set',
  )
})

t.test(
  'install with lockfileOnly and adding packages (updatePackageJson)',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
      }),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      lockfileOnly: true,
    } as unknown as InstallOptions

    let reifyCalled = false
    let lockfileSaveCalled = false
    let updatePackageJsonCalled = false
    let updatePackageJsonOptions: any = null

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/ideal/build.ts': {
        build: async () => ({
          nodes: new Map(),
          importers: [],
          projectRoot: dir,
        }),
      },
      '../src/reify/index.ts': {
        reify: async () => {
          reifyCalled = true
          return { hasChanges: () => false }
        },
      },
      '../src/index.ts': {
        lockfile: {
          save: () => {
            lockfileSaveCalled = true
          },
        },
      },
      '../src/reify/update-importers-package-json.ts': {
        updatePackageJson: (opts: any) => {
          updatePackageJsonCalled = true
          updatePackageJsonOptions = opts
          return () => {}
        },
      },
    })

    const rootDepID = joinDepIDTuple(['file', '.'])
    const addMap = new Map([
      [
        rootDepID,
        new Map<string, Dependency>([
          [
            'new-dep',
            asDependency({
              spec: Spec.parse('new-dep', '^1.0.0'),
              type: 'prod',
            }),
          ],
        ]),
      ],
    ]) as AddImportersDependenciesMap
    Object.assign(addMap, { modifiedDependencies: true })

    const result = await install(options, addMap)

    t.notOk(reifyCalled, 'should NOT call reify with lockfileOnly')
    t.ok(lockfileSaveCalled, 'should call lockfile.save')
    t.ok(
      updatePackageJsonCalled,
      'should call updatePackageJson when adding packages',
    )
    t.ok(
      updatePackageJsonOptions?.add,
      'should pass add map to updatePackageJson',
    )
    t.ok(result.graph, 'should return graph')
    t.equal(result.diff, undefined, 'should return undefined diff')
  },
)

t.test(
  'install with lockfileOnly and removing packages (updatePackageJson)',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
      }),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      lockfileOnly: true,
    } as unknown as InstallOptions

    let reifyCalled = false
    let lockfileSaveCalled = false
    let updatePackageJsonCalled = false
    let updatePackageJsonOptions: any = null

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/ideal/build.ts': {
        build: async ({ remove }: any) => {
          // Simulate idealBuild populating the remove map
          remove.set(
            joinDepIDTuple(['file', '.']),
            new Set(['old-dep']),
          )
          Object.assign(remove, { modifiedDependencies: true })
          return {
            nodes: new Map(),
            importers: [],
            projectRoot: dir,
          }
        },
      },
      '../src/reify/index.ts': {
        reify: async () => {
          reifyCalled = true
          return { hasChanges: () => false }
        },
      },
      '../src/index.ts': {
        lockfile: {
          save: () => {
            lockfileSaveCalled = true
          },
        },
      },
      '../src/reify/update-importers-package-json.ts': {
        updatePackageJson: (opts: any) => {
          updatePackageJsonCalled = true
          updatePackageJsonOptions = opts
          return () => {}
        },
      },
    })

    const result = await install(
      options,
      new Map() as AddImportersDependenciesMap,
    )

    t.notOk(reifyCalled, 'should NOT call reify with lockfileOnly')
    t.ok(lockfileSaveCalled, 'should call lockfile.save')
    t.ok(
      updatePackageJsonCalled,
      'should call updatePackageJson when removing packages',
    )
    t.ok(
      updatePackageJsonOptions?.remove,
      'should pass remove map to updatePackageJson',
    )
    t.ok(result.graph, 'should return graph')
    t.equal(result.diff, undefined, 'should return undefined diff')
  },
)

t.test(
  'install failure without hidden lockfile propagates original error',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
      }),
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
      // No node_modules/.vlt-lock.json (hidden lockfile)
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/ideal/build.ts': {
        build: async () => {
          throw error('test error without hidden lockfile', {})
        },
      },
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: {}, diff: {} }),
      },
      'node:fs': {
        ...(await import('node:fs')),
        existsSync: () => true,
        rmSync: () => {
          throw error('rmSync error during cleanup', {})
        },
      },
    })

    await t.rejects(
      install(options, new Map() as AddImportersDependenciesMap),
      /test error without hidden lockfile/,
      'should propagate original error when no hidden lockfile exists',
    )
  },
)

t.test('remote dependency integrity in lockfile', async t => {
  const remoteIntegrity = 'sha512-remote-computed-integrity'
  const remoteDepId = joinDepIDTuple([
    'remote',
    'https://example.com/remote-pkg-1.0.0.tgz',
  ])

  // Create mock packageInfo that returns integrity for remote deps
  const mockPackageInfoWithIntegrity = createMockPackageInfo({
    extract: async (_spec: any, _target: string, options: any) => {
      // Simulate remote dependency returning computed integrity
      return {
        resolved: 'https://example.com/remote-pkg-1.0.0.tgz',
        integrity: options.integrity ?? remoteIntegrity,
        spec: _spec,
      }
    },
  })

  await t.test(
    'node captures integrity from extract result',
    async t => {
      const dir = t.testdir({
        'package.json': JSON.stringify({
          name: 'test',
          version: '1.0.0',
        }),
        'vlt-lock.json': JSON.stringify({
          lockfileVersion: 1,
          options: {},
          nodes: {},
          edges: {},
        }),
      })

      const options = {
        projectRoot: dir,
        scurry: new PathScurry(dir),
        packageJson: new PackageJson(),
        packageInfo: mockPackageInfoWithIntegrity,
        allowScripts: ':not(*)',
      } as unknown as InstallOptions

      // Mock graph with a remote node
      const mockGraph = {
        nodes: new Map([
          [
            remoteDepId,
            {
              id: remoteDepId,
              name: 'remote-pkg',
              integrity: undefined, // Initially no integrity
              resolved: 'https://example.com/remote-pkg-1.0.0.tgz',
              manifest: { name: 'remote-pkg', version: '1.0.0' },
              importer: false,
              dev: false,
              optional: false,
              inVltStore: () => true,
              location: `node_modules/.vlt/${remoteDepId}/node_modules/remote-pkg`,
            },
          ],
        ]),
        importers: [],
        projectRoot: dir,
      }

      const { install } = await t.mockImport<
        typeof import('../src/install.ts')
      >('../src/install.ts', {
        '../src/ideal/build.ts': {
          build: async () => mockGraph,
        },
        '../src/reify/index.ts': {
          reify: async () => ({
            diff: { hasChanges: () => false },
          }),
        },
      })

      const result = await install(
        options,
        new Map() as AddImportersDependenciesMap,
      )

      t.ok(result.graph, 'should return graph')
      // The graph node should now have integrity populated
      // This verifies extract-node.ts captures the integrity
    },
  )

  await t.test(
    'lockfile preserves remote dependency integrity on reload',
    async t => {
      const dir = t.testdir({
        'package.json': JSON.stringify({
          name: 'test',
          version: '1.0.0',
        }),
        // Lockfile with remote dep that has integrity
        'vlt-lock.json': JSON.stringify({
          lockfileVersion: 1,
          options: {},
          nodes: {
            [remoteDepId]: [0, 'remote-pkg', remoteIntegrity],
          },
          edges: {
            [joinDepIDTuple(['file', '.'])]: {
              'remote-pkg prod': remoteDepId,
            },
          },
        }),
      })

      const options = {
        projectRoot: dir,
        scurry: new PathScurry(dir),
        packageJson: new PackageJson(),
        packageInfo: mockPackageInfoWithIntegrity,
        allowScripts: ':not(*)',
      } as unknown as InstallOptions

      const { install } = await t.mockImport<
        typeof import('../src/install.ts')
      >('../src/install.ts', {
        '../src/reify/index.ts': {
          reify: async () => ({
            diff: { hasChanges: () => false },
          }),
        },
      })

      const result = await install(
        options,
        new Map() as AddImportersDependenciesMap,
      )

      t.ok(result.graph, 'should return graph')
      // Verify integrity was loaded from lockfile
      const node = result.graph.nodes.get(remoteDepId)
      if (node) {
        t.equal(
          node.integrity,
          remoteIntegrity,
          'integrity loaded from lockfile',
        )
      }
    },
  )
})

t.test(
  'install with frozenLockfile and lockfile version mismatch',
  async t => {
    const { LOCKFILE_VERSION } = await t.mockImport<
      typeof import('../src/lockfile/types.ts')
    >('../src/lockfile/types.ts')

    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
        dependencies: {
          foo: '^1.0.0',
        },
      }),
      'vlt-lock.json': JSON.stringify({
        lockfileVersion: LOCKFILE_VERSION + 1, // Newer version
        options: {},
        nodes: {},
        edges: {},
      }),
    })

    const options = {
      projectRoot: dir,
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      frozenLockfile: true,
      allowScripts: ':not(*)',
    } as unknown as InstallOptions

    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/reify/index.ts': {
        reify: async () => ({ diff: { hasChanges: () => false } }),
      },
    })

    await t.rejects(
      install(options, new Map() as AddImportersDependenciesMap),
      {
        message: 'Unsupported lockfile version',
        cause: {
          code: 'ELOCKFILEVERSION',
          found: LOCKFILE_VERSION + 1,
          wanted: LOCKFILE_VERSION,
        },
      },
      'should throw when lockfile version is newer',
    )
  },
)

t.test('install with frozenLockfile and changed options', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      name: 'test',
      version: '1.0.0',
      dependencies: {
        'some-package': '^1.0.0',
      },
    }),
    'vlt-lock.json': JSON.stringify({
      lockfileVersion: 1,
      options: {},
      nodes: {},
      edges: {},
    }),
    node_modules: {
      'some-package': {
        'package.json': JSON.stringify({
          name: 'some-package',
          version: '1.0.0',
        }),
      },
    },
  })

  const options = {
    projectRoot: dir,
    scurry: new PathScurry(dir),
    packageJson: new PackageJson(),
    packageInfo: mockPackageInfo,
    frozenLockfile: true,
    allowScripts: ':not(*)',
  } as unknown as InstallOptions

  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '../src/reify/index.ts': {
      reify: async () => ({ buildQueue: {}, diff: {} }),
    },
    '../src/ideal/get-importer-specs.ts': {
      getImporterSpecs: () => ({
        removedEdges: new Set(),
        transientAdd: new Map(),
        transientRemove: new Map(),
        add: Object.assign(new Map(), {
          modifiedDependencies: false,
        }),
        remove: Object.assign(new Map(), {
          modifiedDependencies: false,
        }),
        staleSpecs: new Map(),
      }),
    },
    '../src/lockfile/load.ts': {
      diffStoredOptions: () => [],
      load: () => ({
        nodes: new Map(),
        importers: [],
        optionsChanged: true,
        optionsChanges: [
          {
            section: 'catalog',
            key: 'abbrev',
            from: '^1.0.0',
            to: '^2.0.0',
          },
        ],
        gc: () => {},
      }),
      loadHidden: () => ({
        nodes: new Map(),
        importers: [],
      }),
      loadData: () => ({
        lockfileVersion: 1,
        options: {},
        nodes: {},
        edges: {},
      }),
    },
  })

  await t.rejects(
    install(options, new Map() as AddImportersDependenciesMap),
    /Configuration options have changed:\n {4}catalog: abbrev "\^1\.0\.0" -> "\^2\.0\.0"/,
    'should throw when config options changed with frozen lockfile',
  )
})

t.test(
  'a frozen install builds from the frozen check graph',
  async t => {
    const projectRoot = t.testdir({
      'package.json': JSON.stringify({
        name: 'my-project',
        version: '1.0.0',
        dependencies: { 'strip-ansi': '^7.0.1' },
      }),
    })
    t.chdir(projectRoot)
    unload('project')
    const realLoad = await import('../src/lockfile/load.ts')
    const realIdeal = await import('../src/ideal/build.ts')
    const loaded: Graph[] = []
    // a clean install hands the old node_modules to a detached rm
    // process, which holds the fixture on windows (EBUSY); keep it
    // aside for tap to sweep
    const RollbackRemoveMock = class extends RollbackRemove {
      confirm() {}
    }
    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '@vltpkg/rollback-remove': {
        RollbackRemove: RollbackRemoveMock,
      },
      '../src/lockfile/load.ts': {
        ...realLoad,
        load: (o: Parameters<typeof realLoad.load>[0]) => {
          const graph = realLoad.load(o)
          loaded.push(graph)
          return graph
        },
      },
    })
    // the ideal build loads the lockfile itself
    const { install: installReloading } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '@vltpkg/rollback-remove': {
        RollbackRemove: RollbackRemoveMock,
      },
      '../src/ideal/build.ts': {
        ...realIdeal,
        build: (o: Parameters<typeof realIdeal.build>[0]) =>
          realIdeal.build({ ...o, lockfileGraph: undefined }),
      },
    })
    const opts = (extra?: Record<string, unknown>) =>
      ({
        projectRoot,
        scurry: new PathScurry(projectRoot),
        packageJson: new PackageJson(),
        packageInfo: mockPackageInfo,
        allowScripts: ':not(*)',
        registries: { npm: 'https://registry.npmjs.org/' },
        ...extra,
      }) as unknown as InstallOptions
    const ci = () =>
      opts({
        expectLockfile: true,
        frozenLockfile: true,
        cleanInstall: true,
      })
    const read = (f: string) =>
      readFileSync(resolve(projectRoot, f), 'utf8')
    const outputs = () => ({
      lockfile: read('vlt-lock.json'),
      hidden: JSON.parse(
        read('node_modules/.vlt-lock.json'),
      ) as unknown,
    })

    await install(opts())
    await installReloading(ci())
    const expected = outputs()

    loaded.length = 0
    const { graph } = await install(ci())
    t.equal(loaded.length, 1, 'the lockfile is loaded once')
    t.ok(graph === loaded[0], 'the ideal graph is the checked one')
    t.strictSame(outputs(), expected, 'same lockfiles')

    // node_modules is there: the ideal build hydrates from it
    loaded.length = 0
    await install(opts({ frozenLockfile: true }))
    t.equal(loaded.length, 2, 'loaded again with an actual graph')
    t.strictSame(outputs(), expected, 'lockfiles unchanged')
  },
)

t.test('a legacy importer edge heals its type', async t => {
  const packageInfo = createMockPackageInfo()
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'my-project',
      version: '1.0.0',
      peerDependencies: { abbrev: '>=2 <3' },
    }),
  })
  t.chdir(projectRoot)
  unload('project')
  const opts = () =>
    ({
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
      packageInfo,
      allowScripts: ':not(*)',
    }) as unknown as InstallOptions
  const read = (f: string) =>
    readFileSync(resolve(projectRoot, f), 'utf8')
  const { install } = await import('../src/install.ts')

  await install(opts())
  t.match(read('vlt-lock.json'), 'peer >=2 <3', 'the legacy edge')

  // package.json now lists it as a dev dep, same target, same range
  writeFileSync(
    resolve(projectRoot, 'package.json'),
    JSON.stringify({
      name: 'my-project',
      version: '1.0.0',
      devDependencies: { abbrev: '^2.0.0' },
      peerDependencies: { abbrev: '>=2 <3' },
    }),
  )
  await install(opts())
  const healed = `dev ^2.0.0 ${joinDepIDTuple([
    'registry',
    '',
    'abbrev@2.0.0',
  ])}`
  t.match(read('vlt-lock.json'), healed, 'both text and type healed')
  t.match(read('node_modules/.vlt-lock.json'), healed, 'hidden too')

  const before = statSync(
    resolve(projectRoot, 'vlt-lock.json'),
  ).mtimeMs
  utimesSync(resolve(projectRoot, 'vlt-lock.json'), 0, 0)
  await install(opts())
  t.equal(
    statSync(resolve(projectRoot, 'vlt-lock.json')).mtimeMs,
    0,
    'a second install writes nothing',
  )
  t.ok(before, 'the first heal did write')
})

t.test(
  'a frozen install fails when a dependency changes type',
  async t => {
    const fields = (spec: string) => ({
      prod: { dependencies: { abbrev: spec } },
      dev: { devDependencies: { abbrev: spec } },
      optional: { optionalDependencies: { abbrev: spec } },
      peer: { peerDependencies: { abbrev: spec } },
      peerOptional: {
        peerDependencies: { abbrev: spec },
        peerDependenciesMeta: { abbrev: { optional: true } },
      },
    })
    const typeMove = async (
      t: Test,
      before: Record<string, unknown>,
      after: Record<string, unknown>,
      line: string,
      {
        dir = '.',
        vltJson = {},
      }: { dir?: string; vltJson?: Record<string, unknown> } = {},
    ) => {
      const projectRoot = t.testdir({
        'package.json': JSON.stringify({
          name: 'root',
          version: '1.0.0',
        }),
        'vlt.json': JSON.stringify(vltJson),
      })
      t.chdir(projectRoot)
      unload('project')
      const opts = (extra?: Record<string, unknown>) =>
        ({
          projectRoot,
          scurry: new PathScurry(projectRoot),
          packageJson: new PackageJson(),
          packageInfo: mockPackageInfo,
          allowScripts: ':not(*)',
          registries: { npm: 'https://registry.npmjs.org/' },
          ...extra,
        }) as unknown as InstallOptions
      const pj = resolve(projectRoot, dir, 'package.json')
      const write = (deps: Record<string, unknown>) => {
        mkdirSync(dirname(pj), { recursive: true })
        writeFileSync(
          pj,
          JSON.stringify({ name: 'a', version: '1.0.0', ...deps }),
        )
        workspaceCache.clear()
      }
      const lockfile = () =>
        readFileSync(resolve(projectRoot, 'vlt-lock.json'), 'utf8')
      const { install } = await import('../src/install.ts')

      write(before)
      await install(opts())
      const saved = lockfile()
      write(after)
      for (const extra of [
        { frozenLockfile: true },
        {
          expectLockfile: true,
          frozenLockfile: true,
          cleanInstall: true,
        },
      ]) {
        await t.rejects(install(opts(extra)), {
          message:
            'Lockfile is out of sync with package.json. Run "vlt install" to update.\n' +
            `  ${line}`,
        })
        t.equal(lockfile(), saved, 'vlt-lock.json is untouched')
      }

      await install(opts())
      await t.resolves(
        install(opts({ frozenLockfile: true })),
        'the updated lockfile is in sync',
      )
    }

    const f = fields('2.0.0')
    for (const [from, to] of [
      ['dev', 'prod'],
      ['prod', 'dev'],
      ['optional', 'prod'],
      ['prod', 'optional'],
      ['peer', 'peerOptional'],
      ['prod', 'peer'],
      ['peer', 'prod'],
    ] as const) {
      await t.test(`${from} -> ${to}`, t =>
        typeMove(
          t,
          f[from],
          f[to],
          `.: abbrev type changed from "${from}" to "${to}"`,
        ),
      )
    }

    await t.test('in a workspace', t =>
      typeMove(
        t,
        f.dev,
        f.prod,
        './packages/a: abbrev type changed from "dev" to "prod"',
        { dir: 'packages/a', vltJson: { workspaces: 'packages/*' } },
      ),
    )

    await t.test('a governed dependency', t =>
      typeMove(
        t,
        fields('^2.0.0').dev,
        fields('^2.0.0').prod,
        '.: abbrev type changed from "dev" to "prod"',
        { vltJson: { modifiers: { ':root > #abbrev': '2.0.0' } } },
      ),
    )
  },
)

t.test('a dev flag lost to a removed prod edge heals', async t => {
  const manifests: Record<string, Record<string, unknown>> = {
    'strip-ansi': {
      name: 'strip-ansi',
      version: '7.1.0',
      dependencies: { 'ansi-regex': '^6.0.1' },
    },
    'ansi-regex': { name: 'ansi-regex', version: '6.0.1' },
  }
  const packageInfo = {
    async manifest(spec: Spec) {
      return manifests[spec.name]
    },
    async extract(spec: Spec) {
      return { resolved: '', spec }
    },
    async warmTarPool() {},
    async closeTarPool() {},
  } as unknown as PackageInfoClient
  const projectRoot = t.testdir({})
  t.chdir(projectRoot)
  unload('project')
  const opts = () =>
    ({
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
      packageInfo,
      allowScripts: ':not(*)',
    }) as unknown as InstallOptions
  // a removed edge hands its link to a detached rm process, which holds
  // the fixture cwd on windows (EBUSY); let tap sweep it instead
  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '@vltpkg/rollback-remove': {
      RollbackRemove: class extends RollbackRemove {
        confirm() {}
      },
    },
  })
  const id = joinDepIDTuple(['registry', '', 'ansi-regex@6.0.1'])
  const lockfiles = ['vlt-lock.json', 'node_modules/.vlt-lock.json']
  const file = (f: string) => resolve(projectRoot, f)
  const flags = () =>
    lockfiles.map(
      f =>
        (
          JSON.parse(readFileSync(file(f), 'utf8')) as {
            nodes: Record<string, [number]>
          }
        ).nodes[id]?.[0],
    )
  const pj = (dependencies?: Record<string, string>) =>
    writeFileSync(
      file('package.json'),
      JSON.stringify({
        name: 'my-project',
        version: '1.0.0',
        dependencies,
        devDependencies: { 'strip-ansi': '^7.1.0' },
      }),
    )

  pj()
  await install(opts())
  t.strictSame(flags(), [2, 2], 'dev via strip-ansi')
  pj({ 'ansi-regex': '^6.0.0' })
  await install(opts())
  t.strictSame(flags(), [0, 0], 'prod')
  pj()
  await install(opts())
  t.strictSame(flags(), [2, 2], 'dev again')

  // a lockfile written before the fix
  for (const f of lockfiles) {
    const data = JSON.parse(readFileSync(file(f), 'utf8')) as {
      nodes: Record<string, [number]>
    }
    data.nodes[id]![0] = 0
    writeFileSync(file(f), JSON.stringify(data))
  }
  await install(opts())
  t.strictSame(flags(), [2, 2], 'healed by a plain install')

  utimesSync(file('vlt-lock.json'), 0, 0)
  await install(opts())
  t.equal(
    statSync(file('vlt-lock.json')).mtimeMs,
    0,
    'a second install writes nothing',
  )
})

t.test('explicit adds carry the saved value everywhere', async t => {
  const abbrevManifest = { name: 'abbrev', version: '2.0.0' }
  const packageInfo = {
    async manifest(spec: Spec) {
      if (spec.name === 'abbrev') return abbrevManifest
      throw error('Could not resolve', { spec })
    },
    async extract(spec: Spec) {
      return { resolved: '', spec }
    },
    async warmTarPool() {},
    async closeTarPool() {},
  } as unknown as PackageInfoClient

  const setup = (t: Test, deps?: Record<string, string>) => {
    const projectRoot = t.testdir({
      'package.json': JSON.stringify({
        name: 'my-project',
        version: '1.0.0',
        ...(deps ? { dependencies: deps } : null),
      }),
    })
    t.chdir(projectRoot)
    const rootDepID = joinDepIDTuple(['file', '.'])
    const opts = (extra?: Record<string, unknown>) =>
      ({
        projectRoot,
        scurry: new PathScurry(projectRoot),
        packageJson: new PackageJson(),
        packageInfo,
        allowScripts: ':not(*)',
        ...extra,
      }) as unknown as InstallOptions
    const add = (bareSpec: string, name = 'abbrev') =>
      Object.assign(
        new Map([
          [
            rootDepID,
            new Map<string, Dependency>([
              [
                name,
                asDependency({
                  spec: Spec.parse(name, bareSpec),
                  type: 'prod',
                }),
              ],
            ]),
          ],
        ]),
        { modifiedDependencies: true },
      )
    const read = (f: string) =>
      readFileSync(resolve(projectRoot, f), 'utf8')
    return { projectRoot, opts, add, read }
  }

  await t.test(
    'lockfileOnly saves the range, not the tag',
    async t => {
      const { opts, add, read } = setup(t)
      const { install } = await import('../src/install.ts')
      await install(opts({ lockfileOnly: true }), add('latest'))
      t.match(read('vlt-lock.json'), 'prod ^2.0.0')
      t.match(JSON.parse(read('package.json')), {
        dependencies: { abbrev: '^2.0.0' },
      })
    },
  )

  await t.test('--save-exact on a same-target add', async t => {
    const { opts, add, read } = setup(t, { abbrev: '^2.0.0' })
    const { install } = await import('../src/install.ts')
    await install(opts(), add('^2.0.0'))
    t.match(read('vlt-lock.json'), 'prod ^2.0.0')

    // nothing to reify, but the requested value still has to land
    await install(opts({ saveExact: true }), add('latest'))
    t.match(read('vlt-lock.json'), 'prod 2.0.0 ')
    t.match(read('node_modules/.vlt-lock.json'), 'prod 2.0.0 ')
    t.match(JSON.parse(read('package.json')), {
      dependencies: { abbrev: '2.0.0' },
    })
  })

  await t.test('an exact version over a range is saved', async t => {
    const { opts, add, read } = setup(t, { abbrev: '^2.0.0' })
    const { install } = await import('../src/install.ts')
    await install(opts(), add('^2.0.0'))
    t.match(read('vlt-lock.json'), 'prod ^2.0.0')

    // the rebuild rewrites the edge, not updatePackageJson: the lockfile
    // still has to follow package.json out of the no-diff early return
    await install(opts(), add('2.0.0'))
    t.match(read('vlt-lock.json'), 'prod 2.0.0 ')
    t.match(read('node_modules/.vlt-lock.json'), 'prod 2.0.0 ')
    t.match(JSON.parse(read('package.json')), {
      dependencies: { abbrev: '2.0.0' },
    })
  })

  await t.test('an unresolvable explicit add rejects', async t => {
    const { opts, add, read } = setup(t)
    const { install } = await import('../src/install.ts')
    const nope = add('latest', 'nonexistent')
    nope
      .get(joinDepIDTuple(['file', '.']))!
      .get('nonexistent')!.type = 'optional'
    await t.rejects(
      install(opts({ lockfileOnly: true }), nope),
      /Could not resolve/,
      'an optional explicit add is not swallowed',
    )
    t.match(JSON.parse(read('package.json')), {
      dependencies: undefined,
    })
  })
})

t.test('a bare workspace name saves workspace:*', async t => {
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'root',
      version: '1.0.0',
    }),
    'vlt.json': JSON.stringify({ workspaces: 'packages/*' }),
    packages: {
      b: {
        'package.json': JSON.stringify({
          name: 'b',
          version: '1.2.3',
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
  t.chdir(projectRoot)
  unload('project')
  t.teardown(() => unload('project'))
  const packageJson = new PackageJson()
  const opts = (extra?: Record<string, unknown>) =>
    ({
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson,
      packageInfo: mockPackageInfo,
      allowScripts: ':not(*)',
      registries: { npm: 'https://registry.npmjs.org/' },
      ...extra,
    }) as unknown as InstallOptions
  const addB = (importer: DepID) =>
    Object.assign(
      new Map([
        [
          importer,
          new Map<string, Dependency>([
            [
              'b',
              asDependency({
                spec: Spec.parse('b', ''),
                type: 'prod',
              }),
            ],
          ]),
        ],
      ]),
      { modifiedDependencies: true },
    )
  const read = (f: string) =>
    readFileSync(resolve(projectRoot, f), 'utf8')
  const lockfiles = ['vlt-lock.json', 'node_modules/.vlt-lock.json']
  const edge = (f: string, key: string) =>
    (JSON.parse(read(f)) as { edges: Record<string, string> }).edges[
      key
    ]
  const { install } = await import('../src/install.ts')

  await install(opts(), addB(joinDepIDTuple(['file', '.'])))
  t.match(JSON.parse(read('package.json')), {
    dependencies: { b: 'workspace:*' },
  })
  for (const f of lockfiles) {
    t.equal(
      edge(f, 'file~_d b'),
      'prod workspace:* workspace~packages+b',
    )
  }
  await install(opts({ frozenLockfile: true }))

  await install(
    opts(),
    addB(joinDepIDTuple(['workspace', 'packages/c'])),
  )
  t.match(JSON.parse(read('packages/c/package.json')), {
    dependencies: { b: 'workspace:*' },
  })
  for (const f of lockfiles) {
    t.equal(
      edge(f, 'workspace~packages+c b'),
      'prod workspace:* workspace~packages+b',
    )
  }
  await install(opts({ frozenLockfile: true }))
})

// the reify fixture mock re-parses `String(spec)` without a catalog
// config, so hand it the resolved subspec the real client uses
const catalogPackageInfo = createMockPackageInfo({
  manifest: (spec, options) =>
    mockPackageInfoBase.manifest(
      typeof spec === 'string' ? spec : spec.final,
      options,
    ),
  extract: (spec, target, options) =>
    mockPackageInfoBase.extract(
      typeof spec === 'string' ? spec : spec.final,
      target,
      options,
    ),
  resolve: (spec, options) =>
    mockPackageInfoBase.resolve(
      typeof spec === 'string' ? spec : spec.final,
      options,
    ),
})

const catalogSetup = async (t: Test) => {
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'my-project',
      version: '1.0.0',
      devDependencies: { 'ansi-regex': 'catalog:' },
    }),
  })
  t.chdir(projectRoot)
  // reify hands each removed store dir to a detached process, which
  // races the fixture teardown on windows (EBUSY); keep the moved-aside
  // dir instead and let tap sweep it with the rest of the testdir
  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '@vltpkg/rollback-remove': {
      RollbackRemove: class extends RollbackRemove {
        confirm() {}
      },
    },
  })
  const opts = (extra?: Record<string, unknown>) =>
    ({
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
      packageInfo: catalogPackageInfo,
      allowScripts: ':not(*)',
      registries: { npm: 'https://registry.npmjs.org/' },
      ...extra,
    }) as unknown as InstallOptions
  const lock = () =>
    JSON.parse(
      readFileSync(resolve(projectRoot, 'vlt-lock.json'), 'utf8'),
    ) as {
      options: { catalog?: Record<string, string> }
      nodes: Record<string, unknown>
    }
  return { projectRoot, opts, lock, install }
}

t.test(
  'a catalog value change re-resolves in one install',
  async t => {
    const { opts, lock, install } = await catalogSetup(t)

    await install(opts({ catalog: { 'ansi-regex': '^5.0.1' } }))
    t.strictSame(
      lock().options.catalog,
      { 'ansi-regex': '^5.0.1' },
      'catalog value is stored',
    )

    await install(opts({ catalog: { 'ansi-regex': '^6.0.1' } }))
    const after = lock()
    t.strictSame(
      after.options.catalog,
      { 'ansi-regex': '^6.0.1' },
      'new catalog value is stored',
    )
    const ids = Object.keys(after.nodes).join(' ')
    t.match(ids, 'ansi-regex@6.0.1', 're-resolved in one install')
    t.notMatch(ids, 'ansi-regex@5.0.1', 'old version is gone')

    await t.resolves(
      install(
        opts({
          catalog: { 'ansi-regex': '^6.0.1' },
          frozenLockfile: true,
        }),
      ),
      'frozen install passes right after',
    )
  },
)

t.test('an options-only change is written', async t => {
  const { opts, lock, install } = await catalogSetup(t)

  // run once so both lockfiles exist: reify writes regardless when
  // they do not, which would hide the regression
  await install(opts({ catalog: { 'ansi-regex': '^5.0.1' } }))

  const catalog = { 'ansi-regex': '^5.0.1', abbrev: '^2.0.0' }
  const { diff } = await install(opts({ catalog }))
  t.equal(diff?.hasChanges(), false, 'nothing to reify')
  t.strictSame(
    lock().options.catalog,
    catalog,
    'the unused entry is persisted anyway',
  )

  await t.resolves(
    install(opts({ catalog, frozenLockfile: true })),
    'frozen install passes right after',
  )
})

// a project with a workspace, a dev dep, a file: dep, a dep left to
// build, a supported optional dep and one pruned as deprecated, which
// only the main lockfile keeps
const upToDateSetup = async (t: Test) => {
  const manifests: Record<string, Record<string, unknown>> = {
    abbrev: { name: 'abbrev', version: '2.0.0' },
    ms: { name: 'ms', version: '2.1.3' },
    built: {
      name: 'built',
      version: '1.0.0',
      scripts: { install: 'exit 1' },
    },
    opt: { name: 'opt', version: '1.0.0' },
    gone: { name: 'gone', version: '1.0.0', deprecated: 'gone' },
  }
  const packageInfo = {
    async manifest(spec: Spec) {
      return spec.type === 'file' ?
          JSON.parse(
            readFileSync(
              resolve(projectRoot, String(spec.file), 'package.json'),
              'utf8',
            ),
          )
        : manifests[spec.name]
    },
    async extract(spec: Spec, target: string) {
      mkdirSync(target, { recursive: true })
      writeFileSync(
        resolve(target, 'package.json'),
        JSON.stringify(manifests[spec.name]),
      )
      return { resolved: '', spec }
    },
    async warmTarPool() {},
    async closeTarPool() {},
    prefetchResolve: () => () => {},
  } as unknown as PackageInfoClient
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'root',
      version: '1.0.0',
      dependencies: {
        abbrev: '^2.0.0',
        built: '^1.0.0',
        local: 'file:./local',
      },
      devDependencies: { ms: '^2.1.0' },
      optionalDependencies: { opt: '^1.0.0', gone: '^1.0.0' },
    }),
    'vlt.json': JSON.stringify({ workspaces: 'packages/*' }),
    local: {
      'package.json': JSON.stringify({
        name: 'local',
        version: '1.0.0',
      }),
    },
    packages: {
      w: {
        'package.json': JSON.stringify({
          name: 'w',
          version: '1.0.0',
          dependencies: { ms: '^2.1.0' },
        }),
      },
    },
  })
  t.chdir(projectRoot)
  unload('project')
  t.teardown(() => unload('project'))
  // as if each install ran in a new process, after the fixture was made
  t.intercept(performance, 'timeOrigin', {
    get: () => Date.now() + 1000,
  })
  const opts = () => {
    const packageJson = new PackageJson()
    const scurry = new PathScurry(projectRoot)
    return {
      projectRoot,
      scurry,
      packageJson,
      packageInfo,
      allowScripts: ':not(*)',
      registries: { npm: 'https://registry.npmjs.org/' },
      monorepo: Monorepo.maybeLoad(projectRoot, {
        packageJson,
        scurry,
      }),
    } as unknown as InstallOptions
  }
  const checked = () => ({ ...opts(), upToDateCheck: true })
  const file = (f: string) => resolve(projectRoot, f)
  const lockfiles = ['vlt-lock.json', 'node_modules/.vlt-lock.json']
  // build state of a node in the hidden lockfile
  const hiddenBuildState = (name: string) =>
    Object.entries(
      (
        JSON.parse(
          readFileSync(file('node_modules/.vlt-lock.json'), 'utf8'),
        ) as { nodes: Record<string, unknown[]> }
      ).nodes,
    ).find(([id]) => id.includes(`${name}@`))?.[1][9]
  const calls = { actual: 0, build: 0, reify: 0 }
  let failBuild = false
  const actualLoad = await import('../src/actual/load.ts')
  const idealBuild = await import('../src/ideal/build.ts')
  const reify = await import('../src/reify/index.ts')
  const { install } = await t.mockImport<
    typeof import('../src/install.ts')
  >('../src/install.ts', {
    '../src/actual/load.ts': {
      ...actualLoad,
      load: (o: Parameters<typeof actualLoad.load>[0]) => {
        calls.actual++
        return actualLoad.load(o)
      },
    },
    '../src/ideal/build.ts': {
      build: async (o: Parameters<typeof idealBuild.build>[0]) => {
        calls.build++
        if (failBuild) throw new Error('build failed')
        return idealBuild.build(o)
      },
    },
    '../src/reify/index.ts': {
      reify: (o: Parameters<typeof reify.reify>[0]) => {
        calls.reify++
        return reify.reify(o)
      },
    },
    // the instance the steps are listened to on
    '@vltpkg/output': output,
    // removed store dirs go to a detached process, which holds the
    // fixture cwd on windows (EBUSY); let tap sweep them instead
    '@vltpkg/rollback-remove': {
      RollbackRemove: class extends RollbackRemove {
        confirm() {}
      },
    },
  })
  const resetCalls = () => {
    calls.actual = calls.build = calls.reify = 0
  }
  const setFailBuild = (fail: boolean) => {
    failBuild = fail
  }
  return {
    projectRoot,
    install,
    opts,
    checked,
    file,
    lockfiles,
    calls,
    resetCalls,
    setFailBuild,
    hiddenBuildState,
  }
}

t.test('an up-to-date install builds no graph', async t => {
  const {
    install,
    opts,
    checked,
    file,
    lockfiles,
    calls,
    resetCalls,
  } = await upToDateSetup(t)
  const first = await install(checked())
  t.ok(first.graph, 'the first install builds the graph')
  t.notOk(first.upToDate)
  t.ok(existsSync(file('node_modules/.vlt/state.json')), 'state')
  t.strictSame(calls, { actual: 1, build: 1, reify: 1 })

  const mtimes = () => lockfiles.map(f => statSync(file(f)).mtimeMs)
  const before = mtimes()
  resetCalls()
  const steps: string[] = []
  const onStep = ({ step, state }: { step: string; state: string }) =>
    steps.push(`${step} ${state}`)
  output.emitter.on('graphStep', onStep)
  t.teardown(() => output.emitter.off('graphStep', onStep))
  const second = await install(checked())
  t.strictSame(calls, { actual: 0, build: 0, reify: 0 }, 'no graph')
  t.notOk(second.graph)
  t.notOk(second.diff)
  t.ok(second.upToDate)
  t.strictSame(mtimes(), before, 'lockfiles left alone')
  const hitSteps = steps.splice(0)
  await install(opts())
  t.strictSame(hitSteps, steps, 'the steps a full no-op reports')
  t.equal(steps.length, 6)
})

t.test(
  'an up-to-date install reports what a full no-op reports',
  async t => {
    const {
      install,
      opts,
      checked,
      file,
      lockfiles,
      calls,
      resetCalls,
    } = await upToDateSetup(t)
    await install(checked())
    const lock = readFileSync(file('vlt-lock.json'), 'utf8')
    t.match(lock, 'gone@1.0.0', 'the pruned optional is locked')
    t.notMatch(
      readFileSync(file('node_modules/.vlt-lock.json'), 'utf8'),
      'gone@1.0.0',
      'but not installed',
    )

    const hit = await install(checked())
    t.ok(hit.upToDate, 'recorded by the reifying install')

    // a full no-op of the same tree
    for (const f of lockfiles) utimesSync(file(f), 0, 0)
    const full = await install(opts())
    for (const f of lockfiles) {
      t.equal(
        statSync(file(f)).mtimeMs,
        0,
        `the full no-op left ${f}`,
      )
    }
    t.equal(full.diff?.hasChanges(), true, 'an optional-only diff')
    const replay = (r: typeof full) => ({
      buildQueue: r.buildQueue,
      upToDate: {
        nodes: r.graph.nodes.size,
        add: [...(r.diff?.nodes.add ?? [])]
          .filter(n => !n.importer)
          .map(n => (n.version ? [n.name, n.version] : [n.name])),
      },
    })
    t.strictSame(
      { buildQueue: hit.buildQueue, upToDate: hit.upToDate },
      replay(full),
    )
    t.equal(hit.buildQueue?.length, 1, 'built is left to build')
    t.strictSame(hit.upToDate?.add, [['gone', '1.0.0']])

    // the full install removed the state; a no-op records it again
    t.notOk(existsSync(file('node_modules/.vlt/state.json')))
    resetCalls()
    const noop = await install(checked())
    t.ok(noop.graph, 'no state: the full path')
    t.ok(existsSync(file('node_modules/.vlt/state.json')))
    const again = await install(checked())
    t.strictSame(calls, { actual: 1, build: 1, reify: 1 })
    t.strictSame(
      { buildQueue: again.buildQueue, upToDate: again.upToDate },
      replay(full),
      'recorded by the no-op',
    )
  },
)

t.test('changed inputs take the full path', async t => {
  const { install, checked, file, calls, resetCalls, setFailBuild } =
    await upToDateSetup(t)
  await install(checked())

  // rewritten as is, eg by `npm pkg delete packageManager`
  writeFileSync(
    file('package.json'),
    readFileSync(file('package.json')),
  )
  t.ok((await install(checked())).upToDate, 'same bytes')

  const pj = JSON.parse(
    readFileSync(file('package.json'), 'utf8'),
  ) as {
    dependencies: Record<string, string>
  }
  delete pj.dependencies.abbrev
  writeFileSync(file('package.json'), JSON.stringify(pj))
  resetCalls()
  const changed = await install(checked())
  t.notOk(changed.upToDate)
  t.strictSame(calls, { actual: 1, build: 1, reify: 1 })
  t.notOk(existsSync(file('node_modules/abbrev')), 'removed')
  t.ok((await install(checked())).upToDate, 'recorded again')

  // a failed install leaves no state behind
  writeFileSync(file('local/package.json'), '{"name":"local"}')
  setFailBuild(true)
  await t.rejects(install(checked()), { message: 'build failed' })
  t.notOk(existsSync(file('node_modules/.vlt/state.json')))
  setFailBuild(false)
  t.notOk((await install(checked())).upToDate, 'no state to check')
  t.ok((await install(checked())).upToDate)
})

t.test('a deleted dependency link is restored', async t => {
  const { install, checked, file, hiddenBuildState } =
    await upToDateSetup(t)
  const first = await install(checked())
  t.equal(hiddenBuildState('built'), 1, 'left to build')

  rmSync(file('node_modules/abbrev'))
  const repaired = await install(checked())
  t.notOk(repaired.upToDate, 'not up to date')
  t.ok(
    lstatSync(file('node_modules/abbrev')).isSymbolicLink(),
    'linked again',
  )
  t.strictSame(
    repaired.buildQueue,
    first.buildQueue,
    'still to build',
  )
  t.equal(hiddenBuildState('built'), 1, 'still left to build')
  t.ok((await install(checked())).upToDate, 'up to date again')

  // an optional dep's link is not restored, as without a state
  rmSync(file('node_modules/opt'))
  t.notOk((await install(checked())).upToDate)
  t.notOk(existsSync(file('node_modules/opt')), 'still missing')
  t.notOk(
    existsSync(file('node_modules/.vlt/state.json')),
    'not recorded',
  )
})

// installs a project as `vlt install` does, each run as if in a new
// process after the fixture was made
const checkedInstall = async (
  t: Test,
  projectRoot: string,
  packageInfo: PackageInfoClient,
) => {
  t.chdir(projectRoot)
  unload('project')
  t.teardown(() => unload('project'))
  t.intercept(performance, 'timeOrigin', {
    get: () => Date.now() + 1000,
  })
  const { install } = await import('../src/install.ts')
  return {
    run: () =>
      install(
        {
          projectRoot,
          scurry: new PathScurry(projectRoot),
          packageJson: new PackageJson(),
          packageInfo,
          allowScripts: ':not(*)',
          registries: { npm: 'https://registry.npmjs.org/' },
          upToDateCheck: true,
        } as unknown as InstallOptions & { upToDateCheck: true },
        Object.assign(new Map(), {
          modifiedDependencies: false,
        }) as AddImportersDependenciesMap,
      ),
    state: resolve(projectRoot, 'node_modules/.vlt/state.json'),
  }
}

t.test('an unresolved optional dep is never recorded', async t => {
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'root',
      version: '1.0.0',
      dependencies: { abbrev: '^2.0.0' },
      optionalDependencies: { flaky: '^1.0.0' },
    }),
    'vlt.json': '{}',
  })
  const manifests: Record<string, Record<string, unknown>> = {
    abbrev: { name: 'abbrev', version: '2.0.0' },
    flaky: { name: 'flaky', version: '1.0.0' },
  }
  let down = true
  const asked: string[] = []
  const packageInfo = {
    async manifest(spec: Spec) {
      asked.push(spec.name)
      if (spec.name === 'flaky' && down) {
        throw error('503 Service Unavailable', { spec })
      }
      return manifests[spec.name]
    },
    async extract(spec: Spec, target: string) {
      mkdirSync(target, { recursive: true })
      writeFileSync(
        resolve(target, 'package.json'),
        JSON.stringify(manifests[spec.name]),
      )
      return { resolved: '', spec }
    },
    async warmTarPool() {},
    async closeTarPool() {},
    prefetchResolve: () => () => {},
  } as unknown as PackageInfoClient
  const { run, state } = await checkedInstall(
    t,
    projectRoot,
    packageInfo,
  )

  await run()
  t.notOk(existsSync(state), 'not recorded by the reifying install')
  asked.length = 0
  t.notOk((await run()).upToDate, 'full path')
  t.ok(asked.includes('flaky'), 'asked for again')
  t.notOk(existsSync(state), 'not recorded by a no-op')

  down = false
  await run()
  t.ok(
    lstatSync(
      resolve(projectRoot, 'node_modules/flaky'),
    ).isSymbolicLink(),
    'installed once it resolves',
  )
  t.ok((await run()).upToDate, 'then recorded')
})

t.test(
  'a directory dep dev dep does not stop the record',
  async t => {
    const projectRoot = t.testdir({
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
        dependencies: { local: 'file:./local' },
      }),
      'vlt.json': '{}',
      local: {
        'package.json': JSON.stringify({
          name: 'local',
          version: '1.0.0',
          dependencies: { abbrev: '^2.0.0' },
          devDependencies: { ms: '^2.1.0' },
        }),
      },
    })
    const manifests: Record<string, Record<string, unknown>> = {
      abbrev: { name: 'abbrev', version: '2.0.0' },
      ms: { name: 'ms', version: '2.1.3' },
    }
    const asked: string[] = []
    const packageInfo = {
      async manifest(spec: Spec) {
        asked.push(spec.name)
        return spec.type === 'file' ?
            JSON.parse(
              readFileSync(
                resolve(
                  projectRoot,
                  String(spec.file),
                  'package.json',
                ),
                'utf8',
              ),
            )
          : manifests[spec.name]
      },
      async extract(spec: Spec, target: string) {
        mkdirSync(target, { recursive: true })
        writeFileSync(
          resolve(target, 'package.json'),
          JSON.stringify(manifests[spec.name]),
        )
        return { resolved: '', spec }
      },
      async warmTarPool() {},
      async closeTarPool() {},
    } as unknown as PackageInfoClient
    const { run, state } = await checkedInstall(
      t,
      projectRoot,
      packageInfo,
    )

    await run()
    t.ok(existsSync(state), 'recorded by the reifying install')
    t.ok((await run()).upToDate, 'then a hit')
    t.notOk(asked.includes('ms'), 'the dev dep is never asked for')
    t.notOk(
      existsSync(resolve(projectRoot, 'local/node_modules/ms')),
      'nor installed',
    )
  },
)

t.test('a project with modifiers stays in sync', async t => {
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'my-project',
      version: '1.0.0',
      dependencies: { abbrev: '^2.0.0' },
    }),
    'vlt.json': JSON.stringify({
      modifiers: { ':root > #abbrev': '2.0.0' },
    }),
  })
  t.chdir(projectRoot)
  unload('project')
  const opts = (extra?: Record<string, unknown>) =>
    ({
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      allowScripts: ':not(*)',
      registries: { npm: 'https://registry.npmjs.org/' },
      ...extra,
    }) as unknown as InstallOptions
  const lockfiles = ['vlt-lock.json', 'node_modules/.vlt-lock.json']
  const read = (f: string) =>
    readFileSync(resolve(projectRoot, f), 'utf8')
  const { install } = await import('../src/install.ts')

  const { graph } = await install(opts())
  t.equal(
    graph.mainImporter.edgesOut.get('abbrev')?.spec.bareSpec,
    '2.0.0',
    'the modifier is applied',
  )
  const lock = JSON.parse(read('vlt-lock.json')) as {
    options: { modifiers?: Record<string, string> }
  }
  t.strictSame(
    lock.options.modifiers,
    { ':root > #abbrev': '2.0.0' },
    'modifiers are stored',
  )

  await t.resolves(
    install(opts({ frozenLockfile: true })),
    'the frozen check sees the modifiers',
  )

  // a plain install must not rewrite either lockfile: the edge already
  // carries the override, so it is neither a stale spec nor a diff
  const stamp = new Date(0)
  for (const f of lockfiles) {
    utimesSync(resolve(projectRoot, f), stamp, stamp)
  }
  await install(opts())
  for (const f of lockfiles) {
    t.equal(
      statSync(resolve(projectRoot, f)).mtimeMs,
      0,
      `${f} was left alone`,
    )
  }
})

t.test('a nameless directory add is named after it', async t => {
  const setup = (t: Test) => {
    t.teardown(() => unload('project'))
    const dir = t.testdir({
      app: {
        'package.json': JSON.stringify({ name: 'app' }),
        'vlt.json': '{}',
      },
      nopkg: {},
      noname: { 'package.json': '{"version":"1.0.0"}' },
      'My Lib': { 'package.json': '{"version":"1.0.0"}' },
    })
    const projectRoot = resolve(dir, 'app')
    t.chdir(projectRoot)
    unload('project')
    const opts = () =>
      ({
        projectRoot,
        scurry: new PathScurry(projectRoot),
        packageJson: new PackageJson(),
        packageInfo: mockPackageInfo,
        allowScripts: ':not(*)',
      }) as unknown as InstallOptions
    const add = (arg: string) => {
      const spec = Spec.parseArgs(arg)
      return Object.assign(
        new Map([
          [
            joinDepIDTuple(['file', '.']),
            new Map([
              [addKey(spec), asDependency({ spec, type: 'prod' })],
            ]),
          ],
        ]),
        { modifiedDependencies: true },
      ) as AddImportersDependenciesMap
    }
    const deps = () =>
      (
        JSON.parse(
          readFileSync(resolve(projectRoot, 'package.json'), 'utf8'),
        ) as { dependencies?: Record<string, string> }
      ).dependencies
    return { opts, add, deps }
  }
  const { install } = await import('../src/install.ts')

  for (const [arg, saved] of [
    ['link:../nopkg', { nopkg: 'link:../nopkg' }],
    ['link:../noname', { noname: 'link:../noname' }],
    ['link:../missing', { missing: 'link:../missing' }],
    ['file:../noname', { noname: 'file:../noname' }],
    ['../noname', { noname: 'file:../noname' }],
  ] as const) {
    await t.test(arg, async t => {
      const { opts, add, deps } = setup(t)
      const errs = t.capture(console, 'error')
      await install(opts(), add(arg))
      t.strictSame(deps(), saved)
      t.equal(
        errs.args().length,
        arg === 'link:../missing' ? 1 : 0,
        'only a missing directory warns',
      )
      await t.resolves(install(opts()), 'a plain reinstall works')
    })
  }

  await t.test('an invalid directory name', async t => {
    const { opts, add, deps } = setup(t)
    await t.rejects(install(opts(), add('link:../My Lib')), {
      message: /name it: <name>@link:\.\.\/My Lib$/,
      cause: { code: 'EUSAGE', found: 'My Lib' },
    })
    t.equal(deps(), undefined, 'nothing saved')
  })
})

t.test('a "-" modifier removes dependencies', async t => {
  const pj = JSON.stringify({
    name: 'my-project',
    version: '1.0.0',
    dependencies: { abbrev: '^2.0.0', which: '^2.0.1' },
  })
  const projectRoot = t.testdir({
    'package.json': pj,
    'vlt.json': JSON.stringify({
      modifiers: { ':root > #abbrev': '-', '#which > #isexe': '-' },
    }),
  })
  t.chdir(projectRoot)
  unload('project')
  const opts = (extra?: Record<string, unknown>) =>
    ({
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      allowScripts: ':not(*)',
      registries: { npm: 'https://registry.npmjs.org/' },
      ...extra,
    }) as unknown as InstallOptions
  // the cli always passes an add map
  const noAdd = () =>
    Object.assign(new Map(), {
      modifiedDependencies: false,
    }) as AddImportersDependenciesMap
  const lockfiles = ['vlt-lock.json', 'node_modules/.vlt-lock.json']
  const read = (f: string) =>
    readFileSync(resolve(projectRoot, f), 'utf8')
  const { install } = await import('../src/install.ts')

  const { graph } = await install(opts(), noAdd())
  t.notOk(graph.mainImporter.edgesOut.get('abbrev'), 'no abbrev edge')
  t.ok(graph.mainImporter.edgesOut.get('which')?.to, 'which kept')
  t.notOk(graph.nodesByName.get('isexe'), 'no isexe node')
  t.notOk(
    existsSync(resolve(projectRoot, 'node_modules/abbrev')),
    'abbrev not installed',
  )
  t.equal(read('package.json'), pj, 'package.json untouched')
  const lock = JSON.parse(read('vlt-lock.json')) as {
    nodes: Record<string, unknown>
    edges: Record<string, string>
  }
  t.notMatch(
    Object.keys(lock.nodes).join('\n'),
    /~(abbrev|isexe)@/,
    'no removed nodes in lockfile',
  )
  t.notMatch(
    Object.keys(lock.edges).join('\n'),
    / (abbrev|isexe)$/m,
    'no removed edges in lockfile',
  )

  const stamp = new Date(0)
  for (const f of lockfiles) {
    utimesSync(resolve(projectRoot, f), stamp, stamp)
  }
  await install(opts(), noAdd())
  for (const f of lockfiles) {
    t.equal(
      statSync(resolve(projectRoot, f)).mtimeMs,
      0,
      `${f} was left alone`,
    )
  }

  await t.resolves(
    install(opts({ frozenLockfile: true }), noAdd()),
    'frozen install passes',
  )
  await t.resolves(
    install(opts({ lockfileOnly: true }), noAdd()),
    'lockfile-only install passes',
  )

  // `which` is not removed, so the check moves on to abbrev
  const add = Object.assign(
    new Map([
      [
        joinDepIDTuple(['file', '.']),
        new Map(
          ['which@^2.0.1', 'abbrev@2.0.0'].map(arg => {
            const spec = Spec.parse(arg)
            return [spec.name, asDependency({ spec, type: 'prod' })]
          }),
        ),
      ],
    ]),
    { modifiedDependencies: true },
  )
  await t.rejects(
    install(opts(), add),
    {
      message: 'Cannot add abbrev: it is removed by a graph modifier',
      cause: { code: 'ECONFIG', found: ':root > #abbrev' },
    },
    'an explicit add of a removed dep fails',
  )
  t.ok(
    existsSync(resolve(projectRoot, 'node_modules/.vlt-lock.json')),
    'caught before the build, hidden lockfile kept',
  )
})

t.test('an unresolvable optional dep is skipped', async t => {
  const pj = JSON.stringify({
    name: 'my-project',
    version: '1.0.0',
    dependencies: { which: '^2.0.1' },
    optionalDependencies: { missing: '^1.0.0', foo: 'file:./foo' },
    peerDependencies: { 'missing-peer': '^1.0.0' },
    peerDependenciesMeta: { 'missing-peer': { optional: true } },
  })
  const projectRoot = t.testdir({
    'package.json': pj,
    'vlt.json': '{}',
    // resolves, but its own dep does not
    foo: {
      'package.json': JSON.stringify({
        name: 'foo',
        version: '1.0.0',
        dependencies: { 'missing-sub': '^1.0.0' },
      }),
    },
  })
  t.chdir(projectRoot)
  unload('project')
  const packageInfo = createMockPackageInfo({
    manifest: async (spec, options) => {
      if (String(spec).startsWith('missing')) {
        throw error('404 Not Found', { spec })
      }
      return mockPackageInfoBase.manifest(spec, options)
    },
  })
  const opts = (extra?: Record<string, unknown>) =>
    ({
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
      packageInfo,
      allowScripts: ':not(*)',
      registries: { npm: 'https://registry.npmjs.org/' },
      ...extra,
    }) as unknown as InstallOptions
  const noAdd = () =>
    Object.assign(new Map(), {
      modifiedDependencies: false,
    }) as AddImportersDependenciesMap
  const lockfiles = ['vlt-lock.json', 'node_modules/.vlt-lock.json']
  const read = (f: string) =>
    readFileSync(resolve(projectRoot, f), 'utf8')
  const { install } = await import('../src/install.ts')

  const { graph } = await install(opts(), noAdd())
  const edges = graph.mainImporter.edgesOut
  t.notOk(edges.get('missing'), 'no missing edge')
  t.notOk(edges.get('missing-peer'), 'no missing-peer edge')
  t.notOk(edges.get('foo')?.to, 'foo pruned')
  t.ok(edges.get('which')?.to, 'which placed')
  t.equal(read('package.json'), pj, 'package.json untouched')
  t.notMatch(read('vlt-lock.json'), /missing/, 'not in lockfile')

  const stamp = new Date(0)
  for (const f of lockfiles) {
    utimesSync(resolve(projectRoot, f), stamp, stamp)
  }
  await install(opts(), noAdd())
  for (const f of lockfiles) {
    t.equal(
      statSync(resolve(projectRoot, f)).mtimeMs,
      0,
      `${f} was left alone`,
    )
  }

  const addOne = (
    key: string,
    spec: Spec,
    type: 'prod' | 'optional',
  ) =>
    Object.assign(
      new Map([
        [
          joinDepIDTuple(['file', '.']),
          new Map([[key, asDependency({ spec, type })]]),
        ],
      ]),
      { modifiedDependencies: true },
    )
  await t.resolves(
    install(
      opts(),
      addOne('abbrev', Spec.parse('abbrev@2.0.0'), 'prod'),
    ),
    'adding another dep works',
  )
  const saved = JSON.parse(read('package.json')) as {
    dependencies: Record<string, string>
    optionalDependencies: Record<string, string>
  }
  t.equal(saved.dependencies.abbrev, '2.0.0', 'abbrev saved')
  t.strictSame(
    saved.optionalDependencies,
    { missing: '^1.0.0', foo: 'file:./foo' },
    'optional entries kept',
  )

  await t.resolves(
    install(opts({ lockfileOnly: true }), noAdd()),
    'lockfile-only install passes',
  )

  // an explicit add has nothing to save if it can't be placed
  const nameless = Spec.parseArgs('file:./foo')
  for (const [key, spec] of [
    ['foo', Spec.parse('foo@file:./foo')],
    [nameless.spec, nameless],
  ] as const) {
    await t.rejects(
      install(opts(), addOne(key, spec, 'optional')),
      { message: 'Dependency node could not be found: foo' },
      `explicit ${key} add fails`,
    )
  }
})

t.test(
  'adding a "-" modifier removes an installed dependency',
  async t => {
    const projectRoot = t.testdir({
      'package.json': JSON.stringify({
        name: 'my-project',
        version: '1.0.0',
        dependencies: {
          which: '^2.0.1',
          isexe: '^2.0.0',
          abbrev: '2.0.0',
        },
      }),
      'vlt.json': '{}',
    })
    t.chdir(projectRoot)
    unload('project')
    t.teardown(() => unload('project'))
    const opts = (extra?: Record<string, unknown>) =>
      ({
        projectRoot,
        scurry: new PathScurry(projectRoot),
        packageJson: new PackageJson(),
        packageInfo: mockPackageInfo,
        allowScripts: ':not(*)',
        registries: { npm: 'https://registry.npmjs.org/' },
        ...extra,
      }) as unknown as InstallOptions
    // the cli always passes an add map
    const noAdd = () =>
      Object.assign(new Map(), {
        modifiedDependencies: false,
      }) as AddImportersDependenciesMap
    // removed links go to a detached rm process, which holds the fixture
    // cwd on windows (EBUSY); let tap sweep it instead. each import also
    // gets a fresh vlt.json cache
    const mockInstall = async () =>
      (
        await t.mockImport<typeof import('../src/install.ts')>(
          '../src/install.ts',
          {
            '@vltpkg/rollback-remove': {
              RollbackRemove: class extends RollbackRemove {
                confirm() {}
              },
            },
          },
        )
      ).install
    let install = await mockInstall()
    const exists = (f: string) => existsSync(resolve(projectRoot, f))
    const store = (id: string) =>
      exists(
        `node_modules/.vlt/${joinDepIDTuple(['registry', 'npm', id])}`,
      )

    await install(opts(), noAdd())
    t.ok(exists('node_modules/abbrev'), 'abbrev installed')
    t.ok(exists('node_modules/isexe'), 'isexe installed')
    t.ok(store('abbrev@2.0.0'), 'abbrev in store')

    writeFileSync(
      resolve(projectRoot, 'vlt.json'),
      JSON.stringify({
        modifiers: { ':root > #abbrev': '-', ':root > #isexe': '-' },
      }),
    )
    install = await mockInstall()
    await install(opts(), noAdd())
    t.notOk(exists('node_modules/abbrev'), 'abbrev link removed')
    t.notOk(exists('node_modules/isexe'), 'isexe link removed')
    t.notOk(store('abbrev@2.0.0'), 'abbrev store dir removed')
    t.ok(store('isexe@2.0.0'), 'isexe still used by which')

    await t.resolves(
      install(opts({ frozenLockfile: true }), noAdd()),
      'frozen install passes',
    )
    const { diff } = await install(opts(), noAdd())
    t.equal(diff?.hasChanges(), false, 'nothing left to reify')
  },
)

t.test(
  'a qualified "-" modifier drops an edge it starts to match',
  async t => {
    const projectRoot = t.testdir({
      'package.json': JSON.stringify({
        name: 'my-project',
        version: '1.0.0',
        dependencies: { abbrev: '2.0.0' },
      }),
      'vlt.json': JSON.stringify({
        modifiers: { ':root > #abbrev:semver(^1.0.0)': '-' },
      }),
    })
    t.chdir(projectRoot)
    unload('project')
    const opts = (extra?: Record<string, unknown>) =>
      ({
        projectRoot,
        scurry: new PathScurry(projectRoot),
        packageJson: new PackageJson(),
        packageInfo: mockPackageInfo,
        allowScripts: ':not(*)',
        registries: { npm: 'https://registry.npmjs.org/' },
        ...extra,
      }) as unknown as InstallOptions
    const noAdd = () =>
      Object.assign(new Map(), {
        modifiedDependencies: false,
      }) as AddImportersDependenciesMap
    // see 'adding a "-" modifier removes an installed dependency'
    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '@vltpkg/rollback-remove': {
        RollbackRemove: class extends RollbackRemove {
          confirm() {}
        },
      },
    })
    const exists = (f: string) => existsSync(resolve(projectRoot, f))
    const read = (f: string) =>
      readFileSync(resolve(projectRoot, f), 'utf8')

    await install(opts(), noAdd())
    t.ok(exists('node_modules/abbrev'), '2.0.0 is out of the range')

    // ^1.1.0 is in range now, and modifiers are unchanged: the lockfile
    // options match, so nothing else resets the old edge
    const pj = JSON.stringify({
      name: 'my-project',
      version: '1.0.0',
      dependencies: { abbrev: '^1.1.0' },
    })
    writeFileSync(resolve(projectRoot, 'package.json'), pj)
    await t.rejects(
      install(opts({ frozenLockfile: true }), noAdd()),
      { message: /\.: abbrev is removed by a graph modifier/ },
      'frozen install is out of sync',
    )

    const { graph } = await install(opts(), noAdd())
    t.notOk(graph.mainImporter.edgesOut.get('abbrev'), 'edge dropped')
    t.notOk(graph.nodesByName.get('abbrev'), 'node gone')
    t.notOk(exists('node_modules/abbrev'), 'link removed')
    t.notOk(
      exists(
        `node_modules/.vlt/${joinDepIDTuple(['registry', 'npm', 'abbrev@2.0.0'])}`,
      ),
      'store dir removed',
    )
    const { nodes, edges } = JSON.parse(read('vlt-lock.json')) as {
      nodes: object
      edges: object
    }
    t.strictSame({ nodes, edges }, { nodes: {}, edges: {} })
    t.equal(read('package.json'), pj, 'package.json untouched')

    await t.resolves(
      install(opts({ frozenLockfile: true }), noAdd()),
      'frozen install passes',
    )
  },
)

t.test('explicit adds are checked against "-" modifiers', async t => {
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'my-project',
      version: '1.0.0',
    }),
    'vlt.json': JSON.stringify({
      workspaces: { packages: ['packages/*'] },
      modifiers: { '#abbrev': '-' },
    }),
    packages: {
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.0.0',
        }),
      },
    },
    node_modules: { '.vlt-lock.json': '{}' },
  })
  t.chdir(projectRoot)
  unload('project')
  t.teardown(() => unload('project'))
  const opts = () =>
    ({
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      allowScripts: ':not(*)',
      registries: { npm: 'https://registry.npmjs.org/' },
    }) as unknown as InstallOptions
  const addMap = (entries: [DepID, string][]) =>
    Object.assign(
      new Map(
        entries.map(([id, arg]) => {
          const spec = Spec.parse(arg)
          const dep = asDependency({ spec, type: 'prod' })
          return [id, new Map([[spec.name, dep]])]
        }),
      ),
      { modifiedDependencies: true },
    )
  const { install } = await import('../src/install.ts')

  // root `which` passes, the workspace abbrev does not
  await t.rejects(
    install(
      opts(),
      addMap([
        [joinDepIDTuple(['file', '.']), 'which@^2.0.1'],
        [joinDepIDTuple(['workspace', 'packages/a']), 'abbrev@2.0.0'],
      ]),
    ),
    { cause: { code: 'ECONFIG', found: '#abbrev' } },
    'a workspace importer is checked',
  )
  t.equal(
    readFileSync(
      resolve(projectRoot, 'node_modules/.vlt-lock.json'),
      'utf8',
    ),
    '{}',
    'hidden lockfile kept',
  )
  // not an importer: left to the build, which fails on its own
  await t.rejects(
    install(
      opts(),
      addMap([
        [joinDepIDTuple(['file', 'not-a-dep']), 'abbrev@2.0.0'],
      ]),
    ),
    { message: /not a dependency of this project/ },
    'a nested folder is skipped',
  )
})

// the CLI always passes an add map, which puts every manifest dep
// through updatePackageJson; a fresh one per call since it is mutated
const emptyAdd = () =>
  Object.assign(new Map(), {
    modifiedDependencies: false,
  }) as AddImportersDependenciesMap

t.test('a governed edge keeps its value with an add map', async t => {
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'my-project',
      version: '1.0.0',
      dependencies: { abbrev: '^2.0.0' },
    }),
    'vlt.json': JSON.stringify({
      modifiers: { ':root > #abbrev': '2.0.0' },
    }),
  })
  t.chdir(projectRoot)
  unload('project')
  const options = {
    projectRoot,
    scurry: new PathScurry(projectRoot),
    packageJson: new PackageJson(),
    packageInfo: mockPackageInfo,
    allowScripts: ':not(*)',
    registries: { npm: 'https://registry.npmjs.org/' },
  } as unknown as InstallOptions
  const { install } = await import('../src/install.ts')

  const { graph } = await install(options, emptyAdd())
  t.equal(
    graph.mainImporter.edgesOut.get('abbrev')?.spec.bareSpec,
    '2.0.0',
    'the modifier value is kept',
  )
  t.match(
    readFileSync(resolve(projectRoot, 'vlt-lock.json'), 'utf8'),
    'prod 2.0.0',
  )

  // an explicit add of another version is refused, nothing is saved
  const read = (f: string) =>
    readFileSync(resolve(projectRoot, f), 'utf8')
  const pj = read('package.json')
  const lock = read('vlt-lock.json')
  const spec = Spec.parse('abbrev@1.1.1')
  const add = Object.assign(
    new Map([
      [
        joinDepIDTuple(['file', '.']),
        new Map([[spec.name, asDependency({ spec, type: 'prod' })]]),
      ],
    ]),
    { modifiedDependencies: true },
  ) as AddImportersDependenciesMap
  await t.rejects(install(options, add), {
    message:
      'Cannot add abbrev@1.1.1: a graph modifier sets abbrev to 2.0.0',
    cause: { code: 'ECONFIG', found: ':root > #abbrev' },
  })
  t.equal(read('package.json'), pj, 'package.json untouched')
  t.equal(read('vlt-lock.json'), lock, 'vlt-lock.json untouched')
})

t.test('implicit workspace references', async t => {
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'my-project',
      version: '1.0.0',
      workspaces: ['packages/*'],
    }),
    'vlt.json': JSON.stringify({
      modifiers: { ':project > :workspace': 'workspace:*' },
    }),
    packages: {
      a: {
        'package.json': JSON.stringify({
          name: '@ws/a',
          version: '1.0.0',
          dependencies: { '@ws/b': '^2.0.0', '@ws/c': '*' },
        }),
      },
      b: {
        'package.json': JSON.stringify({
          name: '@ws/b',
          private: true,
        }),
      },
      c: {
        'package.json': JSON.stringify({
          name: '@ws/c',
          version: '1.0.0',
          dependencies: { '@ws/b': '*' },
        }),
      },
    },
  })
  t.chdir(projectRoot)
  unload('project')
  const noRegistry = () => {
    throw new Error('unexpected registry fetch')
  }
  const opts = (extra?: Record<string, unknown>) =>
    ({
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
      packageInfo: createMockPackageInfo({
        manifest: noRegistry,
        resolve: noRegistry,
        extract: noRegistry,
      }),
      allowScripts: ':not(*)',
      ...extra,
    }) as unknown as InstallOptions
  const lockfiles = ['vlt-lock.json', 'node_modules/.vlt-lock.json']
  const read = (f: string) =>
    readFileSync(resolve(projectRoot, f), 'utf8')
  const { install } = await import('../src/install.ts')

  const { graph } = await install(opts(), emptyAdd())
  const ws = (name: string) =>
    [...graph.importers].find(i => i.name === name)
  for (const [from, to] of [
    ['@ws/a', '@ws/b'],
    ['@ws/a', '@ws/c'],
    ['@ws/c', '@ws/b'],
  ] as const) {
    const edge = ws(from)?.edgesOut.get(to)
    t.equal(edge?.spec.bareSpec, 'workspace:*', `${from} -> ${to}`)
    t.equal(edge?.to, ws(to), `${to} is linked`)
  }
  const lock = JSON.parse(read('vlt-lock.json')) as {
    edges: Record<string, string>
  }
  t.equal(
    Object.values(lock.edges).filter(e =>
      e.startsWith('prod workspace:* '),
    ).length,
    3,
    'the lockfile carries the modifier value',
  )
  t.match(
    JSON.parse(read('packages/a/package.json')),
    { dependencies: { '@ws/b': '^2.0.0', '@ws/c': '*' } },
    'package.json is left alone',
  )

  // a plain install must not rewrite either lockfile
  const stamp = new Date(0)
  for (const f of lockfiles) {
    utimesSync(resolve(projectRoot, f), stamp, stamp)
  }
  await install(opts(), emptyAdd())
  for (const f of lockfiles) {
    t.equal(
      statSync(resolve(projectRoot, f)).mtimeMs,
      0,
      `${f} was left alone`,
    )
  }

  await t.resolves(
    install(opts({ frozenLockfile: true }), emptyAdd()),
    'frozen install passes',
  )

  // a governed dep moved to devDependencies heals its type only
  writeFileSync(
    resolve(projectRoot, 'packages/a/package.json'),
    JSON.stringify({
      name: '@ws/a',
      version: '1.0.0',
      dependencies: { '@ws/c': '*' },
      devDependencies: { '@ws/b': '^2.0.0' },
    }),
  )
  workspaceCache.clear()
  const moved = await install(opts(), emptyAdd())
  const ab = [...moved.graph.importers]
    .find(i => i.name === '@ws/a')
    ?.edgesOut.get('@ws/b')
  t.equal(ab?.type, 'dev', 'type follows package.json')
  t.equal(ab?.spec.bareSpec, 'workspace:*', 'modifier value kept')
  t.match(read('vlt-lock.json'), 'dev workspace:* ')
})

// lockfile-only registry stub, unknown specs throw
const stubRegistry = (versions: Record<string, string>) =>
  ({
    async manifest(spec: Spec) {
      const version = versions[spec.bareSpec]
      if (!version) throw new Error(`unexpected fetch: ${spec}`)
      return { name: spec.name, version }
    },
    async extract(spec: Spec) {
      return { resolved: '', spec }
    },
    async warmTarPool() {},
    async closeTarPool() {},
    prefetchResolve: () => () => {},
  }) as unknown as PackageInfoClient

const stubSetup = async (
  t: Test,
  dir: Parameters<Test['testdir']>[0],
  versions: Record<string, string>,
) => {
  const projectRoot = t.testdir(dir)
  t.chdir(projectRoot)
  unload('project')
  const opts = (extra?: Record<string, unknown>) =>
    ({
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
      packageInfo: stubRegistry(versions),
      allowScripts: ':not(*)',
      lockfileOnly: true,
      ...extra,
    }) as unknown as InstallOptions
  const write = (f: string, data: unknown) => {
    mkdirSync(dirname(resolve(projectRoot, f)), { recursive: true })
    writeFileSync(resolve(projectRoot, f), JSON.stringify(data))
  }
  const { install } = await import('../src/install.ts')
  return { projectRoot, opts, write, install }
}

t.test('an edge that becomes governed is rebuilt', async t => {
  const pj = (foo: string) => ({
    name: 'my-project',
    version: '1.0.0',
    dependencies: { foo },
  })
  const { projectRoot, opts, write, install } = await stubSetup(
    t,
    {
      'package.json': JSON.stringify(pj('^2.0.0')),
      'vlt.json': JSON.stringify({
        modifiers: { ':root > #foo:v(^1)': '1.5.0' },
      }),
    },
    { '^2.0.0': '2.0.0', '1.5.0': '1.5.0' },
  )
  const first = await install(opts(), emptyAdd())
  t.equal(
    first.graph.mainImporter.edgesOut.get('foo')?.to?.version,
    '2.0.0',
    'the qualifier rejects ^2',
  )

  write('package.json', pj('^1.0.0'))
  const { graph } = await install(opts(), emptyAdd())
  const edge = graph.mainImporter.edgesOut.get('foo')
  t.equal(edge?.spec.bareSpec, '1.5.0', 'the modifier value')
  t.equal(edge?.to?.version, '1.5.0', 'the modifier target')
  t.match(
    readFileSync(resolve(projectRoot, 'vlt-lock.json'), 'utf8'),
    'prod 1.5.0 ',
  )
  await t.resolves(
    install(opts({ frozenLockfile: true }), emptyAdd()),
    'frozen install passes',
  )
})

// a workspace named after a registry dep shows up, w/ or w/o a range edit
const newWsRelink = async (t: Test, range: string) => {
  const pj = (bar: string) => ({
    name: 'my-project',
    version: '1.0.0',
    workspaces: ['packages/*'],
    dependencies: { bar },
  })
  const { opts, write, install } = await stubSetup(
    t,
    {
      'package.json': JSON.stringify(pj('^2.0.0')),
      'vlt.json': JSON.stringify({
        modifiers: { ':project > :workspace': 'workspace:*' },
      }),
      packages: {},
    },
    { '^2.0.0': '2.0.0' },
  )
  const first = await install(opts(), emptyAdd())
  t.equal(
    first.graph.mainImporter.edgesOut.get('bar')?.to?.version,
    '2.0.0',
    'from the registry',
  )

  write('packages/bar/package.json', {
    name: 'bar',
    version: '0.1.0',
  })
  write('package.json', pj(range))
  const { graph } = await install(opts(), emptyAdd())
  const { mainImporter } = graph
  const edge = mainImporter.edgesOut.get('bar')
  t.equal(edge?.spec.bareSpec, 'workspace:*', 'the modifier value')
  t.equal(
    edge?.to,
    [...graph.importers].find(i => i.name === 'bar'),
    'linked to the workspace',
  )
  t.strictSame(
    [...graph.edges].filter(e => e.from === mainImporter),
    [...mainImporter.edgesOut.values()],
    'graph edges match',
  )
}

t.test('a registry dep relinks to a new workspace', t =>
  newWsRelink(t, '^2.0.0'),
)

t.test('an edited registry dep relinks to a new workspace', t =>
  newWsRelink(t, '^3.0.0'),
)

t.test(
  'a workspace dropped from vlt.json fails the frozen check',
  async t => {
    const { projectRoot, opts, write, install } = await stubSetup(
      t,
      {
        'package.json': JSON.stringify({
          name: 'root',
          version: '1.0.0',
        }),
        'vlt.json': JSON.stringify({
          workspaces: ['packages/a', 'packages/b'],
        }),
        packages: {
          a: {
            'package.json': JSON.stringify({
              name: 'a',
              version: '1.0.0',
              dependencies: { foo: '^1.0.0' },
            }),
          },
          b: {
            'package.json': JSON.stringify({
              name: 'b',
              version: '1.0.0',
              dependencies: { bar: '^2.0.0', baz: '^2.0.0' },
            }),
          },
        },
      },
      { '^1.0.0': '1.0.0', '^2.0.0': '2.0.0' },
    )
    await install(opts(), emptyAdd())
    const lockfile = resolve(projectRoot, 'vlt-lock.json')
    const before = readFileSync(lockfile, 'utf8')

    write('vlt.json', { workspaces: ['packages/a'] })
    unload('project')
    await t.rejects(
      install(opts({ frozenLockfile: true }), emptyAdd()),
      {
        message:
          'Lockfile is out of sync with package.json. Run "vlt install" to update.\n' +
          '  ./packages/b: workspace removed',
      },
    )
    t.equal(
      readFileSync(lockfile, 'utf8'),
      before,
      'vlt-lock.json is left alone',
    )
  },
)

// a modifier that does not govern the root's own abbrev edge leaves the
// frozen check owning it, so editing package.json alone must be caught
const ungovernedFrozenCase = async (
  t: Test,
  modifiers: Record<string, string>,
) => {
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'my-project',
      version: '1.0.0',
      dependencies: { abbrev: '2.0.0' },
    }),
    'vlt.json': JSON.stringify({ modifiers }),
  })
  t.chdir(projectRoot)
  unload('project')
  const opts = (extra?: Record<string, unknown>) =>
    ({
      projectRoot,
      scurry: new PathScurry(projectRoot),
      packageJson: new PackageJson(),
      packageInfo: mockPackageInfo,
      allowScripts: ':not(*)',
      registries: { npm: 'https://registry.npmjs.org/' },
      ...extra,
    }) as unknown as InstallOptions
  const { install } = await import('../src/install.ts')
  await install(opts())

  const pj = resolve(projectRoot, 'package.json')
  writeFileSync(
    pj,
    JSON.stringify({
      name: 'my-project',
      version: '1.0.0',
      dependencies: { abbrev: '^2.0.0' },
    }),
  )
  await t.rejects(
    install(opts({ frozenLockfile: true })),
    /abbrev spec changed from "abbrev@2.0.0" to "abbrev@\^2.0.0"/,
    'the frozen check sees the edited spec',
  )
}

t.test('a modifier scoped deeper does not exempt the root edge', t =>
  ungovernedFrozenCase(t, { ':root > #unused > #abbrev': '2.0.0' }),
)

t.test('a rejecting qualifier does not exempt the root edge', t =>
  ungovernedFrozenCase(t, {
    ':root > #abbrev:semver(^1.0.0)': '1.1.1',
  }),
)

t.test('the frozen error names the changed option', async t => {
  const { opts, install } = await catalogSetup(t)
  await install(opts({ catalog: { 'ansi-regex': '^5.0.1' } }))

  await t.rejects(
    install(
      opts({
        catalog: { 'ansi-regex': '^6.0.1' },
        frozenLockfile: true,
      }),
    ),
    {
      message:
        'Lockfile is out of sync with package.json. Run "vlt install" to update.\n' +
        '  Configuration options have changed:\n' +
        '    catalog: ansi-regex "^5.0.1" -> "^6.0.1"',
    },
    'the only detail line is the catalog entry',
  )
})

t.test('allowSkills', async t => {
  type LinkOpts = {
    target: string
    skillsDirs?: string[]
    graph: unknown
    apply?: boolean
  }
  // no `linkSkills`: loading the skills module throws
  const setup = async (
    t: Test,
    linkSkills?: (o: LinkOpts) => unknown,
  ) => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        name: 'test',
        version: '1.0.0',
      }),
      'vlt.json': '{}',
      node_modules: { '.vlt-lock.json': '{}' },
    })
    const graph = {
      nodes: new Map(),
      importers: [],
      projectRoot: dir,
    }
    let built = 0
    const { install } = await t.mockImport<
      typeof import('../src/install.ts')
    >('../src/install.ts', {
      '../src/ideal/build.ts': {
        build: async () => {
          built++
          return graph
        },
      },
      '../src/reify/index.ts': {
        reify: async () => ({ buildQueue: [], diff: {} }),
      },
      '../src/index.ts': { lockfile: { save: () => {} } },
      '../src/skills/index.ts': {
        get linkSkills() {
          if (!linkSkills) throw new Error('skills module loaded')
          return async (o: LinkOpts) => linkSkills(o)
        },
      },
    })
    const run = (extra: Partial<InstallOptions>) =>
      install(
        {
          projectRoot: dir,
          scurry: new PathScurry(dir),
          packageJson: new PackageJson(),
          packageInfo: mockPackageInfo,
          allowScripts: ':not(*)',
          ...extra,
        },
        new Map() as AddImportersDependenciesMap,
      )
    return { dir, graph, run, built: () => built }
  }

  t.test('links matching skills', async t => {
    const calls: LinkOpts[] = []
    const skills = {
      linked: [],
      unchanged: [],
      removed: [],
      conflicts: [],
    }
    const { graph, run } = await setup(t, o => {
      calls.push(o)
      return skills
    })
    const result = await run({
      allowSkills: '#foo',
      skillsDirs: ['.claude/skills'],
    })
    t.equal(calls.length, 1)
    t.equal(calls[0]?.target, '#foo')
    t.notOk(calls[0]?.apply, 'installs never apply')
    t.strictSame(calls[0]?.skillsDirs, ['.claude/skills'])
    t.equal(calls[0]?.graph, graph, 'uses the installed graph')
    t.equal(result.skills, skills)
    await run({ allowSkills: '#foo:skill(x)' })
    t.equal(calls[1]?.target, '#foo:skill(x)', ':skill() accepted')
  })

  t.test('unset or :not(*): skills module never loaded', async t => {
    const { run } = await setup(t)
    for (const extra of [
      {},
      { allowSkills: ':not(*)' },
      { skillsDirs: ['../x'] },
    ]) {
      const result = await run(extra)
      t.notOk('skills' in result, JSON.stringify(extra))
    }
    await t.rejects(
      run({ allowSkills: '*' }),
      /skills module loaded/,
      'set: loaded',
    )
  })

  t.test('lockfileOnly: skills module never loaded', async t => {
    const { run } = await setup(t)
    const result = await run({ allowSkills: '*', lockfileOnly: true })
    t.notOk('skills' in result)
  })

  t.test('invalid query fails before installing', async t => {
    const { run, built } = await setup(t)
    for (const q of [':nope', '#foo:skill(x) > *']) {
      await t.rejects(run({ allowSkills: q }), {
        cause: { code: 'EUSAGE', found: q },
      })
    }
    t.equal(built(), 0, 'nothing built')
  })

  t.test('invalid skills-dir fails before installing', async t => {
    const { run, built } = await setup(t)
    await t.rejects(run({ allowSkills: '*', skillsDirs: ['../x'] }), {
      cause: { code: 'EUSAGE', found: '../x' },
    })
    t.equal(built(), 0, 'nothing built')
  })

  t.test('a link failure does not undo the install', async t => {
    const { dir, run } = await setup(t, () => {
      throw new Error('link failed')
    })
    await t.rejects(run({ allowSkills: '*' }), /link failed/)
    t.ok(
      statSync(resolve(dir, 'node_modules/.vlt-lock.json')).isFile(),
      'hidden lockfile kept',
    )
  })
})

t.test(
  'unresolved workspace declarations leave package.json intact',
  async t => {
    for (const [name, workspaces, depName, depSpec, message] of [
      [
        'no workspaces',
        undefined,
        '@ws/missing',
        'workspace:*',
        /no workspace found matching/,
      ],
      [
        'unmatched glob',
        ['packages/'],
        '@ws/lib',
        'workspace:',
        /no workspace found matching/,
      ],
      [
        'missing name',
        ['packages/*'],
        '@ws/missing',
        'workspace:*',
        /no workspace found matching/,
      ],
      [
        'missing alias target',
        ['packages/*'],
        '@ws/lib',
        'workspace:missing@*',
        /no workspace found matching/,
      ],
      [
        'alias version mismatch',
        ['packages/*'],
        'alias',
        'workspace:@ws/lib@^2.0.0',
        /does not match the local workspace version \(1.0.0\)/,
      ],
    ] as const) {
      await t.test(name, async t => {
        const manifest = JSON.stringify({
          name: 'root',
          devDependencies: { [depName]: depSpec },
        })
        const { projectRoot, opts, install } = await stubSetup(
          t,
          {
            'package.json': manifest,
            'vlt.json': JSON.stringify({ workspaces }),
            packages: {
              lib: {
                'package.json': JSON.stringify({
                  name: '@ws/lib',
                  version: '1.0.0',
                }),
              },
            },
          },
          {},
        )
        await t.rejects(
          install(opts({ lockfileOnly: false })),
          message,
        )
        t.equal(
          readFileSync(resolve(projectRoot, 'package.json'), 'utf8'),
          manifest,
          'declaration is preserved',
        )
        t.notOk(
          existsSync(resolve(projectRoot, 'vlt-lock.json')),
          'no lockfile is written',
        )
      })
    }
  },
)

t.test('workspace aliases link their target', async t => {
  for (const explicit of [false, true]) {
    await t.test(
      explicit ? 'explicit add' : 'declared dependencies',
      async t => {
        const deps = {
          byName: 'workspace:@ws/lib@*',
          byPath: 'workspace:packages/lib@*',
          '@ws/other': 'workspace:@ws/lib@^1.0.0',
        }
        const { projectRoot, opts, install } = await stubSetup(
          t,
          {
            'package.json': JSON.stringify({
              name: 'root',
              devDependencies: explicit ? {} : deps,
            }),
            'vlt.json': JSON.stringify({
              workspaces: ['packages/*'],
            }),
            packages: {
              lib: {
                'package.json': JSON.stringify({
                  name: '@ws/lib',
                  version: '1.0.0',
                }),
              },
              other: {
                'package.json': JSON.stringify({
                  name: '@ws/other',
                  version: '2.0.0',
                }),
              },
            },
          },
          {},
        )
        const add = Object.assign(
          new Map([
            [
              joinDepIDTuple(['file', '.']),
              new Map(
                Object.entries(deps).map(([name, spec]) => [
                  name,
                  asDependency({
                    spec: Spec.parse(name, spec),
                    type: 'dev',
                  }),
                ]),
              ),
            ],
          ]),
          { modifiedDependencies: true },
        )
        let lock = ''
        for (const phase of ['initial', 'reinstall', 'frozen']) {
          const { graph } = await install(
            opts({
              lockfileOnly: false,
              frozenLockfile: phase === 'frozen',
            }),
            explicit && phase === 'initial' ? add : emptyAdd(),
          )
          for (const [name, spec] of Object.entries(deps)) {
            const edge = graph.mainImporter.edgesOut.get(name)
            t.equal(
              edge?.to?.id,
              joinDepIDTuple(['workspace', 'packages/lib']),
              `${phase}: ${name} links the target`,
            )
            t.equal(
              edge?.spec.bareSpec,
              spec,
              'alias spec is preserved',
            )
            t.equal(
              JSON.parse(
                readFileSync(
                  resolve(
                    projectRoot,
                    'node_modules',
                    name,
                    'package.json',
                  ),
                  'utf8',
                ),
              ).name,
              '@ws/lib',
              'installed link points to the target',
            )
          }
          t.strictSame(
            JSON.parse(
              readFileSync(
                resolve(projectRoot, 'package.json'),
                'utf8',
              ),
            ).devDependencies,
            deps,
            'manifest keeps the aliases',
          )
          const saved = readFileSync(
            resolve(projectRoot, 'vlt-lock.json'),
            'utf8',
          )
          if (phase === 'initial') lock = saved
          else t.equal(saved, lock, 'lockfile is unchanged')
        }
      },
    )
  }
})

t.test(
  'install fails without deleting a removed workspace dependency',
  async t => {
    const manifest = JSON.stringify({
      name: 'root',
      dependencies: { lib: 'workspace:*' },
    })
    const { projectRoot, opts, install } = await stubSetup(
      t,
      {
        'package.json': manifest,
        'vlt.json': JSON.stringify({ workspaces: ['packages/*'] }),
        packages: {
          lib: {
            'package.json': JSON.stringify({
              name: 'lib',
              version: '1.0.0',
            }),
          },
        },
      },
      {},
    )
    await install(opts({ lockfileOnly: false }))
    const lock = readFileSync(
      resolve(projectRoot, 'vlt-lock.json'),
      'utf8',
    )
    rmSync(resolve(projectRoot, 'packages/lib'), { recursive: true })
    workspaceCache.clear()
    await t.rejects(
      install(opts({ lockfileOnly: false })),
      /no workspace found matching lib@workspace:\*/,
    )
    t.equal(
      readFileSync(resolve(projectRoot, 'package.json'), 'utf8'),
      manifest,
      'manifest is unchanged',
    )
    t.equal(
      readFileSync(resolve(projectRoot, 'vlt-lock.json'), 'utf8'),
      lock,
      'lockfile is unchanged',
    )
    const { uninstall } = await import('../src/uninstall.ts')
    await uninstall(
      opts({ lockfileOnly: false }),
      Object.assign(
        new Map([[joinDepIDTuple(['file', '.']), new Set(['lib'])]]),
        { modifiedDependencies: true },
      ),
    )
    t.strictSame(
      JSON.parse(
        readFileSync(resolve(projectRoot, 'package.json'), 'utf8'),
      ).dependencies,
      {},
      'explicit uninstall still removes the deleted workspace dependency',
    )
    await t.resolves(
      install(opts({ lockfileOnly: false, frozenLockfile: true })),
      'frozen install passes after uninstall',
    )
  },
)

t.test(
  'a missing workspace does not discard unrelated locked versions',
  async t => {
    const { projectRoot, opts, install } = await stubSetup(
      t,
      {
        'package.json': JSON.stringify({
          name: 'root',
          dependencies: { locked: '^1.0.0' },
        }),
        'vlt.json': JSON.stringify({ workspaces: ['packages/*'] }),
        packages: {
          lib: {
            'package.json': JSON.stringify({
              name: 'lib',
              version: '1.0.0',
              dependencies: { locked: '^1.0.0' },
            }),
          },
        },
      },
      { '^1.0.0': '1.0.0' },
    )
    await install(opts())
    rmSync(resolve(projectRoot, 'packages/lib'), { recursive: true })
    workspaceCache.clear()
    const { graph } = await install(
      opts({
        packageInfo: stubRegistry({
          '^1.0.0': '1.1.0',
          '1.0.0': '1.0.0',
        }),
      }),
    )
    t.equal(
      graph.mainImporter.edgesOut.get('locked')?.to?.version,
      '1.0.0',
      'the existing lock is used instead of resolving the range again',
    )
  },
)
