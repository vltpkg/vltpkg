import t from 'tap'
import type { Test } from 'tap'
import './commands/exec-local.ts'
import './commands/run-exec.ts'
import './commands/run.ts'

import { error } from '@vltpkg/error-cause'
import type { RunResult } from '@vltpkg/run'
import { exec, execFG } from '@vltpkg/run'
import type { Monorepo } from '@vltpkg/workspaces'
import type { LoadedConfig } from '../src/config/index.ts'
import { command as runCommand } from '../src/commands/run.ts'
import { ExecCommand, views } from '../src/exec-command.ts'
import type { RunnerOptions, ScriptSet } from '../src/exec-command.ts'
import { reportedOutput } from '../src/print-err.ts'
import { checkMarkdown } from './fixtures/markdown-check.ts'
import { basename, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { unload } from '@vltpkg/vlt-json'

t.test('basic', t => {
  const e = new ExecCommand(
    {
      projectRoot: t.testdirName,
      positionals: [],
      get() {},
      options: {
        packageJson: {
          read: () => ({}),
        },
      },
      values: {},
    } as unknown as LoadedConfig,
    exec,
    execFG,
  )

  t.equal(e.defaultArg0(), e.interactiveShell())
  t.equal(e.fgArg()?.['script-shell'], false)
  t.throws(() =>
    (e as typeof e & { monorepo: Monorepo }).noArgsMulti(),
  )
  t.equal(e.view, 'human')
  t.end()
})

t.test('with view', t => {
  const e = new ExecCommand(
    {
      projectRoot: t.testdirName,
      positionals: [],
      get() {},
      options: {
        packageJson: {
          read: () => ({}),
        },
      },
      values: {
        view: 'inspect',
      },
    } as unknown as LoadedConfig,
    exec,
    execFG,
  )
  t.equal(e.view, 'inspect')
  // nothing is printed, but a failure still sets the exit code
  const { exitCode } = process
  process.exitCode = 0
  const result = (status: number) =>
    ({ status, signal: null }) as unknown as RunResult
  t.equal(e.printResult('path', result(0), 0), undefined)
  t.equal(process.exitCode, 0)
  t.equal(e.printResult('path', result(2), 0), undefined)
  t.equal(process.exitCode, 2)
  process.exitCode = exitCode
  t.end()
})

t.test('printResult multi-workspace formatting', t => {
  const { exitCode } = process
  const logs = t.capture(console, 'log').args
  const e = new ExecCommand(
    {
      projectRoot: t.testdirName,
      positionals: ['build'],
      get() {},
      options: {
        packageJson: {
          read: () => ({}),
        },
      },
      values: {},
    } as unknown as LoadedConfig,
    exec,
    execFG,
  )
  const result = (r: Partial<RunResult> = {}) =>
    ({
      command: 'tsc',
      args: [],
      cwd: '/tmp',
      stdout: '',
      stderr: '',
      status: 0,
      signal: null,
      ...r,
    }) as RunResult

  for (const [elapsed, time] of [
    [12.4, '12ms'],
    [999.6, '1.0s'],
    [3100, '3.1s'],
    [59_960, '1m 0.0s'],
    [125_300, '2m 5.3s'],
  ] as const) {
    e.printResult('packages/ui', result(), elapsed)
    t.strictSame(logs(), [[`packages/ui  ✓ build (${time})`]], time)
  }

  e.printResult(
    'packages/api',
    result({ status: null, signal: 'SIGTERM' }),
    500,
  )
  t.strictSame(logs(), [
    ['packages/api  ✗ build (500ms)  signal SIGTERM'],
  ])
  process.exitCode = exitCode
  t.end()
})

t.test('getCwd', async t => {
  // fallback to process.cwd() when no nodes/monorepo
  // This matches npx behavior and is required for tools like node-gyp
  // that must run in the directory where they were invoked
  {
    const e = new ExecCommand(
      {
        projectRoot: t.testdirName,
        positionals: [],
        get() {},
        options: {
          packageJson: {
            read: () => ({}),
          },
        },
        values: {},
      } as unknown as LoadedConfig,
      (async () => ({})) as any,
      (async () => ({})) as any,
    )
    t.equal(e.getCwd(), process.cwd())
  }

  // when nodes are selected via --scope, cwd is the first node absolute path
  {
    const dir = t.testdir({
      'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
      'package.json': '{}',
      src: {
        a: { 'package.json': JSON.stringify({ name: 'a' }) },
        b: { 'package.json': JSON.stringify({ name: 'b' }) },
      },
      '.git': {},
    })
    t.chdir(dir)
    const { Config } = await t.mockImport<
      typeof import('../src/config/index.ts')
    >('../src/config/index.ts')
    unload()
    const conf = await Config.load(t.testdirName, [])
    conf.projectRoot = dir
    conf.values.scope = ':workspace#a'
    const dummyBG = (async () => ({
      command: 'x',
      args: [],
      cwd: dir,
      stdout: null,
      stderr: null,
      status: 0,
      signal: null,
    })) as any
    const dummyFG = dummyBG
    const e = new ExecCommand(conf, dummyBG, dummyFG)
    await e.run()
    t.equal(e.getCwd(), resolve(dir, 'src/a'))
  }
})

t.test('a failed workspace aborts the others', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
    'package.json': '{}',
    src: {
      a: { 'package.json': JSON.stringify({ name: 'a' }) },
      b: { 'package.json': JSON.stringify({ name: 'b' }) },
    },
    '.git': {},
  })
  t.chdir(dir)
  const { Config } = await t.mockImport<
    typeof import('../src/config/index.ts')
  >('../src/config/index.ts')
  unload()
  const conf = await Config.load(t.testdirName, ['exec', 'x'])
  conf.projectRoot = dir
  conf.values.recursive = true
  const signals = new Map<string, AbortSignal | undefined>()
  const bg = (async ({ cwd, signal }: RunnerOptions) => {
    signals.set(cwd, signal)
    if (cwd === resolve(dir, 'src/a')) {
      // b is running by now
      await delay(50)
      throw new Error('a failed')
    }
    await new Promise(r => signal?.addEventListener('abort', r))
    throw new Error('aborted')
  }) as any
  const e = new ExecCommand(conf, bg, bg)
  await t.rejects(e.run(), {
    cause: { cause: { message: 'a failed' } },
  })
  t.equal(signals.get(resolve(dir, 'src/b'))?.aborted, true)
})

t.test('--scope targets run in dependency order', async t => {
  const dir = t.testdir({
    'vlt.json': JSON.stringify({ workspaces: 'src/*' }),
    'package.json': JSON.stringify({ name: 'root' }),
    src: {
      a: {
        'package.json': JSON.stringify({
          name: 'a',
          version: '1.0.0',
          dependencies: { b: 'workspace:*' },
        }),
      },
      b: {
        'package.json': JSON.stringify({
          name: 'b',
          version: '1.0.0',
        }),
      },
    },
    '.git': {},
  })
  t.chdir(dir)
  const { Config } = await t.mockImport<
    typeof import('../src/config/index.ts')
  >('../src/config/index.ts')
  unload()
  const conf = await Config.load(t.testdirName, ['run', 'hello'])
  conf.projectRoot = dir
  conf.values.scope = ':workspace#a, :workspace#b'
  conf.values.view = 'json'
  const cwds: string[] = []
  const dummyBG = (async ({ cwd }: { cwd: string }) => {
    cwds.push(cwd)
    return {
      command: 'hello',
      args: [],
      cwd,
      stdout: '',
      stderr: '',
      status: 0,
      signal: null,
    }
  }) as unknown as typeof exec
  const e = new ExecCommand(conf, dummyBG, execFG)
  const result = await e.run()
  t.strictSame(cwds, [resolve(dir, 'src/b'), resolve(dir, 'src/a')])
  t.strictSame(Object.keys(result), ['src/b', 'src/a'])
  t.strictSame(
    e.getTargets().map(t => t.label),
    ['src/b', 'src/a'],
  )
})

const runResult = (
  cwd: string,
  r: Partial<RunResult> = {},
): RunResult => ({
  command: 'tap',
  args: [],
  cwd,
  stdout: '',
  stderr: '',
  status: 0,
  signal: null,
  ...r,
})

// three workspaces, src/a to src/c, run with --recursive
const markdownConf = async (
  t: Test,
  argv: string[],
  values: { bail?: boolean } = {},
) => {
  const { exitCode } = process
  t.teardown(() => {
    process.exitCode = exitCode
  })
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
          scripts: { test: 'tap' },
        }),
      },
      b: {
        'package.json': JSON.stringify({
          name: 'b',
          scripts: { build: 'tsc', test: 'tap' },
        }),
      },
      c: { 'package.json': JSON.stringify({ name: 'c' }) },
    },
    '.git': {},
  })
  t.chdir(dir)
  const { Config } = await t.mockImport<
    typeof import('../src/config/index.ts')
  >('../src/config/index.ts')
  unload()
  const conf = await Config.load(t.testdirName, argv)
  conf.projectRoot = dir
  conf.values.recursive = true
  Object.assign(conf.values, { view: 'markdown', ...values })
  return conf
}

t.test('markdown view, one target', async t => {
  const { exitCode } = process
  t.teardown(() => {
    process.exitCode = exitCode
  })
  const conf = (view: string) =>
    ({
      projectRoot: t.testdirName,
      positionals: ['build'],
      get() {},
      options: { packageJson: { read: () => ({}) } },
      values: { view },
    }) as unknown as LoadedConfig
  const human = new ExecCommand(conf('human'), exec, execFG)
  t.notOk('color' in (human.fgArg() ?? {}), 'no color key in human')

  const args: RunnerOptions[] = []
  const fg = async (arg: RunnerOptions) => {
    args.push(arg)
    return { ...runResult(arg.cwd), stdout: null, stderr: null }
  }
  const e = new ExecCommand(conf('markdown'), exec, fg)
  t.equal(e.view, 'markdown')
  t.equal(e.fgArg()?.color, false)
  const logs = t.capture(console, 'log').args
  const result = await e.run()
  t.equal(args[0]?.color, false, 'child not forced into colour')
  t.strictSame(logs(), [], 'nothing printed')
  t.equal(views.markdown(result), undefined)
})

t.test('markdown view, no script', async t => {
  t.test('one target', async t => {
    let scripts: ScriptSet = { build: 'tsc', test: 'tap' }
    class Scripts extends ExecCommand<typeof exec, typeof execFG> {
      defaultArg0() {
        return undefined
      }
      noArgsSingle() {
        return scripts
      }
    }
    const conf = {
      projectRoot: t.testdirName,
      positionals: [],
      get() {},
      options: {
        packageJson: {
          maybeRead: () => ({ name: 'x', version: '1.0.0' }),
        },
      },
      values: { view: 'markdown' },
    } as unknown as LoadedConfig
    const out = views.markdown(
      await new Scripts(conf, exec, execFG).run(),
    )
    t.equal(
      out,
      'x@1.0.0: 2 scripts\n\n```text\nbuild: tsc\ntest: tap\n```',
    )
    checkMarkdown(t, String(out))
    scripts = {}
    t.equal(
      views.markdown(await new Scripts(conf, exec, execFG).run()),
      'x@1.0.0: 0 scripts',
    )
    t.equal(
      views.markdown({ build: 'tsc' }),
      '1 script\n\n```text\nbuild: tsc\n```',
      'no project without a context',
    )
  })

  t.test('several targets', async t => {
    const conf = await markdownConf(t, ['run'])
    const out = views.markdown(await runCommand(conf))
    t.equal(
      out,
      [
        'root@1.0.0: 3 scripts in 2 packages',
        '',
        '```text',
        'src/a:',
        '  test: tap',
        'src/b:',
        '  build: tsc',
        '  test: tap',
        '```',
      ].join('\n'),
    )
    checkMarkdown(t, String(out))
  })
})

t.test('markdown view, --no-bail report', async t => {
  t.test('one failed task', async t => {
    const conf = await markdownConf(t, ['run', 'test'], {
      bail: false,
    })
    const outputs: Record<string, Partial<RunResult>> = {
      b: {
        status: 3,
        stdout: '1 test failed: expected 2, got 3\n',
        stderr: 'AssertionError in b.test.js\n',
      },
    }
    const bg = async ({ cwd }: RunnerOptions) =>
      runResult(cwd, outputs[basename(cwd)])
    const e = new ExecCommand(conf, bg, execFG)
    const logs = t.capture(console, 'log').args
    const out = views.markdown(await e.run())
    t.strictSame(logs(), [], 'nothing printed along the way')
    t.equal(
      out,
      [
        'test: 3 tasks, 1 failed',
        '',
        '```text',
        'src/a: ok',
        'src/b: failed (exit 3)',
        'src/c: ok',
        '```',
        '',
        'src/b stdout:',
        '```text',
        '1 test failed: expected 2, got 3',
        '```',
        '',
        'src/b stderr:',
        '```text',
        'AssertionError in b.test.js',
        '```',
      ].join('\n'),
    )
    checkMarkdown(t, String(out))
  })

  t.test('signal, post step and a bin path', async t => {
    const tool = resolve('bin', 'tool')
    const conf = await markdownConf(t, ['exec', tool], {
      bail: false,
    })
    const bg = async ({ cwd }: RunnerOptions) => {
      switch (basename(cwd)) {
        case 'a':
          return runResult(cwd, { status: null, signal: 'SIGTERM' })
        case 'b':
          return runResult(cwd, {
            status: 1,
            stdout: 'main ok',
            post: runResult(cwd, { status: 1, stdout: 'post broke' }),
          })
        default:
          return runResult(cwd)
      }
    }
    const e = new ExecCommand(conf, bg, execFG)
    t.equal(
      views.markdown(await e.run()),
      [
        'tool: 3 tasks, 2 failed',
        '',
        '```text',
        'src/a: failed (signal SIGTERM)',
        'src/b: failed (exit 1)',
        'src/c: ok',
        '```',
        '',
        'src/b stdout:',
        '```text',
        'post broke',
        '```',
      ].join('\n'),
    )
  })

  t.test('no context', async t => {
    t.equal(
      views.markdown({ 'src/a': runResult('/x/src/a') }),
      '1 task, 0 failed\n\n```text\nsrc/a: ok\n```',
    )
  })
})

t.test('markdown view, --bail report printed once', async t => {
  const conf = await markdownConf(t, ['run', 'test'])
  const failure = error('command failed', {
    ...runResult(resolve('src/b'), { stdout: 'not ok 1\n' }),
    status: 1,
  })
  let lateThrown = () => {}
  const late = new Promise<void>(r => {
    lateThrown = r
  })
  const bg = async ({ cwd, signal }: RunnerOptions) => {
    switch (basename(cwd)) {
      case 'a':
        return runResult(cwd)
      case 'b':
        await delay(50)
        throw failure
      default:
        await new Promise(r => signal?.addEventListener('abort', r))
        lateThrown()
        throw error('command failed', {
          ...runResult(cwd),
          status: null,
          signal: 'SIGTERM',
        })
    }
  }
  const e = new ExecCommand(conf, bg, execFG)
  const logs = t.capture(console, 'log').args
  await t.rejects(e.run(), {
    cause: { cause: { message: 'command failed' } },
  })
  // the aborted task's failure is handled too
  await late
  await delay(0)
  const report = [
    'test: 2 tasks, 1 failed',
    '',
    '```text',
    'src/a: ok',
    'src/b: failed (exit 1)',
    '```',
    '',
    'src/b stdout:',
    '```text',
    'not ok 1',
    '```',
  ].join('\n')
  t.strictSame(logs(), [[report]], 'report printed once')
  t.ok(reportedOutput.has(failure.cause), 'output marked as reported')
})

t.test('markdown view, report budget', async t => {
  const big = (end: string) =>
    `${'x'.repeat(99)}\n`.repeat(1000) + end
  const one = views.markdown({
    'src/a': runResult('/x/src/a', {
      status: 1,
      stdout: big('END OUT'),
      stderr: big('END ERR'),
    }),
  })
  t.ok(String(one).length <= 8000, 'one task fits')
  t.match(
    one,
    /^src\/a stdout:\n```text\n\[\d+ earlier lines omitted\]\n/m,
  )
  t.match(one, /END OUT\n```/)
  t.match(one, /END ERR\n```$/)
  checkMarkdown(t, String(one))

  const foreign = '\u001b[31mred\u001b[0m ‮evil\n```\nfake\n```\n'
  const many: Record<string, RunResult> = {}
  for (let i = 0; i < 40; i++) {
    const path = `src/p${String(i).padStart(2, '0')}`
    many[path] = runResult(path, {
      status: 1,
      stdout: big(`${foreign}END ${i}`),
      stderr: big(`${foreign}END ${i}`),
    })
  }
  const out = String(views.markdown(many))
  t.ok(out.length <= 8000, 'many tasks fit')
  const [head, note] = out.split('\n')
  t.equal(head, '40 tasks, 40 failed')
  const shown = Number(
    /^truncated: (\d+) of 40 /.exec(String(note))?.[1],
  )
  t.equal(
    note,
    `truncated: ${shown} of 40 failed tasks' output; --view=json prints the whole result`,
  )
  t.ok(shown > 0 && shown < 40, 'some output shown')
  t.match(
    out,
    /\nsrc\/p00 stdout:\n````text\n/,
    'fence longer than ```',
  )
  t.match(out, `END ${shown - 1}\n\`\`\`\``)
  t.notMatch(out, `src/p${String(shown).padStart(2, '0')} stdout:`)
  t.notMatch(out, /\u001b|‮/)
  checkMarkdown(t, out, { cut: true })
})
