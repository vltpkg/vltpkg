import { format } from 'node:util'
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
    print(msg)
    print(err.message)
    if (name) print(indent(`Field: ${format(name)}`))
    if (found !== undefined) {
      print(
        indent(
          `Found: ${isConfigFile ? JSON.stringify(found) : format(found)}`,
        ),
      )
    }
    if (wanted) print(indent(`Wanted: ${format(wanted)}`))
    if (Array.isArray(validValues)) {
      print(indent(`Valid values: ${validValues.join(', ')}`))
    }
    // eg the global project can't be created
    if (isError(cause)) print(indent(`Cause: ${cause.message}`))
    if (validOptions) {
      stderr(indent('Valid Options:'))
      stderr(indent(validOptions.join('\n'), 4))
    }
    if (match) stderr(indent(`Did you mean \`--${match}\`?`))
    // `vlt help` would fail the same way
    if (code !== 'ECONFIG') {
      print(
        markdown ?
          'Run `vlt help` for usage'
        : indent(
            `Run 'vlt help' for more information about available options.`,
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

const run = async () => {
  const start = Date.now()
  const cwd = process.cwd()
  const vlt = await loadVlt(cwd, process.argv)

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

  if (vlt.command === 'registry') {
    const { dispatchRegistry } =
      await import('./commands/registry.ts')
    await dispatchRegistry(vlt)
  }

  mark('command', { command: vlt.command })
  const command = await loadCommand(vlt.command)
  const mirrorNotice = watchMirrorNotice(vlt)
  await outputCommand(command, vlt, { start, vltVersion: version })
  mirrorNotice()
  notifyUpdate(vlt, version)
}

export default run
