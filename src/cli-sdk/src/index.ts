import { format } from 'node:util'
import { asRootError, findRootError } from '@vltpkg/output/error'
import { isError } from '@vltpkg/types'
import { setVltJsonOnly } from '@vltpkg/workspaces'
import { loadPackageJson } from 'package-json-from-dist'
import {
  getSortedCliOptions,
  getSortedKeys,
} from './config/definition.ts'
import { Config } from './config/index.ts'
import {
  flushAndExit,
  outputCommand,
  stderr,
  stdout,
} from './output.ts'
import { indent } from './print-err.ts'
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
    const isConfigFile = typeof path === 'string'
    const msg =
      isConfigFile ? `Problem in Config File ${path}`
      : code === 'ECONFIG' ? 'Config Error'
      : 'Invalid Option Flag'
    const validOptions =
      wanted || name || code === 'ECONFIG' ? undefined
      : isConfigFile ? getSortedKeys()
      : getSortedCliOptions()
    stderr(msg)
    stderr(err.message)
    if (name) stderr(indent(`Field: ${format(name)}`))
    if (found !== undefined) {
      stderr(
        indent(
          `Found: ${isConfigFile ? JSON.stringify(found) : format(found)}`,
        ),
      )
    }
    if (wanted) stderr(indent(`Wanted: ${format(wanted)}`))
    if (Array.isArray(validValues)) {
      stderr(indent(`Valid values: ${validValues.join(', ')}`))
    }
    // eg the global project can't be created
    if (isError(cause)) stderr(indent(`Cause: ${cause.message}`))
    if (validOptions) {
      stderr(indent('Valid Options:'))
      stderr(indent(validOptions.join('\n'), 4))
    }
    // `vlt help` would fail the same way
    if (code !== 'ECONFIG') {
      stderr(
        indent(
          `Run 'vlt help' for more information about available options.`,
        ),
      )
    }
    return flushAndExit(process.exitCode || 1)
  }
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
