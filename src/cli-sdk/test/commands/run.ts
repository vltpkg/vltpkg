import { resolve } from 'node:path'
import t from 'tap'
import type { Test } from 'tap'
import { command, usage, views } from '../../src/commands/run.ts'
import { scrubTimes, setupEnv } from '../fixtures/util.ts'
import { unload } from '@vltpkg/vlt-json'

setupEnv(t)

// modules `config/index.ts` imports: handing the already-loaded copies
// to `t.mockImport` stops tap from reloading (and re-instrumenting)
// their whole import graphs for every fresh `Config`. `definition.ts`,
// `@vltpkg/vlt-json` and `@vltpkg/workspaces` stay out: they hold the
// loaded config values, vlt.json and workspaces, which each test needs
// fresh.
const shared = {
  '@vltpkg/dep-id': await import('@vltpkg/dep-id'),
  '@vltpkg/error-cause': await import('@vltpkg/error-cause'),
  '@vltpkg/package-info': await import('@vltpkg/package-info'),
  '@vltpkg/package-json': await import('@vltpkg/package-json'),
  '@vltpkg/registry-client/store-root':
    await import('@vltpkg/registry-client/store-root'),
  '@vltpkg/spec': await import('@vltpkg/spec'),
  '@vltpkg/tar/clonefile': await import('@vltpkg/tar/clonefile'),
  '@vltpkg/types': await import('@vltpkg/types'),
  'path-scurry': await import('path-scurry'),
  '../../src/config/merge.ts':
    await import('../../src/config/merge.ts'),
  '../../src/config/merge-layers.ts':
    await import('../../src/config/merge-layers.ts'),
  '../../src/config/spec-aliases.ts':
    await import('../../src/config/spec-aliases.ts'),
  '../../src/global-project.ts':
    await import('../../src/global-project.ts'),
}

const pass = 'node -e "process.exit(0)"'
const fail = 'node -e "process.exit(1)"'

if (process.argv[1] === import.meta.filename) {
  t.matchSnapshot(usage().usage(), 'usage')
}

t.test('run script in a project', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      scripts: {
        hello: pass,
      },
    }),
    'vlt.json': JSON.stringify({ config: {} }),
    '.git': {},
  })
  t.chdir(dir)
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  unload()
  const conf = await Config.load(t.testdirName, ['hello'])
  conf.projectRoot = dir
  const logs = t.capture(console, 'log').args
  const errs = t.capture(console, 'error').args
  const result = await command(conf)
  t.strictSame(result, {
    command: pass,
    args: [],
    cwd: dir,
    stdout: null,
    stderr: null,
    status: 0,
    signal: null,
  })
  t.strictSame(logs(), [])
  t.strictSame(errs(), [])
})

t.test('run script in a single workspace', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({ workspaces: 'src/ws' }),
    src: {
      ws: {
        'package.json': JSON.stringify({
          scripts: {
            hello: pass,
          },
        }),
      },
    },
    '.git': {},
  })
  t.chdir(dir + '/src/ws')
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  unload()
  const conf = await Config.load(t.testdirName, ['hello'])
  conf.values.workspace = ['src/ws']
  conf.projectRoot = dir
  const logs = t.capture(console, 'log').args
  const errs = t.capture(console, 'error').args
  const result = await command(conf)
  t.strictSame(result, {
    command: pass,
    args: [],
    cwd: resolve(dir, 'src/ws'),
    stdout: null,
    stderr: null,
    status: 0,
    signal: null,
  })
  t.strictSame(logs(), [])
  t.strictSame(errs(), [])
})

t.test('run script across several workspaces', async t => {
  const runTest = async (t: Test, { args }: { args: string[] }) => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
      'package.json': '{}',
      src: {
        a: {
          'package.json': JSON.stringify({
            name: 'a',
            scripts: {
              hello: pass,
            },
          }),
        },
        b: {
          'package.json': JSON.stringify({
            name: 'b',
            scripts: {
              hello: pass,
            },
          }),
        },
      },
      '.git': {},
    })
    t.chdir(dir)

    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    unload()
    const conf = await Config.load(t.testdirName, [
      'hello',
      ...args,
      '--view=human',
    ])
    t.equal(conf.projectRoot, dir)
    const logs = t.capture(console, 'log').args
    const errs = t.capture(console, 'error').args

    const result = await command(conf)
    t.strictSame(result, {
      'src/a': {
        command: pass,
        args: [],
        cwd: resolve(dir, 'src/a'),
        status: 0,
        signal: null,
        stdout: '',
        stderr: '',
      },
      'src/b': {
        command: pass,
        args: [],
        cwd: resolve(dir, 'src/b'),
        status: 0,
        signal: null,
        stdout: '',
        stderr: '',
      },
    })
    t.strictSame(
      new Set(scrubTimes(logs())),
      new Set([
        ['src/a  ✓ hello (T)'],
        ['src/b  ✓ hello (T)'],
        ['\n2 tasks · T total'],
      ]),
    )
    t.strictSame(new Set(errs()), new Set())
  }

  t.test('with workspaces', async t => {
    await runTest(t, { args: ['-w', 'src/a', '-w', 'src/b'] })
  })

  t.test('with scope', async t => {
    await runTest(t, {
      args: ['--scope', ':workspace#a, :workspace#b'],
    })
  })
})

t.test('runs --scope targets in dependency order', async t => {
  const runTest = async (t: Test, { args }: { args: string[] }) => {
    const ws = (name: string, dep?: string) => ({
      'package.json': JSON.stringify({
        name,
        version: '1.0.0',
        ...(dep && { dependencies: { [dep]: 'workspace:*' } }),
        scripts: { hello: pass },
      }),
    })
    const dir = t.testdir({
      'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
      'package.json': '{}',
      src: { a: ws('a', 'b'), b: ws('b', 'c'), c: ws('c') },
      '.git': {},
    })
    t.chdir(dir)

    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    unload()
    const conf = await Config.load(t.testdirName, [
      'hello',
      ...args,
      '--view=human',
    ])
    const logs = t.capture(console, 'log').args
    const result = await command(conf)
    t.strictSame(Object.keys(result), ['src/c', 'src/b', 'src/a'])
    t.strictSame(scrubTimes(logs()), [
      ['src/c  ✓ hello (T)'],
      ['src/b  ✓ hello (T)'],
      ['src/a  ✓ hello (T)'],
      ['\n3 tasks · T total'],
    ])
  }

  t.test('with scope', async t => {
    await runTest(t, {
      args: ['--scope', ':workspace#a, :workspace#b, :workspace#c'],
    })
  })

  t.test('with workspaces', async t => {
    await runTest(t, {
      args: ['-w', 'src/a', '-w', 'src/b', '-w', 'src/c'],
    })
  })
})

t.test('run script across workspaces with some missing', async t => {
  const runTest = async (t: Test, { args }: { args: string[] }) => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
      'package.json': '{}',
      src: {
        a: {
          'package.json': JSON.stringify({
            name: 'a',
            scripts: {
              hello: pass,
            },
          }),
        },
        b: {
          'package.json': JSON.stringify({
            name: 'b',
            scripts: {
              missing: pass,
            },
          }),
        },
      },
      '.git': {},
    })
    t.chdir(dir)

    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    unload()
    const conf = await Config.load(t.testdirName, [
      'hello',
      ...args,
      '--view=human',
    ])
    t.equal(conf.projectRoot, dir)
    const logs = t.capture(console, 'log').args
    const errs = t.capture(console, 'error').args

    const result = await command(conf)
    t.strictSame(result, {
      'src/a': {
        command: pass,
        args: [],
        cwd: resolve(dir, 'src/a'),
        status: 0,
        signal: null,
        stdout: '',
        stderr: '',
      },
    })
    t.strictSame(scrubTimes(logs()), [
      ['src/a  ✓ hello (T)'],
      ['\n1 task · T total'],
    ])
    t.strictSame(new Set(errs()), new Set())
  }

  t.test('with workspaces', async t => {
    await runTest(t, { args: ['-w', 'src/a', '-w', 'src/b'] })
  })

  t.test('with scope', async t => {
    await runTest(t, {
      args: ['--scope', ':workspace#a, :workspace#b'],
    })
  })
})

t.test('run script across no workspaces', async t => {
  const runTest = async (t: Test, { args }: { args: string[] }) => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
      'package.json': '{}',
      src: {
        a: {
          'package.json': JSON.stringify({
            name: 'a',
            scripts: {
              hello: pass,
            },
          }),
        },
        b: {
          'package.json': JSON.stringify({
            name: 'b',
            scripts: {
              hello: pass,
            },
          }),
        },
      },
      '.git': {},
    })
    t.chdir(dir)
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    unload()
    const conf = await Config.load(t.testdirName, ['hello', ...args])
    conf.projectRoot = dir
    const logs = t.capture(console, 'log').args
    const errs = t.capture(console, 'error').args
    if (args.includes('--scope')) {
      await t.rejects(command(conf), {
        message: 'no matching nodes found for query',
        cause: { found: ':workspace#c' },
      })
    } else {
      await t.rejects(command(conf), {
        message: 'no matching workspaces found',
      })
    }
    t.strictSame(logs(), [])
    t.strictSame(errs(), [])
  }

  t.test('with workspaces', async t => {
    await runTest(t, { args: ['-w', 'src/c'] })
  })

  t.test('with scope', async t => {
    await runTest(t, { args: ['--scope', ':workspace#c'] })
  })
})

t.test('one ws fails, with bail', async t => {
  const { exitCode } = process
  const dir = t.testdir({
    'vlt.json': JSON.stringify({
      workspaces: 'src/*',
      config: {
        recursive: true,
        bail: true,
      },
    }),
    src: {
      a: {
        'package.json': JSON.stringify({
          scripts: {
            hello: fail,
          },
        }),
      },
      b: {
        'package.json': JSON.stringify({
          scripts: {
            hello: pass,
          },
        }),
      },
    },
    '.git': {},
  })
  t.chdir(dir)
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  unload()
  const conf = await Config.load(t.testdirName, ['hello'])
  conf.values['workspace-group'] = ['packages']
  conf.values.view = 'human'
  conf.projectRoot = dir
  const logs = t.capture(console, 'log').args
  const errs = t.capture(console, 'error').args
  await t.rejects(command(conf), {
    message: 'failed graph traversal',
    cause: {
      code: 'GRAPHRUN_TRAVERSAL',
      cause: {
        message: 'command failed',
        cause: {
          command: 'node -e "process.exit(1)"',
          args: [],
          cwd: resolve(dir, 'src/a'),
          status: 1,
          signal: null,
          stdout: '',
          stderr: '',
        },
      },
    },
  })

  // src/b runs in parallel, so it may or may not have been printed,
  // but bailing rejects before the summary line
  const lines = scrubTimes(logs())
  t.match(
    new Set(lines),
    new Set([['src/a  ✗ hello (T)  exit code 1']]),
  )
  t.notOk(lines.some(([line]) => String(line).includes(' total')))
  t.strictSame(new Set(errs()), new Set())
  t.equal(process.exitCode, exitCode || 1)
  process.exitCode = exitCode
})

t.test('one ws fails, without bail', async t => {
  const { exitCode } = process
  const dir = t.testdir({
    'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
    src: {
      a: {
        'package.json': JSON.stringify({
          scripts: {
            hello: fail,
          },
        }),
      },
      b: {
        'package.json': JSON.stringify({
          scripts: {
            hello: pass,
          },
        }),
      },
    },
    '.git': {},
  })
  t.chdir(dir)
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  unload()
  const conf = await Config.load(t.testdirName, ['hello'])
  conf.values.bail = false
  conf.values.view = 'human'
  conf.values.recursive = true
  conf.projectRoot = dir
  const logs = t.capture(console, 'log').args
  const errs = t.capture(console, 'error').args
  const result = await command(conf)
  t.strictSame(result, {
    'src/b': {
      command: pass,
      args: [],
      cwd: resolve(dir, 'src/b'),
      status: 0,
      signal: null,
      stdout: '',
      stderr: '',
    },
    'src/a': {
      command: fail,
      args: [],
      cwd: resolve(dir, 'src/a'),
      status: 1,
      signal: null,
      stdout: '',
      stderr: '',
    },
  })
  t.strictSame(
    new Set(scrubTimes(logs())),
    new Set([
      ['src/a  ✗ hello (T)  exit code 1'],
      ['src/b  ✓ hello (T)'],
      ['\n2 tasks · 1 failed · T total'],
    ]),
  )
  t.strictSame(new Set(errs()), new Set())
  t.equal(process.exitCode, exitCode || 1)
  process.exitCode = exitCode
})

t.test('one ws fails, without bail, json view', async t => {
  const { exitCode } = process
  t.teardown(() => {
    process.exitCode = exitCode
  })
  const dir = t.testdir({
    'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
    src: {
      a: {
        'package.json': JSON.stringify({
          scripts: {
            hello: fail,
          },
        }),
      },
      b: {
        'package.json': JSON.stringify({
          scripts: {
            hello: pass,
          },
        }),
      },
    },
    '.git': {},
  })
  t.chdir(dir)
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  unload()
  const conf = await Config.load(t.testdirName, ['hello'])
  conf.values.bail = false
  conf.values.view = 'json'
  conf.values.recursive = true
  conf.projectRoot = dir
  const logs = t.capture(console, 'log').args
  process.exitCode = 0
  const result = await command(conf)
  t.match(result, {
    'src/a': { status: 1 },
    'src/b': { status: 0 },
  })
  // results are printed by the json view at the end
  t.strictSame(logs(), [])
  t.equal(process.exitCode, 1)
})

t.test(
  'if-present with missing script in single project',
  async t => {
    const dir = t.testdir({
      'package.json': JSON.stringify({
        scripts: {
          hello: pass,
        },
      }),
      'vlt.json': JSON.stringify({ config: {} }),
      '.git': {},
    })
    t.chdir(dir)
    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    unload()
    const conf = await Config.load(t.testdirName, [
      'goodbye',
      '--if-present',
    ])
    conf.projectRoot = dir
    const logs = t.capture(console, 'log').args
    const errs = t.capture(console, 'error').args
    const result = await command(conf)
    t.strictSame(result, {
      command: '',
      args: [],
      cwd: dir,
      status: 0,
      signal: null,
      stdout: null,
      stderr: null,
    })
    t.strictSame(logs(), [])
    t.strictSame(errs(), [])
  },
)

t.test(
  'if-present with no matching scripts across workspaces',
  async t => {
    const runTest = async (t: Test, { args }: { args: string[] }) => {
      const dir = t.testdir({
        'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
        'package.json': '{}',
        src: {
          a: {
            'package.json': JSON.stringify({
              name: 'a',
              scripts: {
                hello: pass,
              },
            }),
          },
          b: {
            'package.json': JSON.stringify({
              name: 'b',
              scripts: {
                hello: pass,
              },
            }),
          },
        },
        '.git': {},
      })
      t.chdir(dir)

      const { Config } = await t.mockImport<
        typeof import('../../src/config/index.ts')
      >('../../src/config/index.ts', shared)
      unload()
      const conf = await Config.load(t.testdirName, [
        'goodbye',
        ...args,
        '--view=human',
      ])
      t.equal(conf.projectRoot, dir)
      const logs = t.capture(console, 'log').args
      const errs = t.capture(console, 'error').args

      const result = await command(conf)
      t.strictSame(result, {})
      t.strictSame(logs(), [])
      t.strictSame(errs(), [])
    }

    t.test('with workspaces', async t => {
      await runTest(t, {
        args: ['-w', 'src/a', '-w', 'src/b'],
      })
    })

    t.test('with scope', async t => {
      await runTest(t, {
        args: ['--scope', ':workspace#a, :workspace#b'],
      })
    })
  },
)

t.test('show scripts if no event specified', async t => {
  const dir = t.testdir({
    'package.json': JSON.stringify({
      scripts: {
        hello: pass,
      },
    }),
    'vlt.json': JSON.stringify({ config: {} }),
    '.git': {},
  })
  t.chdir(dir)
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  unload()
  const conf = await Config.load(t.testdirName, [])
  conf.projectRoot = dir
  conf.values.recursive = false
  conf.values.workspace = undefined
  conf.values.view = 'human'
  conf.values['workspace-group'] = undefined
  const logs = t.capture(console, 'log').args
  const errs = t.capture(console, 'error').args
  const result = await command(conf)
  t.strictSame(result, {
    hello: 'node -e "process.exit(0)"',
  })
  t.strictSame(logs(), [])
  t.strictSame(errs(), [])
})

t.test('show scripts if no event specified, single ws', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({ workspaces: 'src/ws' }),
    src: {
      ws: {
        'package.json': JSON.stringify({
          scripts: {
            hello: pass,
          },
        }),
      },
    },
    '.git': {},
  })
  t.chdir(dir + '/src/ws')
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  unload()
  const conf = await Config.load(t.testdirName, [])
  conf.projectRoot = dir
  conf.values.workspace = ['src/ws']
  conf.projectRoot = dir
  const logs = t.capture(console, 'log').args
  const errs = t.capture(console, 'error').args
  const result = await command(conf)
  t.strictSame(result, {
    hello: 'node -e "process.exit(0)"',
  })
  t.strictSame(logs(), [])
  views.human(result)
  t.strictSame(logs(), [
    ['Scripts available:', { hello: 'node -e "process.exit(0)"' }],
  ])
  t.strictSame(errs(), [])
})

t.test('show scripts across several workspaces', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
    src: {
      a: {
        'package.json': JSON.stringify({
          scripts: {
            hello: pass,
          },
        }),
      },
      b: {
        'package.json': JSON.stringify({
          scripts: {
            hello: pass,
          },
        }),
      },
    },
    '.git': {},
  })
  t.chdir(dir)
  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  unload()
  const conf = await Config.load(t.testdirName, [])
  conf.values.workspace = ['src/a', 'src/b']
  conf.values.view = 'human'
  conf.projectRoot = dir
  const logs = t.capture(console, 'log').args
  const errs = t.capture(console, 'error').args
  const result = await command(conf)
  t.strictSame(result, {
    'src/b': { hello: 'node -e "process.exit(0)"' },
    'src/a': { hello: 'node -e "process.exit(0)"' },
  })
  t.strictSame(logs(), [])
  views.human(result)
  t.strictSame(
    new Set(logs()),
    new Set([
      ['Scripts available:'],
      ['src/b', { hello: 'node -e "process.exit(0)"' }],
      ['src/a', { hello: 'node -e "process.exit(0)"' }],
    ]),
  )
  t.strictSame(errs(), [])
})

t.test(
  'options after script name are extracted (CLI-style args)',
  async t => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
      }),
      src: {
        a: {
          'package.json': JSON.stringify({
            name: 'a',
            version: '1.0.0',
            scripts: {
              hello: pass,
            },
          }),
        },
        b: {
          'package.json': JSON.stringify({
            name: 'b',
            version: '1.0.0',
            scripts: {
              hello: pass,
            },
          }),
        },
      },
      '.git': {},
    })
    t.chdir(dir)

    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    unload()

    // Simulate: vlt run hello --scope ":workspace#a, :workspace#b"
    const conf = await Config.load(t.testdirName, [
      'run',
      'hello',
      '--scope',
      ':workspace#a, :workspace#b',
      '--view=human',
    ])
    t.equal(conf.command, 'run')
    t.equal(conf.positionals[0], 'hello')

    const logs = t.capture(console, 'log').args
    const errs = t.capture(console, 'error').args
    const result = await command(conf)

    // Should have run in both workspaces
    t.strictSame(result, {
      'src/a': {
        command: pass,
        args: [],
        cwd: resolve(dir, 'src/a'),
        status: 0,
        signal: null,
        stdout: '',
        stderr: '',
      },
      'src/b': {
        command: pass,
        args: [],
        cwd: resolve(dir, 'src/b'),
        status: 0,
        signal: null,
        stdout: '',
        stderr: '',
      },
    })
    t.strictSame(
      new Set(scrubTimes(logs())),
      new Set([
        ['src/a  ✓ hello (T)'],
        ['src/b  ✓ hello (T)'],
        ['\n2 tasks · T total'],
      ]),
    )
    t.strictSame(new Set(errs()), new Set())
  },
)

t.test(
  'workspace option after script name (CLI-style args)',
  async t => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
      }),
      src: {
        a: {
          'package.json': JSON.stringify({
            name: 'a',
            version: '1.0.0',
            scripts: {
              hello: pass,
            },
          }),
        },
        b: {
          'package.json': JSON.stringify({
            name: 'b',
            version: '1.0.0',
            scripts: {
              hello: pass,
            },
          }),
        },
      },
      '.git': {},
    })
    t.chdir(dir)

    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    unload()

    // Simulate: vlt run hello -w src/a
    const conf = await Config.load(t.testdirName, [
      'run',
      'hello',
      '-w',
      'src/a',
      '--view=human',
    ])
    t.equal(conf.command, 'run')

    const logs = t.capture(console, 'log').args
    const result = await command(conf)

    // Should only run in workspace 'a'
    t.strictSame(result, {
      command: pass,
      args: [],
      cwd: resolve(dir, 'src/a'),
      stdout: null,
      stderr: null,
      status: 0,
      signal: null,
    })
    t.strictSame(logs(), [])
  },
)

t.test(
  'root script missing but workspace has it with --scope',
  async t => {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
      }),
      src: {
        myapp: {
          'package.json': JSON.stringify({
            name: 'myapp',
            version: '1.0.0',
            scripts: {
              test: pass,
            },
          }),
        },
      },
      '.git': {},
    })
    t.chdir(dir)

    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    unload()

    // Simulate: vlt run test --scope=":workspace"
    const conf = await Config.load(t.testdirName, [
      'run',
      'test',
      '--scope=:workspace',
      '--view=human',
    ])
    t.equal(conf.command, 'run')

    const logs = t.capture(console, 'log').args
    const result = await command(conf)

    t.strictSame(result, {
      command: pass,
      args: [],
      cwd: resolve(dir, 'src/myapp'),
      stdout: null,
      stderr: null,
      status: 0,
      signal: null,
    })
    t.strictSame(logs(), [])
  },
)

t.test('boolean option after script name (--recursive)', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
    'package.json': JSON.stringify({
      name: 'root',
      version: '1.0.0',
    }),
    src: {
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.0.0',
          scripts: {
            hello: pass,
          },
        }),
      },
    },
    '.git': {},
  })
  t.chdir(dir)

  const { Config } = await t.mockImport<
    typeof import('../../src/config/index.ts')
  >('../../src/config/index.ts', shared)
  unload()

  // Simulate: vlt run hello --recursive --view=human
  const conf = await Config.load(t.testdirName, [
    'run',
    'hello',
    '--recursive',
    '--view=human',
  ])
  t.equal(conf.command, 'run')

  const logs = t.capture(console, 'log').args
  const result = await command(conf)

  // Should run in workspace 'a' (recursive across all workspaces)
  t.strictSame(result, {
    command: pass,
    args: [],
    cwd: resolve(dir, 'src/a'),
    stdout: null,
    stderr: null,
    status: 0,
    signal: null,
  })
  t.strictSame(logs(), [])
})

t.test(
  '-- terminator forwards remaining args to script unchanged',
  async t => {
    // Use a script that accepts arbitrary args without failing
    const passWithArgs = 'node -e "process.exitCode = 0" --'
    const dir = t.testdir({
      'vlt.json': JSON.stringify({}),
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
        scripts: {
          hello: passWithArgs,
        },
      }),
      '.git': {},
    })
    t.chdir(dir)

    const { Config } = await t.mockImport<
      typeof import('../../src/config/index.ts')
    >('../../src/config/index.ts', shared)
    unload()

    // Simulate: vlt run hello --view=human -- --bail --scope foo
    // Everything after `--` should be forwarded to the script
    // unchanged, even when those tokens collide with vlt option
    // names. The `--` itself is consumed (POSIX convention).
    const conf = await Config.load(t.testdirName, [
      'run',
      'hello',
      '--view=human',
      '--',
      '--bail',
      '--scope',
      'foo',
    ])
    t.equal(conf.command, 'run')
    // vlt options past `--` must not be captured into config
    // (scope has no default, so it should remain unset)
    t.equal(conf.get('scope'), undefined)

    const logs = t.capture(console, 'log').args
    const result = await command(conf)

    t.strictSame(result, {
      command: passWithArgs,
      args: ['--bail', '--scope', 'foo'],
      cwd: dir,
      stdout: null,
      stderr: null,
      status: 0,
      signal: null,
    })
    t.strictSame(logs(), [])
  },
)
