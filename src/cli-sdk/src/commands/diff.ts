import { error } from '@vltpkg/error-cause'
import {
  lockfile,
  lockfileDiff,
  narrowLockfileDiff,
} from '@vltpkg/graph'
import type { Graph, LockfileDiff } from '@vltpkg/graph'
import { isErrorWithCause } from '@vltpkg/types'
import { commandUsage } from '../config/usage.ts'
import type { LoadedConfig } from '../config/index.ts'
import type { CommandFn, CommandUsage } from '../index.ts'
import { stdout } from '../output.ts'
import { lazyView } from '../view.ts'
import type { Views } from '../view.ts'
import { escapeUntrusted, jsonUntrusted } from './diff/escape.ts'
import { filterFlags, selectSides } from './diff/filter.ts'
import { resolveSides, sideLabel } from './diff/sources.ts'
import type { Side } from './diff/sources.ts'
import { lockfileDiffText } from './diff/text.ts'

export const usage: CommandUsage = () =>
  commandUsage({
    command: 'diff',
    usage: [
      'lockfile',
      'lockfile <a>',
      'lockfile <a> <b>',
      'lockfile <a>..<b>',
      'lockfile <a>...<b>',
    ],
    description: `Show what changed between two states of the
                  project's \`vlt-lock.json\`: the packages added,
                  removed and changed, the edits to each workspace's
                  own dependencies, and what the lockfile records
                  differently for a version that stayed.

                  Without arguments, \`HEAD\` is compared with the
                  working tree, and with one argument, that side with
                  the working tree. A side is a git revision, \`:0\`
                  to \`:3\` for a stage of the index, or a file when
                  it is written as a path (\`./old-lock.json\`).
                  \`<a>...<b>\` starts from the merge base, as in git.`,
    options: {
      'exit-code': {
        description: `Exit with 1 when the lockfiles differ, 0 when
                      they are the same, and 2 on any failure. With
                      \`--scope\` or \`--target\`, 1 only when an entry
                      kept matched on the head lockfile. Only read
                      from the command line.`,
      },
      all: {
        description: `List what the text folds into a count or
                      leaves out. Only read from the command line.`,
      },
      scope: {
        value: '<query>',
        description: `Only the packages the query matches and
                      everything they depend on, with the workspaces
                      among them. Only read from the command line.`,
      },
      target: {
        value: '<query>',
        description: `Only the packages the query matches, not what
                      they depend on. Queries run on both lockfiles,
                      so a package the diff removes matches on the
                      base one. Only read from the command line.`,
      },
      view: {
        value: '[human | json | tui]',
        description: `Output format. tui opens an interactive viewer
                      when given on the command line on a terminal,
                      and prints the text anywhere else.`,
      },
    },
  })

export type DiffResult = {
  /** what every view prints */
  diff: LockfileDiff
  /** the two lockfiles, loaded */
  base: Graph
  head: Graph
}

/**
 * The options given on the command line. The project's `vlt.json` is
 * part of the change under review: it does not narrow, gate or
 * unfold a diff.
 */
export const commandLine = (conf: LoadedConfig) =>
  conf.jack.parseRaw(process.argv).values

export const views = {
  // printed here, escaped as the text is
  json: r => {
    stdout(jsonUntrusted(r.diff))
    return undefined
  },
  human: (r, options, conf) =>
    lockfileDiffText(r.diff, {
      all: commandLine(conf).all === true,
      color: options.colors,
      graphs: { base: r.base, head: r.head },
      columns:
        process.stdout.isTTY ? process.stdout.columns : undefined,
    }),
  tui: lazyView(
    async () => (await import('./diff/viewer.ts')).viewer,
  ),
} as const satisfies Views<DiffResult>

const viewNames = ['human', 'json', 'silent', 'tui']

export const command: CommandFn<DiffResult> = async conf => {
  const [sub, ...args] = conf.positionals
  if (sub !== 'lockfile') {
    throw error(
      sub === undefined ?
        'diff requires a subcommand'
      : 'Unrecognized diff command',
      { code: 'EUSAGE', found: sub, validOptions: ['lockfile'] },
    )
  }
  // what was asked for: a view the command lacks is already swapped
  // for the default in `values`
  const view = conf.explicit.view ?? conf.values.view
  if (!viewNames.includes(view)) {
    throw error(
      '`vlt diff lockfile` prints the human, json, silent and tui views',
      { code: 'EUSAGE', found: view, validOptions: viewNames },
    )
  }
  const flags = commandLine(conf)
  const filter = filterFlags(flags)

  const { projectRoot } = conf.options
  const sides = await resolveSides(args, {
    projectRoot,
    cwd: process.cwd(),
  })
  const base = load(sides.base, projectRoot)
  const head = load(sides.head, projectRoot)
  const whole = lockfileDiff(base, head, {
    base: sides.base.info,
    head: sides.head.info,
  })
  const graphs = { base: base.graph, head: head.graph }
  const diff =
    filter ?
      narrowLockfileDiff(whole, graphs, {
        ...filter,
        ...(await selectSides(graphs, filter)),
      })
    : whole
  // `run()` set 2 for a failure before this; under a filter, what the
  // diff only removes does not fail
  if (flags['exit-code'] === true) {
    const fails = diff.filter ? diff.filter.head > 0 : diff.differs
    process.exitCode = fails ? 1 : 0
  }
  return { diff, ...graphs }
}

const load = (side: Side, projectRoot: string) => {
  try {
    return {
      data: side.data,
      graph: lockfile.loadStandalone(side.data, {
        projectRoot,
        importerManifest: side.importerManifest,
      }),
    }
  } catch (er) {
    // vlt's own errors say what was not accepted; a runtime error
    // (a record of another shape) has no words for a reader
    const reason =
      isErrorWithCause(er) ?
        er.message
      : 'it is not a lockfile vlt can load'
    throw error(
      escapeUntrusted(
        `The lockfile of ${sideLabel(side.info)} could not be loaded: ${reason}`,
      ),
      { code: 'EDIFF' },
    )
  }
}
