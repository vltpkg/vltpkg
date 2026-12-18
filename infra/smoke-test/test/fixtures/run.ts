import t from 'tap'
import type { Test } from 'tap'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import assert from 'node:assert'
import { stripVTControlCharacters } from 'node:util'
import { realpathSync } from 'node:fs'
import { ansiToAnsi } from 'ansi-to-pre'
import { whichSync } from '@vltpkg/which'
import {
  BINS_DIR,
  createArtifacts,
  createVariants,
  isVariant,
  VARIANTS,
} from '@vltpkg/infra-build'
import type {
  Bin,
  Variant,
  VariantOptions,
} from '@vltpkg/infra-build'

// only bundle the vlt binary since that is all we test
export const Bins = ['vlt'] as const

const filterVariants = (variants: readonly Variant[]) => {
  const filter =
    process.env.SMOKE_TEST_VARIANTS?.split(',').filter(isVariant)
  return filter ? variants.filter(v => filter.includes(v)) : variants
}

export const allVariants = filterVariants(VARIANTS)

export const Artifacts = createArtifacts({
  bins: Bins,
  cleanup: !t.saveFixture,
  windows: process.platform === 'win32',
  dirs: {
    Source: BINS_DIR,
    Bundle: join(process.cwd(), '.build-bundle'),
  },
})

export const Variants = createVariants({
  artifacts: Artifacts,
  node: realpathSync(whichSync('node')),
})

export type FixtureDir = Parameters<typeof t.fixture<'dir'>>[1]

export type CommandFixtureDirectory =
  | 'root'
  | 'project'
  | 'config'
  | 'cache'
  | 'data'
  | 'state'
  | 'runtime'

export type CommandFixtures = Record<
  CommandFixtureDirectory,
  FixtureDir
>

export type SharedCommandOptions = {
  bin?: Bin
  /** default: the project dir */
  cwd?: string
  /** replaces the variant's command */
  command?: string[]
  packageJson?: boolean | Record<string, unknown>
  env?: NodeJS.ProcessEnv
  debug?: boolean
  tty?: boolean
  timeout?: number
  shell?: boolean
  cleanOutput?: (output: string) => string
  onOutput?: (
    options: Omit<SpawnCommandResult, 'status' | 'signal'> & {
      kill: (signal?: NodeJS.Signals) => void
      /** to stdin, eg to answer a prompt; one per spawn */
      write: (data: string) => void
      /** the size of the terminal; only with `tty` */
      resize: (columns: number, rows: number) => void
    },
  ) => void
}

export type SpawnCommandOptions = SharedCommandOptions & {
  dirs: Record<CommandFixtureDirectory, string>
}

export type SpawnCommandResult = {
  status: number | null
  signal: string | null
  stdout: string
  stderr: string
  output: string
}

export type CommandOptions = SharedCommandOptions &
  Partial<Record<CommandFixtureDirectory, FixtureDir>>

export type CommandResult = {
  status: number | null
  signal: string | null
  stdout: string
  stderr: string
  output: string
  raw: {
    stdout: string
    stderr: string
    output: string
  }
  dirs: Record<CommandFixtureDirectory, string>
}

export type Command = (
  t: Test,
  args?: string[],
  options?: CommandOptions,
) => Promise<CommandResult>

export type MultipleCommandOptions = CommandOptions & {
  variants?: readonly Variant[]
  match?: false | Exclude<keyof CommandResult, 'dirs'>[]
  test?: (
    options: CommandResult & {
      t: Test
      variant: Variant
      run: (
        args?: string[],
        options?: Omit<SpawnCommandOptions, 'dirs'>,
      ) => Promise<Omit<CommandResult, 'dirs'>>
    },
  ) => Promise<void>
}

const spawnCommand = async (
  t: Test,
  variant: VariantOptions,
  args: string[] = [],
  {
    dirs,
    env,
    debug = !!process.env.CI,
    bin = 'vlt',
    tty = false,
    timeout,
    shell,
    cleanOutput = v => v,
    onOutput,
    cwd = dirs.project,
    command,
  }: SpawnCommandOptions,
) => {
  const [cmd, ...commandArgs] = command ?? variant.args(bin)
  assert(cmd, 'no command')

  // The logs will also be truncated after a certain number of lines because we
  // don't need to see all the output, just whether it happened or not.
  const debugLog =
    debug ?
      (title: string, msg?: string) => {
        const lines = msg?.trim().split('\n') ?? []
        const length = lines.length
        if (length > 20) {
          lines.length = 20
          lines.push(`__${length - 20} more lines__`)
        }
        const prefix = `[${title}] `
        t.comment(prefix + lines.join(`\n${prefix}`))
      }
    : null

  debugLog?.('START')

  const { stdout, stderr, output, ...res } =
    await new Promise<SpawnCommandResult>((res, rej) => {
      const outputs = {
        stdout: '',
        stderr: '',
        output: '',
      }

      const spawnEnv = {
        // pin registry.npmjs.org so CI does not depend on the shared
        // public mirror (the built-in npm alias). individual tests can
        // override this.
        VLT_REGISTRY: 'https://registry.npmjs.org/',
        VLT_REGISTRIES: 'npm=https://registry.npmjs.org/',
        ...variant.env,
        ...env,
        // We stop walking to find config at $HOME so set that to the root
        // testdir that was created to ensure we never walk up to our own
        // project root.
        HOME: dirs.root,
        USERPROFILE: dirs.root,
        // Make sure tests are isolated by locking all XDG dirs to the testdir
        XDG_CONFIG_HOME: dirs.config,
        XDG_CACHE_HOME: dirs.cache,
        XDG_DATA_HOME: dirs.data,
        XDG_STATE_HOME: dirs.state,
        XDG_RUNTIME_DIR: dirs.runtime,
        // PATH is only set to what the variant (or test) needs
        PATH: env?.PATH ?? variant.PATH ?? '',
      }

      if (tty) {
        return import('node-pty')
          .then(({ spawn: spawnPty }) => {
            const proc = spawnPty(cmd, [...commandArgs, ...args], {
              cwd,
              env: spawnEnv,
            })
            const kill = (s: NodeJS.Signals = 'SIGTERM') => {
              debugLog?.('KILL', s)
              proc.kill(s)
            }
            const write = (d: string) => proc.write(d)
            const resize = (c: number, r: number) => proc.resize(c, r)
            proc.onData(data => {
              // node-pty does not allow for separating stdout and stderr so we have
              // to treat all data as both stdout and stderr. This means we can't
              // use tty:true in smoke tests to test what is on stdout vs stderr.
              outputs.stdout += data
              outputs.stderr += data
              outputs.output += data
              // This is only used for debugging so we resolve all ansi control
              // sequences and then strip colors to make it easier to read the logs.
              debugLog?.(
                'TTY',
                stripVTControlCharacters(ansiToAnsi(data)),
              )
              onOutput?.({ ...outputs, kill, write, resize })
            })
            proc.onExit(({ exitCode, signal }) =>
              res({
                ...outputs,
                status: exitCode,
                signal: signal?.toString() ?? null,
              }),
            )
          })
          .catch(rej)
      }

      const proc = spawn(cmd, [...commandArgs, ...args], {
        cwd,
        windowsHide: true,
        env: spawnEnv,
        timeout,
        shell,
      })
      const kill = (s: NodeJS.Signals = 'SIGTERM') => {
        const result = proc.kill(s)
        debugLog?.('KILL', `${s}=${result}`)
      }
      const write = (d: string) => {
        proc.stdin.write(d)
      }
      const resize = () => {}
      proc.stdout.on('data', d => {
        const chunk = `${d.toString()}`
        outputs.stdout += chunk
        outputs.output += chunk
        debugLog?.('STDOUT', chunk)
        onOutput?.({ ...outputs, kill, write, resize })
      })
      proc.stderr.on('data', d => {
        const chunk = `${d.toString()}`
        outputs.stderr += chunk
        outputs.output += chunk
        debugLog?.('STDERR', chunk)
        onOutput?.({ ...outputs, kill, write, resize })
      })
      proc.on('close', (code, signal) =>
        res({
          ...outputs,
          status: code,
          signal,
        }),
      )
      proc.on('error', err => rej(err))
    })

  debugLog?.('CLOSE')

  const defaultClean = (output: string) =>
    output.trim().replaceAll(dirs.root, '{{CWD}}')

  return {
    ...res,
    raw: { stdout, stderr, output },
    stdout: cleanOutput(defaultClean(stdout)),
    stderr: cleanOutput(defaultClean(stderr)),
    output: cleanOutput(defaultClean(output)),
  }
}

export const runVariant = async (
  variant: VariantOptions,
  t: Test,
  args?: string[],
  { packageJson = true, ...options }: CommandOptions = {},
): Promise<CommandResult> => {
  const root = t.testdir({
    project: {
      ...(packageJson ?
        {
          'package.json': JSON.stringify(
            packageJson === true ? { name: t.fullname } : packageJson,
            null,
            2,
          ),
        }
      : undefined),
      ...options.project,
    },
    config: { ...options.config },
    cache: { ...options.cache },
    data: { ...options.data },
    state: { ...options.state },
    runtime: { ...options.runtime },
    ...options.root,
  } satisfies Omit<CommandFixtures, 'root'>)

  const dirs: Record<CommandFixtureDirectory, string> = {
    root,
    project: join(root, 'project'),
    config: join(root, 'config'),
    cache: join(root, 'cache'),
    data: join(root, 'data'),
    state: join(root, 'state'),
    runtime: join(root, 'runtime'),
  }

  return {
    ...(await spawnCommand(t, variant, args, {
      dirs,
      ...options,
    })),
    dirs,
  }
}

// Export all variants as individual commands
export const source: Command = (...args) =>
  runVariant(Variants.Source, ...args)

export const bundle: Command = (...args) =>
  runVariant(Variants.Bundle, ...args)

export const runMultiple = async (
  t: Test,
  args?: string[],
  {
    test,
    variants = allVariants,
    match = ['status', 'stdout', 'stderr'],
    ...options
  }: MultipleCommandOptions = {},
) => {
  // tap runs sibling subtests one at a time unless the parent's jobs
  // is above 1, so raise it while the variants run
  const { jobs } = t
  t.jobs = variants.length
  const variantResults: [Variant, CommandResult][] =
    await Promise.all(
      variants.map(async variant => {
        let result = {} as CommandResult
        await t.test(variant, async t => {
          result = await runVariant(
            Variants[variant],
            t,
            args,
            options,
          )
          await test?.({
            ...result,
            t,
            variant,
            // allow tests to run followup commands for each variant
            run: (args, runOptions) =>
              spawnCommand(t, Variants[variant], args, {
                dirs: result.dirs,
                ...options,
                ...runOptions,
              }),
          })
        })
        return [variant, result]
      }),
    )

  t.jobs = jobs

  t.equal(variantResults.length, variants.length, 'ran all variants')

  const defaultVariant = variantResults[0]

  assert(defaultVariant, 'no default result')

  const [defaultType, defaultResult] = defaultVariant

  if (match) {
    for (const [type, result] of variantResults) {
      if (type === defaultType) {
        continue
      }

      for (const key of match) {
        t.equal(
          result[key],
          defaultResult[key],
          `${type}.${key} === ${defaultType}.${key}`,
        )
      }
    }
  }

  return {
    ...defaultResult,
    variants: Object.fromEntries(variantResults),
  }
}
