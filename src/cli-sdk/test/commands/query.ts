import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import t from 'tap'
import { PathScurry } from 'path-scurry'
import * as Graph from '@vltpkg/graph'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import { PackageJson } from '@vltpkg/package-json'
import { Spec } from '@vltpkg/spec'
import { unload } from '@vltpkg/vlt-json'
import { Monorepo } from '@vltpkg/workspaces'
import type { SpecOptions } from '@vltpkg/spec'
import type { Test } from 'tap'
import type { LoadedConfig } from '../../src/config/index.ts'
import { checkMarkdown } from '../fixtures/markdown-check.ts'

t.cleanSnapshot = s =>
  s.replace(
    /^(\s+)"projectRoot": ".*"/gm,
    '$1"projectRoot": "{ROOT}"',
  )

const specOptions = {
  registry: 'https://registry.npmjs.org/',
  registries: {
    npm: 'https://registry.npmjs.org/',
    custom: 'https://example.com',
  },
} satisfies SpecOptions

const sharedOptions = {
  scurry: new PathScurry(),
  packageJson: new PackageJson(),
}

const graph = new Graph.Graph({
  projectRoot: t.testdirName,
  ...specOptions,
  mainManifest: {
    name: 'my-project',
    version: '1.0.0',
    dependencies: {
      foo: '^1.0.0',
      bar: '^1.0.0',
      missing: '^1.0.0',
    },
  },
})
graph.placePackage(
  graph.mainImporter,
  'prod',
  Spec.parse('foo', '^1.0.0', specOptions),
  {
    name: 'foo',
    version: '1.0.0',
  },
)
const bar = graph.placePackage(
  graph.mainImporter,
  'prod',
  Spec.parse('bar', '^1.0.0', specOptions),
  {
    name: 'bar',
    version: '1.0.0',
    dependencies: {
      baz: '^1.0.0',
    },
  },
)!
const baz = graph.placePackage(
  bar,
  'prod',
  Spec.parse('baz', 'custom:baz@^1.0.0', specOptions),
  {
    name: 'baz',
    version: '1.0.0',
    dist: {
      tarball: 'https://registry.vlt.sh/baz',
    },
  },
)!
graph.placePackage(
  graph.mainImporter,
  'prod',
  Spec.parse('missing', '^1.0.0', specOptions),
)
graph.placePackage(
  baz,
  'prod',
  Spec.parse('foo', '^1.0.0', specOptions),
  {
    name: 'foo',
    version: '1.0.0',
  },
)

// modules `query.ts` imports: handing the already-loaded copies to
// `t.mockImport` stops tap from reloading (and re-instrumenting) their
// whole import graphs on every call. A test's own mocks still win.
// `query-host-contexts.ts` and `mermaid-image-view.ts` stay out: they
// import `@vltpkg/graph`, `@vltpkg/security-archive` or `output.ts`,
// which tests here mock.
const shared = {
  '@vltpkg/error-cause': await import('@vltpkg/error-cause'),
  '@vltpkg/graph': Graph,
  '@vltpkg/query': await import('@vltpkg/query'),
  '@vltpkg/security-archive':
    await import('@vltpkg/security-archive'),
  '../../src/config/usage.ts':
    await import('../../src/config/usage.ts'),
  '../../src/markdown-graph.ts':
    await import('../../src/markdown-graph.ts'),
  '../../src/output.ts': await import('../../src/output.ts'),
  '../../src/query-auth.ts': await import('../../src/query-auth.ts'),
  '../../src/query-diff-files.ts':
    await import('../../src/query-diff-files.ts'),
}

const mockQuery = async (
  t: Test,
  { graph: g = graph, ...mocks }: Record<string, any> = {},
) =>
  t.mockImport<typeof import('../../src/commands/query.ts')>(
    '../../src/commands/query.ts',
    {
      ...shared,
      '@vltpkg/graph': t.createMock(Graph, {
        actual: {
          load: () => g,
        },
        install: () => {},
        uninstall: () => {},
        reify: {},
        ideal: {},
        asDependency: () => {},
      }),
      '@vltpkg/security-archive': {
        SecurityArchive: {
          async start() {
            return {
              ok: false,
              get: () => undefined,
            }
          },
        },
      },
      ...mocks,
    },
  )

const Command = await mockQuery(t)

const runCommand = async (
  {
    options = {},
    positionals = [],
    values,
  }: {
    options?: object
    positionals?: string[]
    values: Partial<LoadedConfig['values']> & {
      view: Exclude<LoadedConfig['values']['view'], 'inspect'>
      target?: string
    }
  },
  cmd = Command,
) => {
  const config = {
    options,
    positionals,
    values,
    get: (key: string) => (values as any)[key],
  } as LoadedConfig
  const res = await cmd.command(config)
  const output =
    values.view === 'silent' ? undefined
    : values.view === 'human' ?
      cmd.views.human(res, { colors: values.color })
    : values.view === 'mermaid' ? cmd.views.mermaid(res)
    : values.view === 'count' ? cmd.views.count(res)
    : cmd.views.json(res)
  return values.view === 'json' ?
      JSON.stringify(output, null, 2)
    : output
}

/**
 * The markdown view of a run, checked against the markdown rules. The
 * view value is not human, which prints notes of its own.
 */
const runMarkdown = async (
  t: Test,
  {
    options,
    positionals = [],
    values = {},
  }: {
    options: object
    positionals?: string[]
    values?: Record<string, unknown>
  },
  cmd = Command,
) => {
  const vals: Record<string, unknown> = { view: 'json', ...values }
  const config = {
    options,
    positionals,
    values: vals,
    get: (key: string) => vals[key],
  } as unknown as LoadedConfig
  const res = await cmd.command(config)
  const out = cmd.views.markdown(res, {}, config)
  checkMarkdown(t, out)
  return { out, res }
}

t.test('query', async t => {
  t.matchSnapshot(Command.usage().usage(), 'should have usage')

  sharedOptions.packageJson.read = () => graph.mainImporter.manifest!
  const options = {
    ...sharedOptions,
    // the query command requires a vlt install
    projectRoot: t.testdir({
      node_modules: { '.vlt-lock.json': '{}' },
    }),
  }

  t.matchSnapshot(
    await runCommand({
      positionals: [],
      values: {
        view: 'human',
      },
      options,
    }),
    'should list pkgs in human readable format',
  )

  t.matchSnapshot(
    await runCommand({
      positionals: [],
      values: {
        view: 'json',
      },
      options,
    }),
    'should list pkgs in json format',
  )

  t.matchSnapshot(
    await runCommand({
      positionals: [],
      values: {
        view: 'mermaid',
      },
      options,
    }),
    'should list mermaid in json format',
  )

  t.equal(
    await runCommand({
      positionals: [],
      values: {
        view: 'count',
      },
      options,
    }),
    5,
    'should list pkgs count',
  )

  for (const q of ['*', '#foo', '#nope']) {
    t.matchSnapshot(
      (await runMarkdown(t, { positionals: [q], options })).out,
      `should list ${q} in markdown format`,
    )
  }

  await t.test('expect-results option', async t => {
    t.matchSnapshot(
      await runCommand({
        positionals: ['*'],
        values: {
          'expect-results': '>0',
          view: 'human',
        },
        options,
      }),
      'should return items when expect-results check passes',
    )

    t.ok(
      await runCommand({
        positionals: ['*'],
        values: {
          'expect-results': '>=  5',
          view: 'human',
        },
        options,
      }),
      'should pass gte checks',
    )

    await t.rejects(
      Command.command({
        positionals: ['[version="2.0.0"]'],
        values: {
          'expect-results': '>1',
          view: 'human',
        },
        options,
        get: () => undefined,
      } as unknown as LoadedConfig),
      /Unexpected number of items/,
      'should fail validation for gt check',
    )

    await t.rejects(
      Command.command({
        positionals: ['*'],
        values: {
          'expect-results': '>=1000',
          view: 'human',
        },
        options,
        get: () => undefined,
      } as unknown as LoadedConfig),
      /Unexpected number of items/,
      'should fail validation for gte check',
    )

    await t.rejects(
      Command.command({
        positionals: ['*'],
        values: {
          'expect-results': '<3',
          view: 'human',
        },
        options,
        get: () => undefined,
      } as unknown as LoadedConfig),
      /Unexpected number of items/,
      'should fail validation for lt check',
    )

    await t.rejects(
      Command.command({
        positionals: ['*'],
        values: {
          'expect-results': '<=1',
          view: 'human',
        },
        options,
        get: () => undefined,
      } as unknown as LoadedConfig),
      /Unexpected number of items/,
      'should fail validation for lte check',
    )

    await t.rejects(
      Command.command({
        positionals: ['*'],
        values: {
          'expect-results': '500',
          view: 'human',
        },
        options,
        get: () => undefined,
      } as unknown as LoadedConfig),
      /Unexpected number of items/,
      'should fail validation for exact numeric value check',
    )
  })

  await t.test('expect-results and the security data', async t => {
    const started: Record<string, unknown>[] = []
    const mockArchive = (ok: boolean) =>
      mockQuery(t, {
        '@vltpkg/security-archive': {
          SecurityArchive: {
            async start(opts: Record<string, unknown>) {
              started.push(opts)
              return { ok, get: () => undefined, has: () => false }
            },
          },
        },
      })
    const run = async (
      cmd: Awaited<ReturnType<typeof mockQuery>>,
      values: Record<string, string>,
      positionals: string[],
    ) => {
      const vals: Record<string, string> = { view: 'json', ...values }
      return cmd.command({
        positionals,
        values: vals,
        options,
        get: (key: string) => vals[key],
      } as unknown as LoadedConfig)
    }

    const incomplete = await mockArchive(false)

    await run(incomplete, {}, [':malware'])
    t.equal(
      started.pop()?.revalidate,
      undefined,
      'a plain query refreshes expired entries in the background',
    )

    await t.rejects(
      run(incomplete, { 'expect-results': '0' }, [':malware']),
      {
        message: /Security data is missing for some packages/,
        cause: { code: 'EREQUEST' },
      },
      'a gate on a security selector fails on missing data',
    )
    t.equal(
      started.pop()?.revalidate,
      'blocking',
      'a gate refreshes expired entries first',
    )

    await t.rejects(
      run(incomplete, { 'expect-results': '0', scope: ':malware' }, [
        '*',
      ]),
      /Security data is missing for some packages/,
      'the scope query counts too',
    )

    t.ok(
      await run(incomplete, { 'expect-results': '0' }, [
        ':scanned:malware',
      ]),
      'a query using :scanned handles missing data itself',
    )
    t.ok(
      await run(incomplete, { 'expect-results': '>0' }, ['*']),
      'a query without security selectors is not held back',
    )

    const complete = await mockArchive(true)
    t.ok(
      await run(complete, { 'expect-results': '0' }, [':malware']),
      'complete data is judged on the count',
    )
  })

  await t.test('workspaces', async t => {
    const mainManifest = {
      name: 'my-project',
      version: '1.0.0',
    }
    const dir = t.testdir({
      // the query command requires a vlt install
      node_modules: { '.vlt-lock.json': '{}' },
      'package.json': JSON.stringify(mainManifest),
      'vlt.json': JSON.stringify({
        workspaces: { packages: ['./packages/*'] },
      }),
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
      },
    })
    t.chdir(dir)
    unload()

    const monorepo = Monorepo.load(dir)
    const graph = new Graph.Graph({
      ...specOptions,
      projectRoot: dir,
      mainManifest,
      monorepo,
    })

    sharedOptions.packageJson.read = () => mainManifest
    const options = {
      ...sharedOptions,
      projectRoot: dir,
      monorepo,
    }

    const Command = await mockQuery(t, { graph })

    t.matchSnapshot(
      await runCommand(
        {
          positionals: [],
          values: {
            view: 'human',
          },
          options,
        },
        Command,
      ),
      'should list workspaces in human readable format',
    )

    t.matchSnapshot(
      await runCommand(
        {
          positionals: [],
          values: {
            view: 'json',
          },
          options,
        },
        Command,
      ),
      'should list workspaces in json format',
    )

    t.matchSnapshot(
      await runCommand(
        {
          positionals: [],
          values: {
            workspace: ['a'],
            view: 'human',
          },
          options,
        },
        Command,
      ),
      'should list single workspace',
    )

    t.matchSnapshot(
      await runCommand(
        {
          positionals: [':scope'],
          values: {
            workspace: ['a'],
            view: 'human',
          },
          options,
        },
        Command,
      ),
      'should use specified workspace as scope selector',
    )

    t.matchSnapshot(
      await runCommand(
        {
          positionals: ['*'],
          values: {
            scope: ':workspace#a',
            view: 'human',
          },
          options,
        },
        Command,
      ),
      'should add scope nodes as importers',
    )

    t.matchSnapshot(
      await runCommand(
        {
          positionals: ['*'],
          values: {
            scope: ':workspace',
            view: 'json',
          },
          options,
        },
        Command,
      ),
      'should add all scope nodes as importers',
    )
  })

  await t.test('running from homedir', async t => {
    const dir = t.testdir({
      // the query command requires a vlt install
      node_modules: { '.vlt-lock.json': '{}' },
      projects: {
        'my-project': {
          node_modules: {
            '.vlt': {},
          },
          'package.json': JSON.stringify({
            name: 'my-project',
            version: '1.0.0',
          }),
          'vlt.json': JSON.stringify({
            workspaces: { packages: ['./packages/*'] },
          }),
          packages: {
            a: {
              'package.json': JSON.stringify({
                name: 'a',
                version: '1.0.0',
              }),
            },
          },
        },
      },
    })
    t.chdir(dir)
    unload()

    const Command = await t.mockImport<
      typeof import('../../src/commands/query.ts')
    >('../../src/commands/query.ts', shared)
    const options = {
      ['dashboard-root']: [resolve(dir, 'projects')],
      scurry: new PathScurry(dir),
      packageJson: new PackageJson(),
      projectRoot: dir,
      monorepo: Monorepo.maybeLoad(
        resolve(dir, 'projects/my-project'),
      ),
    }

    t.matchSnapshot(
      await runCommand(
        {
          positionals: [],
          values: {
            view: 'human',
          },
          options,
        },
        Command,
      ),
      'should list all projects deps',
    )

    const projectFolder = options.scurry.resolvePosix(
      resolve(dir, 'projects/my-project'),
    )
    t.matchSnapshot(
      await runCommand(
        {
          positionals: [`:host("file:${projectFolder}")`],
          values: {
            view: 'human',
          },
          options,
        },
        Command,
      ),
      'should read project from host context',
    )
  })

  await t.test('colors', async t => {
    const Command = await mockQuery(t)

    t.matchSnapshot(
      await runCommand(
        {
          positionals: [],
          values: {
            color: true,
            view: 'human',
          },
          options,
        },
        Command,
      ),
      'should use colors when set in human readable format',
    )
  })

  await t.test('default query string selection logic', async t => {
    const mainManifest = {
      name: 'my-project',
      version: '1.0.0',
    }
    const dir = t.testdir({
      'package.json': JSON.stringify(mainManifest),
      'vlt.json': JSON.stringify({
        workspaces: { packages: ['./packages/*'] },
      }),
      packages: {
        a: {
          'package.json': JSON.stringify({
            name: 'workspace-a',
            version: '1.0.0',
          }),
        },
        b: {
          'package.json': JSON.stringify({
            name: 'workspace-b',
            version: '1.0.0',
          }),
        },
      },
      node_modules: {
        // the query command requires a vlt install
        '.vlt-lock.json': '{}',
        a: t.fixture('symlink', '../packages/a'),
        b: t.fixture('symlink', '../packages/a'),
      },
    })
    t.chdir(dir)
    unload()

    const monorepo = Monorepo.load(dir)
    const graph = Graph.actual.load({
      monorepo,
      packageJson: new PackageJson(),
      scurry: new PathScurry(),
      projectRoot: dir,
      ...specOptions,
    })

    const Command = await mockQuery(t, { graph })
    const result = await runCommand(
      {
        positionals: [], // No positionals to test default query logic
        values: {
          view: 'human',
          scope: '#a', // Should trigger the default selection logic
        },
        options,
      },
      Command,
    )

    t.matchSnapshot(
      result,
      'should select the correct workspace based on default query logic',
    )
  })

  await t.test('scope with workspaces', async t => {
    // Create a more realistic test with actual graph nodes
    const mainManifest = {
      name: 'my-project',
      version: '1.0.0',
    }
    const dir = t.testdir({
      // the query command requires a vlt install
      node_modules: { '.vlt-lock.json': '{}' },
      'package.json': JSON.stringify(mainManifest),
      'vlt.json': JSON.stringify({
        workspaces: { packages: ['./packages/*'] },
      }),
      packages: {
        a: {
          'package.json': JSON.stringify({
            name: 'workspace-a',
            version: '1.0.0',
          }),
        },
      },
    })
    t.chdir(dir)

    const monorepo = Monorepo.load(dir)
    const graph = Graph.actual.load({
      monorepo,
      packageJson: new PackageJson(),
      scurry: new PathScurry(),
      projectRoot: dir,
      ...specOptions,
    })

    const Command = await mockQuery(t, { graph })

    const result = await runCommand(
      {
        positionals: ['*'],
        values: {
          scope: ':workspace',
          view: 'human',
        },
        options,
      },
      Command,
    )

    t.matchSnapshot(
      result,
      'should handle scope with workspaces correctly',
    )
  })

  await t.test('scope with a transitive dependency', async t => {
    const mainManifest = {
      name: 'my-project',
      version: '1.0.0',
    }
    const dir = t.testdir({
      'package.json': JSON.stringify(mainManifest),
      'vlt.json': JSON.stringify({
        workspaces: { packages: ['./packages/*'] },
      }),
      packages: {
        a: {
          'package.json': JSON.stringify({
            name: 'workspace-a',
            version: '1.0.0',
            dependencies: {
              foo: '^1.0.0',
            },
          }),
        },
      },
      node_modules: {
        // the query command requires a vlt install
        '.vlt-lock.json': '{}',
        '.vlt': {
          [joinDepIDTuple(['registry', '', 'foo@1.0.0'])]: {
            node_modules: {
              foo: {
                'package.json': JSON.stringify({
                  name: 'foo',
                  version: '1.0.0',
                  dependencies: {
                    bar: '^1.0.0',
                  },
                }),
              },
              bar: t.fixture(
                'symlink',
                join(
                  '../../',
                  joinDepIDTuple(['registry', '', 'bar@1.0.0']),
                  'node_modules/bar',
                ),
              ),
            },
          },
          [joinDepIDTuple(['registry', '', 'bar@1.0.0'])]: {
            node_modules: {
              bar: {
                'package.json': JSON.stringify({
                  name: 'bar',
                  version: '1.0.0',
                }),
              },
            },
          },
        },
        foo: t.fixture(
          'symlink',
          join(
            '.vlt',
            joinDepIDTuple(['registry', '', 'foo@1.0.0']),
            'node_modules',
            'foo',
          ),
        ),
        bar: t.fixture(
          'symlink',
          join(
            '.vlt',
            joinDepIDTuple(['registry', '', 'bar@1.0.0']),
            'node_modules',
            'bar',
          ),
        ),
      },
    })
    t.chdir(dir)

    const monorepo = Monorepo.load(dir)
    const graph = Graph.actual.load({
      monorepo,
      packageJson: new PackageJson(),
      scurry: new PathScurry(),
      projectRoot: dir,
      ...specOptions,
    })

    const Command = await mockQuery(t, { graph })

    const result = await runCommand(
      {
        positionals: ['*'],
        values: {
          scope: '#foo',
          view: 'human',
        },
        options,
      },
      Command,
    )

    t.matchSnapshot(
      result,
      'should handle scope with a transitive dependency',
    )
  })

  // Test --target option functionality
  await t.test('--target option', async t => {
    t.matchSnapshot(
      await runCommand({
        positionals: [],
        values: { view: 'human', target: '*' },
        options,
      }),
      'should accept wildcard selector',
    )

    t.matchSnapshot(
      await runCommand({
        positionals: [],
        values: { view: 'human', target: '#foo' },
        options,
      }),
      'should accept ID selector',
    )

    t.matchSnapshot(
      await runCommand({
        positionals: [],
        values: { view: 'human', target: '[name="foo"]' },
        options,
      }),
      'should accept attribute selector',
    )

    t.matchSnapshot(
      await runCommand({
        positionals: [],
        values: { view: 'human', target: ':project > *' },
        options,
      }),
      'should accept combinator selectors',
    )

    t.matchSnapshot(
      await runCommand({
        positionals: [],
        values: { view: 'human', target: ':root > :prod' },
        options,
      }),
      'should accept pseudo-element selectors',
    )

    t.matchSnapshot(
      await runCommand({
        positionals: [],
        values: { view: 'json', target: ':project' },
        options,
      }),
      'should work with json output',
    )

    // Test that --target takes precedence over positional arguments
    t.matchSnapshot(
      await runCommand({
        positionals: ['#bar'],
        values: { view: 'human', target: '*' },
        options,
      }),
      'should use --target over positional arguments',
    )

    // Test complex queries
    t.matchSnapshot(
      await runCommand({
        positionals: [],
        values: { view: 'human', target: ':project, :project > *' },
        options,
      }),
      'should handle complex query string',
    )
  })

  await t.test('empty result messages', async t => {
    const logged: unknown[][] = []
    const stdout = (...a: unknown[]) => logged.push(a)
    const stderr = (..._a: unknown[]) => {}

    const mockQueryWithStdout = async (t: Test) =>
      t.mockImport<typeof import('../../src/commands/query.ts')>(
        '../../src/commands/query.ts',
        {
          ...shared,
          '@vltpkg/graph': t.createMock(Graph, {
            actual: {
              load: () => graph,
            },
            install: () => {},
            uninstall: () => {},
            reify: {},
            ideal: {},
            asDependency: () => {},
          }),
          '@vltpkg/security-archive': {
            SecurityArchive: {
              async start() {
                return {
                  ok: false,
                  get: () => undefined,
                }
              },
            },
          },
          '../../src/output.ts': { stdout, stderr },
        },
      )

    await t.test('expect-results with an empty scope', async t => {
      logged.length = 0
      const Command = await mockQueryWithStdout(t)
      const run = (expected: string) => {
        const values: Record<string, string> = {
          scope: '#nonexistent',
          view: 'human',
          'expect-results': expected,
        }
        return Command.command({
          positionals: ['*'],
          values,
          options,
          get: (key: string) => values[key],
        } as unknown as LoadedConfig)
      }

      await t.rejects(run('>0'), /Unexpected number of items/)
      t.equal(logged.length, 0, 'validate before printing a message')
      t.equal((await run('0')).edges.length, 0)
      t.equal(logged.length, 0, 'stay quiet when zero is expected')
    })

    await t.test('scope query matches nothing', async t => {
      logged.length = 0
      const Command = await mockQueryWithStdout(t)

      const values = {
        scope: '[name="nonexistent"]',
        view: 'human',
      }
      await Command.command({
        positionals: [],
        values,
        options,
        get: (key: string) => (values as any)[key],
      } as unknown as LoadedConfig)

      t.equal(logged.length, 1, 'should log one message')
      t.match(
        logged[0],
        [/No packages found matching scope query/],
        'should show scope query message',
      )
    })

    await t.test(
      'scope query matches nothing (non-human view)',
      async t => {
        logged.length = 0
        const Command = await mockQueryWithStdout(t)

        const values = {
          scope: '[name="nonexistent"]',
          view: 'json',
        }
        await Command.command({
          positionals: [],
          values,
          options,
          get: (key: string) => (values as any)[key],
        } as unknown as LoadedConfig)

        t.equal(
          logged.length,
          0,
          'should not log message for json view',
        )
      },
    )

    const setupWorkspace = async (t: Test) => {
      const mainManifest = {
        name: 'my-project',
        version: '1.0.0',
      }
      const dir = t.testdir({
        // the query command requires a vlt install
        node_modules: { '.vlt-lock.json': '{}' },
        'package.json': JSON.stringify(mainManifest),
        'vlt.json': JSON.stringify({
          workspaces: { packages: ['./packages/*'] },
        }),
        packages: {
          a: {
            'package.json': JSON.stringify({
              name: 'a',
              version: '1.0.0',
            }),
          },
        },
      })
      t.chdir(dir)
      unload()

      const monorepo = Monorepo.load(dir)
      const graph = new Graph.Graph({
        ...specOptions,
        projectRoot: dir,
        mainManifest,
        monorepo,
      })

      const Command = await t.mockImport<
        typeof import('../../src/commands/query.ts')
      >('../../src/commands/query.ts', {
        ...shared,
        '@vltpkg/graph': t.createMock(Graph, {
          actual: {
            load: () => graph,
          },
          install: () => {},
          uninstall: () => {},
          reify: {},
          ideal: {},
          asDependency: () => {},
        }),
        '@vltpkg/security-archive': {
          SecurityArchive: {
            async start() {
              return {
                ok: false,
                get: () => undefined,
              }
            },
          },
        },
        '../../src/output.ts': { stdout, stderr },
      })

      return {
        Command,
        options: {
          ...sharedOptions,
          projectRoot: dir,
          monorepo,
        },
      }
    }

    await t.test(
      'expect-results with no matching workspaces',
      async t => {
        logged.length = 0
        const { Command, options } = await setupWorkspace(t)
        const values: Record<string, string | string[]> = {
          workspace: ['nonexistent'],
          view: 'human',
          'expect-results': '5',
        }
        await t.rejects(
          Command.command({
            positionals: ['*'],
            values,
            options,
            get: (key: string) => values[key],
          } as unknown as LoadedConfig),
          /Unexpected number of items/,
        )
        t.equal(
          logged.length,
          0,
          'validate before printing a message',
        )
      },
    )

    await t.test('workspace filter matches nothing', async t => {
      logged.length = 0
      const { Command: WorkspaceCmd, options: wsOptions } =
        await setupWorkspace(t)
      const values = {
        workspace: ['nonexistent'],
        view: 'human',
      }
      await WorkspaceCmd.command({
        positionals: [],
        values,
        options: wsOptions,
        get: (key: string) => (values as any)[key],
      } as unknown as LoadedConfig)

      t.equal(logged.length, 1, 'should log one message')
      t.match(
        logged[0],
        [/No matching workspaces found/],
        'should show workspace filter message',
      )
    })

    await t.test(
      'workspace filter matches nothing (non-human view)',
      async t => {
        logged.length = 0

        const { Command: WorkspaceCmd, options: wsOptions } =
          await setupWorkspace(t)
        const values = {
          workspace: ['nonexistent'],
          view: 'count',
        }
        await WorkspaceCmd.command({
          positionals: [],
          values,
          options: wsOptions,
          get: (key: string) => (values as any)[key],
        } as unknown as LoadedConfig)

        t.equal(
          logged.length,
          0,
          'should not log message for count view',
        )
      },
    )

    await t.test(
      'main query matches nothing (with graph)',
      async t => {
        logged.length = 0
        const Command = await mockQueryWithStdout(t)

        const values = {
          view: 'human',
        }
        await Command.command({
          positionals: ['[name="nonexistent"]'],
          values,
          options,
          get: (key: string) => (values as any)[key],
        } as unknown as LoadedConfig)

        t.equal(logged.length, 1, 'should log one message')
        t.match(
          logged[0],
          [/No packages found matching query/],
          'should show main query message',
        )
      },
    )

    await t.test(
      'main query matches nothing (non-human view)',
      async t => {
        logged.length = 0
        const Command = await mockQueryWithStdout(t)

        const values = {
          view: 'json',
        }
        await Command.command({
          positionals: ['[name="nonexistent"]'],
          values,
          options,
          get: (key: string) => (values as any)[key],
        } as unknown as LoadedConfig)

        t.equal(
          logged.length,
          0,
          'should not log message for json view',
        )
      },
    )

    await t.test(
      'expect-results overrides empty result message',
      async t => {
        logged.length = 0
        const Command = await mockQueryWithStdout(t)

        const values = {
          'expect-results': '1',
          view: 'human',
        }
        await t.rejects(
          Command.command({
            positionals: ['[name="nonexistent"]'],
            values,
            options,
            get: (key: string) => (values as any)[key],
          } as unknown as LoadedConfig),
          /Unexpected number of items/,
          'should throw validation error instead of empty message',
        )

        t.equal(logged.length, 0, 'should not log empty message')
      },
    )
  })
})

t.test('markdown counts match the count and json views', async t => {
  const mainManifest = { name: 'counts', version: '1.0.0' }
  const dir = t.testdir({
    node_modules: { '.vlt-lock.json': '{}' },
    'package.json': JSON.stringify(mainManifest),
    'vlt.json': JSON.stringify({
      workspaces: { packages: ['./packages/*'] },
    }),
    packages: {
      w: {
        'package.json': JSON.stringify({
          name: 'w',
          version: '1.0.0',
        }),
      },
    },
  })
  t.chdir(dir)
  unload()
  const monorepo = Monorepo.load(dir)
  const graph = new Graph.Graph({
    projectRoot: dir,
    mainManifest,
    monorepo,
  })
  const root = graph.mainImporter
  const w = [...graph.importers].find(n => n.name === 'w')!
  graph.placePackage(
    root,
    'prod',
    Spec.parse('abbrev2', 'npm:abbrev@^2.0.0'),
    {
      name: 'abbrev',
      version: '2.0.0',
    },
  )
  graph.placePackage(root, 'prod', Spec.parse('old', '^1.0.0'), {
    name: 'old',
    version: '1.0.0',
    deprecated: 'no longer maintained',
  })
  graph.placePackage(root, 'optional', Spec.parse('opt', '^1.0.0'))
  graph.placePackage(w, 'prod', Spec.parse('ms', '^2.0.0'), {
    name: 'ms',
    version: '2.1.3',
  })
  sharedOptions.packageJson.read = () => mainManifest
  const C = await mockQuery(t, { graph })
  const options = { ...sharedOptions, projectRoot: dir, monorepo }
  const edgeCount = (out: string) =>
    Number(/, (\d+) edges?\b/.exec(out)?.[1])

  for (const q of ['*', '#ms']) {
    const { out, res } = await runMarkdown(
      t,
      { positionals: [q], options },
      C,
    )
    t.equal(
      edgeCount(out),
      C.views.count(res),
      `${q}: the count view`,
    )
    const rows = out
      .slice(out.indexOf('```text\n') + 8, out.lastIndexOf('\n```'))
      .split('\n')
      .filter(line => !line.startsWith(' '))
      .map(line => line.split(' ')[0])
    const json = C.views
      .json(res)
      .flatMap(item =>
        item.to ? [`${item.to.name}@${item.to.version}`] : [],
      )
    t.strictSame(new Set(rows), new Set(json), `${q}: the json view`)
  }

  // a dependency on a workspace hides its workspace edge in the human
  // view, while json and count list both
  graph.addEdge('prod', Spec.parse('w', 'workspace:*'), root, w)
  const { out, res } = await runMarkdown(
    t,
    { positionals: ['#w'], options },
    C,
  )
  const highlighted =
    C.views.human(res, { colors: true }).split('\u001b[33m').length -
    1
  t.equal(C.views.count(res), 2)
  t.equal(edgeCount(out), 1, 'the edges the human view highlights')
  t.equal(highlighted, 1)
})

t.test('install validation', async t => {
  const mainManifest = { name: 'my-project', version: '1.0.0' }
  const fixture = {
    'package.json': JSON.stringify(mainManifest),
    'vlt.json': JSON.stringify({}),
  }

  const run = async (
    t: Test,
    dir: string,
    values: Partial<LoadedConfig['values']> & { target?: string },
    positionals: string[] = [],
    globalRoot?: string,
  ) => {
    const Command = await mockQuery(t)
    const packageJson = new PackageJson()
    packageJson.read = () => mainManifest
    return Command.command({
      globalRoot,
      positionals,
      values: { view: 'count', ...values },
      options: { ...sharedOptions, packageJson, projectRoot: dir },
      get: (key: string) => (values as any)[key],
    } as unknown as LoadedConfig)
  }

  await t.test('node_modules not installed by vlt', async t => {
    const dir = t.testdir({ ...fixture, node_modules: { foo: {} } })
    await t.rejects(
      run(t, dir, { view: 'count' }),
      {
        message: `No vlt install found in ${resolve(dir, 'node_modules')}\n\n  run \`vlt install\` to rebuild it before running \`vlt query\``,
        cause: { code: 'EQUERY', path: join(dir, 'node_modules') },
      },
      'should refuse to query a node_modules vlt did not install',
    )
  })

  await t.test('no node_modules at all', async t => {
    const dir = t.testdir(fixture)
    await t.rejects(
      run(t, dir, { view: 'count' }),
      {
        message: `No vlt install found in ${resolve(dir, 'node_modules')}\n\n  run \`vlt install\` before running \`vlt query\``,
        cause: { code: 'EQUERY', path: join(dir, 'node_modules') },
      },
      'should refuse to query a project that was never installed',
    )
  })

  await t.test('global project is exempt', async t => {
    const dir = t.testdir(fixture)
    await t.resolves(run(t, dir, { view: 'count' }, [], dir))
  })

  await t.test('vlt store present', async t => {
    const dir = t.testdir({
      ...fixture,
      node_modules: { '.vlt': {} },
    })
    await t.resolves(
      run(t, dir, { view: 'count' }),
      'should accept a vlt install even without the hidden lockfile',
    )
  })

  await t.test('hidden lockfile present', async t => {
    const dir = t.testdir({
      ...fixture,
      node_modules: { '.vlt-lock.json': '{}' },
    })
    await t.resolves(
      run(t, dir, { view: 'count' }),
      'should accept a dependency-less vlt install',
    )
  })

  await t.test('host context queries are exempt', async t => {
    const dir = t.testdir(fixture)
    for (const values of [
      { target: ':host(local) *' },
      { scope: ':host(local) *' },
    ]) {
      await t.resolves(
        run(t, dir, values as Partial<LoadedConfig['values']>),
        `should not require an install for ${JSON.stringify(values)}`,
      )
    }
    await t.resolves(
      run(t, dir, { view: 'count' }, [':host(local) *']),
      'should not require an install for a positional host query',
    )
  })

  await t.test(
    '--target overrides a positional host query',
    async t => {
      const dir = t.testdir(fixture)
      await t.rejects(
        run(t, dir, { view: 'count', target: '*' }, [
          ':host(local) *',
        ]),
        { cause: { code: 'EQUERY' } },
        'should check the query that actually runs',
      )
    },
  )

  await t.test('real loader over foreign and vlt trees', async t => {
    const fooId = joinDepIDTuple(['registry', '', 'foo@1.0.0'])
    const foo = () => ({
      'package.json': JSON.stringify({
        name: 'foo',
        version: '1.0.0',
      }),
    })
    const dir = t.testdir({
      npm: {
        'package.json': JSON.stringify({
          ...mainManifest,
          dependencies: { foo: '^1.0.0' },
        }),
        'vlt.json': JSON.stringify({}),
        node_modules: { foo: foo() },
      },
      vlt: {
        'package.json': JSON.stringify({
          ...mainManifest,
          dependencies: { foo: '^1.0.0' },
        }),
        'vlt.json': JSON.stringify({}),
        // the walk only follows symlinks into the store, so link foo
        // the way reify does, otherwise it is reported as missing
        node_modules: {
          '.vlt': { [fooId]: { node_modules: { foo: foo() } } },
          foo: t.fixture(
            'symlink',
            join('.vlt', fooId, 'node_modules', 'foo'),
          ),
        },
      },
      projects: {
        other: {
          'package.json': JSON.stringify({
            name: 'other',
            version: '1.0.0',
          }),
          'vlt.json': JSON.stringify({}),
          node_modules: { '.vlt': {} },
        },
      },
    })
    const Command = await t.mockImport<
      typeof import('../../src/commands/query.ts')
    >('../../src/commands/query.ts', shared)
    const hiddenLockfile = (root: string) =>
      join(root, 'node_modules', '.vlt-lock.json')
    const run = (
      root: string,
      positionals: string[],
      values: Record<string, unknown> = {},
    ) => {
      t.chdir(root)
      unload()
      return runCommand(
        {
          positionals,
          values: { view: 'count', ...values } as any,
          options: {
            ['dashboard-root']: [resolve(dir, 'projects')],
            scurry: new PathScurry(root),
            packageJson: new PackageJson(),
            projectRoot: root,
            monorepo: Monorepo.maybeLoad(root),
          },
        },
        Command,
      )
    }

    const npm = resolve(dir, 'npm')
    await t.rejects(
      run(npm, ['*']),
      { cause: { code: 'EQUERY' } },
      'should reject a node_modules installed by another client',
    )
    t.notOk(
      existsSync(hiddenLockfile(npm)),
      'should not write a hidden lockfile on rejection',
    )

    await t.resolves(
      run(npm, [':host(local) *']),
      'host query should be answered from the other project',
    )
    t.notOk(
      existsSync(hiddenLockfile(npm)),
      'walking a foreign node_modules must not write a hidden lockfile',
    )
    await t.rejects(
      run(npm, ['*']),
      { cause: { code: 'EQUERY' } },
      'should still reject after an exempt query ran',
    )

    const vlt = resolve(dir, 'vlt')
    t.equal(
      await run(vlt, ['*']),
      1,
      'should answer from the walk when the store exists',
    )
    t.equal(
      await run(vlt, [':missing']),
      0,
      'should find the dependency linked from the store',
    )
    t.ok(
      existsSync(hiddenLockfile(vlt)),
      'walking a vlt node_modules caches the hidden lockfile',
    )
  })
})
