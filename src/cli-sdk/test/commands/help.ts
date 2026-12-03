import t from 'tap'
import type { LoadedConfig } from '../../src/config/index.ts'
import { checkMarkdown } from '../fixtures/markdown-check.ts'

t.cleanSnapshot = (s: string) =>
  s
    .replaceAll(/v\d+\.\d+\.\d+(-[a-z0-9.-]+)?/g, '{{VERSION}}')
    .replaceAll(
      /^vlt \d+\.\d+\.\d+(-[a-z0-9.-]+)?:/gm,
      'vlt {{VERSION}}:',
    )

t.test('basic', async t => {
  const { usage, command } =
    await import('../../src/commands/help.ts')
  const USAGE = usage().usage()
  t.matchSnapshot(USAGE, 'jack usage')
  const result = await command({
    jack: { usage: () => 'usage' },
    positionals: [],
    values: { all: true },
  } as unknown as LoadedConfig)
  t.matchSnapshot(result, 'all usage')
  const result2 = await command({
    jack: { usage: () => 'usage' },
    positionals: [],
    values: { all: false },
  } as unknown as LoadedConfig)
  t.matchSnapshot(result2, 'default usage')
})

t.test('help with command argument', async t => {
  const { command } = await import('../../src/commands/help.ts')

  const result = await command({
    jack: { usage: () => 'general usage' },
    positionals: ['install'],
    values: {},
  } as unknown as LoadedConfig)

  // Should return the actual install command usage, not a mock
  t.match(result, /Usage:\s+vlt install/)
})

t.test('help with invalid command', async t => {
  const { command } = await import('../../src/commands/help.ts')

  try {
    await command({
      jack: { usage: () => 'general usage' },
      positionals: ['nonexistent'],
      values: {},
    } as unknown as LoadedConfig)
    t.fail('should have thrown')
  } catch (err: any) {
    t.equal(err.message, 'Unknown command')
    t.equal(err.cause?.code, 'EUSAGE')
    t.equal(err.cause?.found, 'nonexistent')
    t.ok(err.cause?.validOptions.includes('publish'))
    t.notOk(err.cause?.validOptions.includes('pub'), 'no aliases')
  }
})

t.test('help with command alias', async t => {
  const { command } = await import('../../src/commands/help.ts')

  // Test 'i' alias for 'install'
  const result = await command({
    jack: { usage: () => 'general usage' },
    positionals: ['i'],
    values: {},
  } as unknown as LoadedConfig)

  // Should return the actual install command usage, same as 'install'
  t.match(result, /Usage:\s+vlt install/)
})

t.test(
  'help with valid commands covers main functionality',
  async t => {
    // Test that the main functionality works correctly
    const { command } = await import('../../src/commands/help.ts')

    // Test that a few different valid commands work
    const helpResult = await command({
      jack: { usage: () => 'general usage' },
      positionals: ['help'],
      values: {},
    } as unknown as LoadedConfig)
    t.match(helpResult, /Usage:\s+vlt help/)

    const installResult = await command({
      jack: { usage: () => 'general usage' },
      positionals: ['install'],
      values: {},
    } as unknown as LoadedConfig)
    t.match(installResult, /Usage:\s+vlt install/)
  },
)

t.test('markdown view', async t => {
  const { command } = await import('../../src/commands/help.ts')
  const help = (positionals: string[], all = false) =>
    command({
      positionals,
      values: { view: 'markdown', all },
    } as unknown as LoadedConfig)

  const index = await help([])
  t.matchSnapshot(index, 'index')
  checkMarkdown(t, index)
  t.equal(await help([], true), index, '--all prints the same index')
  const [first = '', blank, open, ...rest] = index.split('\n')
  const n =
    /^vlt \S+: (\d+) commands\. Run `vlt help <command>` for the usage and options of one\.$/.exec(
      first,
    )?.[1]
  t.strictSame([blank, open, rest.pop()], ['', '```text', '```'])
  t.equal(rest.length, Number(n), 'one row per command')
  const names = rest.map(row => row.replace(/[ :].*/, ''))
  t.strictSame(names, [...names].sort(), 'rows in code-unit order')
  t.ok(
    rest.includes(
      'build (b) <selector>: Build packages with lifecycle scripts',
    ),
  )
  t.ok(rest.includes('ci: Clean install (frozen lockfile)'))

  const ls = await help(['ls'])
  t.match(ls, /^Usage:/)
  t.ok(
    ls.includes(
      '--view=human | json | mermaid | svg | png | count | markdown',
    ),
  )
  const unpublish = await help(['unpublish'])
  t.notOk(/\u26A0|\uFE0F/u.test(unpublish), 'no emoji')
  const setup = await help(['setup'])
  t.ok(setup.includes('HKCU\\Environment'))
  t.notOk(setup.includes('HKCU\\\\Environment'))

  for (const name of names) {
    checkMarkdown(t, await help([name]))
  }
})
