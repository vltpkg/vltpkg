import * as graph from '@vltpkg/graph'
import { XDG } from '@vltpkg/xdg'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo, Socket } from 'node:net'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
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

// what the command and its modules import, loaded once and not again
// for each test. Loaded fresh: src/output.ts, mocked for each test;
// diff/sources.ts, which imports it; diff/advisories.ts and
// @vltpkg/security-archive, which read the @vltpkg/xdg that
// withArchive mocks.
const shared = {
  '@vltpkg/dep-id': await import('@vltpkg/dep-id'),
  '@vltpkg/error-cause': await import('@vltpkg/error-cause'),
  '@vltpkg/git': await import('@vltpkg/git'),
  '@vltpkg/graph': graph,
  '@vltpkg/query': await import('@vltpkg/query'),
  '@vltpkg/semver': await import('@vltpkg/semver'),
  '@vltpkg/spec': await import('@vltpkg/spec'),
  '@vltpkg/types': await import('@vltpkg/types'),
  '../../src/config/usage.ts':
    await import('../../src/config/usage.ts'),
  '../../src/config/index.ts':
    await import('../../src/config/index.ts'),
  '../../src/view.ts': await import('../../src/view.ts'),
  '../../src/commands/diff/escape.ts':
    await import('../../src/commands/diff/escape.ts'),
  '../../src/commands/diff/filter.ts':
    await import('../../src/commands/diff/filter.ts'),
  '../../src/commands/diff/text.ts':
    await import('../../src/commands/diff/text.ts'),
}

const load = async (t: Test, mocks: Record<string, unknown> = {}) => {
  const printed: string[] = []
  const mod = await t.mockImport<
    typeof import('../../src/commands/diff.ts')
  >('../../src/commands/diff.ts', {
    ...shared,
    '../../src/output.ts': {
      stdout: (s: string) => printed.push(s),
      stderr: () => {},
      isCI: () => false,
      flushAndExit: async () => {},
    },
    ...mocks,
  })
  return { mod, printed }
}

type ConfOptions = {
  view?: string
  explicit?: Record<string, unknown>
  values?: Record<string, unknown>
  layers?: LoadedConfig['layers']
}

/** `vlt diff <args>`: the command line, and the config loaded from it */
const cli = (
  t: Test,
  args: string[],
  {
    view = 'human',
    explicit = {},
    values = {},
    layers = {},
  }: ConfOptions = {},
) => {
  t.intercept(process, 'argv', {
    value: [process.execPath, 'vlt', 'diff', ...args],
  })
  return {
    positionals: args.filter(arg => !arg.startsWith('-')),
    explicit,
    values: { view, ...values },
    layers,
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
  t.strictSame(Object.keys(r), ['diff', 'base', 'head', 'audit'])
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

/** a fetch that settles only when aborted, as a host that never answers */
const hangingFetch = async (_url: unknown, init?: RequestInit) =>
  new Promise<Response>((_res, rej) => {
    // keeps the process alive, as a pending socket does
    const keep = setInterval(() => {}, 1000)
    init?.signal?.addEventListener('abort', () => {
      clearInterval(keep)
      rej(init.signal?.reason as Error)
    })
  })

/** the module, with the archive's database in the current directory */
const withArchive = (t: Test) =>
  load(t, {
    '@vltpkg/xdg': {
      XDG: class extends XDG {
        override cache(path = '') {
          return resolve('cache', path)
        }
      },
    },
  })

const score = {
  overall: 1,
  license: 1,
  maintenance: 1,
  quality: 1,
  supplyChain: 1,
  vulnerability: 1,
}

/**
 * The advisory service: a report for each package asked about, with a
 * CVE for each id given for it, and none for those `missing`. Returns
 * the packages each request asked about.
 */
const service = (
  t: Test,
  cves: Record<string, [string, string][]> = {},
  missing: string[] = [],
) => {
  const requests: string[][] = []
  t.intercept(global, 'fetch', {
    value: async (_url: unknown, init?: RequestInit) => {
      const { components } = JSON.parse(init?.body as string) as {
        components: { purl: string }[]
      }
      const specs = components
        .map(c => c.purl.slice('pkg:npm/'.length))
        .sort()
      requests.push(specs)
      const answered = specs.filter(spec => !missing.includes(spec))
      const lines = answered.map(spec => {
        const [name, version] = spec.split('@')
        return JSON.stringify({
          id: spec,
          type: 'npm',
          name,
          version,
          alerts: (cves[spec] ?? []).map(([cveId, severity]) => ({
            key: cveId,
            type: 'cve',
            severity,
            category: 'vulnerability',
            props: { cveId },
          })),
          score,
        })
      })
      return new Response(lines.join('\n') + '\n')
    },
  })
  return requests
}

// the four packages of the two lockfiles
const all = (reason?: string) =>
  [
    ['debug', '4.3.4', 'base'],
    ['ms', '2.1.2', 'base'],
    ['debug', '4.3.7', 'head'],
    ['ms', '2.1.3', 'head'],
  ].map(([name, version, side]) => ({ name, version, side, reason }))

t.test('no advisories unless asked for', async t => {
  const { mod } = await withArchive(t)
  project(t)
  const requests = service(t)
  const r = await mod.command(cli(t, ['lockfile', before, after]))
  t.notOk('advisories' in r.diff)
  await mod.command(
    cli(t, ['lockfile', before, after, '--target=#ms']),
  )
  t.strictSame(requests, [])
})

t.test('--audit', async t => {
  const { mod, printed } = await withArchive(t)
  project(t)
  const requests = service(t, {
    'debug@4.3.4': [['CVE-3', 'medium']],
    'debug@4.3.7': [
      ['CVE-1', 'high'],
      ['CVE-3', 'medium'],
    ],
    'ms@2.1.2': [['CVE-2', 'low']],
  })
  const conf = cli(t, ['lockfile', before, after, '--audit'])
  const r = await mod.command(conf)
  t.strictSame(requests, [
    ['debug@4.3.4', 'debug@4.3.7', 'ms@2.1.2', 'ms@2.1.3'],
  ])
  mod.views.json(r)
  t.match(printed[0], '\n  "advisories": {\n')
  const cve = (
    name: string,
    version: string,
    id: string,
    severity: string,
  ) => ({ name, version, id, type: 'cve', severity })
  t.strictSame(r.diff.advisories, {
    status: 'complete',
    checked: 4,
    unchecked: [],
    introduced: [cve('debug', '4.3.7', 'CVE-1', 'high')],
    fixed: [cve('ms', '2.1.2', 'CVE-2', 'low')],
    carried: 1,
  })
  const text = mod.views.human(r, {}, conf)
  t.match(
    text,
    '\nCheck first\n    debug 4.3.7  1 advisory that 4.3.4 does not have: high CVE-1\n',
  )
  t.ok(
    text.endsWith(
      '\nAlso\n    advisories: 4 packages checked, 1 introduced on 1 package, 1 fixed, 1 carried (--all lists what was fixed)',
    ),
  )

  await mod.command(
    cli(t, ['lockfile', before, after, '--audit', '--exit-code']),
  )
  t.equal(process.exitCode, 1, 'a complete lookup leaves the status')
})

t.test('--audit with a lookup that failed', async t => {
  const { mod } = await withArchive(t)
  project(t)
  t.intercept(global, 'fetch', {
    value: async () => {
      throw new TypeError('offline')
    },
  })
  const plain = await mod.command(cli(t, ['lockfile', before, after]))
  process.exitCode = 3
  const r = await mod.command(
    cli(t, ['lockfile', before, after, '--audit']),
  )
  const { advisories, ...diff } = r.diff
  t.strictSame(diff, plain.diff, 'the diff does not depend on it')
  t.match(advisories, { status: 'failed', checked: 0 })
  t.equal(process.exitCode, 3, 'without --exit-code, not a failure')

  await mod.command(
    cli(t, ['lockfile', before, after, '--audit', '--exit-code']),
  )
  t.equal(process.exitCode, 2, 'not known')
})

t.test('--audit with a package that has no report', async t => {
  const { mod } = await withArchive(t)
  project(t)
  service(t, {}, ['ms@2.1.3'])
  const r = await mod.command(
    cli(t, ['lockfile', before, after, '--audit', '--exit-code']),
  )
  t.match(r.diff.advisories, { status: 'partial', checked: 3 })
  t.equal(process.exitCode, 2, 'not known')
})

t.test('--audit with a filter lookup that has no report', async t => {
  const { mod } = await withArchive(t)
  project(t)
  service(t, {}, ['ms@2.1.3'])
  const r = await mod.command(
    cli(t, [
      'lockfile',
      before,
      after,
      '--audit',
      '--target=:malware',
      '--exit-code',
    ]),
  )
  t.strictSame(r.diff.advisories, {
    status: 'partial',
    checked: 0,
    unchecked: [
      {
        name: 'ms',
        version: '2.1.3',
        side: 'head',
        reason: 'unscanned',
      },
    ],
    introduced: [],
    fixed: [],
    carried: 0,
  })
  t.equal(process.exitCode, 2, 'not known')
})

t.test('--audit and its filter lookup with no report', async t => {
  const { mod } = await withArchive(t)
  project(t)
  service(t, { 'debug@4.3.4': [['CVE-3', 'medium']] }, [
    'debug@4.3.7',
  ])
  const r = await mod.command(
    cli(t, ['lockfile', before, after, '--audit', '--target=:cve']),
  )
  t.match(r.diff.advisories, {
    status: 'partial',
    checked: 1,
    unchecked: [
      {
        name: 'debug',
        version: '4.3.7',
        side: 'head',
        reason: 'unscanned',
      },
    ],
  })
  t.equal(r.diff.advisories?.unchecked.length, 1, 'listed once')
})

t.test('the lookup the viewer makes on s', async t => {
  t.test('the request --audit makes, when called', async t => {
    const { mod, printed } = await withArchive(t)
    project(t)
    const requests = service(t, {
      'debug@4.3.7': [['CVE-1', 'high']],
      'ms@2.1.2': [['CVE-2', 'low']],
    })
    const r = await mod.command(cli(t, ['lockfile', before, after]))
    t.strictSame(requests, [], 'nothing asked until it is called')
    // the views print the diff only
    t.notOk('advisories' in r.diff)
    mod.views.json(r)
    t.strictSame(printed, [jsonUntrusted(r.diff)])
    t.notMatch(printed[0], 'advisories')

    const looked = await r.audit?.()
    // the packages --audit asks about, in one request
    t.strictSame(requests, [
      ['debug@4.3.4', 'debug@4.3.7', 'ms@2.1.2', 'ms@2.1.3'],
    ])
    const audited = await mod.command(
      cli(t, ['lockfile', before, after, '--audit']),
    )
    t.notOk('audit' in audited, 'not with --audit: it was made')
    t.strictSame(looked, audited.diff.advisories)
    t.match(looked, { status: 'complete', checked: 4, carried: 0 })
  })

  t.test(
    'with the packages a filter lookup had no report for',
    async t => {
      const { mod } = await withArchive(t)
      project(t)
      service(t, { 'debug@4.3.4': [['CVE-3', 'medium']] }, [
        'debug@4.3.7',
      ])
      const args = ['lockfile', before, after, '--target=:cve']
      const audited = await mod.command(cli(t, [...args, '--audit']))
      const r = await mod.command(cli(t, args))
      t.match(await r.audit?.(), { status: 'partial', checked: 1 })
      t.strictSame(await r.audit?.(), audited.diff.advisories)
    },
  )

  t.test('the exit status stays', async t => {
    const { mod } = await withArchive(t)
    project(t)
    let fetched = 0
    t.intercept(global, 'fetch', {
      value: async () => {
        fetched++
        throw new TypeError('offline')
      },
    })
    const r = await mod.command(
      cli(t, ['lockfile', before, after, '--exit-code']),
    )
    t.equal(process.exitCode, 1)
    t.match(await r.audit?.(), { status: 'failed', checked: 0 })
    t.equal(process.exitCode, 1, 'not 2, as with --audit')
    const once = fetched
    t.ok(once)
    await r.audit?.()
    t.ok(fetched > once, 'a call after one that failed asks again')
  })
})

t.test('the registries of whoever runs the command', async t => {
  const { mod } = await withArchive(t)
  project(t)
  service(t)
  const unchecked = async (options: ConfOptions) =>
    (
      await mod.command(
        cli(t, ['lockfile', before, after, '--audit'], options),
      )
    ).diff.advisories?.unchecked
  const other = { npm: 'https://other.example/' }
  // a project vlt.json is part of the change under review
  t.strictSame(
    await unchecked({ layers: { project: { registries: other } } }),
    [],
  )
  t.strictSame(
    await unchecked({ layers: { user: { registries: other } } }),
    all('registry'),
  )
  t.strictSame(
    await unchecked({
      explicit: { registries: ['npm=https://other.example/'] },
    }),
    all('registry'),
  )
  await mod.command(
    cli(t, ['lockfile', before, after, '--audit', '--exit-code'], {
      layers: { user: { registries: other } },
    }),
  )
  t.equal(
    process.exitCode,
    1,
    'nothing to ask about leaves the status',
  )
})

t.test('a filter that reads advisories', async t => {
  t.test('looks up both lockfiles', async t => {
    const { mod } = await withArchive(t)
    project(t)
    const requests = service(t, {
      'debug@4.3.7': [['CVE-1', 'high']],
    })
    const r = await mod.command(
      cli(t, ['lockfile', before, after, '--target=:cve']),
    )
    t.strictSame(requests, [
      ['debug@4.3.4', 'debug@4.3.7', 'ms@2.1.2', 'ms@2.1.3'],
    ])
    t.strictSame(
      r.diff.packages.map(p => p.name),
      ['debug'],
    )
    t.strictSame(r.diff.advisories, {
      status: 'complete',
      checked: 4,
      unchecked: [],
      introduced: [],
      fixed: [],
      carried: 0,
    })
  })

  t.test('fails when the lookup does', async t => {
    const { mod } = await withArchive(t)
    project(t)
    t.intercept(global, 'fetch', {
      value: async () => {
        throw new TypeError('offline')
      },
    })
    await t.rejects(
      mod.command(
        cli(t, ['lockfile', before, after, '--target=:cve']),
      ),
      {
        message:
          'The lookup of advisories failed: the filter reads advisories and cannot be applied without them',
        cause: { code: 'EREQUEST' },
      },
    )
  })

  t.test('fails when the lookup times out', async t => {
    const { mod } = await withArchive(t)
    project(t)
    const timeout = process.env.VLT_SECURITY_ARCHIVE_TIMEOUT
    t.teardown(() => {
      if (timeout === undefined) {
        delete process.env.VLT_SECURITY_ARCHIVE_TIMEOUT
      } else process.env.VLT_SECURITY_ARCHIVE_TIMEOUT = timeout
    })
    process.env.VLT_SECURITY_ARCHIVE_TIMEOUT = '50'
    t.intercept(global, 'fetch', { value: hangingFetch })
    await t.rejects(
      mod.command(
        cli(t, ['lockfile', before, after, '--scope=:malware']),
      ),
      {
        message:
          'The lookup of advisories timed out: the filter reads advisories and cannot be applied without them',
        cause: { code: 'EREQUEST' },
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
  /** the same without blocking, for runs that can wait side by side */
  const vltAsync = (
    args: string[],
    extra: Record<string, string> = {},
  ) =>
    new Promise<{ status: number | null; stdout: string }>(res => {
      const child = spawn(process.execPath, [bin, ...args], {
        cwd: root,
        env: { ...env, ...extra },
        timeout: 60_000,
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      let stdout = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => (stdout += chunk))
      child.on('close', status => res({ status, stdout }))
    })
  git('init', '-q', '-b', 'main')
  git('add', '-A')
  git('commit', '-q', '-m', 'one')
  write('vlt-lock.json', readFileSync(after, 'utf8'))
  return { write, git, vlt, vltAsync }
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
  const { vltAsync } = repo(t)
  const run = (...args: string[]) =>
    vltAsync(['diff', 'lockfile', ...args])
  const json = async (...args: string[]) => {
    const { status, stdout } = await run(
      '--view=json',
      '--exit-code',
      ...args,
    )
    return { status, diff: JSON.parse(stdout) as unknown }
  }
  const failing = [
    '--scope=',
    '--scope=#lodash',
    '--target=:is(:nope)',
    '--target=:scripts',
  ]
  // the runs read the same files, so they run side by side
  const [text, head, base, none, ...failed] = await Promise.all([
    run('--view=human', '--target=#ms'),
    run('--target=#ms', '--exit-code'),
    json('--target=#ms:semver(2.1.2)'),
    json('--target=#lodash'),
    ...failing.flatMap(arg => [run(arg, '--exit-code'), run(arg)]),
  ])

  t.equal(text.status, 0)
  t.match(
    text.stdout,
    /^vlt-lock\.json {2}\S+ → working tree {2}\(--target=#ms: 1 of 2 changed packages\)\nfiltered: changed 1 package {2}\(unfiltered: changed 2 packages\)\n/,
  )
  t.match(text.stdout, '\nIn full\n    ms  2.1.2 → 2.1.3 (patch)\n')

  t.equal(head.status, 1, 'a head match')
  t.match(
    base,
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
    none,
    { status: 0, diff: { differs: true, packages: [] } },
    'no match',
  )

  for (const [i, arg] of failing.entries()) {
    t.equal(failed[2 * i]?.status, 2, arg)
    t.equal(failed[2 * i + 1]?.status, 1, arg)
  }
})

t.test('options only read from the command line', async t => {
  const { vlt, vltAsync, write } = repo(t)
  const args = ['diff', 'lockfile', '--view=human']
  // both read the vlt.json the project has, so they run side by side
  const [plain, env] = await Promise.all([
    vltAsync(args),
    vltAsync(args, {
      VLT_EXIT_CODE: '1',
      VLT_ALL: '1',
      VLT_AUDIT: '1',
      VLT_SCOPE: '#debug',
      VLT_TARGET: '#debug',
    }),
  ])
  t.equal(plain.status, 0)
  t.match(plain.stdout, '\nchanged 2 packages\n')

  const keys = {
    'exit-code': true,
    all: true,
    audit: true,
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
  t.strictSame(env, plain, 'VLT_* environment')
})

t.test('a lookup from a host that never answers', async t => {
  const sockets: Socket[] = []
  const server = createServer(socket => {
    sockets.push(socket)
  })
  t.teardown(() => {
    for (const socket of sockets) socket.destroy()
    server.close()
  })
  await new Promise<void>(res => server.listen(0, '127.0.0.1', res))
  const { port } = server.address() as AddressInfo
  const { vltAsync } = repo(t)
  // sends the requests to the advisory service to the server
  const preload = resolve(t.testdirName, 'preload.mjs')
  writeFileSync(
    preload,
    `const real = globalThis.fetch
globalThis.fetch = (url, init) =>
  String(url).startsWith('https://api.socket.dev/') ?
    real('http://127.0.0.1:${port}/', init)
  : real(url, init)
`,
  )
  const env = {
    NODE_OPTIONS: [
      process.env.NODE_OPTIONS,
      `--import=${pathToFileURL(preload).href}`,
    ]
      .filter(Boolean)
      .join(' '),
  }
  const timed = async (args: string[], extra = {}) => {
    const start = Date.now()
    const res = await vltAsync(['diff', 'lockfile', ...args], {
      ...env,
      ...extra,
    })
    return { ...res, ms: Date.now() - start }
  }
  // a filter that reads advisories, with the archive's own limit
  const limit = { VLT_SECURITY_ARCHIVE_TIMEOUT: '200' }
  // each run waits for its own limit, so they wait side by side
  const [text, gate, filter, filterGate] = await Promise.all([
    timed(['--audit', '--view=human']),
    timed(['--audit', '--view=json', '--exit-code']),
    timed(['--target=:malware'], limit),
    timed(['--target=:malware', '--exit-code'], limit),
  ])

  t.equal(text.status, 0)
  t.match(
    text.stdout,
    '\nAlso\n    advisories were not looked up: the request timed out (4 packages not checked)\n',
  )
  t.ok(
    text.ms < 12_000,
    `ends soon after the 5 s limit: ${text.ms} ms`,
  )

  t.equal(gate.status, 2)
  t.match(JSON.parse(gate.stdout), {
    differs: true,
    advisories: { status: 'timeout', checked: 0 },
  })
  t.ok(gate.ms < 12_000, `${gate.ms} ms`)

  t.equal(filter.status, 1)
  t.equal(filter.stdout, '')
  t.equal(filterGate.status, 2)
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
