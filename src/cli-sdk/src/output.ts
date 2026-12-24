import { error } from '@vltpkg/error-cause'
import { mark } from '@vltpkg/output/trace'
import type { WriteStream } from 'node:tty'
import {
  formatWithOptions,
  styleText as utilStyleText,
} from 'node:util'
import { createSupportsColor } from 'supports-color'
import { defaultView } from './config/definition.ts'
import { globalCommands } from './global-project.ts'
import { sweepPendingRemove } from './global-state.ts'
import type { LoadedConfig } from './config/index.ts'
import type { Command } from './index.ts'
import {
  capDoc,
  clean,
  markdownFallback,
  mdValue,
} from './markdown.ts'
import { printErr, formatOptions } from './print-err.ts'
import {
  hasConfiguredRegistry,
  hasNpmRegistry,
  hasReadableRegistry,
  missingNpmRegistryError,
  missingRegistryError,
} from './require-registry.ts'
import type { LazyView, View, ViewOptions, Views } from './view.ts'
import { isLazyView, isViewClass, loadLazyView } from './view.ts'
import {
  commandMarkdownHelp,
  generateDefaultHelp,
  generateFullHelp,
  generateMarkdownHelp,
} from './custom-help.ts'
import {
  flush as flushTelemetry,
  trackCommand,
  trackError,
} from './telemetry.ts'
import { startRequestLog } from './verbose-log.ts'

/* c8 ignore start - CI env detection is a best-effort heuristic */
export const isCI = (): boolean =>
  !!(
    process.env.CI ||
    process.env.GITHUB_ACTIONS ||
    process.env.GITLAB_CI ||
    process.env.CIRCLECI ||
    process.env.JENKINS_URL ||
    process.env.BUILDKITE ||
    process.env.TRAVIS
  )
/* c8 ignore stop */

export const supportsColor = (stream: WriteStream) => {
  // the npm CLI's rule: any NO_COLOR but '' or '0' turns color off
  const { NO_COLOR } = process.env
  if (NO_COLOR && NO_COLOR !== '0') return false
  const res = createSupportsColor(stream, { sniffFlags: false })
  if (res === false) return false
  /* c8 ignore next */
  return res.level > 0
}

// eslint-disable-next-line no-console
export const stdout = (...args: unknown[]) => console.log(...args)
// eslint-disable-next-line no-console
export const stderr = (...args: unknown[]) => console.error(...args)

/** the part of a stdio stream that {@link flushStream} waits on */
export type FlushableStream = {
  writableLength: number
  write: (chunk: string, cb: () => void) => boolean
  end: (cb: () => void) => unknown
}

/**
 * Resolve once everything already handed to `stream` has reached the
 * other end. A zero length write is enough: writes complete in order,
 * so its callback cannot run ahead of the ones already queued.
 */
export const flushStream = (stream: FlushableStream) =>
  new Promise<void>(res => {
    // Bun reports an empty queue at all times, and only end() waits for it
    if (process.versions.bun) return void stream.end(() => res())
    if (!stream.writableLength) return res()
    stream.write('', () => res())
  })

/**
 * Exit, but only once stdout and stderr have drained.
 *
 * Writes to a pipe are async, and `process.exit()` throws away whatever
 * is still queued for one. Piped output is exactly what CI gives us, so
 * exiting right after printing crops the output at the 64k pipe buffer,
 * and since the error is printed last, the error is what gets lost.
 */
export const flushAndExit = async (
  code?: Parameters<typeof process.exit>[0],
): Promise<never> => {
  await Promise.all([
    flushStream(process.stdout),
    flushStream(process.stderr),
  ])
  return process.exit(code)
}

type StyleTextFn = (
  format: Parameters<typeof utilStyleText>[0],
  s: string,
) => string

/* c8 ignore start */
const styleText: StyleTextFn = (f, s) =>
  utilStyleText(f, s, { validateStream: false })
/* c8 ignore stop */

// TODO: stop exporting mutable variables once exec output is refactored
/* c8 ignore start */
export let styleTextStdout: StyleTextFn = (_, s) => s
export let styleTextStderr: StyleTextFn = (_, s) => s
/* c8 ignore stop */

const identity = <T>(x: T): T => x

const selectView = <T>(
  viewName: string,
  views?: Views<T>,
): View<T> | LazyView<T> | undefined => {
  if (viewName === 'inspect') return identity
  if (viewName === 'silent') return () => undefined
  if (isLazyView<T>(views) || typeof views === 'function') {
    return views
  }
  if (views) return views[viewName]
  return identity
}

export const getView = async <T>(
  conf: LoadedConfig,
  views?: Views<T>,
): Promise<View<T>> => {
  if (conf.values.view === 'markdown') return markdownView(views)

  const viewFn = selectView(conf.values.view, views)

  // if the user specified a view that doesn't exist, then set it back to the
  // default, and try again. This will fall back to identity if it's also
  // missing. We also always treat 'json' as a valid view that falls back to
  // identity. This allows the explicit use of `--view=json` to work even
  // when the default view is `human`.
  if (
    !viewFn &&
    conf.values.view !== defaultView &&
    conf.values.view !== 'json' &&
    conf.values.view !== 'silent'
  ) {
    conf.values.view = defaultView
    process.env.VLT_VIEW = defaultView
    return getView(conf, views)
  }

  const resolved = viewFn ?? identity
  if (isLazyView<T>(resolved)) {
    return loadLazyView(resolved)
  }
  return resolved
}

/**
 * The markdown view: the command's own, else the generic rendering of
 * what its `json` view returns, or of the result. A single function is
 * rendered like a `json` view; a class runs as it is.
 */
const markdownView = async <T>(
  views?: Views<T>,
): Promise<View<T>> => {
  if (!views) return identity
  const one = isLazyView<T>(views) ? await loadLazyView(views) : views
  if (typeof one === 'function') {
    return isViewClass(one) ? one : markdownFallback(one)
  }
  const { markdown, json } = one
  if (markdown) {
    return isLazyView<T>(markdown) ? loadLazyView(markdown) : markdown
  }
  const jsonView =
    isLazyView<T>(json) ? await loadLazyView(json) : json
  return markdownFallback(
    jsonView && !isViewClass(jsonView) ? jsonView : undefined,
  )
}

export type OnDone<T> = (result: T) => Promise<unknown>

/**
 * If the view is a View class, then instantiate and start it.
 * If it's a view function, then just define the onDone method.
 */
const startView = async <T>(
  conf: LoadedConfig,
  opts: ViewOptions,
  views?: Views<T>,
  { start }: { start: number } = { start: Date.now() },
): Promise<{
  onDone: OnDone<T>
  onError?: (err: unknown) => void
}> => {
  const View = await getView<T>(conf, views)

  if (isViewClass(View)) {
    const view = new View(opts, conf)
    view.start()
    return {
      async onDone(r) {
        return view.done(r, { time: Date.now() - start })
      },
      onError(err) {
        view.error(err)
      },
    }
  }

  return {
    async onDone(r) {
      if (r === undefined) return
      return View(r, opts, conf)
    },
  }
}

/**
 * Main export. Run the command appropriately, displaying output using
 * the user-requested view, or the default if the user requested a view
 * that is not defined for this command.
 */
export const outputCommand = async <T>(
  cliCommand: Command<T>,
  conf: LoadedConfig,
  { start, vltVersion }: { start: number; vltVersion?: string } = {
    start: Date.now(),
  },
) => {
  const { usage, views, command, needsRegistry, needsNpmRegistry } =
    cliCommand

  const stdoutColor =
    conf.values.color ?? supportsColor(process.stdout)
  const stderrColor =
    conf.values.color ?? supportsColor(process.stderr)

  if (conf.values.help) {
    // the markdown view prints the same help as `vlt help` does
    const markdown = conf.values.view === 'markdown'
    // Show custom help for main vlt command
    /* c8 ignore start */
    if (conf.command === 'help' && conf.positionals.length === 0) {
      if (markdown) return stdout(generateMarkdownHelp())
      if (conf.get('all')) {
        return stdout(generateFullHelp(stdoutColor))
      }
      return stdout(generateDefaultHelp(stdoutColor))
    }
    /* c8 ignore stop */
    return stdout(
      markdown ? capDoc(commandMarkdownHelp(usage)) : usage().usage(),
    )
  }

  /* c8 ignore start */
  if (stdoutColor) styleTextStdout = styleText
  if (stderrColor) styleTextStderr = styleText
  /* c8 ignore stop */

  // Stream per-request diagnostics to stderr when `--loglevel` is verbose
  // or higher (e.g. via `--verbose`). No-op otherwise.
  const stopRequestLog = startRequestLog(
    conf.values.loglevel,
    line => stderr(line),
    styleTextStderr,
  )

  const { onDone, onError } = await startView(
    conf,
    // assume views will always output to stdout so use color support from there
    { colors: stdoutColor },
    views,
    { start },
  )

  const telemetryEnabled = conf.values.telemetry
  const commandName = conf.command

  try {
    // explicit only: `global` in the user config is ignored here
    if (conf.explicit.global && !conf.globalRoot) {
      throw error(
        `\`vlt ${conf.command}\` does not support --global`,
        {
          code: 'EUSAGE',
          found: conf.command,
          validOptions: [...globalCommands],
        },
      )
    }
    // checked here rather than in run() so that the missing-registry
    // error is rendered, tracked and exited like any other command
    // error, and so that the `--help` return above still works when
    // nothing is configured.
    const registry =
      typeof needsRegistry === 'function' ?
        needsRegistry(conf)
      : needsRegistry
    if (registry === 'write' && !hasConfiguredRegistry(conf)) {
      throw missingRegistryError()
    }
    if (
      (registry === 'read' && !hasReadableRegistry(conf)) ||
      (needsNpmRegistry && !hasNpmRegistry(conf))
    ) {
      throw missingNpmRegistryError(
        conf.options['default-registry-alias'],
      )
    }

    if (conf.globalRoot) await sweepPendingRemove(conf.globalRoot)
    const result = await command(conf)
    mark('command:done')
    const output = await onDone(result)
    mark('view:done')
    stopRequestLog()

    const duration_ms = Date.now() - start
    trackCommand(
      {
        command: commandName,
        duration_ms,
        success: true,
        node_version: process.version,
        vlt_version: vltVersion ?? 'unknown',
        os: process.platform,
        arch: process.arch,
        ci: isCI(),
      },
      telemetryEnabled,
    )

    if (conf.values.view === 'markdown') {
      const md = typeof output === 'string' ? output : mdValue(output)
      if (md) stdout(capDoc(clean(md, { multiline: true })))
    } else if (
      output !== undefined &&
      conf.values.view !== 'silent'
    ) {
      stdout(
        conf.values.view === 'json' ?
          JSON.stringify(output, null, 2)
        : formatWithOptions(
            {
              ...formatOptions,
              colors: stdoutColor,
            },
            output,
          ),
      )
    }

    // Await the flush so pending telemetry events are sent before
    // the process exits.  The flush has a built-in timeout cap
    // (SHUTDOWN_TIMEOUT_MS) so it will never block for long, and the
    // timer is unreffed so even if this is not awaited the process
    // can still exit promptly.
    await flushTelemetry()
    mark('telemetry:flushed')
  } catch (err) {
    stopRequestLog()
    onError?.(err)
    process.exitCode ||= 1

    const duration_ms = Date.now() - start
    trackCommand(
      {
        command: commandName,
        duration_ms,
        success: false,
        node_version: process.version,
        vlt_version: vltVersion ?? 'unknown',
        os: process.platform,
        arch: process.arch,
        ci: isCI(),
      },
      telemetryEnabled,
    )

    const errorCode =
      (
        err instanceof Error &&
        err.cause &&
        typeof err.cause === 'object' &&
        'code' in err.cause &&
        typeof err.cause.code === 'string'
      ) ?
        err.cause.code
      : undefined
    trackError(
      {
        command: commandName,
        error_code: errorCode,
      },
      telemetryEnabled,
    )

    await flushTelemetry()

    printErr(
      err,
      usage,
      stderr,
      { ...formatOptions, colors: stderrColor },
      { view: conf.values.view, command: commandName },
    )

    // stop pending requests, so the process can exit on its own
    conf.abort()
  }
}
