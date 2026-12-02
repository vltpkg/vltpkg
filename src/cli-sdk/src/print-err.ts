import { splitDepID } from '@vltpkg/dep-id'
import type { Node } from '@vltpkg/graph'
import type { ParsedError } from '@vltpkg/output/error'
import { parseError } from '@vltpkg/output/error'
import { isErrorWithCause, isObject } from '@vltpkg/types'
import { XDG } from '@vltpkg/xdg'
import { isGraphRunError } from '@vltpkg/graph-run'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { InspectOptions } from 'node:util'
import { formatWithOptions } from 'node:util'
import type { CommandUsage } from './index.ts'
import { mirrorLimitAdvice } from './mirror-limit.ts'

export const formatOptions = {
  depth: Infinity,
  maxArrayLength: Infinity,
  maxStringLength: Infinity,
} as const satisfies InspectOptions

export type ErrorFormatOptions = InspectOptions & {
  maxLines?: number
}

export type Formatter = (
  arg: unknown,
  options?: ErrorFormatOptions,
) => string

const isNonEmptyString = (v: unknown): v is string =>
  !!v && typeof v === 'string'

const formatURL = (v: unknown, format: Formatter) =>
  v instanceof URL ? v.toString() : /* c8 ignore next */ format(v)

// True when `v` overrides the default `Object.prototype.toString`, i.e.
// stringifying it yields something meaningful (like a `Spec` → `next@*`)
// rather than `[object Object]`.
const hasCustomToString = (
  v: unknown,
): v is { toString: () => string } =>
  typeof v === 'object' &&
  v !== null &&
  v.toString !== Object.prototype.toString

// Render a value that has a meaningful custom `toString()` (such as a
// `Spec`, e.g. `next@*`) as a concise string rather than dumping its
// entire internal structure via util.inspect. Falls back to `format`
// for plain values/objects.
const formatToString = (v: unknown, format: Formatter): string =>
  hasCustomToString(v) ? v.toString() : format(v)

const formatArray = (v: unknown, format: Formatter, joiner = ', ') =>
  Array.isArray(v) ? v.join(joiner) : /* c8 ignore next */ format(v)

export const indent = (lines: string, num = 2) =>
  lines
    .split('\n')
    .map(l => ' '.repeat(num) + l)
    .join('\n')

const writeErrorLog = (e: unknown, format: Formatter) => {
  try {
    const dir = new XDG('vlt/error-logs').data()
    const file = join(dir, `error-${process.pid}.log`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      file,
      format(e, {
        colors: false,
        maxLines: Infinity,
      }),
    )
    return file
  } catch {
    return null
  }
}

const readErrorLog = (file: string) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

export const printErr = (
  e: unknown,
  usage: CommandUsage,
  stderr: (...a: string[]) => void,
  baseOpts?: ErrorFormatOptions,
) => {
  const format: Formatter = (arg: unknown, opts) => {
    const { maxLines = 200, ...rest } = {
      ...formatOptions,
      ...baseOpts,
      ...opts,
    }
    const lines = formatWithOptions(rest, arg).split('\n')
    const totalLines = lines.length
    if (totalLines > maxLines) {
      lines.length = maxLines
      lines.push(`... ${totalLines - maxLines} lines hidden ...`)
    }
    return lines.join('\n')
  }

  const err = parseError(e)
  const knownError = printCode(err, usage, stderr, format)
  const limit = mirrorLimitAdvice(e)
  if (limit) stderr(`⚠️ ${limit}`)
  const fileWritten =
    !knownError || knownError.file ? writeErrorLog(e, format) : null

  // We could not write an error log and its not a know error,
  // so we print the entire formatted value.
  if (!fileWritten && !knownError) {
    return stderr(format(e))
  }

  if (err && !knownError) {
    stderr(`${err.name}: ${err.message}`)
  }
  if (fileWritten) {
    stderr('')
    stderr(`Full details written to: ${fileWritten}`)

    if (process.env.CI) {
      const fullErrorLog = readErrorLog(fileWritten)
      if (fullErrorLog) {
        stderr('')
        stderr('Full details:')
        stderr(fullErrorLog)
      }
    }
  }
  if (!knownError || knownError.bug) {
    stderr('')
    stderr('Open an issue with the full error details at:')
    stderr(indent('https://github.com/vltpkg/vltpkg/issues/new'))
  }
}

const printCode = (
  err: ParsedError | null,
  usage: CommandUsage,
  stderr: (...a: string[]) => void,
  format: Formatter,
): void | { bug?: boolean; file?: boolean } => {
  if (!err) return

  switch (err.cause?.code) {
    case 'GRAPHRUN_TRAVERSAL': {
      if (!isGraphRunError<Node>(err)) break
      const { node, path, cause } = err.cause
      stderr(
        `Graph traversal failure at: ${splitDepID(node.id).join(' ')}`,
      )
      if (Array.isArray(path) && path.length) {
        stderr(indent(`Path: ${path.map(n => n.id).join(',')}`))
      }
      if (
        isErrorWithCause(cause) &&
        isObject(cause.cause) &&
        'command' in cause.cause &&
        'stdout' in cause.cause &&
        'stderr' in cause.cause &&
        'status' in cause.cause &&
        'signal' in cause.cause &&
        'cwd' in cause.cause
      ) {
        const {
          command,
          args,
          cwd,
          stdout: cmdStdout,
          stderr: cmdStderr,
          status,
          signal,
        } = cause.cause
        stderr(`Command: ${command}`)
        if (args && Array.isArray(args) && args.length) {
          stderr(
            `Args: ${args.map(a => JSON.stringify(a)).join(', ')}`,
          )
        }
        stderr(`Cwd: ${cwd}`)

        if (cmdStderr || cmdStdout) {
          stderr('')
          if (isNonEmptyString(cmdStderr)) {
            stderr(cmdStderr)
          }
          if (isNonEmptyString(cmdStdout)) {
            stderr(cmdStdout)
          }
          stderr('')
        }

        if (signal !== null) stderr(`Signal: ${format(signal)}`)
        if (status !== null) stderr(`Status: ${format(status)}`)
      }
      return { file: true }
    }

    case 'EUSAGE': {
      const { found, validOptions } = err.cause
      stderr(usage().usage())
      stderr(`Usage Error: ${err.message}`)
      if (found) {
        stderr(indent(`Found: ${format(found)}`))
      }
      if (validOptions) {
        stderr(
          indent(
            `Valid options: ${formatArray(validOptions, format)}`,
          ),
        )
      }
      return {}
    }

    case 'ERESOLVE': {
      const { url, from, response, spec } = err.cause
      stderr(`Resolve Error: ${err.message}`)
      if (url) {
        stderr(indent(`While fetching: ${formatURL(url, format)}`))
      }
      if (spec) {
        stderr(indent(`To satisfy: ${formatToString(spec, format)}`))
      }
      if (from) {
        stderr(indent(`From: ${format(from)}`))
      }
      // the full response is in the error log; here only the status
      const status = (
        response as { statusCode?: unknown } | undefined
      )?.statusCode
      if (status) {
        stderr(indent(`Status: ${format(status)}`))
      }
      return { file: true }
    }

    case 'ENEEDAUTH': {
      const { url, method, status } = err.cause
      stderr(`Authentication Error: ${err.message}`)
      if (url) {
        stderr(indent(`URL: ${formatURL(url, format)}`))
      }
      if (method) {
        stderr(indent(`Method: ${format(method)}`))
      }
      // a 401 and a 403 mean very different things to a user
      if (status) {
        stderr(indent(`Status: ${format(status)}`))
      }
      return {}
    }

    case 'EREQUEST': {
      const { url, method, status } = err.cause
      const { code, syscall } = err.cause.cause ?? {}
      stderr(`Request Error: ${err.message}`)
      if (code) {
        stderr(indent(`Code: ${format(code)}`))
      }
      if (syscall) {
        stderr(indent(`Syscall: ${format(syscall)}`))
      }
      if (url) {
        stderr(indent(`URL: ${formatURL(url, format)}`))
      }
      if (method) {
        stderr(indent(`Method: ${format(method)}`))
      }
      // set whenever the registry actually answered; its absence is
      // what distinguishes a transport failure from a response.
      if (status) {
        stderr(indent(`Status: ${format(status)}`))
      }
      return { file: true }
    }

    case 'EQUERY': {
      const { found, wanted, validOptions } = err.cause
      stderr(`Query Error: ${err.message}`)
      if (found) {
        stderr(indent(`Found: ${format(found)}`))
      }
      if (wanted) {
        stderr(indent(`Did you mean: ${format(wanted)}`))
      }
      if (validOptions) {
        stderr(indent(`Valid Options: ${format(validOptions)}`))
      }
      return {}
    }

    case 'ECONFIG': {
      const { found, wanted, validOptions, from } = err.cause
      stderr(`Config Error: ${err.message}`)
      if (from) {
        stderr(indent(`From: ${format(from)}`))
      }
      if (found) {
        stderr(indent(`Found: ${format(found)}`))
      }
      if (wanted) {
        stderr(indent(`Wanted: ${format(wanted)}`))
      }
      if (validOptions) {
        stderr(indent(`Valid Options: ${format(validOptions)}`))
      }
      return {}
    }

    case 'EDIFF': {
      const { found } = err.cause
      stderr(`Diff Error: ${err.message}`)
      if (found) {
        stderr(indent(`Found: ${format(found)}`))
      }
      return {}
    }
  }
}
