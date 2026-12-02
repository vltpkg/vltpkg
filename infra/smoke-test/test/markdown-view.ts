import t from 'tap'
import { runMultiple } from './fixtures/run.ts'

// controls but `\n`, and invisible format characters
const CONTROL = /[\u{0}-\u{9}\u{B}-\u{1F}\u{7F}-\u{9F}]|\p{Cf}/u

t.test('the agent view', async t => {
  const { status } = await runMultiple(
    t,
    ['install', 'abbrev', '--view=agent'],
    {
      match: ['status'],
      test: async ({ t, run, raw }) => {
        const check = (name: string, stdout: string) => {
          t.ok(stdout.length <= 16_001, `${name}: bounded`)
          t.notMatch(
            stdout,
            CONTROL,
            `${name}: no control characters`,
          )
        }
        check('install', raw.stdout)
        for (const args of [
          ['ls'],
          ['query', '*'],
          ['view', 'abbrev'],
        ]) {
          const res = await run([...args, '--view=agent'])
          t.equal(res.status, 0, `${args[0]} exit code`)
          check(String(args[0]), res.raw.stdout)
          t.ok(res.stdout, `${args[0]} prints a result`)
        }
        const err = await run([
          'pkg',
          'get',
          'name',
          'version',
          '--view=agent',
        ])
        t.equal(err.status, 1, 'error exit code')
        t.equal(err.raw.stdout, '', 'nothing on stdout')
        t.ok(err.stderr, 'the error is on stderr')
      },
    },
  )
  t.equal(status, 0)
})
