import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type { LockfileData, LockfileDiffTypes } from '@vltpkg/graph'
import * as ink from 'ink'
import type { RenderOptions } from 'ink'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout } from 'node:timers/promises'
import t from 'tap'
import type { Test } from 'tap'
import { views } from '../../../src/commands/diff.ts'
import type { DiffResult } from '../../../src/commands/diff.ts'
import { definition } from '../../../src/config/definition.ts'
import type { LoadedConfig } from '../../../src/config/index.ts'

type Advisories = LockfileDiffTypes.Advisories

const fixtures = resolve(
  import.meta.dirname,
  '../../../../graph/test/fixtures/lockfile-diff',
)

const result = (base: string, head: string): DiffResult => {
  const side = (path: string) => {
    const data = JSON.parse(
      readFileSync(resolve(fixtures, path), 'utf8'),
    ) as LockfileData
    return {
      data,
      graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
    }
  }
  const file = (arg: string): LockfileDiffTypes.Side => ({
    kind: 'file',
    arg,
    path: arg,
    absent: false,
  })
  const b = side(base)
  const h = side(head)
  return {
    diff: lockfileDiff(b, h, {
      base: file('./a'),
      head: file('./b'),
    }),
    base: b.graph,
    head: h.graph,
  }
}

const changed = result(
  'upgrade-patch/before.json',
  'upgrade-patch/after.json',
)
const same = result(
  'reinstall-no-change/lockfile.json',
  'reinstall-no-change/lockfile.json',
)

/** an environment variable for the length of a test */
const env = (t: Test, key: string, value?: string) => {
  const was = process.env[key]
  const set = (v?: string) => {
    if (v === undefined) delete process.env[key]
    else process.env[key] = v
  }
  set(value)
  t.teardown(() => set(was))
}

/** `vlt diff lockfile <args>` on a terminal of this size */
const terminal = (
  t: Test,
  args: string[],
  { columns = 80, rows = 24, stdin = true, stdout = true } = {},
) => {
  t.intercept(process, 'argv', {
    value: [process.execPath, 'vlt', 'diff', 'lockfile', ...args],
  })
  t.intercept(process.stdin, 'isTTY', { value: stdin })
  t.intercept(process.stdout, 'isTTY', { value: stdout })
  t.intercept(process.stdout, 'columns', { value: columns })
  t.intercept(process.stdout, 'rows', { value: rows })
  env(t, 'TERM', 'xterm-256color')
  return { jack: definition } as unknown as LoadedConfig
}

// modules `viewer.ts` imports that no test here mocks: handing the
// already-loaded copies to `t.mockImport` stops tap from reloading (and
// re-instrumenting) their whole import graphs on every call
const shared = {
  '../../../src/commands/diff.ts':
    await import('../../../src/commands/diff.ts'),
  '../../../src/commands/diff/app.ts':
    await import('../../../src/commands/diff/app.ts'),
  '../../../src/commands/diff/text.ts':
    await import('../../../src/commands/diff/text.ts'),
}

const load = async (t: Test, { ci = false } = {}) => {
  const renders: RenderOptions[] = []
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => stdin,
    ref: () => stdin,
    unref: () => stdin,
  })
  const stdout = Object.assign(new PassThrough(), {
    isTTY: true,
    columns: 80,
    rows: 24,
  })
  let output = ''
  stdout.on('data', (c: Buffer) => (output += c.toString()))
  // the statuses the process was ended with
  const exits: unknown[] = []
  const { viewer } = await t.mockImport<
    typeof import('../../../src/commands/diff/viewer.ts')
  >('../../../src/commands/diff/viewer.ts', {
    ...shared,
    '../../../src/output.ts': {
      ...(await import('../../../src/output.ts')),
      isCI: () => ci,
      flushAndExit: async (code: unknown) => {
        exits.push(code)
      },
    },
    react: await import('react'),
    ink: {
      ...ink,
      render: (
        el: Parameters<typeof ink.render>[0],
        options: RenderOptions,
      ) => {
        renders.push(options)
        return ink.render(el, {
          ...options,
          stdout: stdout as unknown as NodeJS.WriteStream,
          stdin: stdin as unknown as NodeJS.ReadStream,
          debug: true,
          patchConsole: false,
          interactive: true,
        })
      },
    },
  })
  /** the viewer, ended by `keys` */
  const open = async (
    conf: LoadedConfig,
    keys: string,
    r = changed,
  ) => {
    const done = viewer(r, { colors: true }, conf)
    await setTimeout(100)
    stdin.write(keys)
    return done
  }
  /** the viewer, given each read of `keys` in turn */
  const steps = async (
    conf: LoadedConfig,
    r: DiffResult,
    ...keys: string[]
  ) => {
    const done = viewer(r, { colors: true }, conf)
    for (const read of keys) {
      await setTimeout(100)
      stdin.write(read)
    }
    return done
  }
  return {
    viewer,
    renders,
    open,
    steps,
    exits,
    output: () => output,
  }
}

const tui = ['./a', './b', '--view=tui']

t.test('the static text where the viewer does not start', async t => {
  const cases: [string, (t: Test) => LoadedConfig, boolean?][] = [
    [
      'stdin is not a terminal',
      t => terminal(t, tui, { stdin: false }),
    ],
    [
      'stdout is not a terminal',
      t => terminal(t, tui, { stdout: false }),
    ],
    ['in CI', t => terminal(t, tui), true],
    [
      'TERM=dumb',
      t => {
        const conf = terminal(t, tui)
        env(t, 'TERM', 'dumb')
        return conf
      },
    ],
    ['59 columns', t => terminal(t, tui, { columns: 59 })],
    ['9 rows', t => terminal(t, tui, { rows: 9 })],
    ['tui from a config file', t => terminal(t, ['./a', './b'])],
  ]
  for (const [name, conf, ci] of cases) {
    t.test(name, async t => {
      const { viewer, renders } = await load(t, { ci })
      const c = conf(t)
      t.equal(
        await viewer(changed, { colors: false }, c),
        views.human(changed, { colors: false }, c),
      )
      t.strictSame(renders, [])
    })
  }
  t.test('a diff without rows', async t => {
    const { viewer, renders } = await load(t)
    const c = terminal(t, tui)
    const text = await viewer(same, { colors: false }, c)
    t.equal(text, views.human(same, { colors: false }, c))
    t.match(text, 'No changes.')
    t.strictSame(renders, [])
  })
})

t.test('the viewer', async t => {
  const code = process.exitCode
  t.teardown(() => {
    process.exitCode = code
  })

  t.test('q leaves the exit status as it is', async t => {
    const { open, renders, output } = await load(t)
    process.exitCode = 1
    t.equal(await open(terminal(t, tui), 'q'), undefined)
    t.match(renders, [{ alternateScreen: true, exitOnCtrlC: false }])
    t.equal(process.exitCode, 1)
    // the list, in colour
    t.match(output(), /LOCKFILE DIFF/)
    t.match(output(), /\u{1b}\[44m/u, 'the cursor row')
  })

  t.test('Ctrl+C exits 130', async t => {
    const { open } = await load(t)
    process.exitCode = 1
    t.equal(await open(terminal(t, tui), '\u0003'), undefined)
    t.equal(process.exitCode, 130)
  })

  t.test('the lookup of --audit, and no other', async t => {
    // a filter that reads advisories leaves its own lookup in the diff
    const audited: DiffResult = {
      ...changed,
      diff: {
        ...changed.diff,
        advisories: {
          status: 'complete',
          checked: 2,
          unchecked: [],
          introduced: [
            {
              name: 'ms',
              version: '2.1.3',
              type: 'cve',
              id: 'CVE-1',
              severity: 'high',
            },
          ],
          fixed: [],
          carried: 0,
        },
      },
    }
    const cases: [string[], boolean][] = [
      [[...tui, '--audit'], true],
      [[...tui, '--target=:cve'], false],
    ]
    for (const [args, shown] of cases) {
      t.test(args.join(' '), async t => {
        const { open, output } = await load(t)
        await open(terminal(t, args), 'q', audited)
        t.equal(output().includes('SECURITY'), shown, 'SECURITY')
        t.equal(output().includes('1 advisory'), shown, 'line 2')
      })
    }
  })

  const lookup = (
    status: Advisories['status'],
    introduced: Advisories['introduced'] = [],
  ): Advisories => ({
    status,
    checked: 2,
    unchecked: [],
    introduced,
    fixed: [],
    carried: 0,
  })

  t.test('s looks up and leaves the exit status', async t => {
    const { steps, output, exits } = await load(t)
    // one that fails, then one that completes
    const answers = [
      lookup('failed'),
      lookup('complete', [
        {
          name: 'debug',
          version: '4.3.7',
          type: 'cve',
          id: 'CVE-1',
          severity: 'high',
        },
      ]),
    ]
    let calls = 0
    const r: DiffResult = {
      ...changed,
      audit: async () => answers[calls++] ?? lookup('failed'),
    }
    // what the command set for --exit-code
    process.exitCode = 1
    const conf = terminal(t, [...tui, '--exit-code'])
    t.equal(await steps(conf, r, 's', 's', 'q'), undefined)
    t.equal(calls, 2, 'asked again after one that failed')
    t.match(output(), 'advisory lookup failed')
    t.match(output(), 'SECURITY')
    t.equal(process.exitCode, 1)
    t.strictSame(exits, [], 'nothing left running')
  })

  // a request that holds the process open until it ends
  const holding = (t: Test) => {
    let timer: NodeJS.Timeout | undefined
    t.teardown(() => clearTimeout(timer))
    return () =>
      new Promise<Advisories>(res => {
        timer = globalThis.setTimeout(
          () => res(lookup('complete')),
          60_000,
        )
      })
  }

  t.test('Ctrl+C while a lookup runs', async t => {
    const { steps, exits } = await load(t)
    const r: DiffResult = { ...changed, audit: holding(t) }
    process.exitCode = 1
    // the process ends at once, the lookup never answered
    t.equal(
      await steps(terminal(t, tui), r, 's', '\u0003'),
      undefined,
    )
    t.equal(process.exitCode, 130)
    t.strictSame(exits, [130])
  })

  t.test('q while a lookup runs', async t => {
    const { steps, exits } = await load(t)
    const r: DiffResult = { ...changed, audit: holding(t) }
    process.exitCode = 1
    const conf = terminal(t, [...tui, '--exit-code'])
    t.equal(await steps(conf, r, 's', 'q'), undefined)
    t.strictSame(exits, [1], 'with the status the command set')
  })
})
