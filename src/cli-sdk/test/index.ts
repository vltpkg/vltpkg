import { unload } from '@vltpkg/vlt-json'
import { join } from 'node:path'
import type { Test } from 'tap'
import t from 'tap'
import type { LoadedConfig } from '../src/config/index.ts'
import type { Command } from '../src/load-command.ts'
import { setupEnv } from './fixtures/util.ts'

setupEnv(t)

// normalize paths on windows
t.cleanSnapshot = s => s.replace(/\\/g, '/')

// modules `index.ts` loads that do not read the XDG config dir `run()`
// sets per test: handing the already-loaded copies to `t.mockImport`
// stops tap from reloading (and re-instrumenting) their whole import
// graphs on every call. `config/index.ts`, `print-err.ts` and
// `@vltpkg/workspaces` read XDG paths, and `load-command.ts` imports
// the commands, so those stay fresh.
const shared = {
  '@vltpkg/dep-id': await import('@vltpkg/dep-id'),
  '@vltpkg/error-cause': await import('@vltpkg/error-cause'),
  '@vltpkg/output/error': await import('@vltpkg/output/error'),
  '@vltpkg/output/trace': await import('@vltpkg/output/trace'),
  '@vltpkg/package-info': await import('@vltpkg/package-info'),
  '@vltpkg/package-json': await import('@vltpkg/package-json'),
  '@vltpkg/spec': await import('@vltpkg/spec'),
  '@vltpkg/types': await import('@vltpkg/types'),
  'package-json-from-dist': await import('package-json-from-dist'),
  'path-scurry': await import('path-scurry'),
  '../src/markdown.ts': await import('../src/markdown.ts'),
}

export const run = async (
  t: Test,
  {
    argv = [],
    cwd = process.cwd(),
    stderrColor = false,
    mocks = {},
  }: {
    argv?: string[]
    cwd?: string
    /** whether stderr supports color */
    stderrColor?: boolean
    mocks?: Record<string, unknown>
  } = {},
) => {
  // Do not pick up user configs in the home directory
  process.env.XDG_CONFIG_HOME = t.testdirName
  t.intercept(process, 'argv', {
    value: [process.execPath, 'index.ts', ...argv],
  })
  const state = {
    logs: [] as string[],
    config: {} as LoadedConfig,
    command: {} as Command<unknown>,
    error: null as unknown,
    notifications: [] as string[],
    steps: [] as string[],
  }
  t.chdir(cwd)
  const index = await t.mockImport<typeof import('../src/index.ts')>(
    '../src/index.ts',
    {
      ...shared,
      '../src/update-notifier.ts': {
        notifyUpdate: (_: LoadedConfig, version: string) =>
          state.notifications.push(version),
      },
      '../src/mirror-notice.ts': {
        watchMirrorNotice: () => {
          state.steps.push('watch mirror')
          return () => state.steps.push('mirror notice')
        },
      },
      '../src/output.ts': {
        stdout: (v: string) => state.logs.push(v),
        stderr: (v: string) => state.logs.push(v),
        outputCommand: (
          command: Command<unknown>,
          conf: LoadedConfig,
        ) => {
          state.steps.push('command')
          state.command = command
          state.config = conf
        },
        flushAndExit: (code?: number) => process.exit(code),
        supportsColor: () => stderrColor,
      },
      ...mocks,
    },
  )
  unload()
  try {
    await index.default()
  } catch (e) {
    state.error = e
  }
  return state
}

t.test('infer workspace', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({ workspaces: 'src/foo' }),
    src: {
      foo: {
        'package.json': JSON.stringify({ name: '@acme/foo' }),
      },
    },
  })
  t.chdir(join(dir, 'src/foo'))
  const { config, notifications, steps } = await run(t)
  t.strictSame(config.get('workspace'), ['src/foo'])
  t.matchOnly(notifications, [/^\d+\./])
  t.strictSame(
    steps,
    ['watch mirror', 'command', 'mirror notice'],
    'mirror notice watches the command, then prints',
  )
})

t.test('infer workspace from package.json workspaces', async t => {
  // an ordinary npm monorepo: no vlt.json at all. The `.git` entry stops
  // vlt-json's find() from walking up out of the fixture.
  const dir = t.testdir({
    '.git': {},
    'package.json': JSON.stringify({
      name: '@acme/root',
      private: true,
      workspaces: ['packages/*', '!packages/legacy'],
    }),
    packages: {
      foo: { 'package.json': JSON.stringify({ name: '@acme/foo' }) },
      legacy: {
        'package.json': JSON.stringify({ name: '@acme/legacy' }),
      },
    },
  })
  t.chdir(join(dir, 'packages/foo'))
  const { config } = await run(t)
  t.strictSame(config.get('workspace'), ['packages/foo'])
  t.strictSame(
    new Set([...(config.options.monorepo?.names() ?? [])]),
    new Set(['@acme/foo']),
    'the negated workspace is not loaded',
  )
})

t.test('ci ignores package.json workspaces', async t => {
  const dir = t.testdir({
    '.git': {},
    'package.json': JSON.stringify({
      name: '@acme/root',
      workspaces: ['packages/*'],
    }),
    packages: {
      foo: { 'package.json': JSON.stringify({ name: '@acme/foo' }) },
    },
  })
  const cwd = join(dir, 'packages/foo')
  const ci = await run(t, { argv: ['ci'], cwd })
  t.equal(ci.config.get('workspace'), undefined)
  t.equal(ci.config.options.monorepo, undefined)
  const install = await run(t, { argv: ['install'], cwd })
  t.strictSame(install.config.get('workspace'), ['packages/foo'])
  t.intercept(process, 'exit', {
    value: (code: number) => {
      throw new Error(`exit ${code}`)
    },
  })
  const filtered = await run(t, {
    argv: ['ci', '-w', 'packages/foo'],
    cwd: dir,
  })
  t.match(filtered.error, { message: 'exit 1' })
  t.match(
    filtered.logs[0],
    /vlt ci ignores package\.json and pnpm-workspace\.yaml/,
  )
})

t.test('no workspace inferred for the global project', async t => {
  const dir = t.testdir({
    g: {
      packages: {
        'x-ws': {
          'package.json': JSON.stringify({ name: 'x-ws' }),
        },
      },
    },
  })
  const g = join(dir, 'g')
  const { config } = await run(t, {
    argv: ['install', '-g', `--global-dir=${g}`],
    cwd: join(g, 'packages/x-ws'),
  })
  t.equal(config.globalRoot, g)
  t.equal(config.get('workspace'), undefined)
  t.ok(config.options.monorepo?.get('x-ws'))
})

t.test('print version', async t => {
  const { logs, notifications } = await run(t, { argv: ['-v'] })
  t.matchOnly(logs[0], /^\d+\.\d+\.\d+/)
  t.strictSame(notifications, [])
})

t.test('unknown config', async t => {
  let exitCode = 0
  // intercept process.exit to throw so that the test will finish
  // but the run will not continue
  t.intercept(process, 'exit', {
    value: (code: number) => {
      exitCode = code
      if (code !== 0) {
        throw new Error()
      }
    },
  })
  const { error, logs } = await run(t, { argv: ['--unknown'] })
  t.type(error, Error, 'error should be Error')
  t.equal(exitCode, 1, 'exit code')
  t.matchSnapshot(logs.join('\n'))
})

t.test('unknown config with a close match', async t => {
  t.intercept(process, 'exit', {
    value: () => {
      throw new Error()
    },
  })
  const { logs } = await run(t, { argv: ['--registr=x'] })
  t.ok(logs.includes('  Did you mean `--registry`?'))
  t.equal(
    logs.at(-1),
    "  Run 'vlt help' for more information about available options.",
  )
})

t.test('unknown config colors', async t => {
  t.intercept(process, 'exit', {
    value: () => {
      throw new Error()
    },
  })
  const bold = (s: string) => `\x1b[1m${s}\x1b[22m`
  const red = (s: string) => `\x1b[31m${s}\x1b[39m`
  const yellow = (s: string) => `\x1b[33m${s}\x1b[39m`
  const dim = (s: string) => `\x1b[2m${s}\x1b[22m`
  const help =
    "Run 'vlt help' for more information about available options."
  const logs = async (argv: string[], stderrColor = false) =>
    (await run(t, { argv, stderrColor })).logs

  const colored = await logs(['--registr=x'], true)
  t.equal(colored[0], bold(red('✖ Invalid Option Flag')))
  t.ok(
    colored.includes(`  Did you mean \`${yellow('--registry')}\`?`),
    'only the flag is yellow, not its backticks',
  )
  t.equal(colored.at(-1), `  ${dim(help)}`)
  t.ok(
    (await logs(['--access=bogus'], true)).includes(
      `  ${yellow('Field: access')}`,
    ),
    'the field is yellow',
  )

  const plain = [
    '✖ Invalid Option Flag',
    "Unknown option '--registr'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- --registr'",
    '',
    '  Found: --registr=x',
    '  Did you mean `--registry`?',
    '',
    `  ${help}`,
  ]
  t.strictSame(
    await logs(['--registr=x']),
    plain,
    'stderr has no color',
  )
  t.strictSame(await logs(['--registr=x', '--no-color'], true), plain)
  t.strictSame(await logs(['--registr=x', '-C'], true), plain)
  t.strictSame(await logs(['--registr=x', '-c', '-C'], true), plain)
  t.strictSame(
    await logs(['--registr=x', '--', '--color']),
    plain,
    'a --color after -- is a positional',
  )
  t.equal((await logs(['--registr=x', '--color']))[0], colored[0])
  t.equal(
    (await logs(['--registr=x', '-C', '-c']))[0],
    colored[0],
    'the last one wins',
  )
  process.env.VLT_COLOR = '0'
  t.strictSame(
    await logs(['--registr=x'], true),
    plain,
    'VLT_COLOR=0 turns color off, as in the config',
  )
  t.equal((await logs(['--registr=x', '-c']))[0], colored[0])
  process.env.VLT_COLOR = '1'
  t.equal((await logs(['--registr=x']))[0], colored[0])
  t.strictSame(await logs(['--registr=x', '-C']), plain)
  delete process.env.VLT_COLOR

  // no blank line for details that are not there
  const { logs: bare } = await run(t, {
    mocks: {
      '../src/config/index.ts': {
        Config: {
          load: async () => {
            throw new Error('could not serialize value', {
              cause: { code: 'JACKSPEAK' },
            })
          },
        },
      },
    },
  })
  t.strictSame(bare, [
    '✖ Invalid Option Flag',
    'could not serialize value',
    '',
    `  ${help}`,
  ])

  // a config file error is not styled
  const cwd = t.testdir({
    'vlt.json': JSON.stringify({ config: { color: 'foo' } }),
  })
  const { logs: file } = await run(t, { argv: ['--color'], cwd })
  t.match(file[0], /^Problem in Config File /)
  t.notMatch(file.join('\n'), '\x1b[')
})

t.test('invalid option value', async t => {
  let exitCode = 0
  t.intercept(process, 'exit', {
    value: (code: number) => {
      exitCode = code
      if (code !== 0) {
        throw new Error()
      }
    },
  })
  const { error, logs } = await run(t, {
    argv: ['--update-check-interval=0'],
  })
  t.type(error, Error)
  t.equal(exitCode, 1)
  t.strictSame(logs, [
    '✖ Invalid Option Flag',
    'Invalid value provided for --update-check-interval: 0',
    '',
    '  Field: update-check-interval',
    '  Found: 0',
    '',
    "  Run 'vlt help' for more information about available options.",
  ])
})

t.test('invalid option value with fixed values', async t => {
  let exitCode = 0
  t.intercept(process, 'exit', {
    value: (code: number) => {
      exitCode = code
      if (code !== 0) {
        throw new Error()
      }
    },
  })
  const { error, logs } = await run(t, { argv: ['--access=bogus'] })
  t.type(error, Error)
  t.equal(exitCode, 1)
  t.strictSame(logs, [
    '✖ Invalid Option Flag',
    'Invalid value provided for --access: "bogus"',
    '',
    '  Field: access',
    '  Found: bogus',
    '  Valid values: public, restricted',
    '',
    "  Run 'vlt help' for more information about available options.",
  ])
})

t.test('unknown flag in the markdown view', async t => {
  t.intercept(process, 'exit', {
    value: (code: number) => {
      throw new Error(`exit ${code}`)
    },
  })
  const markdown = [
    'Invalid Option Flag',
    "Unknown option '--nope'. To specify a positional argument starting with a '-', place it at the end of the command after '--', as in '-- --nope'",
    '  Found: --nope',
    'Run `vlt help` for usage',
  ]
  const text =
    "  Run 'vlt help' for more information about available options."
  const logs = async (argv: string[]) => {
    const { error, logs } = await run(t, { argv })
    t.match(error, { message: 'exit 1' })
    return logs
  }

  t.strictSame(await logs(['--nope', '--view=markdown']), markdown)
  t.strictSame(await logs(['--nope', '--view', 'agent']), markdown)
  const long = await logs([`--${'x'.repeat(1000)}`, '--view=agent'])
  t.ok(long.every(l => l.length <= 400))
  t.equal(long[1]?.length, 400, 'the message is cut')
  t.equal(long.at(-1), 'Run `vlt help` for usage')
  t.strictSame(await logs(['--access=bogus', '--view=markdown']), [
    'Invalid Option Flag',
    'Invalid value provided for --access: "bogus"',
    '  Field: access',
    '  Found: bogus',
    '  Valid values: public, restricted',
    'Run `vlt help` for usage',
  ])

  const textForm = await logs(['--nope', '--', '--view=markdown'])
  t.equal(textForm.at(-1), text)

  process.env.VLT_VIEW = 'agent'
  t.strictSame(await logs(['--nope']), markdown)
  process.env.VLT_VIEW = 'markdown'
  t.equal((await logs(['--view=json', '--nope'])).at(-1), text)
})

t.test('unknown config in file', async t => {
  let exitCode = 0
  const cwd = t.testdir({
    'vlt.json': JSON.stringify({
      config: {
        asdf: 'foo',
      },
    }),
  })

  // intercept process.exit to throw so that the test will finish
  // but the run will not continue
  t.intercept(process, 'exit', {
    value: (code: number) => {
      exitCode = code
      if (code !== 0) {
        throw new Error()
      }
    },
  })
  const { error, logs } = await run(t, { argv: [], cwd })
  t.ok(error instanceof Error)
  t.equal(exitCode, 1)
  t.matchSnapshot(logs.join('\n'))
})

t.test('invalid config in file', async t => {
  let exitCode = 0
  const cwd = t.testdir({
    'vlt.json': JSON.stringify({
      config: {
        color: 'foo',
      },
    }),
  })

  // intercept process.exit to throw so that the test will finish
  // but the run will not continue
  t.intercept(process, 'exit', {
    value: (code: number) => {
      exitCode = code
      if (code !== 0) {
        throw new Error()
      }
    },
  })
  const { error, logs } = await run(t, { argv: [], cwd })
  t.ok(error instanceof Error)
  t.equal(exitCode, 1)
  t.matchSnapshot(logs.join('\n'))
})

t.test('config error', async t => {
  const cases: [string, string[], Record<string, unknown>][] = [
    ['colliding alias', ['--registries', 'github=https://x/'], {}],
    [
      'reserved registries name',
      [],
      { registries: { 'a~b': 'https://x/' } },
    ],
  ]
  for (const [name, argv, config] of cases) {
    await t.test(name, async t => {
      let exitCode = 0
      const cwd = t.testdir({
        'vlt.json': JSON.stringify({ config }),
        '.git': {},
      })
      t.intercept(process, 'exit', {
        value: (code: number) => {
          exitCode = code
          if (code !== 0) {
            throw new Error()
          }
        },
      })
      const { error, logs } = await run(t, { argv, cwd })
      t.ok(error instanceof Error)
      t.equal(exitCode, 1)
      t.matchSnapshot(logs.join('\n'))
    })
  }

  await t.test('global project cannot be created', async t => {
    let exitCode = 0
    const cwd = t.testdir({ file: '' })
    const g = join(cwd, 'file', 'g')
    t.intercept(process, 'exit', {
      value: (code: number) => {
        exitCode = code
        throw new Error()
      },
    })
    const { logs } = await run(t, {
      argv: ['ls', '-g', `--global-dir=${g}`],
      cwd,
    })
    t.equal(exitCode, 1)
    t.strictSame(logs.slice(0, 3), [
      'Config Error',
      'Could not create the global project',
      `  Found: ${g}`,
    ])
    t.match(logs[3], /^ {2}Cause: /)
    t.equal(logs.length, 4)
  })
})

t.test('valid workspace', async t => {
  const cwd = t.testdir({
    'vlt.json': JSON.stringify({
      workspaces: ['src/foo'],
    }),
    'package.json': JSON.stringify({ name: '@acme/root' }),
    src: {
      foo: {
        'package.json': JSON.stringify({ name: '@acme/foo' }),
      },
    },
  })
  await t.resolves(
    run(t, {
      argv: ['--workspace', 'src/foo'],
      cwd,
    }),
  )
})

t.test('invalid workspace', async t => {
  let exitCode = 0
  const cwd = t.testdir({
    'vlt.json': JSON.stringify({
      workspaces: ['src/foo'],
    }),
    'package.json': JSON.stringify({ name: '@acme/root' }),
    src: {
      foo: {
        'package.json': JSON.stringify({ name: '@acme/foo' }),
      },
    },
  })

  // intercept process.exit to throw so that the test will finish
  // but the run will not continue
  t.intercept(process, 'exit', {
    value: (code: number) => {
      exitCode = code
      if (code !== 0) {
        throw new Error()
      }
    },
  })

  const { error, logs } = await run(t, {
    argv: ['--workspace', 'src/bar'],
    cwd,
  })
  t.ok(error instanceof Error)
  t.equal(exitCode, 1)
  t.matchSnapshot(logs.join('\n'))
})

t.test('invalid workspace - no vlt.json', async t => {
  let exitCode = 0
  const cwd = t.testdir({
    '.git': {},
    'package.json': JSON.stringify({ name: '@acme/root' }),
  })

  // intercept process.exit to throw so that the test will finish
  // but the run will not continue
  t.intercept(process, 'exit', {
    value: (code: number) => {
      exitCode = code
      if (code !== 0) {
        throw new Error()
      }
    },
  })

  const { error, logs } = await run(t, {
    argv: ['--workspace', 'src/bar'],
    cwd,
  })
  t.ok(error instanceof Error)
  t.equal(exitCode, 1)
  t.matchSnapshot(logs.join('\n'))
})

t.test('invalid workspace-group', async t => {
  let exitCode = 0
  const cwd = t.testdir({
    'vlt.json': JSON.stringify({
      workspaces: ['src/foo'],
    }),
  })

  // intercept process.exit to throw so that the test will finish
  // but the run will not continue
  t.intercept(process, 'exit', {
    value: (code: number) => {
      exitCode = code
      if (code !== 0) {
        throw new Error()
      }
    },
  })

  const { error, logs } = await run(t, {
    argv: ['--workspace-group', 'a'],
    cwd,
  })
  t.ok(error instanceof Error)
  t.equal(exitCode, 1)
  t.matchSnapshot(logs.join('\n'))
})

// the `needsRegistry` / `needsNpmRegistry` gates live in
// outputCommand, which is mocked out here. these cover the config
// plumbing that feeds them.
t.test('registry config resolution', async t => {
  t.test('the npm alias when nothing is configured', async t => {
    const cwd = t.testdir({
      'vlt.json': '{}',
      'package.json': JSON.stringify({ name: 'x', version: '1.0.0' }),
    })
    const { error, config } = await run(t, {
      argv: ['ls', '--view=json'],
      cwd,
    })
    t.equal(error, null)
    t.equal(
      config.options.registry,
      'https://registry.vlt.io/upstream/npm/',
    )
  })

  t.test('--registry', async t => {
    const cwd = t.testdir({
      'vlt.json': '{}',
      'package.json': JSON.stringify({ name: 'x', version: '1.0.0' }),
    })
    const { error, config } = await run(t, {
      argv: [
        'ls',
        '--registry=https://registry.npmjs.org/',
        '--view=json',
      ],
      cwd,
    })
    t.equal(error, null)
    t.equal(config.options.registry, 'https://registry.npmjs.org/')
  })

  t.test('vlt.json', async t => {
    const cwd = t.testdir({
      'vlt.json': JSON.stringify({
        config: { registry: 'https://registry.npmjs.org/' },
      }),
      'package.json': JSON.stringify({ name: 'x', version: '1.0.0' }),
    })
    const { error, config } = await run(t, {
      argv: ['ls', '--view=json'],
      cwd,
    })
    t.equal(error, null)
    t.equal(config.options.registry, 'https://registry.npmjs.org/')
  })
})

t.test('vlt registry <alias> <cmd> dispatch', async t => {
  const cwd = t.testdir({
    'vlt.json': JSON.stringify({
      config: { registries: { npm: 'https://npm.example/' } },
    }),
    'package.json': JSON.stringify({ name: 'x', version: '1.0.0' }),
  })
  const { error, config } = await run(t, {
    argv: ['registry', 'npm', 'whoami'],
    cwd,
  })
  t.equal(error, null)
  t.equal(config.command, 'whoami', 'rewrote command to whoami')
  t.strictSame(config.positionals, [], 'consumed alias + subcommand')
  t.equal(
    config.options.registry,
    'https://npm.example/',
    'injected resolved registry',
  )
})

t.test('vlt registry dispatch errors are command errors', async t => {
  const cwd = t.testdir({
    'vlt.json': '{}',
    'package.json': JSON.stringify({ name: 'x', version: '1.0.0' }),
  })
  const { error, config, command, steps } = await run(t, {
    argv: ['registry', 'nope', 'whoami'],
    cwd,
  })
  t.equal(error, null)
  t.equal(config.command, 'registry')
  t.strictSame(steps, ['watch mirror', 'command', 'mirror notice'])
  await t.rejects(command.command(config), {
    message: 'Unknown registry alias: nope',
    cause: { code: 'ECONFIG' },
  })
})

t.test('--exit-code', async t => {
  const listening = () => process.listeners('uncaughtException')
  const before = listening()
  const added = () => listening().filter(fn => !before.includes(fn))
  const code = process.exitCode
  t.teardown(() => {
    process.exitCode = code
    for (const fn of added()) process.off('uncaughtException', fn)
  })
  const cwd = t.testdir({
    'vlt.json': '{}',
    'package.json': JSON.stringify({ name: 'x', version: '1.0.0' }),
  })
  let exit: number | undefined
  t.intercept(process, 'exit', {
    value: (c: number) => {
      exit = c
    },
  })

  const { steps, logs } = await run(t, {
    argv: ['diff', 'lockfile', '--exit-code'],
    cwd,
  })
  t.ok(steps.includes('command'))
  t.equal(process.exitCode, 2, 'a failure until the command says')
  const [uncaught] = added()
  t.type(uncaught, 'function')
  uncaught?.(
    new Error('config file does not parse'),
    'uncaughtException',
  )
  t.equal(exit, 2)
  t.match(logs.at(-1), 'config file does not parse')
  process.exitCode = code
  if (uncaught) process.off('uncaughtException', uncaught)

  for (const argv of [
    ['pkg', '--exit-code'],
    ['diff', '--help', '--exit-code'],
    ['-v', '--exit-code'],
    ['diff', 'lockfile', '--exit-code', '--no-exit-code'],
    ['diff', 'lockfile', '--', '--exit-code'],
  ]) {
    await run(t, { argv, cwd })
    t.equal(process.exitCode, code, argv.join(' '))
    t.strictSame(added(), [], argv.join(' '))
  }
})
