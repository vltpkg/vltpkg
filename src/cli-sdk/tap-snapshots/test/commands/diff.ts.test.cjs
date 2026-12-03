/* IMPORTANT
 * This snapshot file is auto-generated, but designed for humans.
 * It should be checked into source control and tracked carefully.
 * Re-generate by setting TAP_SNAPSHOT=1 and running tests.
 * Make sure to inspect the output below.  Do not ignore changes!
 */
'use strict'
exports[`test/commands/diff.ts > TAP > usage > must match snapshot 1`] = `
Usage:
  vlt diff lockfile
  vlt diff lockfile <a>
  vlt diff lockfile <a> <b>
  vlt diff lockfile <a>..<b>
  vlt diff lockfile <a>...<b>

Show what changed between two states of the project's \`vlt-lock.json\`: the
packages added, removed and changed, the edits to each workspace's own
dependencies, and what the lockfile records differently for a version that
stayed.

Without arguments, \`HEAD\` is compared with the working tree, and with one
argument, that side with the working tree. A side is a git revision, \`:0\` to
\`:3\` for a stage of the index, or a file when it is written as a path
(\`./old-lock.json\`). \`<a>...<b>\` starts from the merge base, as in git.

  Options

    exit-code
      Exit with 1 when the lockfiles differ, 0 when they are the same, and 2 on
      any failure. Only read from the command line.

      ​--exit-code

    all
      List what the text folds into a count or leaves out. Only read from the
      command line.

      ​--all

    view
      Output format. tui opens an interactive viewer when given on the command
      line on a terminal, and prints the text anywhere else.

      ​--view=[human | json | tui]

`
