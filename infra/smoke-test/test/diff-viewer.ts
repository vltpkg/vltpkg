import { resolve } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import t from 'tap'
import type { Test } from 'tap'
import { allVariants, runVariant, Variants } from './fixtures/run.ts'
import type { Variant } from '@vltpkg/infra-build'
import type { SharedCommandOptions } from './fixtures/run.ts'

type Output = Parameters<
  NonNullable<SharedCommandOptions['onOutput']>
>[0]

// 24 rows in six sections, the last WORKSPACES; the first shows 6 of
// its 9 rows and `▾ 3 more`, which the footer's place does not count
const pair = resolve(
  import.meta.dirname,
  '../../../src/graph/test/fixtures/lockfile-diff/vltpkg-f9956d13',
)
const args = [
  'diff',
  'lockfile',
  resolve(pair, 'before.json'),
  resolve(pair, 'after.json'),
  '--view=tui',
]

/**
 * The viewer in a pseudo-terminal of 80x24. Each step waits for its
 * text in what was printed since the step before, then acts; a run
 * that stops on a step is killed. Keys wait for the frame of a first
 * `j`: from then on the terminal is in raw mode, and Ctrl+C is a key.
 */
const viewer = (
  t: Test,
  variant: Variant,
  ...steps: [string, (o: Output) => void][]
) => {
  let from = 0
  let timer: NodeJS.Timeout | undefined
  return runVariant(Variants[variant], t, args, {
    tty: true,
    project: { 'vlt.json': '{}' },
    onOutput: o => {
      timer ??= setTimeout(() => o.kill('SIGKILL'), 60_000).unref()
      const [step] = steps
      if (!step || !o.output.slice(from).includes(step[0])) return
      steps.shift()
      from = o.output.length
      if (!steps.length) clearTimeout(timer)
      step[1](o)
    },
  })
}

const count = (text: string, part: string) =>
  text.split(part).length - 1

t.test(
  'vlt diff lockfile --view=tui',
  { skip: process.platform === 'win32' },
  async t => {
    for (const variant of allVariants) {
      t.test(variant, async t => {
        t.test('keys, a resize and q', async t => {
          const { status, raw } = await viewer(
            t,
            variant,
            [' 1/24', o => o.write('j')],
            [' 2/24', o => o.write('jjjjj')],
            // the keys of one read all count: on `▾ 3 more`
            [' 6/24', o => o.write('\r')],
            // the section lists the rest, from the first row it adds
            [' 7/27', o => o.write('\r')],
            // a package: its detail takes the screen, Esc gives the
            // keys back to the list
            ['next / previous', o => o.write('\u001b')],
            // a query, every key of it text, `q` too: nothing matches
            ['MAJOR VERSIONS', o => o.write('/yargsq')],
            ['nothing matches', o => o.write('\u007f')],
            // two rows and two hidden classes of two: Enter keeps it,
            // and the list's keys are back
            [' 1/8', o => o.write('\r')],
            [' legend', o => o.write('\u001b')],
            // Esc clears it, the cursor on yargs, past the first rows
            [' 8/27', o => o.resize(80, 12)],
            [' 8/27', o => o.resize(60, 12)],
            // Tab to WORKSPACES; Enter lists the rows that land in
            // www/docs, Esc goes back to its row
            [' 8/27', o => o.write('\t\t\t\t\t')],
            [' 27/27', o => o.write('\r')],
            ['in www/docs', o => o.write('\u001b')],
            [' 27/27', o => o.write('q')],
          )
          t.equal(status, 0)
          // `s` looks up advisories: never pressed here, no network
          t.match(
            stripVTControlCharacters(raw.output),
            ' s advisories ',
          )
          t.equal(
            count(raw.output, '\u001b[3J'),
            0,
            'scrollback kept',
          )
          t.equal(
            count(raw.output, '\u001b[?1049l'),
            1,
            'screen left',
          )
        })

        t.test('SIGTERM', async t => {
          const { signal, raw } = await viewer(t, variant, [
            ' 1/24',
            o => o.kill('SIGTERM'),
          ])
          t.equal(signal, '15')
          t.equal(
            count(raw.output, '\u001b[3J'),
            0,
            'scrollback kept',
          )
          t.equal(
            count(raw.output, '\u001b[?1049l'),
            1,
            'screen left',
          )
        })

        t.test('Ctrl+C', async t => {
          const { status } = await viewer(
            t,
            variant,
            [' 1/24', o => o.write('j')],
            [' 2/24', o => o.write('\u0003')],
          )
          t.equal(status, 130)
        })
      })
    }
  },
)
