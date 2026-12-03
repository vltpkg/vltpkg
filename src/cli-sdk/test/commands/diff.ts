import * as graph from '@vltpkg/graph'
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import type { Test } from 'tap'
import { jsonUntrusted } from '../../src/commands/diff/escape.ts'
import { lockfileDiffText } from '../../src/commands/diff/text.ts'
import { definition } from '../../src/config/definition.ts'
import type { LoadedConfig } from '../../src/config/index.ts'
import { loadLazyView } from '../../src/view.ts'

const fixtures = resolve(
  import.meta.dirname,
  '../../../graph/test/fixtures/lockfile-diff',
)
// one patch bump of a direct dependency and of what it depends on
const before = resolve(fixtures, 'upgrade-patch/before.json')
const after = resolve(fixtures, 'upgrade-patch/after.json')
// a lockfile compared with itself
const same = resolve(fixtures, 'reinstall-no-change/lockfile.json')

const load = async (t: Test, mocks: Record<string, unknown> = {}) => {
  const printed: string[] = []
  const mod = await t.mockImport<
    typeof import('../../src/commands/diff.ts')
  >('../../src/commands/diff.ts', {
    '../../src/output.ts': {
      stdout: (s: string) => printed.push(s),
      stderr: () => {},
      isCI: () => false,
    },
    ...mocks,
  })
  return { mod, printed }
}

type ConfOptions = {
  view?: string
  explicit?: Record<string, unknown>
  values?: Record<string, unknown>
}

/** `vlt diff <args>`: the command line, and the config loaded from it */
const cli = (
  t: Test,
  args: string[],
  { view = 'human', explicit = {}, values = {} }: ConfOptions = {},
) => {
  t.intercept(process, 'argv', {
    value: [process.execPath, 'vlt', 'diff', ...args],
  })
  return {
    positionals: args.filter(arg => !arg.startsWith('-')),
    explicit,
    values: { view, ...values },
    jack: definition,
    options: { projectRoot: process.cwd() },
  } as unknown as LoadedConfig
}

/** a project with nothing in it: the sides are files */
const project = (t: Test) => {
  const code = process.exitCode
  t.teardown(() => {
    process.exitCode = code
  })
  t.chdir(t.testdir({ 'vlt.json': '{}' }))
}

t.test('usage', async t => {
  const { mod } = await load(t)
  t.matchSnapshot(mod.usage().usage())
})

t.test('a subcommand is required', async t => {
  const { mod } = await load(t)
  project(t)
  await t.rejects(mod.command(cli(t, [])), {
    message: 'diff requires a subcommand',
    cause: { code: 'EUSAGE', validOptions: ['lockfile'] },
  })
  await t.rejects(mod.command(cli(t, ['foo'])), {
    message: 'Unrecognized diff command',
    cause: {
      code: 'EUSAGE',
      found: 'foo',
      validOptions: ['lockfile'],
    },
  })
})

t.test('views', async t => {
  const { mod } = await load(t)
  project(t)
  const args = ['lockfile', same, same]
  const views = ['human', 'json', 'silent', 'tui']
  await t.rejects(mod.command(cli(t, args, { view: 'inspect' })), {
    cause: { code: 'EUSAGE', found: 'inspect', validOptions: views },
  })
  // output.ts already put the default in `values`
  await t.rejects(
    mod.command(
      cli(t, args, { view: 'json', explicit: { view: 'mermaid' } }),
    ),
    { cause: { code: 'EUSAGE', found: 'mermaid' } },
  )
  for (const view of views) {
    const r = await mod.command(
      cli(t, args, { view: 'json', explicit: { view } }),
    )
    t.equal(r.diff.differs, false, view)
  }
})

t.test('--scope and --target', async t => {
  const { mod } = await load(t)
  project(t)
  const conf = cli(t, ['lockfile', before, after, '--target=#ms'])
  const r = await mod.command(conf)
  t.strictSame(
    r.diff.packages.map(p => p.name),
    ['ms'],
  )
  t.match(r.diff.filter, { target: '#ms', kept: 1, of: 2, head: 1 })
  t.match(
    mod.views.human(r, {}, conf),
    '\nIn full\n',
    'the view has the graphs',
  )

  await t.rejects(
    mod.command(cli(t, ['lockfile', before, after, '--scope=#nope'])),
    {
      message: '--scope matches no package in either lockfile: #nope',
      cause: { code: 'EUSAGE', found: '--scope' },
    },
  )
  await t.rejects(
    mod.command(cli(t, ['lockfile', before, after, '--target='])),
    { cause: { code: 'EUSAGE', found: '--target' } },
  )

  // from a config file, they are not read
  const whole = await mod.command(
    cli(t, ['lockfile', before, after], {
      values: { scope: '#ms', target: '#ms' },
    }),
  )
  t.equal(whole.diff.filter, undefined)
})

t.test('the result and its views', async t => {
  const { mod, printed } = await load(t)
  project(t)
  const conf = cli(t, ['lockfile', before, after])
  const r = await mod.command(conf)
  t.strictSame(Object.keys(r), ['diff', 'base', 'head'])
  t.equal(r.diff.differs, true)
  t.match(r.diff.totals, { changed: 2 })
  const versions = (g: typeof r.base) =>
    [...g.nodes.values()]
      .filter(n => !g.importers.has(n))
      .map(n => `${n.name}@${n.version}`)
      .sort()
  t.strictSame(versions(r.base), ['debug@4.3.4', 'ms@2.1.2'])
  t.strictSame(versions(r.head), ['debug@4.3.7', 'ms@2.1.3'])

  t.test('human', async t => {
    t.equal(
      mod.views.human(r, { colors: false }, conf),
      lockfileDiffText(r.diff, { all: false, color: false }),
    )
    const all = cli(t, ['lockfile', before, after, '--all'])
    t.equal(
      mod.views.human(r, { colors: true }, all),
      lockfileDiffText(r.diff, { all: true, color: true }),
    )
  })

  t.test('human on a terminal wraps', async t => {
    t.intercept(process.stdout, 'isTTY', { value: true })
    t.intercept(process.stdout, 'columns', { value: 40 })
    t.equal(
      mod.views.human(r, {}, conf),
      lockfileDiffText(r.diff, { columns: 40 }),
    )
  })

  t.test('json', async t => {
    t.equal(mod.views.json(r), undefined)
    t.strictSame(printed, [jsonUntrusted(r.diff)])
  })

  t.test('tui is loaded when asked for', async t => {
    const tui = await loadLazyView(mod.views.tui)
    t.equal(tui.name, 'viewer')
  })
})

t.test('--exit-code', async t => {
  const { mod } = await load(t)
  project(t)

  await mod.command(
    cli(t, ['lockfile', before, after, '--exit-code']),
  )
  t.equal(process.exitCode, 1, 'differ')

  await mod.command(cli(t, ['lockfile', same, same, '--exit-code']))
  t.equal(process.exitCode, 0, 'same')

  // under a filter, only what matched on head fails
  await mod.command(
    cli(t, [
      'lockfile',
      before,
      after,
      '--exit-code',
      '--target=#ms',
    ]),
  )
  t.equal(process.exitCode, 1, 'a head match')
  await mod.command(
    cli(t, [
      'lockfile',
      before,
      after,
      '--exit-code',
      '--target=#ms:semver(2.1.2)',
    ]),
  )
  t.equal(process.exitCode, 0, 'a base match')

  process.exitCode = 3
  await mod.command(cli(t, ['lockfile', before, after]))
  t.equal(process.exitCode, 3, 'not given')
  await mod.command(
    cli(t, ['lockfile', before, after], {
      values: { 'exit-code': true },
    }),
  )
  t.equal(process.exitCode, 3, 'from a config file')
})

t.test('a side that does not load', async t => {
  t.test('the loader says why', async t => {
    const { mod } = await load(t)
    project(t)
    writeFileSync(
      'odd.json',
      JSON.stringify({
        lockfileVersion: 1,
        options: {},
        nodes: { '~npm~foo@1.0.0': 'secret' },
        edges: {},
      }),
    )
    const er = await mod
      .command(cli(t, ['lockfile', before, './odd.json']))
      .catch((e: unknown) => e)
    t.match(er, {
      message:
        'The lockfile of ./odd.json could not be loaded: Invalid lockfile: a node is not a list',
      cause: { code: 'EDIFF' },
    })
    t.notMatch(String(er), 'secret')
  })

  t.test('anything else', async t => {
    const { mod } = await load(t, {
      '@vltpkg/graph': {
        ...graph,
        lockfile: {
          ...graph.lockfile,
          loadStandalone: () => {
            throw new TypeError('name.startsWith is not a function')
          },
        },
      },
    })
    project(t)
    writeFileSync('a\u{202e}.json', readFileSync(same))
    await t.rejects(
      mod.command(cli(t, ['lockfile', './a\u{202e}.json', same])),
      {
        message:
          'The lockfile of ./a\\u{202e}.json could not be loaded: it is not a lockfile vlt can load',
        cause: { code: 'EDIFF' },
      },
    )
  })
})

// the CLI from source, as a user runs it: the exit status is decided
// in index.ts, output.ts and the command together
const bin = resolve(
  import.meta.dirname,
  '../../../../infra/build/src/bins/vlt.ts',
)

const repo = (t: Test) => {
  const dir = t.testdir({
    gitconfig: '',
    xdg: {},
    project: {
      'package.json': JSON.stringify({ name: 'p', version: '1.0.0' }),
      'vlt.json': '{}',
      'vlt-lock.json': readFileSync(before, 'utf8'),
    },
  })
  const root = resolve(dir, 'project')
  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (e): e is [string, string] =>
          e[1] !== undefined &&
          !/^(VLT_|GIT_|FORCE_COLOR$|NO_COLOR$)/i.test(e[0]),
      ),
    ),
    NO_COLOR: '1',
    DO_NOT_TRACK: '1',
    XDG_CONFIG_HOME: resolve(dir, 'xdg/config'),
    XDG_CACHE_HOME: resolve(dir, 'xdg/cache'),
    XDG_DATA_HOME: resolve(dir, 'xdg/data'),
    XDG_STATE_HOME: resolve(dir, 'xdg/state'),
    GIT_CONFIG_GLOBAL: resolve(dir, 'gitconfig'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'a',
    GIT_AUTHOR_EMAIL: 'a@example.com',
    GIT_COMMITTER_NAME: 'a',
    GIT_COMMITTER_EMAIL: 'a@example.com',
  }
  const write = (path: string, text: string) =>
    writeFileSync(resolve(root, path), text)
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env,
      stdio: 'pipe',
    })
  const vlt = (
    args: string[],
    extra: Record<string, string> = {},
  ) => {
    const { status, stdout } = spawnSync(
      process.execPath,
      [bin, ...args],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...env, ...extra },
        timeout: 60_000,
      },
    )
    return { status, stdout }
  }
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'one')
  write('vlt-lock.json', readFileSync(after, 'utf8'))
  return { write, git, vlt }
}

t.test('exit status', async t => {
  const { vlt, write } = repo(t)
  const status = (...args: string[]) => vlt(args).status

  t.equal(status('diff', 'lockfile', '--exit-code'), 1, 'differ')
  t.equal(
    status('diff', 'lockfile', 'HEAD', 'HEAD', '--exit-code'),
    0,
    'same',
  )
  t.equal(status('diff', 'lockfile'), 0, 'no gate')

  t.equal(status('diff', 'lockfile', 'nope', '--exit-code'), 2)
  t.equal(status('diff', 'lockfile', 'nope'), 1)

  t.equal(status('diff', 'lockfile', '--nope', '--exit-code'), 2)
  t.equal(status('diff', 'lockfile', '--nope'), 1)

  write('vlt.json', '{ "config": ')
  t.equal(status('diff', 'lockfile', '--exit-code'), 2)
  t.equal(status('diff', 'lockfile'), 1)
  write('vlt.json', '{}')

  t.equal(status('pkg', 'get', 'name', '--exit-code'), 0)
  const help = vlt(['diff', 'lockfile', '--help', '--exit-code'])
  t.equal(help.status, 0)
  t.match(help.stdout, 'vlt diff lockfile <a> <b>')
})

t.test('--view=tui prints the text off a terminal', async t => {
  const { vlt } = repo(t)
  const human = vlt(['diff', 'lockfile', '--view=human'])
  t.match(human.stdout, '\nchanged 2 packages\n')
  t.strictSame(vlt(['diff', 'lockfile', '--view=tui']), human)
})

t.test('filters', async t => {
  const { vlt } = repo(t)
  const run = (...args: string[]) =>
    vlt(['diff', 'lockfile', ...args])

  const text = run('--view=human', '--target=#ms')
  t.equal(text.status, 0)
  t.match(
    text.stdout,
    /^vlt-lock\.json {2}\S+ → working tree {2}\(--target=#ms: 1 of 2 changed packages\)\nfiltered: changed 1 package {2}\(unfiltered: changed 2 packages\)\n/,
  )
  t.match(text.stdout, '\nIn full\n    ms  2.1.2 → 2.1.3 (patch)\n')

  t.equal(
    run('--target=#ms', '--exit-code').status,
    1,
    'a head match',
  )
  const json = (...args: string[]) => {
    const { status, stdout } = run(
      '--view=json',
      '--exit-code',
      ...args,
    )
    return { status, diff: JSON.parse(stdout) as unknown }
  }
  t.match(
    json('--target=#ms:semver(2.1.2)'),
    {
      status: 0,
      diff: {
        differs: true,
        filter: { head: 0 },
        packages: [{ name: 'ms', matched: 'base' }],
      },
    },
    'what the diff removes does not fail',
  )
  t.match(
    json('--target=#lodash'),
    { status: 0, diff: { differs: true, packages: [] } },
    'no match',
  )

  for (const arg of [
    '--scope=',
    '--scope=#lodash',
    '--target=:is(:nope)',
    '--target=:scripts',
    '--target=:malware',
  ]) {
    t.equal(run(arg, '--exit-code').status, 2, arg)
    t.equal(run(arg).status, 1, arg)
  }
})

t.test('options only read from the command line', async t => {
  const { vlt, write } = repo(t)
  const args = ['diff', 'lockfile', '--view=human']
  const plain = vlt(args)
  t.equal(plain.status, 0)
  t.match(plain.stdout, '\nchanged 2 packages\n')

  const keys = {
    'exit-code': true,
    all: true,
    scope: '#debug',
    target: '#debug',
  }
  write('vlt.json', JSON.stringify({ config: keys }))
  t.strictSame(vlt(args), plain, 'config')
  write(
    'vlt.json',
    JSON.stringify({ config: { command: { diff: keys } } }),
  )
  t.strictSame(vlt(args), plain, 'command.diff')
  write('vlt.json', '{}')
  t.strictSame(
    vlt(args, {
      VLT_EXIT_CODE: '1',
      VLT_ALL: '1',
      VLT_SCOPE: '#debug',
      VLT_TARGET: '#debug',
    }),
    plain,
    'VLT_* environment',
  )
})

t.test(
  'the git diff driver in the docs',
  {
    skip:
      process.platform === 'win32' &&
      'the documented lines are a POSIX shell function',
  },
  async t => {
    const { git, write } = repo(t)
    const command = `f() { p() { case "$1" in /*) printf "%s" "$1";; *) printf "./%s" "$1";; esac; }; n="\${8:-$1}"; printf "%s\\n" "$n"; vlt diff lockfile --view=human \${GIT_PAGER_IN_USE:+--color} "$(p "$2")" "$(p "$5")" 2>&1 || printf "%s: not compared\\n" "$n"; }; f`
    write(
      '.gitattributes',
      'vlt-lock.json diff=vlt-lock linguist-generated\n',
    )
    git(
      'config',
      'diff.vlt-lock.command',
      command.replace(
        'vlt diff',
        `"${process.execPath}" "${bin}" diff`,
      ),
    )
    t.match(
      git('diff'),
      /^vlt-lock\.json\nvlt-lock\.json {2}\S+ → \.\/vlt-lock\.json\nchanged 2 packages\n/,
    )
  },
)
