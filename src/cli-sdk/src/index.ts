import { format, styleText } from 'node:util'
import { asRootError, findRootError } from '@vltpkg/output/error'
import { isError } from '@vltpkg/types'
import { setVltJsonOnly } from '@vltpkg/workspaces'
import { loadPackageJson } from 'package-json-from-dist'
import { getSortedKeys } from './config/definition.ts'
import { Config } from './config/index.ts'
import {
  flushAndExit,
  outputCommand,
  stderr,
  stdout,
  supportsColor,
} from './output.ts'
import { oneLine } from './markdown.ts'
import { didYouMean, indent, MAX_ERROR_LINE } from './print-err.ts'
import { loadCommand } from './load-command.ts'
import { mark } from '@vltpkg/output/trace'
import { notifyUpdate } from './update-notifier.ts'
import { watchMirrorNotice } from './mirror-notice.ts'

export type {
  Command,
  CommandFn,
  CommandUsage,
} from './load-command.ts'

const { version } = loadPackageJson(
  import.meta.filename,
  process.env.__VLT_INTERNAL_CLI_PACKAGE_JSON,
) as {
  version: string
}

const loadVlt = async (cwd: string, argv: string[]) => {
  try {
    return await Config.load(cwd, argv)
  } catch (e) {
    const code =
      findRootError(e, { code: 'ECONFIG' }) ? 'ECONFIG' : 'JACKSPEAK'
    const err = asRootError(e, { code })
    const {
      found,
      path,
      wanted,
      name,
      cause,
      validOptions: validValues,
    } = err.cause
    // there is no config yet, so the view comes from argv or the env
    const markdown = wantsMarkdown(argv)
    const print = (line: unknown) =>
      stderr(markdown ? oneLine(line, MAX_ERROR_LINE) : line)
    const isConfigFile = typeof path === 'string'
    // a flag error in the human view is styled like a usage error
    const styled = !isConfigFile && code !== 'ECONFIG' && !markdown
    const colors = styled && wantsColor(argv)
    const style = (f: Parameters<typeof styleText>[0], s: string) =>
      colors ? styleText(f, s, { validateStream: false }) : s
    const msg =
      isConfigFile ? `Problem in Config File ${path}`
      : code === 'ECONFIG' ? 'Config Error'
      : 'Invalid Option Flag'
    // the markdown view gets no list of keys or close match
    const unknownKey =
      !wanted && !name && code !== 'ECONFIG' && !markdown
    const validOptions =
      unknownKey && isConfigFile ? getSortedKeys() : undefined
    // a close match, not the full list, for an unknown flag
    const match =
      unknownKey && !isConfigFile && typeof found === 'string' ?
        didYouMean(found.replace(/^-+|=.*/gs, ''), getSortedKeys())
      : undefined
    print(styled ? style(['bold', 'red'], `✖ ${msg}`) : msg)
    print(err.message)
    const details: string[] = []
    if (name) details.push(style('yellow', `Field: ${format(name)}`))
    if (found !== undefined) {
      details.push(
        `Found: ${isConfigFile ? JSON.stringify(found) : format(found)}`,
      )
    }
    if (wanted) details.push(`Wanted: ${format(wanted)}`)
    if (Array.isArray(validValues)) {
      details.push(`Valid values: ${validValues.join(', ')}`)
    }
    // eg the global project can't be created
    if (isError(cause)) details.push(`Cause: ${cause.message}`)
    if (validOptions) {
      details.push(
        `Valid Options:\n${indent(validOptions.join('\n'))}`,
      )
    }
    if (match) {
      // only the flag is yellow, not its backticks
      const flag = style('yellow', `--${match}`)
      details.push(`Did you mean \`${flag}\`?`)
    }
    // a flag error sets its details apart, like a usage error
    if (styled && details.length) print('')
    for (const detail of details) print(indent(detail))
    // `vlt help` would fail the same way
    if (code !== 'ECONFIG') {
      if (styled) print('')
      print(
        markdown ?
          'Run `vlt help` for usage'
        : indent(
            style(
              'dim',
              `Run 'vlt help' for more information about available options.`,
            ),
          ),
      )
    }
    return flushAndExit(process.exitCode || 1)
  }
}

// the last `--view` before `--`, else VLT_VIEW; a vlt.json view is unseen
const wantsMarkdown = (argv: string[]) => {
  let view = process.env.VLT_VIEW
  for (const [i, arg] of argv.entries()) {
    if (arg === '--') break
    if (arg === '--view') view = argv[i + 1]
    else if (arg.startsWith('--view=')) view = arg.slice(7)
  }
  return view === 'markdown' || view === 'agent'
}

// the last `--color` or `--no-color` before `--`, else VLT_COLOR, else
// what stderr supports; a vlt.json color is unseen
const wantsColor = (argv: string[]) => {
  const env = process.env.VLT_COLOR
  // as the config reads it: only '1' is true
  let color = env === undefined ? undefined : env === '1'
  for (const arg of argv) {
    if (arg === '--') break
    if (arg === '--color' || arg === '-c') color = true
    else if (arg === '--no-color' || arg === '-C') color = false
  }
  return color ?? supportsColor(process.stderr)
}

const run = async () => {
  const start = Date.now()
  // `vlt diff lockfile --exit-code` tells "the lockfiles differ" (1)
  // from "could not tell" (2): every failure is 2 until the command
  // sets 0 or 1, also an unknown flag or a config file that does not
  // parse. The flag counts only before a `--`.
  const args = process.argv.slice(2)
  const end = args.indexOf('--')
  const gate = (end < 0 ? args : args.slice(0, end)).includes(
    '--exit-code',
  )
  const uncaught = (er: unknown) => {
    stderr(format(er))
    void flushAndExit(2)
  }
  if (gate) {
    process.exitCode = 2
    process.once('uncaughtException', uncaught)
  }
  const cwd = process.cwd()
  const vlt = await loadVlt(cwd, process.argv)

  // every other command accepts the flag and sets no status
  if (
    gate &&
    (vlt.command !== 'diff' ||
      vlt.get('help') ||
      vlt.get('version') ||
      vlt.jack.parseRaw(process.argv).values['exit-code'] !== true)
  ) {
    process.exitCode = undefined
    process.off('uncaughtException', uncaught)
  }

  if (vlt.get('version')) {
    return stdout(version)
  }

  // ci reads workspaces from vlt.json only; set before options load
  setVltJsonOnly(vlt.command === 'ci')
  const { monorepo } = vlt.options

  // Infer the workspace by being in that directory.
  // Not for the global project, cwd is unrelated to it.
  if (vlt.get('workspace') === undefined && !vlt.globalRoot) {
    const ws = monorepo?.get(cwd)
    if (ws) {
      vlt.values.workspace = [ws.path]
      vlt.options.workspace = [ws.path]
    }
  }

  if (
    vlt.command !== 'init' &&
    (vlt.get('workspace') || vlt.get('workspace-group')) &&
    ![...(monorepo?.values() ?? [])].length
  ) {
    const where =
      vlt.command === 'ci' ?
        'the vlt.json config (vlt ci ignores package.json and pnpm-workspace.yaml)'
      : 'the vlt.json config, the "workspaces" field of the root package.json, or the "packages" list of pnpm-workspace.yaml'
    stderr(
      `Error: No matching workspaces found. Make sure ${where} contains the correct workspaces.`,
    )
    if (vlt.get('workspace')) {
      stderr(indent(`Workspace: ${format(vlt.get('workspace'))}`))
    }
    if (vlt.get('workspace-group')) {
      stderr(
        indent(
          `Workspace Group: ${format(vlt.get('workspace-group'))}`,
        ),
      )
    }
    return flushAndExit(process.exitCode || 1)
  }

  let dispatchError: unknown
  if (vlt.command === 'registry') {
    const { dispatchRegistry } =
      await import('./commands/registry.ts')
    // shown and tracked as an error of the `registry` command
    await dispatchRegistry(vlt).catch((e: unknown) => {
      dispatchError = e
    })
  }

  mark('command', { command: vlt.command })
  const loaded = await loadCommand(vlt.command)
  const command =
    dispatchError === undefined ? loaded : (
      {
        ...loaded,
        command: async () => {
          throw dispatchError
        },
      }
    )
  const mirrorNotice = watchMirrorNotice(vlt)
  await outputCommand(command, vlt, { start, vltVersion: version })
  mirrorNotice()
  notifyUpdate(vlt, version)
}

export default run
