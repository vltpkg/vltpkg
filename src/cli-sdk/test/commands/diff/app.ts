import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type { LockfileData, LockfileDiffTypes } from '@vltpkg/graph'
import { render } from 'ink'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout } from 'node:timers/promises'
import { stripVTControlCharacters, styleText } from 'node:util'
import { createElement as $ } from 'react'
import t from 'tap'
import type { Test } from 'tap'
import { App } from '../../../src/commands/diff/app.ts'
import type { AppProps } from '../../../src/commands/diff/app.ts'

const fixtures = resolve(
  import.meta.dirname,
  '../../../../graph/test/fixtures/lockfile-diff',
)

/** the props of a committed pair of lockfiles */
const pair = (dir: string): AppProps => {
  const side = (name: string) => {
    const data = JSON.parse(
      readFileSync(resolve(fixtures, dir, name), 'utf8'),
    ) as LockfileData
    return {
      data,
      graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
    }
  }
  const file = (name: string): LockfileDiffTypes.Side => ({
    kind: 'file',
    arg: `./${name}`,
    path: `./${name}`,
    absent: false,
  })
  const b = side('before.json')
  const h = side('after.json')
  return {
    diff: lockfileDiff(b, h, {
      base: file('before.json'),
      head: file('after.json'),
    }),
    base: b.graph,
    head: h.graph,
    color: false,
    all: false,
  }
}

// 28 rows in three sections; the last row folds 9 packages
const props = pair('vltpkg-f9956d13')

const mount = (
  t: Test,
  more: Partial<AppProps> = {},
  size = { columns: 80, rows: 24 },
) => {
  const stdout = Object.assign(new PassThrough(), {
    isTTY: true,
    ...size,
  })
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: () => stdin,
    ref: () => stdin,
    unref: () => stdin,
  })
  let frame = ''
  stdout.on('data', (c: Buffer) => (frame = c.toString()))
  const app = render($(App, { ...props, ...more }), {
    stdout: stdout as unknown as NodeJS.WriteStream,
    stdin: stdin as unknown as NodeJS.ReadStream,
    debug: true,
    patchConsole: false,
    exitOnCtrlC: false,
    // Ink handles no resize where it detects CI
    interactive: true,
  })
  t.teardown(() => app.unmount())
  const lines = () => frame.split('\n').map(stripVTControlCharacters)
  /** one read of the terminal, then the frame it gave */
  const press = async (keys: string) => {
    stdin.write(keys)
    await setTimeout(60)
    return lines()
  }
  const resize = async (columns: number, rows: number) => {
    Object.assign(stdout, { columns, rows })
    stdout.emit('resize')
    await setTimeout(60)
    return lines()
  }
  return { app, press, resize, lines, raw: () => frame }
}

const cursorRow = (lines: string[]) =>
  lines.filter(l => l.startsWith('>'))

/** the frame fits the window: as many lines, none wider */
const fits = (
  t: Test,
  lines: string[],
  columns: number,
  rows: number,
) => {
  t.equal(lines.length, rows, 'one line per row')
  t.strictSame(
    lines.filter(l => l.length > columns),
    [],
    'no line wider than the window',
  )
}

t.test('the list', async t => {
  const { press, lines } = mount(t)
  await setTimeout(60)
  const first = lines()
  fits(t, first, 80, 24)
  t.strictSame(first.slice(0, 5), [
    'vlt-lock.json  ./before.json → ./after.json',
    'added 6 packages, removed 4 packages, and changed 13 packages',
    '80 → 82 lockfile entries, 2 workspaces',
    '',
    'Direct dependencies',
  ])
  t.match(
    first[5],
    /^> {3}@astrojs\/check 0\.9\.9 → 0\.9\.10 {2}patch/,
  )
  t.match(first.at(-1), /^↑↓ move .* q quit +1\/28$/)
  t.equal(cursorRow(first).length, 1, 'one cursor row')

  // keys that arrive in one read all count
  let frame = await press('jjjjj')
  t.match(frame.at(-1), / 6\/28$/)
  t.match(cursorRow(frame), [/^> {3}string-width 4\.2\.3 → 7\.2\.0 /])

  frame = await press('\u001b[B')
  t.match(frame.at(-1), / 7\/28$/)
  frame = await press('k')
  t.match(frame.at(-1), / 6\/28$/)
  frame = await press('\u001b[6~')
  t.match(frame.at(-1), / 26\/28$/, 'PgDn moves a screen')
  frame = await press('\u001b[5~')
  t.match(frame.at(-1), / 6\/28$/, 'PgUp')
  frame = await press('G')
  t.match(frame.at(-1), / 28\/28$/)
  t.match(cursorRow(frame), [/^> {3}9 packages re-keyed/])
  fits(t, frame, 80, 24)
  frame = await press('g')
  t.match(frame.at(-1), / 1\/28$/)
  frame = await press('\u001b[F')
  t.match(frame.at(-1), / 28\/28$/, 'End')
  frame = await press('\u001b[H')
  t.match(frame.at(-1), / 1\/28$/, 'Home')
})

t.test('a fold opens in place', async t => {
  const { press } = mount(t)
  await setTimeout(60)
  const folded = await press('G')
  t.notOk(folded.includes('      ajv-i18n@4.2.0'))
  // a key and Enter in one read
  const open = await press('k')
  t.match(open.at(-1), / 27\/28$/)
  const unfolded = await press('j\r')
  const at = unfolded.findIndex(l => l.startsWith('>'))
  t.match(unfolded[at], /^> {3}9 packages re-keyed/)
  t.strictSame(unfolded.slice(at + 1, at + 4), [
    '      @volar/kit@2.4.28',
    '      ajv-draft-04@1.0.0',
    '      ajv-i18n@4.2.0',
  ])
  t.match(unfolded.at(-1), / 28\/28$/)
  fits(t, unfolded, 80, 24)
  const closed = await press('\r')
  t.notOk(closed.includes('      ajv-i18n@4.2.0'))
  // a row that does not fold
  const plain = await press('g\r')
  t.match(plain.at(-1), / 1\/28$/)
})

t.test('a fold taller than the window', async t => {
  // one row that folds 26 records, in a window of 20 lines
  const tall = pair('vltpkg-e771c55ea')
  const last = '>     @types/validate-npm-package-name@4.0.2'
  const { press } = mount(t, tall)
  await setTimeout(60)
  let frame = await press('\r')
  t.match(cursorRow(frame), [/^> {3}26 records stored differently/])
  frame = await press('G')
  t.strictSame(
    cursorRow(frame),
    [last],
    'the cursor reaches every member',
  )
  t.equal(frame.at(-2), last)
  t.match(frame.at(-1), / 1\/1$/)
  fits(t, frame, 80, 24)
  frame = await press('k')
  t.strictSame(cursorRow(frame), ['>     @types/unist@3.0.3'])
  frame = await press('\r')
  t.match(cursorRow(frame), [/^> {3}26 records/], 'Enter closes it')
  t.notOk(frame.includes('      @types/debug@4.1.13'))

  t.test('with every fold open', async t => {
    const { press } = mount(t, { ...tall, all: true })
    await setTimeout(60)
    t.strictSame(cursorRow(await press('G')), [last])
  })
})

t.test('a Transitive fold opens in place', async t => {
  const { press } = mount(t, pair('vltpkg-7b624ae1d'))
  await setTimeout(60)
  let frame = await press('Gkkk')
  t.match(cursorRow(frame), [/^> \+ 11 dev-only packages /])
  t.notOk(frame.includes('      @cacheable/memory 2.2.0'))
  frame = await press('\rj')
  t.strictSame(cursorRow(frame), ['>     @cacheable/memory 2.2.0'])
  t.ok(frame.includes('      @cacheable/utils 2.5.0'))
})

t.test('a toggles the text of --all', async t => {
  const { press } = mount(t)
  await setTimeout(60)
  const sub = '      yargs (prod)  spec ^17.7.2 → ^18.0.0'
  const all = await press('a')
  t.match(all.at(-1), / 1\/32$/, 'the rows only --all prints')
  t.ok(all.includes(sub), 'the lines under a row')
  const folded = await press('a')
  t.match(folded.at(-1), / 1\/28$/)
  t.notOk(folded.includes(sub))

  t.test('from the command line, every fold open', async t => {
    const { press } = mount(t, { all: true })
    await setTimeout(60)
    // up from the last row onto the last member of the re-keyed fold
    const frame = await press('Gkkkk')
    t.strictSame(cursorRow(frame), [
      '>     volar-service-yaml@0.0.71',
    ])
    t.ok(frame.includes('      ajv-i18n@4.2.0'))
    t.strictSame(
      await press('\r'),
      frame,
      'Enter has no fold to open',
    )
  })
})

t.test('search and a package', async t => {
  const { press } = mount(t)
  await setTimeout(60)
  await press('jjj')
  let frame = await press('/')
  t.equal(frame[0], '/')
  t.match(frame.at(-1), /^↑↓ move {2}⏎ open {2}esc back +1\/32$/)
  // every character is text in the box, `q` too
  frame = await press('yargsq')
  t.equal(frame[0], '/yargsq')
  t.match(frame.at(-1), / 0\/0$/)
  t.equal((await press('\r'))[0], '/yargsq', 'no hit to open')
  frame = await press('\u007f')
  t.equal(frame[0], '/yargs')
  t.match(frame.slice(1, 3), [
    /^> {3}yargs {2}17\.7\.3 → 18\.1\.0 \(major\)/,
    /^ {4}yargs-parser /,
  ])
  t.match(frame.at(-1), / 1\/2$/)
  frame = await press('\u001b[B')
  t.match(cursorRow(frame), [/^> {3}yargs-parser /])
  await press('\u001b[A')

  frame = await press('\r')
  t.strictSame(frame.slice(0, 3), [
    'In full',
    '    yargs  17.7.3 → 18.1.0 (major)',
    '      17.7.3 was on base, reached by',
  ])
  t.match(frame.at(-1), /^↑↓ scroll {2}esc back {2}q quit +1\/15$/)
  t.equal(cursorRow(frame).length, 0)
  t.equal((await press('j'))[0], 'In full', 'all of it fits')

  frame = await press('\u001b')
  t.equal(frame[0], '/yargs', 'back to the search')
  t.match(cursorRow(frame), [/^> {3}yargs /])
  frame = await press('\u001b')
  t.match(frame.at(-1), / 4\/28$/, 'back to the same row')
  t.match(frame[0], /^vlt-lock\.json/)

  // 26 lines in a window of 23
  frame = await press('/string-width\r')
  t.equal(frame[1], '    string-width  4.2.3 → 7.2.0 (major)')
  t.match(frame.at(-1), / 1\/26$/)
  fits(t, frame, 80, 24)
  frame = await press('j')
  t.equal(
    frame[0],
    '    string-width  4.2.3 → 7.2.0 (major)',
    'scrolls',
  )
  t.match(frame.at(-1), / 2\/26$/)
  frame = await press('G')
  t.match(frame.at(-1), / 4\/26$/)
})

t.test('a resize lays the frame out again', async t => {
  const { press, resize } = mount(t)
  await setTimeout(60)
  await press('jjjjj')
  let frame = await resize(80, 12)
  fits(t, frame, 80, 12)
  t.match(frame.at(-1), / 6\/28$/)
  t.match(cursorRow(frame), [/^> {3}string-width 4\.2\.3 → 7\.2\.0 /])
  frame = await resize(60, 12)
  fits(t, frame, 60, 12)
  t.match(frame.at(-1), / 6\/28$/)
  // smaller than the viewer starts in: it still never wraps
  frame = await resize(40, 5)
  fits(t, frame, 40, 5)
})

t.test('the cursor row with and without colour', async t => {
  t.test('no colour', async t => {
    const { raw } = mount(t)
    await setTimeout(60)
    t.equal(raw(), stripVTControlCharacters(raw()), 'no styles')
    t.match(raw(), /^> {3}@astrojs\/check/m)
  })
  t.test('colour', async t => {
    const { raw } = mount(t, { color: true })
    await setTimeout(60)
    t.match(
      raw(),
      styleText(
        'inverse',
        '>   @astrojs/check 0.9.9 → 0.9.10  patch',
        { validateStream: false },
      ).replace(/\u001b\[27m$/, ''),
    )
    t.match(
      raw(),
      styleText('bold', 'Transitive', { validateStream: false }),
    )
  })
})

t.test('exit', async t => {
  t.test('q', async t => {
    const { app, press } = mount(t)
    await setTimeout(60)
    await press('jq')
    t.equal(await app.waitUntilExit(), 0)
  })
  t.test('Ctrl+C', async t => {
    const { app, press } = mount(t)
    await setTimeout(60)
    await press('\u0003')
    t.equal(await app.waitUntilExit(), 130)
  })
  t.test('Ctrl+C after other keys in one read', async t => {
    const { app, press } = mount(t)
    await setTimeout(60)
    await press('/jj\u0003')
    t.equal(await app.waitUntilExit(), 130)
  })
})
