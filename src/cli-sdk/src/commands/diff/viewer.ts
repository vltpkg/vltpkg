import { render } from 'ink'
import { createElement as $ } from 'react'
import type { LoadedConfig } from '../../config/index.ts'
import { flushAndExit, isCI } from '../../output.ts'
import type { ViewOptions } from '../../view.ts'
import { commandLine, views } from '../diff.ts'
import type { DiffResult } from '../diff.ts'
import { App } from './app.ts'
import { lockfileDiffDocument } from './text.ts'

/**
 * `--view=tui`: the lockfile diff in a fullscreen viewer on the
 * terminal's alternate screen. It starts only when asked for on the
 * command line, on two terminals of at least 60x10 outside CI, and when
 * the text has rows; otherwise the static text prints.
 */
export const viewer = async (
  r: DiffResult,
  options: ViewOptions,
  conf: LoadedConfig,
): Promise<string | undefined> => {
  const { stdin, stdout, env } = process
  const flags = commandLine(conf)
  const all = flags.all === true
  if (
    flags.view !== 'tui' ||
    !stdin.isTTY ||
    !stdout.isTTY ||
    isCI() ||
    env.TERM === 'dumb' ||
    stdout.columns < 60 ||
    stdout.rows < 10 ||
    !lockfileDiffDocument(r.diff, { all }).sections.length
  ) {
    return views.human(r, options, conf)
  }
  // the lookups `s` made that have not returned
  let running = 0
  const { audit: lookup } = r
  const audit =
    lookup &&
    (async () => {
      running++
      try {
        return await lookup()
      } finally {
        running--
      }
    })
  const app = render(
    $(App, {
      ...r,
      audit,
      color: !!options.colors,
      all,
      // a filter's own lookup compares nothing
      advisories:
        flags.audit === true ? r.diff.advisories : undefined,
    }),
    // Ctrl+C reaches the app, which knows its exit status
    { alternateScreen: true, exitOnCtrlC: false },
  )
  if ((await app.waitUntilExit()) === 130) process.exitCode = 130
  // nothing ends the request of a lookup still running, which would
  // hold the process open: it ends now, with the status set
  if (running) return flushAndExit(process.exitCode)
  return undefined
}
