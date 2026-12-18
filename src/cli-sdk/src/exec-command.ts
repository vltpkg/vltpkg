/**
 * impl for `vlt run`, `vlt run-exec`, `vlt exec-local`, `vlt exec`
 * @module
 */

import { error } from '@vltpkg/error-cause'
import { isErrorWithCause } from '@vltpkg/types'
import type { NormalizedManifest } from '@vltpkg/types'
import type {
  exec,
  execFG,
  ExecOptions,
  run,
  runExec,
  runExecFG,
  RunExecOptions,
  runFG,
  RunFGResult,
  RunOptions,
  RunResult,
} from '@vltpkg/run'
import { Query } from '@vltpkg/query'
import { createDiffFilesProvider } from './query-diff-files.ts'
import { createDiffLockfileProvider } from './query-diff-lockfile.ts'
import { actual } from '@vltpkg/graph'
import { isRunResult } from '@vltpkg/run'
import { Monorepo } from '@vltpkg/workspaces'
import { ansiToAnsi } from 'ansi-to-pre'
import type { LoadedConfig } from './config/index.ts'
import {
  capDoc,
  clean,
  compare,
  doc,
  fence,
  MAX_INLINE,
  MAX_TEXT,
  projectLabel,
  truncated,
  val,
} from './markdown.ts'
import { stderr, stdout, styleTextStdout } from './output.ts'
import { reportedOutput } from './print-err.ts'
import type { Views } from './view.ts'
import type { SpawnResultStdioStrings } from '@vltpkg/promise-spawn'
import assert from 'node:assert'
import { basename, isAbsolute, resolve } from 'node:path'
import { createHostContextsMap } from './query-host-contexts.ts'
import { sortScopeLocations } from './sort-scope-locations.ts'

export type RunnerBG = typeof exec | typeof run | typeof runExec
export type RunnerFG = typeof execFG | typeof runExecFG | typeof runFG
export type RunnerOptions = ExecOptions & RunExecOptions & RunOptions
export type MultiRunResult = Record<string, RunResult>
export type ScriptSet = Record<string, string>
export type MultiScriptSet = Record<string, ScriptSet>
export type ExecResult =
  RunFGResult | MultiRunResult | ScriptSet | MultiScriptSet

const isScriptSet = (o: unknown): o is ScriptSet => {
  if (!o || typeof o !== 'object') return false
  for (const v of Object.values(o)) {
    if (typeof v !== 'string') return false
  }
  return true
}

const isMultiScriptSet = (
  o: ExecResult,
): o is Record<string, ScriptSet> => {
  for (const v of Object.values(o)) {
    if (!isScriptSet(v)) return false
  }
  return true
}

const isSingleSuccess = (
  o: RunResult,
): o is RunResult & { status: 0; signal: null } =>
  o.signal === null && o.status === 0

const setExitCode = (result: RunResult) => {
  /* c8 ignore next */
  process.exitCode ||= result.status ?? 1
}

// 523ms, 1.2s, 2m 5.3s
const formatElapsed = (ms: number): string => {
  if (Math.round(ms) < 1000) return `${Math.round(ms)}ms`
  const tenths = Math.round(ms / 100)
  const seconds = `${((tenths % 600) / 10).toFixed(1)}s`
  if (tenths < 600) return seconds
  return `${Math.floor(tenths / 600)}m ${seconds}`
}

export const views = {
  // run results for single or multiple will be printed along the way.
  human: result => {
    if (isScriptSet(result)) stdout('Scripts available:', result)
    else if (isMultiScriptSet(result)) {
      stdout('Scripts available:')
      for (const [path, scripts] of Object.entries(result)) {
        stdout(path, scripts)
      }
    }
  },
  json: result =>
    isRunResult(result) && isSingleSuccess(result) ?
      undefined
    : result,
  // nothing for one target, whose child owns stdio; the scripts when
  // no script was given; else the report of the tasks
  markdown: result => {
    if (isRunResult(result)) return undefined
    const { script, project } = contexts.get(result) ?? {}
    if (
      script === undefined &&
      (isScriptSet(result) || isMultiScriptSet(result))
    ) {
      return scriptList(result, project)
    }
    return taskReport(
      Object.entries(result as MultiRunResult),
      script,
    )
  },
} as const satisfies Views<ExecResult>

type ViewValues = 'human' | 'json' | 'inspect' | 'silent' | 'markdown'

export class ExecCommand<B extends RunnerBG, F extends RunnerFG> {
  bg: B
  fg: F
  arg0?: string
  args: string[]
  env?: NodeJS.ProcessEnv
  #monorepo?: Monorepo
  #nodes?: string[]
  #defaultIgnoreMissing = false
  // workspace labels are padded to this width in multi-workspace output
  #labelWidth = 0
  conf: LoadedConfig
  projectRoot: string
  view: ViewValues
  validViewValues = new Map<string, ViewValues>([
    ['human', 'human'],
    ['json', 'json'],
    ['inspect', 'inspect'],
    ['silent', 'silent'],
    ['markdown', 'markdown'],
  ])

  constructor(conf: LoadedConfig, bg: B, fg: F) {
    this.conf = conf
    this.bg = bg
    this.fg = fg
    const {
      projectRoot,
      positionals: [arg0, ...args],
    } = conf
    this.arg0 = arg0
    this.args = args
    this.projectRoot = projectRoot
    this.view = this.validViewValues.get(conf.values.view) ?? 'human'
  }

  #targetCount(): number {
    if (this.#nodes) return this.#nodes.length
    return this.#monorepo?.size ?? 1
  }

  hasArg0(): this is this & { arg0: string } {
    return !!this.arg0
  }

  async run(): Promise<ExecResult> {
    const { conf } = this

    const queryString = conf.get('scope')
    const paths = conf.get('workspace')
    const groups = conf.get('workspace-group')
    const recursive = conf.get('recursive')

    // scope takes precedence over workspaces or groups
    if (queryString) {
      this.#defaultIgnoreMissing = true
      const mainManifest = conf.options.packageJson.maybeRead(
        this.projectRoot,
      )
      let graph
      let monorepo: Monorepo | undefined
      if (mainManifest) {
        monorepo = Monorepo.load(this.projectRoot)
        graph = actual.load({
          ...conf.options,
          mainManifest,
          monorepo,
          loadManifests: false,
        })
      }
      const hostContexts = await createHostContextsMap(conf)
      const query = new Query({
        /* c8 ignore start */
        nodes: graph ? new Set(graph.nodes.values()) : new Set(),
        edges: graph?.edges ?? new Set(),
        importers: graph?.importers ?? new Set(),
        /* c8 ignore stop */
        securityArchive: undefined,
        hostContexts,
        diffFiles: createDiffFilesProvider(this.projectRoot),
        diffLockfile: createDiffLockfileProvider(this.projectRoot),
      })
      const { nodes } = await query.search(queryString, {
        signal: new AbortController().signal,
      })
      const locations: string[] = []
      for (const node of nodes) {
        const { location } = node.toJSON()
        assert(
          location,
          error(`node ${node.id} has no location`, {
            found: node,
          }),
        )
        locations.push(location)
      }
      this.#nodes = sortScopeLocations(locations, monorepo)
    } else if (paths?.length || groups?.length || recursive) {
      this.#defaultIgnoreMissing = true
      this.#monorepo = Monorepo.load(this.projectRoot, {
        load: { paths, groups },
      })
    }

    if (this.#targetCount() === 1) {
      const arg = this.fgArg()
      if (!arg) {
        return this.#withContext(this.noArgsSingle(), {
          dir: this.getCwd(),
        })
      }
      const result = await this.fg(arg)
      if (isRunResult(result)) {
        setExitCode(result)
      }
      return result
    }

    if (this.#targetCount() === 0) {
      if (queryString) {
        throw error('no matching nodes found for query', {
          found: queryString,
        })
      } else {
        throw error('no matching workspaces found', {
          /* c8 ignore next - already guarded */
          validOptions: [...(this.#monorepo?.load().paths() ?? [])],
        })
      }
    }

    if (!this.hasArg0()) {
      return this.#withContext(this.noArgsMulti(), {
        dir: this.projectRoot,
      })
    }

    const targets = this.getTargets()
    this.#labelWidth = Math.max(...targets.map(t => t.label.length))
    const totalStart = performance.now()

    // run across workspaces
    let failed = false as boolean
    let taskCount = 0
    let failedCount = 0
    // the tasks that ended, for the markdown view's report
    const tasks = new Map<string, RunResult>()
    const runInDir = async (
      cwd: string,
      label: string,
      signal?: AbortSignal,
    ) => {
      const start = performance.now()
      const arg = { ...this.bgArg(cwd), signal }
      const result = await this.bg(arg).catch((er: unknown) => {
        const elapsed = performance.now() - start
        if (isErrorWithCause(er) && isRunResult(er.cause)) {
          this.printResult(label, er.cause, elapsed)
          tasks.set(label, er.cause)
          // reported once, before the first failure ends the run
          if (this.view === 'markdown' && !failed) {
            stdout(capDoc(taskReport([...tasks], this.arg0)))
            reportedOutput.add(er.cause)
          }
        }
        failed = true
        throw er
      })
      const elapsed = performance.now() - start
      // If we are allowed to ignore missing commands, then command might be
      // an emptry string. If so, we don't print anything and return null to
      // be filtered out later.
      if (!result.command) return null
      taskCount++
      tasks.set(label, result)
      if (!isSingleSuccess(result)) failedCount++
      if (!failed) this.printResult(label, result, elapsed)
      return result
    }

    const resultMap = new Map<string, SpawnResultStdioStrings>()
    if (this.#nodes) {
      for (const { label, cwd } of targets) {
        const result = await runInDir(cwd, label)
        if (result) resultMap.set(label, result)
      }
    } else if (this.#monorepo) {
      // aborted on the first failure, killing the rest
      const wsResultMap = await this.#monorepo.run((ws, signal) =>
        runInDir(ws.fullpath, ws.path, signal),
      )
      for (const [ws, result] of wsResultMap) {
        if (result) resultMap.set(ws.path, result)
      }
    }

    // summary line, e.g. `3 tasks · 1 failed · 5.1s total`
    if (this.view === 'human' && taskCount > 0) {
      const summary = [
        `${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}`,
        ...(failedCount ? [`${failedCount} failed`] : []),
        `${formatElapsed(performance.now() - totalStart)} total`,
      ].join(' · ')
      stdout('\n' + styleTextStdout('dim', summary))
    }

    const results: Record<string, RunResult> = {}
    for (const [path, result] of resultMap) {
      results[path] = result
    }
    return this.#withContext(results, { script: this.arg0 })
  }

  // the markdown view also names the script that ran, or the package
  // in `dir` whose scripts are listed
  #withContext<R extends object>(
    result: R,
    { script, dir }: { script?: string; dir?: string },
  ): R {
    if (this.view === 'markdown') {
      contexts.set(result, {
        script,
        project:
          dir &&
          projectLabel(
            this.conf.options.packageJson.maybeRead(dir),
            dir,
          ),
      })
    }
    return result
  }

  printResult(path: string, result: RunResult, elapsed: number) {
    // a failure fails the command in every view, even with --no-bail
    if (!isSingleSuccess(result)) setExitCode(result)
    // non-human results just get printed at the end
    if (this.view !== 'human') return

    const label = styleTextStdout(
      'bold',
      path.padEnd(this.#labelWidth),
    )
    const time = styleTextStdout('dim', `(${formatElapsed(elapsed)})`)
    if (isSingleSuccess(result)) {
      /* c8 ignore start */
      if (result.stderr) stderr(ansiToAnsi(result.stderr))
      if (result.stdout) stdout(ansiToAnsi(result.stdout))
      /* c8 ignore stop */
      const check = styleTextStdout('green', '✓')
      stdout(`${label}  ${check} ${this.arg0} ${time}`)
    } else {
      const cross = styleTextStdout('red', '✗')
      const exit =
        result.signal ?
          `signal ${result.signal}`
        : `exit code ${result.status}`
      stdout(`${label}  ${cross} ${this.arg0} ${time}  ${exit}`)
      /* c8 ignore start */
      if (result.stderr) stderr(ansiToAnsi(result.stderr))
      if (result.stdout) stdout(ansiToAnsi(result.stdout))
      /* c8 ignore stop */
    }
  }

  /* c8 ignore start - env specific */
  interactiveShell(): string {
    return (
      process.env.SHELL ??
      this.conf.get('script-shell') ??
      (process.platform === 'win32' ? 'cmd.exe' : '/bin/sh')
    )
  }
  /* c8 ignore stop */

  // overridden by 'vlt run' which returns undefined
  defaultArg0(): string | undefined {
    return this.interactiveShell()
  }

  getCwd(): string {
    if (this.#nodes) {
      const [first] = this.#nodes
      assert(first, error('no nodes found'))
      return resolve(this.projectRoot, first)
    }
    // When no workspace/monorepo targeting is specified, use the current
    // working directory. This matches npx behavior and is required for
    // tools like node-gyp that must run in the correct directory.
    return (
      this.#monorepo?.values().next().value?.fullpath ?? process.cwd()
    )
  }

  fgArg(): RunnerOptions | undefined {
    const cwd = this.getCwd()
    const arg0 = this.arg0 ?? this.defaultArg0()

    // return undefined so noArgsSingle will be called instead
    if (typeof arg0 !== 'string') return

    return {
      cwd,
      arg0,
      args: this.args,
      env: this.env,
      ignoreMissing:
        this.conf.get('if-present') ?? this.#defaultIgnoreMissing,
      projectRoot: this.projectRoot,
      packageJson: this.conf.options.packageJson,
      'script-shell':
        this.arg0 ? this.conf.get('script-shell') : false,
      // the markdown view does not force colours on the child
      ...(this.view === 'markdown' ? { color: false } : {}),
    }
  }

  bgArg(this: this & { arg0: string }, cwd: string): RunnerOptions {
    return {
      cwd,
      acceptFail: !this.conf.get('bail'),
      ignoreMissing:
        this.conf.get('if-present') ?? this.#defaultIgnoreMissing,
      arg0: this.arg0,
      args: this.args,
      env: this.env,
      projectRoot: this.projectRoot,
      packageJson: this.conf.options.packageJson,
      'script-shell': this.conf.get('script-shell'),
    }
  }

  /* c8 ignore start - not used, only here to override */
  noArgsSingle(): ScriptSet {
    throw error('Failed to determine interactive shell to spawn')
  }
  /* c8 ignore stop - not used, only here to override */

  noArgsMulti(): MultiScriptSet {
    throw error(
      'Cannot spawn interactive shells in multiple workspaces',
    )
  }

  getTargets(): {
    label: string
    cwd: string
    manifest: NormalizedManifest
  }[] {
    const targets = []
    if (this.#nodes) {
      for (const location of this.#nodes) {
        const manifest = this.conf.options.packageJson.read(location)
        const label =
          /* c8 ignore next */
          location.startsWith('./') ? location.slice(2) : location
        const cwd = resolve(this.projectRoot, location)
        targets.push({ label, cwd, manifest })
      }
    } else if (this.#monorepo) {
      this.#monorepo.runSync(ws => {
        targets.push({
          label: ws.path,
          cwd: ws.fullpath,
          manifest: ws.manifest,
        })
      })
    }
    return targets
  }
}

/** set by ExecCommand on the result it returns, for the markdown view */
const contexts = new WeakMap<
  object,
  { script?: string; project?: string }
>()

/** a failed run's report fits this, so it and the error stay small */
const MAX_REPORT = 8_000
/** the least output shown of a failed task */
const MIN_OUTPUT = 400
/** the titles and fences around a failed task's output */
const OUTPUT_FRAME = 200

const count = (n: number, unit: string): string =>
  `${n} ${unit}${n === 1 ? '' : 's'}`

/** `vlt run` with no script: the scripts of one or several packages */
const scriptList = (
  result: ScriptSet | MultiScriptSet,
  project?: string,
): string | undefined => {
  // names and commands are manifest text: the rows go in a fence
  const rows = (scripts: ScriptSet, indent = '') =>
    Object.entries(scripts).map(
      ([name, command]) =>
        `${indent}${clean(name, { max: MAX_INLINE })}: ${clean(command, { max: MAX_TEXT })}`,
    )
  let head: string
  let lines: string[]
  if (isScriptSet(result)) {
    lines = rows(result)
    head = count(lines.length, 'script')
  } else {
    const packages = Object.entries(result).sort(([a], [b]) =>
      compare(a, b),
    )
    lines = packages.flatMap(([path, scripts]) => [
      `${clean(path, { max: MAX_INLINE })}:`,
      ...rows(scripts, '  '),
    ])
    head = `${count(lines.length - packages.length, 'script')} in ${count(packages.length, 'package')}`
  }
  return doc(
    project ? `${project}: ${head}` : head,
    fence(lines.join('\n'), 'text'),
  )
}

/**
 * A run across several targets: a summary line, one row per task, then
 * the end of each failed task's output, fitted to {@link MAX_REPORT}.
 */
const taskReport = (
  tasks: [path: string, result: RunResult][],
  script?: string,
): string => {
  const sorted = tasks.sort(([a], [b]) => compare(a, b))
  const failed = sorted.filter(
    ([, result]) => !isSingleSuccess(result),
  )
  const name =
    script === undefined ? ''
    : isAbsolute(script) ? `${val(basename(script))}: `
    : `${val(script)}: `
  const head = `${name}${count(sorted.length, 'task')}, ${failed.length} failed`
  // paths are project text: the rows go in a fence
  const rows = fence(
    sorted
      .map(
        ([path, result]) =>
          `${clean(path, { max: MAX_INLINE })}: ${isSingleSuccess(result) ? 'ok' : `failed (${exit(result)})`}`,
      )
      .join('\n'),
    'text',
  )
  const cut = (shown: number) =>
    truncated(
      shown,
      failed.length,
      "failed tasks' output",
      '--view=json prints the whole result',
    )
  // the room left once the head, a cut note and the rows are printed
  let room =
    MAX_REPORT -
    head.length -
    cut(failed.length).length -
    rows.length -
    4
  const outputs: string[] = []
  for (const [path, result] of failed) {
    const left = failed.length - outputs.length
    const max = Math.min(
      MAX_TEXT,
      Math.max(MIN_OUTPUT, Math.floor(room / left) - OUTPUT_FRAME),
    )
    const output = taskOutput(path, result, max)
    if (output.length + 2 > room) break
    room -= output.length + 2
    outputs.push(output)
  }
  return [
    outputs.length < failed.length ?
      `${head}\n${cut(outputs.length)}`
    : head,
    rows,
    ...outputs,
  ]
    .filter(Boolean)
    .join('\n\n')
}

const exit = (result: RunResult): string =>
  result.signal ? `signal ${result.signal}` : `exit ${result.status}`

/**
 * The end of what a failed task printed, `max` characters for both
 * streams: half each, or what the other one does not use. When its
 * `post` script failed, that script's output.
 */
const taskOutput = (
  path: string,
  result: RunResult,
  max: number,
): string => {
  const step =
    result.post && !isSingleSuccess(result.post) ?
      result.post
    : result
  const out = clean(step.stdout, { multiline: true }).trim()
  const err = clean(step.stderr, { multiline: true }).trim()
  const half = Math.floor(max / 2)
  const block = (stream: string, text: string, max: number) => {
    const tail = fence(text, 'text', { max, tail: true })
    return tail && `${val(path)} ${stream}:\n${tail}`
  }
  return [
    block('stdout', out, Math.max(half, max - err.length)),
    block('stderr', err, Math.max(half, max - out.length)),
  ]
    .filter(Boolean)
    .join('\n\n')
}
