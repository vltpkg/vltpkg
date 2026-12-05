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
import { formatWithOptions, styleText } from 'node:util'
import type { CommandUsage } from './index.ts'
import { fence, MAX_TEXT, oneLine } from './markdown.ts'
import { mirrorLimitAdvice } from './mirror-limit.ts'

export const formatOptions = {
  depth: Infinity,
  maxArrayLength: Infinity,
  maxStringLength: Infinity,
} as const satisfies InspectOptions

export type ErrorFormatOptions = InspectOptions & {
  maxLines?: number
}

type Style = (f: Parameters<typeof styleText>[0], s: string) => string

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

/** the most characters of one error line in the markdown view */
export const MAX_ERROR_LINE = 400

/**
 * The results of failed tasks whose output is already in the markdown
 * view's task report on stdout, so the error does not print it again.
 */
export const reportedOutput = new WeakSet()

export const indent = (lines: string, num = 2) =>
  lines
    .split('\n')
    .map(l => ' '.repeat(num) + l)
    .join('\n')

// Levenshtein distance
const distance = (a: string, b: string) => {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      /* c8 ignore next 5 - indexes are always in range */
      row[j] = Math.min(
        (row[j - 1] ?? 0) + 1,
        (prev[j] ?? 0) + 1,
        (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1),
      )
    }
    prev = row
  }
  /* c8 ignore next */
  return prev[b.length] ?? 0
}

/** The closest candidate to `found`, by the npm CLI's did-you-mean rule. */
export const didYouMean = (found: string, candidates: string[]) => {
  let best: string | undefined
  let max = found.length * 0.4
  for (const c of candidates) {
    if (c === found) continue
    const d = distance(found, c)
    if (d < max) [best, max] = [c, d]
  }
  return best
}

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
  context: { view?: string; command?: string } = {},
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

  if (context.view === 'markdown') {
    return printMarkdownErr(e, stderr, format, context.command)
  }

  const style: Style = (f, s) =>
    baseOpts?.colors ? styleText(f, s, { validateStream: false }) : s

  const err = parseError(e)
  const knownError = printCode(err, format, context.command)
  if (knownError) {
    printKnown(knownError, usage, stderr, style, context.command)
  }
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

type Field = [label: string, value: string]

/** a failed child process: its lines, its output, how it exited */
type ChildError = {
  fields: Field[]
  output?: { stderr: string; stdout: string }
  /** the output is in the markdown view's task report */
  reported?: boolean
  exit: Field[]
}

/** a usage error, for the short block of the human view */
type UsageError = {
  found?: string
  /** the closest valid value to the one found */
  match?: string
  /** the accepted values */
  expected?: string
}

/** what printCode found in an error it knows, printed by printKnown */
type KnownError = {
  /** a usage error, printed with the command's usage lines */
  usage?: UsageError
  title: Field
  /** printed indented under the title */
  fields: Field[]
  child?: ChildError
  bug?: boolean
  file?: boolean
}

const fieldLine = ([label, value]: Field) => `${label}: ${value}`

/** the help a usage error points to */
const usageHelp = (command?: string) =>
  command && command !== 'help' ? `vlt help ${command}` : 'vlt help'

const printKnown = (
  known: KnownError,
  usage: CommandUsage,
  stderr: (...a: string[]) => void,
  style: Style,
  command?: string,
) => {
  if (known.usage) {
    return printUsageError(
      known.title,
      known.usage,
      usage,
      stderr,
      style,
      command,
    )
  }
  stderr(fieldLine(known.title))
  for (const field of known.fields) stderr(indent(fieldLine(field)))
  if (!known.child) return
  const { fields, output, exit } = known.child
  for (const field of fields) stderr(fieldLine(field))
  if (output) {
    stderr('')
    if (output.stderr) stderr(output.stderr)
    if (output.stdout) stderr(output.stdout)
    stderr('')
  }
  for (const field of exit) stderr(fieldLine(field))
}

/** a usage error: a short block with the usage lines, not the full help */
const printUsageError = (
  title: Field,
  { found, match, expected }: UsageError,
  usage: CommandUsage,
  stderr: (...a: string[]) => void,
  style: Style,
  command?: string,
) => {
  // unknown commands are routed to `vlt help`
  const isHelp = command === 'help'
  const details: string[] = []
  if (found) details.push(`Found: ${found}`)
  if (match) {
    // highlighted in yellow like `vlt ls`, the backticks are not
    const cmd = style('yellow', isHelp ? `vlt ${match}` : match)
    details.push(`Did you mean \`${cmd}\`?`)
  }
  if (expected) details.push(`Expected one of: ${expected}`)
  stderr(style(['bold', 'red'], `✖ ${fieldLine(title)}`))
  if (details.length) {
    stderr('')
    stderr(indent(details.join('\n')))
  }
  if (!isHelp) {
    stderr('')
    // only the usage lines, not the full help
    stderr(
      indent(
        usage()
          .usage()
          .replace(/\n\n[\s\S]*/, ''),
      ),
    )
  }
  stderr('')
  stderr(
    indent(
      style(
        'dim',
        isHelp ?
          'Run `vlt help` to list all commands.'
        : `Run \`${usageHelp(command)}\` for all options.`,
      ),
    ),
  )
}

/**
 * The error in the markdown view: the same titles and labels, with no
 * colour, usage, CI log dump or issue link. Every line is cleaned and
 * cut to {@link MAX_ERROR_LINE}, and a failed task's output to its tail.
 */
const printMarkdownErr = (
  e: unknown,
  stderr: (...a: string[]) => void,
  format: Formatter,
  command?: string,
) => {
  const print = (line: string) =>
    stderr(oneLine(line, MAX_ERROR_LINE))
  const err = parseError(e)
  const known = printCode(
    err,
    (arg, opts) => format(arg, { ...opts, colors: false }),
    command,
  )
  if (known) {
    print(fieldLine(known.title))
    for (const field of known.fields) print(indent(fieldLine(field)))
    if (known.child) {
      const { fields, output, reported, exit } = known.child
      for (const field of fields) print(fieldLine(field))
      const tail =
        output &&
        fence(`${output.stderr}\n${output.stdout}`, 'text', {
          max: MAX_TEXT / 2,
          tail: true,
        })
      if (tail && reported) {
        print('Output: in the task report on stdout')
      } else if (tail) {
        print('Output:')
        stderr(tail)
      }
      for (const field of exit) print(fieldLine(field))
    }
  } else if (err) {
    print(`${err.name}: ${err.message}`)
  }
  const code = err?.cause?.code
  if (code === 'EUSAGE') {
    print(`Run \`${usageHelp(command)}\` for usage`)
  } else if (code === 'EQUERY') {
    print('Run `vlt help query` for the query syntax')
  }
  const limit = mirrorLimitAdvice(e)
  if (limit) print(limit)
  const fileWritten =
    !known || known.file ? writeErrorLog(e, format) : null
  if (fileWritten) {
    if (err || limit) print('')
    print(`Full details written to: ${fileWritten}`)
  } else if (!err) {
    print(format(e, { colors: false }))
  }
}

const printCode = (
  err: ParsedError | null,
  format: Formatter,
  command?: string,
): KnownError | undefined => {
  if (!err) return

  const fields: Field[] = []
  switch (err.cause?.code) {
    case 'GRAPHRUN_TRAVERSAL': {
      if (!isGraphRunError<Node>(err)) break
      const { node, path, cause } = err.cause
      if (Array.isArray(path) && path.length) {
        fields.push(['Path', path.map(n => n.id).join(',')])
      }
      const known: KnownError = {
        title: [
          'Graph traversal failure at',
          splitDepID(node.id).join(' '),
        ],
        fields,
        file: true,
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
        const child: ChildError = {
          fields: [['Command', `${command}`]],
          reported: reportedOutput.has(cause.cause),
          exit: [],
        }
        if (args && Array.isArray(args) && args.length) {
          child.fields.push([
            'Args',
            args.map(a => JSON.stringify(a)).join(', '),
          ])
        }
        child.fields.push(['Cwd', `${cwd}`])
        if (cmdStderr || cmdStdout) {
          child.output = {
            stderr: isNonEmptyString(cmdStderr) ? cmdStderr : '',
            stdout: isNonEmptyString(cmdStdout) ? cmdStdout : '',
          }
        }
        if (signal !== null) {
          child.exit.push(['Signal', format(signal)])
        }
        if (status !== null) {
          child.exit.push(['Status', format(status)])
        }
        known.child = child
      }
      return known
    }

    case 'EUSAGE': {
      const { found, validOptions } = err.cause
      const usage: UsageError = {}
      if (found) {
        usage.found = format(found)
        fields.push(['Found', usage.found])
      }
      if (typeof found === 'string' && Array.isArray(validOptions)) {
        usage.match = didYouMean(
          found,
          validOptions.filter(o => typeof o === 'string'),
        )
      }
      // unknown commands are routed to `vlt help`, which lists them
      if (validOptions && command !== 'help') {
        usage.expected = formatArray(validOptions, format)
        fields.push(['Valid options', usage.expected])
      }
      return {
        usage,
        title: ['Usage Error', err.message],
        fields,
      }
    }

    case 'ERESOLVE': {
      const { url, from, response, spec } = err.cause
      if (url) {
        fields.push(['While fetching', formatURL(url, format)])
      }
      if (spec) {
        fields.push(['To satisfy', formatToString(spec, format)])
      }
      if (from) {
        fields.push(['From', format(from)])
      }
      // the full response is in the error log; here only the status
      const status = (
        response as { statusCode?: unknown } | undefined
      )?.statusCode
      if (status) {
        fields.push(['Status', format(status)])
      }
      return {
        title: ['Resolve Error', err.message],
        fields,
        file: true,
      }
    }

    case 'ENEEDAUTH': {
      const { url, method, status } = err.cause
      if (url) {
        fields.push(['URL', formatURL(url, format)])
      }
      if (method) {
        fields.push(['Method', format(method)])
      }
      // a 401 and a 403 mean very different things to a user
      if (status) {
        fields.push(['Status', format(status)])
      }
      return { title: ['Authentication Error', err.message], fields }
    }

    case 'EREQUEST': {
      const { url, method, status } = err.cause
      const { code, syscall } = err.cause.cause ?? {}
      if (code) {
        fields.push(['Code', format(code)])
      }
      if (syscall) {
        fields.push(['Syscall', format(syscall)])
      }
      if (url) {
        fields.push(['URL', formatURL(url, format)])
      }
      if (method) {
        fields.push(['Method', format(method)])
      }
      // set whenever the registry actually answered; its absence is
      // what distinguishes a transport failure from a response.
      if (status) {
        fields.push(['Status', format(status)])
      }
      return {
        title: ['Request Error', err.message],
        fields,
        file: true,
      }
    }

    case 'EQUERY': {
      const { found, wanted, validOptions } = err.cause
      if (found) {
        fields.push(['Found', format(found)])
      }
      if (wanted) {
        fields.push(['Did you mean', format(wanted)])
      }
      if (validOptions) {
        fields.push(['Valid Options', format(validOptions)])
      }
      return { title: ['Query Error', err.message], fields }
    }

    case 'ECONFIG': {
      const { found, wanted, validOptions, from } = err.cause
      if (from) {
        fields.push(['From', format(from)])
      }
      if (found) {
        fields.push(['Found', format(found)])
      }
      if (wanted) {
        fields.push(['Wanted', format(wanted)])
      }
      if (validOptions) {
        fields.push(['Valid Options', format(validOptions)])
      }
      return { title: ['Config Error', err.message], fields }
    }

    case 'EDIFF': {
      const { found } = err.cause
      if (found) {
        fields.push(['Found', format(found)])
      }
      return { title: ['Diff Error', err.message], fields }
    }
  }
}
