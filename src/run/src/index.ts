import { error } from '@vltpkg/error-cause'
import { userAgent } from '@vltpkg/user-agent'
import { PackageJson } from '@vltpkg/package-json'
import type {
  PromiseSpawnOptions,
  SpawnResultNoStdio,
  SpawnResultStdioStrings,
} from '@vltpkg/promise-spawn'
import { promiseSpawn } from '@vltpkg/promise-spawn'
import type { Manifest } from '@vltpkg/types'
import { foregroundChild } from 'foreground-child'
import { proxySignals } from 'foreground-child/proxy-signals'
import { statSync } from 'node:fs'
import { delimiter, resolve, sep } from 'node:path'
import { walkUp } from 'walk-up-path'
import {
  getNodeGypShimDir,
  hasNodeGypReference,
  hasNodeGypBinding,
} from './node-gyp.ts'

// Re-export all named exports from node-gyp.ts
export * from './node-gyp.ts'

/**
 * The user agent string set as `npm_config_user_agent` in lifecycle script
 * environments. Matches the `user-agent` header sent with registry requests.
 */
export const npmConfigUserAgent = userAgent

/** map of which node_modules/.bin folders exist */
const dotBins = new Map<string, boolean>()

/** Check if a directory exists, and cache result */
const dirExists = (p: string) => {
  const cached = dotBins.get(p)
  if (cached !== undefined) return cached
  try {
    const isDir = statSync(p).isDirectory()
    dotBins.set(p, isDir)
    return isDir
  } catch {
    dotBins.set(p, false)
    return false
  }
}

const nmBin = `${sep}node_modules${sep}.bin`

/**
 * Add all existing `node_modules/.bin` folders to the PATH that
 * exist between the cwd and the projectRoot, so dependency bins
 * are found, with closer paths higher priority.
 *
 * If command contains node-gyp reference, also inject the shim directory
 * as a fallback (after all existing PATH entries).
 */
const addPaths = async (
  projectRoot: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  command?: string,
): Promise<NodeJS.ProcessEnv> => {
  // Windows env keys are case-insensitive, and PATH is usually `Path`
  const pathKeys = Object.keys(env).filter(k => /^path$/i.test(k))
  const PATHsplit = pathKeys.flatMap(
    k => env[k]?.split(delimiter) ?? [],
  )
  const paths = new Set<string>()

  // anything in the PATH that already has node_modules/.bin is a thing
  // we put there, perhaps for the vlx exec cache usage
  for (const p of PATHsplit) {
    if (p.endsWith(nmBin)) {
      paths.add(p)
    }
  }
  for (const p of walkUp(cwd)) {
    const dotBin = resolve(p, 'node_modules/.bin')
    if (dirExists(dotBin)) paths.add(dotBin)
    if (p === projectRoot) break
  }
  for (const p of PATHsplit) {
    /* c8 ignore next - pretty rare to have an empty entry */
    if (p) paths.add(p)
  }

  // If command has node-gyp, inject shim directory as fallback (last)
  if (command && hasNodeGypReference(command)) {
    try {
      const shimDir = await getNodeGypShimDir()
      paths.add(shimDir)
      /* c8 ignore start */
    } catch {
      // Ignore shim creation errors, command will fail naturally if node-gyp is needed
    }
    /* c8 ignore stop */
  }

  const PATH = [...paths].join(delimiter)
  for (const k of pathKeys) env[k] = PATH
  env.PATH = PATH
  return env
}

/** options shared by run() and exec() */
export type SharedOptions = PromiseSpawnOptions & {
  /** additional arguments to pass to the command */
  args?: string[]
  /** the root of the project, which we don't walk up past */
  projectRoot: string

  /** the directory where the package.json lives and the script runs */
  cwd: string
  /**
   * environment variables to set. `process.env` is always included,
   * to omit fields, set them explicitly to undefined.
   *
   * vlt will add some of its own, as well:
   * - npm_lifecycle_event: the event name
   * - npm_lifecycle_script: the command in package.json#scripts
   * - npm_package_json: path to the package.json file
   * - VLT_* envs for all vlt configuration values that are set
   */
  env?: NodeJS.ProcessEnv
  /**
   * the shell to run the script in. If not set, then the default
   * platform-specific shell will be used.
   */
  'script-shell'?: boolean | string

  /**
   * If true, then `FORCE_COLOR=1` will be set in the environment so that
   * scripts will typically have colored output enablled, even if the output
   * is not a tty.
   */
  color?: boolean
}

/**
 * Options for run() and runFG()
 */
export type RunOptions = SharedOptions & {
  /** the name of the thing in package.json#scripts */
  arg0: string
  /**
   * pass in a @vltpkg/package-json.PackageJson instance, and
   * it'll be used for reading the package.json file. Optional,
   * may improve performance somewhat.
   */
  packageJson?: PackageJson

  /**
   * Pass in a manifest to avoid having to read it at all
   */
  manifest?: Pick<
    Manifest,
    'scripts' | 'gypfile' | 'hasInstallScript'
  >

  /**
   * if the script is not defined in package.json#scripts, just ignore it and
   * treat as success. Otherwise, treat as an error. Default false.
   */
  ignoreMissing?: boolean

  /**
   * skip the pre/post commands, just run the one specified.
   * This can be used to run JUST the specified script, without any
   * pre/post commands.
   */
  ignorePrePost?: boolean
}

/**
 * Options for exec() and execFG()
 */
export type ExecOptions = SharedOptions & {
  /** the command to execute */
  arg0: string
}

/**
 * Options for runExec() and runExecFG()
 */
export type RunExecOptions = SharedOptions & {
  /**
   * Either the command to be executed, or the event to be run
   */
  arg0: string
  /**
   * pass in a @vltpkg/package-json.PackageJson instance, and
   * it'll be used for reading the package.json file. Optional,
   * may improve performance somewhat.
   */
  packageJson?: PackageJson
}

/**
 * Run a package.json#scripts event in the background
 */
export const run = async (options: RunOptions): Promise<RunResult> =>
  runImpl(options, exec, '')

/**
 * Run a package.json#scripts event in the foreground
 */
export const runFG = async (
  options: RunOptions,
): Promise<RunFGResult> => runImpl(options, execFG, null)

/** Return type of {@link run} */
export type RunResult = SpawnResultStdioStrings & {
  pre?: SpawnResultStdioStrings
  post?: SpawnResultStdioStrings
}

/** Return type of {@link runFG} */
export type RunFGResult = SpawnResultNoStdio & {
  pre?: SpawnResultNoStdio
  post?: SpawnResultNoStdio
}

export const isRunResult = (v: unknown): v is RunResult =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  'stdout' in v &&
  'stderr' in v &&
  'status' in v &&
  'signal' in v

/**
 * Return type of {@link run} or {@link runFG}, as determined by their base
 * type
 * @internal
 */
export type RunImplResult<
  R extends SpawnResultNoStdio | SpawnResultStdioStrings,
> = R & { pre?: R; post?: R }

/**
 * Internal implementation of run() and runFG(), since they're mostly identical
 */
const runImpl = async <
  R extends SpawnResultNoStdio | SpawnResultStdioStrings,
>(
  options: RunOptions,
  execImpl: (options: ExecOptions) => Promise<R>,
  empty: R['stdout'],
): Promise<RunImplResult<R>> => {
  const {
    arg0,
    packageJson = new PackageJson(),
    ignoreMissing = false,
    manifest,
    'script-shell': shell = true,
    ...execArgs
  } = options
  const pjPath = resolve(options.cwd, 'package.json')
  // npm adds a `"install": "node-gyp rebuild"` if a binding.gyp
  // is present at the time of publish, EVEN IF it's not included
  // in the package. So, we need to read the actual package.json
  // in those cases. Likewise an abbreviated registry manifest only
  // says `hasInstallScript`, and the scripts live on disk.
  const untrustworthy =
    !!manifest &&
    ((manifest.gypfile === true &&
      arg0 === 'install' &&
      manifest.scripts?.install === 'node-gyp rebuild') ||
      (manifest.hasInstallScript === true && !manifest.scripts))
  const pj =
    (untrustworthy ? undefined : manifest) ??
    packageJson.read(options.cwd)
  const { scripts } = pj

  const command =
    scripts?.[arg0] ??
    // npm's implicit install behavior: "If there is a binding.gyp file in the
    // root of your package and you haven't defined your own install or preinstall
    // scripts, npm will default the install command to compile using node-gyp
    // via node-gyp rebuild"
    ((
      arg0 === 'install' &&
      !scripts?.install &&
      !scripts?.preinstall &&
      hasNodeGypBinding(options.cwd)
    ) ?
      'node-gyp rebuild'
    : undefined)

  // Check for pre/post commands even if main command doesn't exist for cases
  // like packages that have only a preinstall or postinstall script.
  const precommand = !options.ignorePrePost && scripts?.[`pre${arg0}`]
  const postcommand =
    !options.ignorePrePost && scripts?.[`post${arg0}`]

  const emptyResult = () =>
    ({
      command: '',
      args: execArgs.args ?? [],
      cwd: options.cwd,
      status: 0,
      signal: null,
      stdout: empty,
      stderr: empty,
    }) as R

  const execCommand = (command: string, preOrPost?: 'pre' | 'post') =>
    execImpl({
      arg0: command,
      ...execArgs,
      'script-shell': shell,
      // pre/post scripts always have empty args, main script uses execArgs.args
      args: preOrPost ? [] : (execArgs.args ?? []),
      env: {
        ...execArgs.env,
        npm_config_user_agent: npmConfigUserAgent,
        npm_package_json: pjPath,
        npm_lifecycle_event: `${preOrPost ?? ''}${arg0}`,
        npm_lifecycle_script: command,
      },
    })

  if (!command && !precommand && !postcommand) {
    if (ignoreMissing) {
      return emptyResult()
    }
    throw error('Script not defined in package.json', {
      name: arg0,
      cwd: options.cwd,
      args: options.args,
      path: pjPath,
      manifest: pj,
    })
  }

  const pre =
    precommand ? await execCommand(precommand, 'pre') : undefined

  if (pre?.status || pre?.signal) {
    return {
      ...pre,
    }
  }

  const main = command ? await execCommand(command) : emptyResult()

  if (main.signal || main.status) {
    return {
      ...main,
      ...(pre ? { pre } : {}),
    }
  }

  const post =
    postcommand ? await execCommand(postcommand, 'post') : undefined

  if (post?.signal || post?.status) {
    return {
      ...main,
      ...(pre ? { pre } : {}),
      post,
      signal: post.signal,
      status: post.status,
    } as RunImplResult<R>
  }

  return {
    ...main,
    ...(pre ? { pre } : {}),
    ...(post ? { post } : {}),
  }
}

/**
 * Escapes a string for safe inclusion in a POSIX shell command.
 * Wraps in single quotes and escapes any embedded single quotes.
 */
const shellEscape = (s: string): string =>
  `'${s.replace(/'/g, "'\\''")}'`

const isPosixShell = (shell: boolean | string): boolean => {
  if (typeof shell === 'string')
    return !/(^|\\)cmd\.exe$/i.test(shell)
  return process.platform !== 'win32'
}

/**
 * When running through a POSIX shell, Node.js joins `spawn(cmd, args)`
 * into a single string without escaping (DEP0190). This means
 * characters like `#` are interpreted as shell comments, silently
 * swallowing the rest of the command line.
 *
 * Fix: append shell-escaped args directly to the command string
 * so the script is still shell-interpreted but args are passed
 * literally.
 *
 * On Windows with cmd.exe, these characters are not special, so
 * we leave args as-is to avoid injecting POSIX quotes that cmd.exe
 * would pass through literally.
 */
const withShellArgs = (
  shell: boolean | string,
  arg0: string,
  args: string[],
): [cmd: string, args: string[]] => {
  if (!shell || args.length === 0 || !isPosixShell(shell))
    return [arg0, args]
  return [`${arg0} ${args.map(shellEscape).join(' ')}`, []]
}

/**
 * Execute an arbitrary command in the background
 */
export const exec = async (
  options: ExecOptions,
): Promise<SpawnResultStdioStrings> => {
  const {
    arg0,
    args = [],
    cwd,
    env = {},
    projectRoot,
    'script-shell': shell = false,
    color = false,
    ...spawnOptions
  } = options

  const [spawnCmd, spawnArgs] = withShellArgs(shell, arg0, args)

  const p = promiseSpawn(spawnCmd, spawnArgs, {
    // `signal` kills it when aborted
    ...spawnOptions,
    shell,
    stdio: 'pipe',
    stdioString: true,
    cwd,
    env: await addPaths(
      projectRoot,
      cwd,
      {
        ...process.env,
        ...env,
        FORCE_COLOR: color && process.stdout.isTTY ? '1' : '0',
      },
      arg0,
    ),
    windowsHide: true,
  })
  proxySignals(p.process)
  // rejected on 'error'; a killed shell's own child would keep these
  // pipes, and so this process, open
  p.process.on('error', () => {
    p.process.stdout.destroy()
    p.process.stderr.destroy()
  })
  return await p
}

/**
 * Execute an arbitrary command in the foreground
 */
export const execFG = async (
  options: ExecOptions,
): Promise<SpawnResultNoStdio> => {
  const {
    arg0,
    args = [],
    cwd,
    projectRoot,
    env = {},
    'script-shell': shell = false,
    color = true,
    signal,
    ...spawnOptions
  } = options

  const [spawnCmd, spawnArgs] = withShellArgs(shell, arg0, args)

  const processEnv = await addPaths(
    projectRoot,
    cwd,
    {
      ...process.env,
      ...env,
      FORCE_COLOR: color ? '1' : '0',
    },
    arg0,
  )

  return new Promise<SpawnResultNoStdio>(res => {
    foregroundChild(
      spawnCmd,
      spawnArgs,
      {
        ...spawnOptions,
        shell,
        cwd,
        env: processEnv,
      },
      (status, signal) => {
        res({
          command: arg0,
          args,
          cwd,
          stdout: null,
          stderr: null,
          status,
          signal,
        })
        return false
      },
    )
  })
}

const runExecImpl = async <
  R extends SpawnResultNoStdio | SpawnResultStdioStrings,
>(
  options: RunExecOptions,
  runImpl: (options: RunOptions) => Promise<RunImplResult<R>>,
  execImpl: (options: ExecOptions) => Promise<R>,
): Promise<R | RunImplResult<R>> => {
  const { arg0, packageJson = new PackageJson(), ...args } = options
  const pj = packageJson.read(options.cwd)
  const { scripts } = pj
  const command = scripts?.[arg0]
  if (command) {
    return runImpl({ ...args, packageJson, arg0 })
  } else {
    return execImpl({ ...args, arg0 })
  }
}

/**
 * If the arg0 is a defined package.json script, then run(), otherwise exec()
 */
export const runExec = async (
  options: RunExecOptions,
): Promise<RunResult | SpawnResultStdioStrings> =>
  runExecImpl<SpawnResultStdioStrings>(options, run, exec)

/**
 * If the arg0 is a defined package.json script, then runFG(), otherwise
 * execFG()
 */
export const runExecFG = async (
  options: RunExecOptions,
): Promise<RunFGResult | SpawnResultNoStdio> =>
  runExecImpl<SpawnResultNoStdio>(options, runFG, execFG)
