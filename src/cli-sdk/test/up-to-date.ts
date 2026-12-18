import t from 'tap'

t.test('installUpToDate', async t => {
  const calls: unknown[][] = []
  const { installUpToDate } = await t.mockImport<
    typeof import('../src/up-to-date.ts')
  >('../src/up-to-date.ts', {
    '@vltpkg/graph/up-to-date': {
      installEntry: () => calls.push(['entry']),
      installView: (argv: string[]) => argv[1]?.slice(7),
      isUpToDate: (root: string) => {
        calls.push(['isUpToDate', root])
        return true
      },
    },
    '@vltpkg/vlt-json': {
      find: (which: string) => {
        calls.push(['find', which])
        return '/project/vlt.json'
      },
    },
  })
  for (const [argv, result, called] of [
    [['install'], false, [['entry']]],
    [['install', '--view=json'], false, [['entry']]],
    [
      ['install', '--view=silent'],
      true,
      [['entry'], ['find', 'project'], ['isUpToDate', '/project']],
    ],
  ] as const) {
    calls.length = 0
    t.intercept(process, 'argv', { value: ['node', 'vlt', ...argv] })
    t.equal(installUpToDate(), result, argv.join(' '))
    t.strictSame(calls, called, argv.join(' '))
  }
})
