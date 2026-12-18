import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type {
  LockfileData,
  LockfileDiff,
  LockfileDiffTypes,
} from '@vltpkg/graph'
import { render } from 'ink'
import { readdirSync, readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { PassThrough } from 'node:stream'
import { setTimeout } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import { createElement as $ } from 'react'
import t from 'tap'
import type { Test } from 'tap'
import {
  App,
  cellsOf,
  legendOf,
} from '../../../src/commands/diff/app.ts'
import type { AppProps } from '../../../src/commands/diff/app.ts'
import { viewerRows } from '../../../src/commands/diff/sections.ts'
import { lockfileDiffDocument } from '../../../src/commands/diff/text.ts'
import type { ViewerRow } from '../../../src/commands/diff/sections.ts'
import {
  FEWER,
  GLYPHS,
  MORE,
  TAGS,
} from '../../../src/commands/diff/theme.ts'

type Advisories = LockfileDiffTypes.Advisories
type Advisory = LockfileDiffTypes.Advisory
type Side = LockfileDiffTypes.Side
type Nodes = Record<string, unknown[]>

const fixtures = resolve(
  import.meta.dirname,
  '../../../../graph/test/fixtures/lockfile-diff',
)

const read = (path: string) =>
  JSON.parse(
    readFileSync(resolve(fixtures, path), 'utf8'),
  ) as LockfileData

const empty = (): LockfileData => ({
  lockfileVersion: 1,
  options: {},
  nodes: {},
  edges: {},
})

const file = (path: string): Side => ({
  kind: 'file',
  arg: `./${basename(path)}`,
  path: `./${basename(path)}`,
  absent: false,
})

/** the props of two lockfiles */
const propsOf = (
  base: LockfileData,
  head: LockfileData,
  sides = { base: file('before.json'), head: file('after.json') },
): AppProps => {
  const side = (data: LockfileData) => ({
    data,
    graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
  })
  const b = side(base)
  const h = side(head)
  return {
    diff: lockfileDiff(b, h, sides),
    base: b.graph,
    head: h.graph,
    color: false,
    all: false,
  }
}

/** a committed pair of lockfiles */
const pair = (
  dir: string,
  base = 'before.json',
  head = 'after.json',
) =>
  propsOf(read(`${dir}/${base}`), read(`${dir}/${head}`), {
    base: file(base),
    head: file(head),
  })

/** a fixture against a copy of a fixture edited in code */
const edited = (
  base: string,
  path: string,
  edit: (head: LockfileData, nodes: Nodes) => void,
) => {
  const head = read(path)
  edit(head, head.nodes)
  return propsOf(read(base), head, {
    base: file(base),
    head: file(path),
  })
}

// lockfiles written in the test
const root = joinDepIDTuple(['file', '.'])
const pkg = (spec: string) =>
  joinDepIDTuple(['registry', 'npm', spec])
type Edge = [from: DepID, name: string, value: string]
const lock = (ids: DepID[], edges: Edge[]): LockfileData => ({
  lockfileVersion: 1,
  options: {},
  nodes: Object.fromEntries(
    ids.map(id => [
      id,
      [
        0,
        String(id.split('~')[2]).replace(/@[^@]*$/, ''),
        'sha512-x==',
      ],
    ]),
  ),
  edges: Object.fromEntries(
    edges.map(([from, name, value]) => [`${from} ${name}`, value]),
  ) as LockfileData['edges'],
})

// 9 MAJOR VERSIONS, 4 REMOVED, 6 ADDED, 4 UPGRADED, 3 RE-RESOLVED: 24
// entries, the first 6 of MAJOR VERSIONS and its `more`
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
  let frames = 0
  stdout.on('data', (c: Buffer) => {
    frame = c.toString()
    frames++
  })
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
  /**
   * waits for the frames after the `was`-th instead of a fixed 60 ms:
   * up to 60 ms for the first one, then until no frame has come for
   * 5 ms. When nothing is drawn, it still waits the whole 60 ms.
   */
  const settled = async (was = frames) => {
    const end = performance.now() + 60
    while (frames === was && performance.now() < end) {
      await setTimeout(1)
    }
    for (let seen = -1; seen !== frames;) {
      seen = frames
      await setTimeout(5)
    }
  }
  /** one read of the terminal, then the frame it gave */
  const press = async (keys: string) => {
    const was = frames
    stdin.write(keys)
    await settled(was)
    return lines()
  }
  const resize = async (columns: number, rows: number) => {
    const was = frames
    Object.assign(stdout, { columns, rows })
    stdout.emit('resize')
    await settled(was)
    return lines()
  }
  /** a key, and how long its frame took to come */
  const timed = async (keys: string) => {
    const was = frames
    const start = performance.now()
    stdin.write(keys)
    while (frames === was) await setTimeout(1)
    return performance.now() - start
  }
  return {
    app,
    press,
    resize,
    lines,
    settled,
    timed,
    raw: () => frame,
  }
}

const down = '\u{1b}[B'
const pageDown = '\u{1b}[6~'
const pageUp = '\u{1b}[5~'
const shiftTab = '\u{1b}[Z'

const cursorRows = (lines: string[]) =>
  lines.filter(l => l.startsWith('>'))

/** what each line is: a heading, an entry, a blank line */
const shape =
  /^(| \d+ [A-Z][A-Z -]*[A-Z] ─*| \d+ [A-Z][A-Z -]*[A-Z]…?|[ >] [▲↓\-+↑→~!=·▾▴] .*| nothing matches( {2}esc clears)?)$/

/** the columns of the detail beside the list, 0 below 100 */
const paneOf = (columns: number) =>
  columns < 100 ? 0 : (
    Math.max(44, Math.min(64, Math.floor(columns * 0.42)))
  )

/** the list's part of a line, before the detail beside it */
const listPart = (line: string, columns: number) =>
  paneOf(columns) ?
    Array.from(line)
      .slice(0, columns - paneOf(columns) - 1)
      .join('')
  : line

/**
 * The frame fits the window: as many lines, none wider, and every line
 * of the list one heading, one entry or a blank line. From 100 columns
 * every line under the header has the detail beside the list, after a
 * `│`.
 */
const fits = (
  t: Test,
  lines: string[],
  columns: number,
  rows: number,
  header = 3,
) => {
  t.equal(lines.length, rows, 'one line per row')
  t.strictSame(
    lines.filter(l => Array.from(l).length > columns),
    [],
    'no line wider than the window',
  )
  const body = lines.slice(header, -1)
  t.strictSame(
    body
      .map(l => listPart(l, columns).trimEnd())
      .filter(l => !shape.test(l)),
    [],
    'no entry takes two lines',
  )
  const pane = paneOf(columns)
  t.strictSame(
    body.filter(
      l => (Array.from(l)[columns - pane - 1] === '│') !== !!pane,
    ),
    [],
    pane ? 'the detail beside the list' : 'no detail beside the list',
  )
}

/** a raw control or format character */
const raw =
  /[\u{0}-\u{9}\u{b}-\u{1f}\u{7f}-\u{9f}\u{ad}\u{61c}\u{180e}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{feff}\u{fff9}-\u{fffb}\u{e0000}-\u{e0fff}]/u

t.test('frames', async t => {
  const sizes = [
    [60, 10],
    [80, 24],
    [120, 36],
    [200, 60],
  ] as const
  for (const [columns, rows] of sizes) {
    for (const color of [false, true]) {
      t.test(
        `${columns}x${rows}${color ? ', colour' : ''}`,
        async t => {
          const { lines, settled } = mount(
            t,
            { color },
            { columns, rows },
          )
          await settled(0)
          const frame = lines()
          fits(t, frame, columns, rows)
          t.matchSnapshot(frame.join('\n'))
        },
      )
    }
  }
})

t.test('the list', async t => {
  const { press, lines, settled } = mount(t)
  await settled(0)
  const first = lines()
  t.strictSame(first.slice(0, 5), [
    ' LOCKFILE DIFF  ./before.json → ./after.json                23 packages changed',
    ' +6 added   -4 removed   13 changed   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━',
    '',
    ' 9 MAJOR VERSIONS ─────────────────────────────────────────────────────────────',
    '> ▲ ansi-regex                    5.0.1 → 6.3.0      www/docs',
  ])
  // the place of the cursor among the 24 rows, `▾ 3 more` not counted
  t.match(
    first.at(-1),
    /^ ↑↓ move {3}⏎ open {3}\/ find {3}d direct {3}i hidden {3}\? legend {3}q quit +1\/24$/,
  )
  t.equal(cursorRows(first).length, 1, 'one cursor row')

  // keys that arrive in one read all count
  let frame = await press('jjjjj')
  t.match(frame.at(-1), / 6\/24$/)
  t.match(cursorRows(frame), [/^> ▲ strip-ansi /])
  frame = await press('j')
  t.strictSame(cursorRows(frame), ['> ▾ 3 more'])
  t.match(frame.at(-1), / 6\/24$/, 'the place of the row before it')
  frame = await press(down)
  t.match(frame.at(-1), / 7\/24$/)
  t.match(
    cursorRows(frame),
    [/^> - color-convert /],
    'past the heading',
  )
  frame = await press('k')
  t.strictSame(cursorRows(frame), ['> ▾ 3 more'])
  frame = await press(pageDown)
  t.match(frame.at(-1), / 20\/24$/, 'PgDn moves a window')
  frame = await press(pageUp)
  t.match(frame.at(-1), / 6\/24$/, 'PgUp')
  frame = await press('G')
  t.match(frame.at(-1), / 24\/24$/)
  t.match(cursorRows(frame), [/^> · www\/docs /])
  fits(t, frame, 80, 24)
  frame = await press('g')
  t.match(frame.at(-1), / 1\/24$/)
  frame = await press('\u{1b}[F')
  t.match(frame.at(-1), / 24\/24$/, 'End')
  frame = await press('\u{1b}[H')
  t.match(frame.at(-1), / 1\/24$/, 'Home')
})

/**
 * The styles of each character of a line, as a terminal reads its SGR
 * sequences: bold 1, dim 2, a colour 30 to 37 or 90 to 97, a
 * background 40 to 47.
 */
const stylesOf = (line: string) => {
  const chars: { char: string; on: number[] }[] = []
  let on = new Set<number>()
  const off = (from: number, to: number) => {
    for (const c of on) if (c >= from && c <= to) on.delete(c)
  }
  for (const [, codes, char] of line.matchAll(
    /\u{1b}\[([\d;]*)m|([^\u{1b}])/gu,
  )) {
    if (char !== undefined) {
      chars.push({ char, on: [...on].sort((a, b) => a - b) })
      continue
    }
    for (const code of String(codes).split(';').map(Number)) {
      if (code === 0) on = new Set()
      else if (code === 22) off(1, 2)
      else if (code === 39) (off(30, 37), off(90, 97))
      else if (code === 49) off(40, 47)
      else if (code === 27) on.delete(7)
      else {
        if (code >= 40 && code <= 47) off(40, 47)
        else if (code >= 30) (off(30, 37), off(90, 97))
        on.add(code)
      }
    }
  }
  return chars
}

/**
 * The styles of the first character of `text` in a frame, on the first
 * line that holds `line`
 */
const styleAt = (frame: string, text: string, line = text) => {
  for (const l of frame.split('\n')) {
    const chars = stylesOf(l)
    const plain = chars.map(c => c.char).join('')
    if (plain.includes(line)) return chars[plain.indexOf(text)]?.on
  }
  return undefined
}

const BOLD = 1
const DIM = 2
const RED = 31
const GREEN = 32
const YELLOW = 33
const BLUE = 34
const MAGENTA = 35
const CYAN = 36
const WHITE = 37
const GRAY = 90
const ON_BLUE = 44
const INVERSE = 7

t.test('colours', async t => {
  // no detail beside the list
  const {
    raw: frame,
    press,
    settled,
  } = mount(t, { color: true }, { columns: 99, rows: 36 })
  await settled(0)
  const is = (
    text: string,
    styles: number[],
    what = text,
    line = text,
  ) => t.strictSame(styleAt(frame(), text, line), styles, what)
  // the section's colour on its heading, the count and rule gray
  is('MAJOR VERSIONS', [BOLD, YELLOW])
  is('REMOVED', [BOLD, RED])
  is('ADDED', [BOLD, GREEN])
  is('UPGRADED', [BOLD, CYAN])
  is('RE-RESOLVED', [BOLD, BLUE])
  is('9 MAJOR', [GRAY], 'the count')
  is('─', [GRAY], 'the rule')
  // a row: the glyph and versions in its colour, where and tags dim
  is('- color-convert', [RED], 'the glyph')
  is('color-convert', [], 'the name')
  is('2.0.1', [RED], 'the versions', '- color-convert')
  is('www/docs', [DIM], 'where', '- color-convert')
  is('+ get-east-asian-width', [GREEN])
  is('↑ @astrojs/check', [CYAN])
  is('@astrojs/check', [BOLD], 'a direct dependency in bold')
  is('→ vscode-languageserver-types', [BLUE])
  is('for @vscode', [DIM], 'for a dependent')
  is('▲ ansi-styles', [YELLOW])
  is('▾ 3 more', [GRAY])
  is('3 more', [DIM])
  // the header and the footer
  is('LOCKFILE DIFF', [BOLD])
  is('./before.json', [DIM])
  is('23 packages changed', [DIM])
  is('+6 added', [GREEN])
  is('-4 removed', [RED])
  is('13 changed', [CYAN])
  is('32 hidden', [DIM])
  is('━', [YELLOW], 'the bar')
  is('⏎', [BOLD], 'a key')
  is('open', [GRAY], 'its word')
  is('1/24', [DIM], 'the position')
  // a run of the bar per kind of change, in its colour: 9 MAJOR
  // VERSIONS, 4 REMOVED, 6 ADDED, 4 UPGRADED, 3 RE-RESOLVED
  const [, second = ''] = frame().split('\n')
  t.strictSame(
    stylesOf(second)
      .filter(c => c.char === '━')
      .map(c => c.on.join(';'))
      .join(' '),
    [
      ...Array<number>(7).fill(YELLOW),
      ...Array<number>(4).fill(RED),
      ...Array<number>(6).fill(GREEN),
      ...Array<number>(4).fill(CYAN),
      ...Array<number>(3).fill(BLUE),
    ].join(' '),
    'the runs of the bar',
  )

  // the blue bar on the cursor row, across the list, and on no other
  const bars = () =>
    frame()
      .split('\n')
      .filter(l => stylesOf(l).some(c => c.on.includes(ON_BLUE)))
  t.equal(bars().length, 1, 'one bar')
  const [cursor = ''] = bars()
  t.ok(
    stylesOf(cursor).every(c => c.on.includes(ON_BLUE)),
    'blue to the edge',
  )
  t.equal(stylesOf(cursor).length, 99)
  is(
    '▲ ansi-regex',
    [BOLD, YELLOW, ON_BLUE],
    'the glyph in its colour',
  )
  is('ansi-regex', [BOLD, WHITE, ON_BLUE], 'the text bold white')
  is('www/docs', [BOLD, WHITE, ON_BLUE], 'not dim', 'ansi-regex')
  t.notMatch(stripVTControlCharacters(cursor), /^>/)
  // WORKSPACES: no colour; a gray glyph keeps its colour on the bar
  await press('G')
  is('WORKSPACES', [BOLD])
  is('· www/docs', [BOLD, ON_BLUE, GRAY])
  is('1 direct', [BOLD, WHITE, ON_BLUE], 'on the bar', '· www/docs')
  // off it: the counts as versions and where are
  await press('k')
  is('· www/docs', [GRAY])
  is('www/docs', [], 'its path', '· www/docs')
  is('1 direct', [GRAY])
  is('26 changes', [DIM])
  // a blue glyph is white on the bar
  is('→ yaml', [BOLD, WHITE, ON_BLUE])
  t.equal(bars().length, 1)
  await press('kkkkkkkkkkkkkkkkk')
  is('▾ 3 more', [BOLD, ON_BLUE, GRAY])

  t.test('every glyph', async t => {
    type Styled = [
      text: string,
      on: number[],
      what?: string,
      line?: string,
    ]
    const glyphs: [AppProps, Styled[]][] = [
      [
        pair('vltpkg-7b624ae1d'),
        [
          ['↑ @es-joy/jsdoccomment', [YELLOW]],
          ['~ @typescript-eslint/utils', [BLUE]],
        ],
      ],
      [
        pair('downgrade-patch'),
        [
          ['DOWNGRADED', [BOLD, MAGENTA]],
          ['↓ ', [BOLD, MAGENTA, ON_BLUE]],
        ],
      ],
      [
        pair('catalog', 'after.json', 'unused-entry-added.json'),
        [
          ['CHECK FIRST', [BOLD, YELLOW]],
          ['! option', [BOLD, YELLOW, ON_BLUE]],
        ],
      ],
      [
        pair('format-drift'),
        [
          ['HIDDEN BY DEFAULT', [BOLD, GRAY]],
          ['= 1 package', [BOLD, ON_BLUE, GRAY]],
          ['= 1 record', [GRAY]],
          ['1 record', [DIM], 'a hidden class is dim', '= 1 record'],
        ],
      ],
    ]
    for (const [more, styles] of glyphs) {
      const { raw, settled } = mount(
        t,
        { ...more, color: true },
        { columns: 99, rows: 36 },
      )
      await settled(0)
      for (const [text, on, what = text, line = text] of styles) {
        t.strictSame(styleAt(raw(), text, line), on, what)
      }
    }
  })

  t.test('no colour: no escape sequence', async t => {
    const { raw, settled } = mount(t)
    await settled(0)
    t.notOk(raw().includes('\u{1b}'))
    t.match(raw(), /^> ▲ ansi-regex /m)
  })
})

t.test('sections open and fold', async t => {
  const { press, settled } = mount(t)
  await settled(0)
  let frame = await press('jjjjjj\r')
  t.match(
    cursorRows(frame),
    [/^> ▲ wrap-ansi /],
    'the first row added',
  )
  t.match(frame.at(-1), / 7\/27$/)
  frame = await press('jjj')
  t.strictSame(cursorRows(frame), ['> ▴ show fewer'])
  frame = await press('\r')
  t.strictSame(cursorRows(frame), ['> ▾ 3 more'], 'folded')
  t.match(frame.at(-1), / 6\/24$/)
  frame = await press('\u{1b}[C')
  t.match(cursorRows(frame), [/^> ▲ wrap-ansi /], '→ opens it too')

  t.test('--all', async t => {
    const { press, lines, settled } = mount(t, { all: true })
    await settled(0)
    t.match(lines().at(-1), / 1\/31$/, 'every section open')
    const end = await press('G')
    t.match(end.at(-1), / 31\/31$/)
    t.ok(
      end.some(l => l.startsWith(' 4 HIDDEN BY DEFAULT ')),
      'the hidden rows listed, last',
    )
    t.match(cursorRows(end), [/^> = /])
    const frame = await press('gjjjjjjjjj')
    t.strictSame(cursorRows(frame), ['> ▴ show fewer'])
    t.strictSame(cursorRows(await press('\r')), ['> ▾ 3 more'])
  })

  t.test('a family lists its members', async t => {
    const { press, settled } = mount(t, pair('vltpkg-7b624ae1d'), {
      columns: 99,
      rows: 30,
    })
    await settled(0)
    let frame = await press('jjjjjjj')
    t.match(cursorRows(frame), [
      /^> - 25 dev-only packages {24}root$/,
    ])
    frame = await press('\r')
    t.match(cursorRows(frame), [/^> - 25 dev-only packages/])
    const at = frame.findIndex(l => l.startsWith('>'))
    t.match(frame[at + 1], /^ {2}- {3}\S+ +\S+ +root/, 'indented')
    t.match(frame.at(-1), / 8\/42$/)
    frame = await press('j\r')
    t.strictSame(
      frame.slice(3, 5),
      [' - @eslint/eslintrc  3.3.6', ' removed · transitive · dev'],
      'a member: its detail takes the screen',
    )
    frame = await press('\u{1b}[D')
    t.match(
      cursorRows(frame),
      [/^> - {3}@eslint\/eslintrc +3\.3\.6 +root +dev$/],
      '← back on the member',
    )
    frame = await press('k\r')
    t.match(frame.at(-1), / 8\/17$/, 'folded')
  })

  t.test('every row hidden: the hidden classes', async t => {
    const { press, lines, settled } = mount(t, pair('format-drift'))
    await settled(0)
    const frame = lines()
    t.strictSame(frame.slice(0, 5), [
      ' LOCKFILE DIFF  ./before.json → ./after.json',
      ' 2 hidden',
      '',
      ' 2 HIDDEN BY DEFAULT ──────────────────────────────────────────────────────────',
      '> = 1 package re-keyed: other instance ids, same version, artifact and dependen…',
    ])
    const open = await press('\r')
    t.match(open[5], /^ {2}= {3}\S+ +\S+/, 'its member')
    fits(t, open, 80, 24)
  })

  t.test('a check row: its sentence', async t => {
    const { press, lines, settled } = mount(
      t,
      pair('catalog', 'after.json', 'unused-entry-added.json'),
    )
    await settled(0)
    const frame = lines()
    t.match(
      frame[4],
      /^> ! option catalog: mri \(missing\) → "1\.2\.0"/,
    )
    t.match((await press('\r'))[3], /^ ! option catalog: mri /)
    t.strictSame(await press('\u{1b}'), frame)
  })
})

t.test('Tab and Shift+Tab', async t => {
  const { press, settled } = mount(t)
  await settled(0)
  let frame = await press('\t')
  t.match(cursorRows(frame), [/^> - color-convert /])
  frame = await press('j\t')
  t.match(cursorRows(frame), [/^> \+ get-east-asian-width /])
  frame = await press(shiftTab)
  t.match(cursorRows(frame), [/^> - color-convert /])
  frame = await press('\t\t\t\t')
  t.match(cursorRows(frame), [/^> · www\/docs /], 'WORKSPACES')
  t.strictSame(await press('\t'), frame, 'no section after the last')
})

t.test('a resize keeps the cursor on its row', async t => {
  const { press, resize, settled } = mount(t)
  await settled(0)
  await press('jjjjjjjjj')
  let frame = await resize(80, 12)
  fits(t, frame, 80, 12)
  t.match(frame.at(-1), / 9\/24$/)
  t.match(cursorRows(frame), [/^> - is-fullwidth-code-point /])
  frame = await resize(60, 12)
  fits(t, frame, 60, 12)
  t.match(
    cursorRows(frame),
    [/^> - is-fullwidth-code… 3\.0\.0 /],
    'cut to end in `…`, a blank column after it',
  )
  frame = await resize(200, 60)
  fits(t, frame, 200, 60)
  t.match(cursorRows(frame), [/^> - is-fullwidth-code-point /])
  // smaller than the viewer starts in: it still never wraps
  for (const [columns, rows] of [
    [40, 5],
    [30, 5],
    [20, 5],
    [5, 3],
  ] as const) {
    frame = await resize(columns, rows)
    t.equal(frame.length, rows, `${columns}x${rows}`)
    t.strictSame(
      frame.filter(l => Array.from(l).length > columns),
      [],
    )
  }
  frame = await resize(30, 12)
  t.match(
    frame.at(-1),
    /^ ⏎ open {3}\? legend {3}q … 9\/24 ?$/,
    'hints drop, then the line is cut',
  )
  frame = await resize(40, 12)
  t.match(frame.at(-1), /^ ⏎ open {3}\? legend {3}q quit +9\/24$/)
  // the hints drop in their order: `i hidden`, `d direct`, `↑↓ move`,
  // `/ find`
  for (const [columns, hints] of [
    [
      80,
      '↑↓ move   ⏎ open   / find   d direct   i hidden   ? legend',
    ],
    [76, '↑↓ move   ⏎ open   / find   d direct   ? legend'],
    [60, '↑↓ move   ⏎ open   / find   ? legend'],
    [50, '⏎ open   / find   ? legend'],
  ] as const) {
    frame = await resize(columns, 12)
    t.equal(
      frame.at(-1)?.replace(/ +\d+\/24 ?$/, ''),
      ` ${hints}   q quit`,
      `${columns} columns`,
    )
  }
})

// a version pair of 20 columns, a workspace path of 18 and a name of
// 30: each fills its cell
const ws = joinDepIDTuple(['workspace', 'src/dss-breadcrumb'])
const named30 = 'n'.repeat(30)
const full = (major: string, minor: string) =>
  lock(
    [
      pkg(`abc@${major}`),
      pkg(`xyz@${minor}`),
      pkg(`${named30}@${minor}`),
    ],
    [
      [root, 'abc', `prod ^${major} ${pkg(`abc@${major}`)}`],
      [ws, 'xyz', `dev ^${minor} ${pkg(`xyz@${minor}`)}`],
      [root, named30, `prod ^${minor} ${pkg(`${named30}@${minor}`)}`],
    ],
  )
const filled = propsOf(
  full('10.0.0', '1.0.0'),
  full('11.0.0-rc.1', '1.1.0'),
)

t.test('no line is wider than the window', async t => {
  const long = 'p'.repeat(70)
  const named = (version: string) =>
    lock(
      [pkg(`${long}@${version}`), pkg('ok@1.0.0')],
      [
        [root, long, `prod * ${pkg(`${long}@${version}`)}`],
        [root, 'ok', `prod * ${pkg('ok@1.0.0')}`],
      ],
    )
  const cases: [string, AppProps][] = [
    ['vltpkg-f9956d13', { ...props, all: true }],
    [
      'a name of 70 characters',
      {
        ...propsOf(
          named('1.0.0'),
          named('2.0.0-a-very-long-prerelease'),
        ),
        all: true,
      },
    ],
    ['cells their text fills', filled],
  ]
  for (const [name, more] of cases) {
    for (const columns of [60, 80, 100, 120, 200]) {
      t.test(`${name}, ${columns} columns`, async t => {
        const { press, lines, settled } = mount(t, more, {
          columns,
          rows: 20,
        })
        await settled(0)
        let frame = lines()
        fits(t, frame, columns, 20)
        // every window of the list
        for (let i = 0; i < 6; i++) {
          frame = await press(pageDown)
          fits(t, frame, columns, 20)
        }
      })
    }
  }
})

t.test(
  'text from a lockfile, a ref or a path prints as data',
  async t => {
    const bad =
      '\u{0}\u{7}\u{1b}[2J\u{1b}]8;;https://x.example\u{7}\r\n\u{7f}'
    // what a dependency id may hold
    const odd = '\u{9b}\u{202e}\u{200b}'
    const result = edited(
      'upgrade-patch/before.json',
      'upgrade-patch/after.json',
      (head, nodes) => {
        head.options = { catalog: { [`ms${bad}`]: `^2${bad}` } }
        nodes['~npm~debug@4.3.7']![1] = `debug${bad}`
        nodes['~npm~debug@4.3.7']![2] = `sha512-${bad}`
        nodes['~npm~debug@4.3.7']![3] = `https://x.example/${bad}.tgz`
        nodes[`~npm~ev${odd}il@1.0.0-${odd}`] = [
          0,
          `ev${odd}il`,
          'sha512-x==',
        ]
        head.edges[`workspace~packages+w${odd} ev${odd}il`] =
          `prod 1.0.0${odd} ~npm~ev${odd}il@1.0.0-${odd}`
        head.edges[`file~_d ev${odd}il`] =
          `dev ^1${bad} ~npm~ev${odd}il@1.0.0-${odd}`
      },
    )
    result.diff.base = {
      kind: 'file',
      arg: `./a${bad}.json`,
      path: `./a${bad}.json`,
      absent: false,
    }
    result.diff.head = {
      kind: 'revision',
      arg: `topic${bad}`,
      commit: 'f'.repeat(40),
      absent: false,
    }
    const {
      press,
      raw: frame,
      settled,
    } = mount(t, { ...result, all: true }, { columns: 200, rows: 60 })
    await settled(0)
    const clean = (what: string) =>
      t.strictSame(
        frame()
          .split('\n')
          .filter(l => raw.test(l)),
        [],
        what,
      )
    clean('the list')
    t.match(frame(), /ev\\u\{9b\}\\u\{202e\}\\u\{200b\}il/)
    t.match(frame(), /topic\\u\{0\}\\u\{7\}\\u\{1b\}\[2J/)
    await press('G')
    clean('the end of the list')
    for (let i = 0; i < 12; i++) {
      await press('k\r')
      clean(`a row and what it opens, ${i}`)
      await press('\u{1b}')
    }
    await press(`/ev${odd}`)
    clean('a query')
    // characters a query keeps as text, printed as data
    const text = '\u{2028}\u{2029}\u{e0100}'
    await press('\u{1b}')
    t.equal(
      (await press(`/ya${text}x`))[2],
      '  /ya\\u{2028}\\u{2029}\\u{e0100}x  esc clears',
    )
    clean('a query with separators and a selector')
    // a workspace's path, in its row and in its chip
    await press('\u{1b}')
    const chip = await press('/packages/w\r\r')
    t.equal(
      chip[2],
      '  in packages/w\\u{9b}\\u{202e}\\u{200b}  esc clears',
      'the query that found it goes',
    )
    clean('narrowed to a workspace')
  },
)

/** the detail's part of a line, after its `│` */
const right = (line = '') =>
  (line.split('│')[1] ?? '').slice(1).trimEnd()

t.test('the detail beside the list', async t => {
  const long = 'p'.repeat(70)
  const named = (version: string) =>
    lock(
      [pkg(`${long}@${version}`)],
      [[root, long, `prod * ${pkg(`${long}@${version}`)}`]],
    )
  const longName = propsOf(named('1.0.0'), named('2.0.0'))
  for (const [columns, pane, name] of [
    [99, 0, 28],
    [100, 44, 16],
    [120, 50, 30],
    [200, 64, 34],
  ] as const) {
    t.test(`${columns} columns`, async t => {
      const { lines, settled } = mount(t, {}, { columns, rows: 24 })
      await settled(0)
      const frame = lines()
      fits(t, frame, columns, 24)
      t.match(frame.at(-1), pane ? /^ ↑↓ move {3}⏎ read / : /⏎ open /)
      if (pane) {
        t.equal(
          Array.from(String(frame[3]))
            .slice(columns - pane - 1)
            .join('')
            .trimEnd(),
          '│ ▲ ansi-regex  5.0.1 → 6.3.0',
          `${pane} columns`,
        )
      }
      // the name takes up to 36 columns beside it, 30 without, and
      // gives way to where
      const { lines: wide, settled: wideSettled } = mount(
        t,
        longName,
        {
          columns,
          rows: 24,
        },
      )
      await wideSettled(0)
      t.match(cursorRows(wide()), [
        new RegExp(`^> ▲ p{${name}}… 1\\.0\\.0 → 2\\.0\\.0 `),
      ])
    })
  }

  t.test('a long detail says how to read the rest', async t => {
    const { lines, press, settled } = mount(
      t,
      {},
      { columns: 120, rows: 12 },
    )
    await settled(0)
    t.equal(right(lines()[10]), '  … ⏎ reads the rest')
    t.not(
      right((await press('\r'))[10]),
      '  … ⏎ reads the rest',
      'not with the keys',
    )
    const family = mount(t, pair('vltpkg-7b624ae1d'), {
      columns: 120,
      rows: 12,
    })
    await family.settled(0)
    const frame = await family.press('jjjjjjj')
    t.match(right(frame[3]), /^- 25 dev-only packages/)
    t.equal(right(frame[10]), '  … ⏎ unfolds them in the list')
    t.equal(
      right((await family.press('\r'))[10]),
      '  … ⏎ folds them in the list',
      'once they are listed',
    )
  })
})

t.test('the detail has the keys', async t => {
  // 10 lines of it on the screen
  const { press, raw, lines, settled } = mount(
    t,
    { color: true },
    { columns: 120, rows: 14 },
  )
  await settled(0)
  const border = () => styleAt(raw(), '│', '9 MAJOR')
  t.strictSame(border(), [GRAY], 'gray beside the list')
  t.strictSame(styleAt(raw(), 'WHY IT IS HERE'), [BOLD, GRAY])
  t.strictSame(
    styleAt(raw(), '▲ ansi-regex  5'),
    [YELLOW],
    'its glyph',
  )
  let frame = await press('\r')
  t.strictSame(border(), [BLUE], 'blue while the detail has the keys')
  t.match(
    frame.at(-1),
    /^ ↑↓ scroll {3}esc back {3}n\/p next \/ previous {3}q quit +1\/24 ?$/,
  )
  t.match(cursorRows(lines()), [], 'the cursor still a bar')
  t.equal(right(frame[3]), '▲ ansi-regex  5.0.1 → 6.3.0')
  frame = await press('j')
  t.equal(right(frame[3]), 'major update · transitive', 'scrolls')
  frame = await press('G')
  t.match(
    right(frame.at(-2)),
    /^ {4}\S+==$/,
    'to its end, its integrity in full',
  )
  frame = await press('g')
  t.equal(right(frame[3]), '▲ ansi-regex  5.0.1 → 6.3.0')

  frame = await press('jn')
  t.equal(
    right(frame[3]),
    '▲ ansi-styles  4.3.0 → 6.2.3',
    'n: the next row',
  )
  t.match(frame.at(-1), / 2\/24 ?$/)
  frame = await press('p')
  t.equal(right(frame[3]), '▲ ansi-regex  5.0.1 → 6.3.0', 'p')
  frame = await press('\u{1b}')
  t.strictSame(border(), [GRAY], 'Esc gives the keys back')
  t.match(frame.at(-1), /^ ↑↓ move {3}⏎ read /)
  await press('\u{1b}[C')
  t.strictSame(border(), [BLUE], '→')
  await press('\u{1b}[D')
  t.strictSame(border(), [GRAY], '←')
})

t.test('below 100 columns the detail takes the screen', async t => {
  const { press, resize, raw, settled } = mount(t)
  await settled(0)
  let frame = await press('j\r')
  t.strictSame(frame.slice(3, 5), [
    ' ▲ ansi-styles  4.3.0 → 6.2.3',
    ' major update · transitive',
  ])
  t.equal(cursorRows(frame).length, 0, 'no list')
  t.equal(frame.length, 24)
  t.match(frame[0], /^ LOCKFILE DIFF/, 'under the header')
  t.match(frame.at(-1), / 2\/24$/)
  t.notOk(raw().includes('\u{1b}'), 'no colour')

  // crossing 100 columns: beside the list, and back
  frame = await resize(120, 36)
  fits(t, frame, 120, 36)
  t.match(cursorRows(frame), [/^> ▲ ansi-styles /])
  t.equal(right(frame[3]), '▲ ansi-styles  4.3.0 → 6.2.3')
  t.match(frame.at(-1), /^ ↑↓ scroll /, 'the keys stay with it')
  frame = await resize(80, 24)
  t.equal(frame[3], ' ▲ ansi-styles  4.3.0 → 6.2.3')
  frame = await resize(60, 24)
  t.match(
    frame.at(-1),
    /^ ↑↓ scroll {3}esc back {3}q quit +2\/24$/,
    'n/p drops first',
  )
  t.ok(frame.every(l => Array.from(l).length <= 60))
  frame = await press('\u{1b}')
  t.match(cursorRows(frame), [/^> ▲ ansi-styles /], 'back on its row')
  t.match(frame.at(-1), /⏎ open/)
})

t.test('two cells never touch', async t => {
  for (const [columns, tags] of [
    [60, ['', '', '']],
    [80, ['direct', 'direct', 'direct']],
    [99, ['direct', 'direct', 'direct · dev']],
  ] as const) {
    const { lines, settled } = mount(t, filled, { columns, rows: 16 })
    await settled(0)
    const frame = lines().map(l => l.trimEnd())
    const [major, long, where] = tags
    t.match(
      frame.find(l => l.includes(' abc ')),
      new RegExp(`10\\.0\\.0 → 11\\.0\\.0-rc… root *${major}$`),
      `${columns} columns: versions, then a space`,
    )
    t.match(
      frame.find(l => l.includes(' xyz ')),
      new RegExp(`src/dss-breadcru…${where && ` ${where}`}$`),
      `${columns} columns: where, then a space`,
    )
    t.match(
      frame.find(l => l.includes('nnn')),
      columns > 60 ?
        new RegExp(`n{28}… 1\\.0\\.0 → 1\\.1\\.0 +root *${long}$`)
      : /n{16}… 1\.0\.0 → 1\.1\.0 +root$/,
      `${columns} columns: the name, then a space`,
    )
  }
})

t.test('the bar is drawn whole or not at all', async t => {
  // line 2: 47 columns of counts, 3 of space, 24 of bar
  for (const [columns, bar] of [
    [69, ''],
    [73, ''],
    [74, '━'.repeat(24)],
    [80, '━'.repeat(24)],
  ] as const) {
    const { lines, settled } = mount(t, {}, { columns, rows: 12 })
    await settled(0)
    const [, second = ''] = lines()
    t.equal(
      second,
      ' +6 added   -4 removed   13 changed   32 hidden' +
        (bar && `   ${bar}`),
      `${columns} columns`,
    )
  }
})

t.test('wide characters take two columns', async t => {
  const wide = (path: string) =>
    JSON.parse(
      JSON.stringify(read(path)).replaceAll(
        'www+docs',
        'www+文档文档文档文档文档',
      ),
    ) as LockfileData
  // a combining accent, a flag and an emoji in the base's name
  const name = `./before-分支-e${String.fromCodePoint(0x301)}-${String.fromCodePoint(0x1f1f3, 0x1f1f4)}-${String.fromCodePoint(0x1f4e6)}.json`
  const more = propsOf(
    wide('vltpkg-f9956d13/before.json'),
    wide('vltpkg-f9956d13/after.json'),
    {
      base: { ...file('x'), arg: name, path: name },
      head: file('after.json'),
    },
  )
  /** the columns a line takes, for the characters this test uses */
  const columnsOf = (line: string) =>
    Array.from(line).reduce(
      (n, c) =>
        n +
        (c === String.fromCodePoint(0x301) ? 0
        : /[\u{4e00}-\u{9fff}\u{1f4e6}]/u.test(c) ? 2
        : 1),
      0,
    )
  /** the list's part of a line, before the `│` of the detail */
  const left = (line = '') => String(line.split('│')[0]).trimEnd()
  for (const columns of [60, 80, 120]) {
    const { lines, settled } = mount(t, more, { columns, rows: 24 })
    await settled(0)
    const frame = lines()
    t.strictSame(
      frame.filter(l => columnsOf(l) > columns),
      [],
      `${columns} columns: no line wider than the window`,
    )
    t.match(frame[0], / 23 packages changed$/, 'the count whole')
    t.equal(
      frame.filter(l => l.startsWith('> ')).length,
      1,
      'one cursor row',
    )
    // where keeps its 18 columns, a wide character that did not fit
    // leaves a space
    t.match(
      left(frame[4]),
      /^> ▲ ansi-regex +5\.0\.1 → 6\.3\.0 +www\/文档文档文档… ?$/,
    )
  }
  const { lines, settled } = mount(t, more, {
    columns: 200,
    rows: 36,
  })
  await settled(0)
  t.match(
    left(lines().find(l => l.includes('+ yaml '))),
    /www\/文档文档文档… next to 2\.8\.3$/,
    'whole tags after it',
  )
  t.match(
    lines()[3],
    /│ ▲ ansi-regex {2}5\.0\.1 → 6\.3\.0 *$/,
    'the detail beside it',
  )
  t.match(lines()[0], /^ LOCKFILE DIFF {2}\.\/before-分支-e\u{301}-/u)
})

t.test('a narrowed diff', async t => {
  const diff: LockfileDiff = {
    ...props.diff,
    filter: {
      scope: ':root > #yargs',
      kept: 3,
      of: 23,
      head: 2,
      totals: { added: 1, removed: 0, changed: 2 },
    },
  }
  const { lines, settled } = mount(t, { diff })
  await settled(0)
  t.strictSame(lines().slice(0, 4), [
    ' LOCKFILE DIFF  ./before.json → ./after.json                 3 packages changed',
    ' +1 added   2 changed   32 hidden   ━━━━━━━━━━━━━━━━━━━━━━━━',
    ' --scope=:root > #yargs: 3 of 23 changed packages',
    '',
  ])
  fits(t, lines(), 80, 24, 4)
})

t.test('a narrowed diff and its chips', async t => {
  const diff: LockfileDiff = {
    ...props.diff,
    filter: {
      scope: ':root > #yargs',
      kept: 3,
      of: 23,
      head: 2,
      totals: { added: 1, removed: 0, changed: 2 },
    },
  }
  const { press, settled } = mount(t, { diff })
  await settled(0)
  let frame = await press('d')
  t.equal(
    frame[2],
    ' --scope=:root > #yargs: 3 of 23 changed packages   direct only',
  )
  frame = await press('/astro')
  t.equal(
    frame[2],
    ' --scope=:root > #yargs: 3 of 23 changed pac…   direct only   /astro  esc clears',
    'the filter gives way to the chips',
  )
  t.equal(Array.from(frame[2] ?? '').length, 80)
  fits(t, frame, 80, 24, 4)
  const narrow = mount(t, { diff }, { columns: 60, rows: 24 })
  await narrow.settled(0)
  frame = await narrow.press('d/astro')
  t.equal(
    frame[2],
    ' --scope=:root > #yargs:…   direct only   /astro  esc clears',
  )
  fits(t, frame, 60, 24, 4)
})

const esc = '\u{1b}'
const backspace = '\u{7f}'

t.test('a query narrows the list as it is typed', async t => {
  const { press, lines, settled } = mount(t)
  await settled(0)
  const before = lines()
  let frame = await press('/')
  t.strictSame(frame.slice(0, 4), [
    ...before.slice(0, 2),
    '  /  esc clears',
    '',
  ])
  t.match(frame.at(-1), /^ ⏎ keep {3}esc clear +1\/24$/)
  fits(t, frame, 80, 24, 4)
  // each character narrows the list; every one is text, `q` too
  frame = await press('y')
  t.equal(frame[2], '  /y  esc clears')
  t.match(frame.at(-1), / 1\/21$/)
  frame = await press('argsq')
  t.equal(frame[2], '  /yargsq  esc clears')
  t.strictSame(frame.slice(3, 5), [
    '',
    ' nothing matches  esc clears',
  ])
  t.match(frame.at(-1), / 0\/0$/)
  // Backspace erases one character
  frame = await press(backspace)
  t.equal(frame[2], '  /yargs  esc clears')
  t.strictSame(
    frame.slice(0, 2),
    before.slice(0, 2),
    'the header counts',
  )
  // a heading counts what it lists; a hidden class lists what it finds
  t.strictSame(frame.slice(4, 16), [
    ' 2 MAJOR VERSIONS ─────────────────────────────────────────────────────────────',
    '> ▲ yargs           17.7.3 → 18.1.0  www/docs',
    '  ▲ yargs-parser    21.1.1 → 22.0.0  www/docs',
    '',
    ' 2 HIDDEN BY DEFAULT ──────────────────────────────────────────────────────────',
    '  = base lockfile: 13 packages stored with the dev flag and reached without a d…',
    '  =   yargs-parser  21.1.1',
    '  =   yargs         17.7.3',
    '  = head lockfile: 9 packages stored with the dev flag and reached without a de…',
    '  =   yargs-parser  22.0.0',
    '  =   yargs         18.1.0',
    '',
  ])
  fits(t, frame, 80, 24, 4)
  // the arrows move while it is typed
  frame = await press(down)
  t.match(cursorRows(frame), [/^> ▲ yargs-parser /])
  t.match(frame.at(-1), /^ ⏎ keep {3}esc clear +2\/8$/)
  // Enter keeps it and gives the keys back to the list
  frame = await press('\r')
  t.equal(frame[2], '  /yargs  esc clears')
  t.match(frame.at(-1), /^ ↑↓ move {3}⏎ open .* 2\/8$/)
  frame = await press('k')
  t.match(cursorRows(frame), [/^> ▲ yargs /], 'k moves again')
  // Esc clears it: the list as it was, on the same row
  frame = await press(esc)
  t.strictSame(frame.slice(0, 3), before.slice(0, 3))
  t.match(cursorRows(frame), [/^> ▲ yargs /])
  t.match(frame.at(-1), / 8\/27$/, 'its section opened to list it')

  t.test('a paste lands whole', async t => {
    const { press, settled } = mount(t)
    await settled(0)
    const frame = await press('/yargs-parser')
    t.equal(frame[2], '  /yargs-parser  esc clears')
    t.match(cursorRows(frame), [/^> ▲ yargs-parser /])
    t.match(frame.at(-1), / 1\/5$/)
  })

  t.test('Esc clears a query being typed', async t => {
    const { press, lines, settled } = mount(t)
    await settled(0)
    const before = lines()
    t.equal((await press('/ya'))[2], '  /ya  esc clears')
    t.strictSame(await press(esc), before)
  })

  t.test('no section capped', async t => {
    // nine dependencies added, and one more
    const ids = [...Array.from({ length: 9 }, (_, i) => `p${i}`), 'q']
    const { press, lines, settled } = mount(
      t,
      propsOf(
        lock([], []),
        lock(
          ids.map(n => pkg(`${n}@1.0.0`)),
          ids.map((n): Edge => [
            root,
            n,
            `prod * ${pkg(`${n}@1.0.0`)}`,
          ]),
        ),
      ),
    )
    await settled(0)
    t.ok(lines().includes('  ▾ 4 more'))
    const frame = await press('/p')
    t.equal(
      frame[4],
      ' 9 ADDED ──────────────────────────────────────────────────────────────────────',
    )
    t.notOk(
      frame.some(l => /^[ >] [▾▴] /.test(l)),
      'no `more` and no `fewer`',
    )
    t.match(frame.at(-1), / 1\/9$/)
    fits(t, frame, 80, 24, 4)
  })
})

t.test('d, i and a', async t => {
  const { press, lines, raw, settled } = mount(t)
  await settled(0)
  const before = lines()
  let frame = await press('d')
  t.notOk(raw().includes('\u{1b}'), 'no colour: the chip')
  t.strictSame(frame.slice(0, 6), [
    ...before.slice(0, 2),
    '  direct only',
    '',
    ' 1 UPGRADED ───────────────────────────────────────────────────────────────────',
    '> ↑ @astrojs/check  0.9.9 → 0.9.10  www/docs          direct',
  ])
  t.match(frame.at(-1), / 1\/1$/)
  // Esc does not touch a switch
  t.strictSame(await press(esc), frame)
  frame = await press('/yargs')
  t.equal(frame[2], '  direct only   /yargs  esc clears')
  t.strictSame(frame.slice(3, 5), [
    '',
    ' nothing matches  esc clears',
  ])
  t.notOk(raw().includes('\u{1b}'), 'no colour: nothing matches')
  await press(esc)
  frame = await press('d')
  t.strictSame(frame.slice(0, 3), before.slice(0, 3), 'd again')
  t.match(
    cursorRows(frame),
    [/^> ↑ @astrojs\/check /],
    'on the same row',
  )
  t.match(frame.at(-1), / 17\/24$/)
  frame = await press('g')
  t.strictSame(frame, before)

  // the hidden rows, at the end
  frame = await press('iG')
  t.match(cursorRows(frame), [/^> = /])
  t.ok(frame.some(l => l.startsWith(' 4 HIDDEN BY DEFAULT ')))
  t.match(frame.at(-1), / 28\/28$/)
  frame = await press('i')
  t.strictSame(frame, before, 'i again: the first row')

  // every section open, then all folded back
  frame = await press('a')
  t.match(frame.at(-1), / 1\/27$/)
  frame = await press('G')
  t.match(frame.at(-1), / 27\/27$/)
  frame = await press('gja')
  t.match(frame.at(-1), / 2\/24$/)

  t.test('d with nothing to list', async t => {
    const { press, settled } = mount(t, pair('format-drift'))
    await settled(0)
    const frame = await press('d')
    t.strictSame(frame.slice(2, 5), [
      '  direct only',
      '',
      ' nothing matches',
    ])
  })
})

t.test('the legend', async t => {
  // a window that holds all of it
  const { press, lines, raw, settled } = mount(
    t,
    {},
    { columns: 120, rows: 37 },
  )
  await settled(0)
  const before = lines()
  let frame = await press('?')
  t.notOk(raw().includes('\u{1b}'), 'no colour')
  t.strictSame(frame.slice(0, 5), [
    ...before.slice(0, 3),
    ' LEGEND',
    '',
  ])
  t.match(frame.at(-1), /^ \? close {3}q quit +1\/24$/)
  // every glyph, in its order, and what it means
  const glyphs = [...Object.values(GLYPHS), MORE, FEWER]
  t.strictSame(
    frame.slice(5, 5 + glyphs.length).map(l => l.trimEnd()),
    glyphs.map(g => `   ${g.char.padEnd(10)}${g.means}`),
  )
  const tags = Object.entries(TAGS)
  const at = 6 + glyphs.length
  t.strictSame(
    frame.slice(at, at + tags.length).map(l => l.trimEnd()),
    tags.map(([tag, means]) => `   ${tag.padEnd(16)}${means}`),
  )
  t.strictSame(
    frame
      .slice(at + tags.length + 1, at + tags.length + 5)
      .map(l => l.trimEnd()),
    [
      ' SUMMARY',
      '',
      '   lockfile entries  80 → 82',
      '   workspaces        2',
    ],
  )
  t.equal(frame.length, 37)
  t.notOk(frame.some(l => Array.from(l).length > 120))
  frame = await press('j')
  t.equal(frame[3], ' LEGEND', 'all of it on the screen: no scroll')
  // ? or Esc closes it
  t.strictSame(await press('?'), before)
  await press('?')
  t.strictSame(await press(esc), before)

  t.test('in 60 columns a meaning wraps under itself', async t => {
    const { press, settled } = mount(t, {}, { columns: 60, rows: 48 })
    await settled(0)
    const frame = await press('?')
    t.notOk(frame.some(l => Array.from(l).length > 60))
    const legend = frame.slice(3, -1).map(l => l.trimEnd())
    t.strictSame(
      legend.filter(l => l.endsWith('…')),
      [],
      'nothing cut',
    )
    const at = legend.findIndex(l => l.startsWith('   !'))
    t.strictSame(legend.slice(at, at + 2), [
      '   !         check first: the lockfile records something',
      '             differently',
    ])
    // every meaning, in full
    const text = legend.join(' ').replace(/ +/g, ' ')
    for (const means of [
      ...[...Object.values(GLYPHS), MORE, FEWER].map(g => g.means),
      ...Object.values(TAGS),
    ]) {
      t.ok(text.includes(means), means)
    }
    t.match(frame.at(-1), /^ \? close {3}q quit +1\/24 ?$/)
  })

  t.test('a legend taller than the window scrolls', async t => {
    const { press, settled } = mount(t)
    await settled(0)
    let frame = await press('?')
    t.match(frame.at(-1), /^ ↑↓ scroll {3}\? close {3}q quit +1\/24$/)
    t.equal(frame[3], ' LEGEND')
    frame = await press('j')
    t.equal(frame[3], '')
    frame = await press('G')
    t.match(frame.at(-2), /^ {3}\S/)
    t.notOk(
      frame.includes(' LEGEND'),
      'its end, its top off the screen',
    )
  })

  t.test('in colour', async t => {
    const { press, raw, settled } = mount(
      t,
      { color: true },
      { columns: 120, rows: 36 },
    )
    await settled(0)
    await press('?')
    const is = (text: string, styles: number[], line = text) =>
      t.strictSame(styleAt(raw(), text, line), styles, text)
    is('LEGEND', [BOLD])
    is('▲', [BOLD, YELLOW], '▲ ')
    is('↓', [BOLD, MAGENTA], '↓ ')
    is('= ', [BOLD, GRAY], '= ')
    is('direct', [BOLD], 'direct ')
    is('dev', [DIM], 'dev ')
    is('major version', [], 'major version')
  })
})

t.test('Esc undoes one thing, the latest first', async t => {
  const { press, lines, settled } = mount(
    t,
    {},
    { columns: 120, rows: 36 },
  )
  await settled(0)
  const before = lines()
  // a query kept, the detail of its first row, the legend over it
  const query = await press('/yargs\r')
  const detail = await press('\r')
  t.match(detail.at(-1), /^ ↑↓ scroll /)
  const legend = await press('?')
  t.equal(legend[4], ' LEGEND')
  t.strictSame(await press(esc), detail, 'the legend')
  t.strictSame(await press(esc), query, 'the detail')
  const cleared = await press(esc)
  t.strictSame(cleared.slice(0, 3), before.slice(0, 3), 'the query')
  t.match(cursorRows(cleared), [/^> ▲ yargs /], 'on the row it read')
  t.match(cleared.at(-1), / 8\/27$/, 'its section opened to list it')
  t.strictSame(await press(esc), cleared, 'nothing more')
})

t.test('a workspace narrows the list', async t => {
  // 1 CHECK FIRST, 6 REMOVED, 10 WORKSPACES, all removed but one
  const removed = pair('vltpkg-5a05caac1')
  const { press, lines, settled } = mount(t, removed)
  await settled(0)
  const before = await press('\t\t')
  t.match(cursorRows(before), [
    /^> - src\/server {2,}2 direct {2,}2 changes$/,
  ])
  let frame = await press('\r')
  fits(t, frame, 80, 24, 4)
  t.equal(frame[2], '  in src/server  esc clears')
  t.notOk(
    frame.some(l => l.includes('WORKSPACES')),
    'not while it is on',
  )
  // how far past it a row goes, nothing when it goes nowhere else
  t.match(frame.slice(3, 10), [
    '',
    / 1 CHECK FIRST /,
    /^> ! /,
    '',
    / 2 REMOVED /,
    /^ {2}- @vltpkg\/gui \(workspace src\/g… +\+1 workspace +direct · dev$/,
    /^ {2}- @types\/mime-types +3\.0\.1 +direct · dev$/,
  ])
  t.match(frame.at(-1), / 1\/3$/)
  // Esc: out of it, on its row
  t.strictSame(await press(esc), before)
  // d too: Esc leaves the workspace, not d
  frame = await press('\rd')
  t.equal(frame[2], '  in src/server   direct only  esc clears')
  t.match(frame.at(-1), / 1\/3$/)
  frame = await press(esc)
  t.equal(frame[2], '  direct only')
  t.notOk(
    frame.some(l => l.includes('WORKSPACES')),
    'direct only: no WORKSPACES',
  )
  // a query on top: Esc clears it first
  await press('d')
  frame = await press('jjjjjjjj\r/gui\r')
  t.equal(frame[2], '  in src/vsr   /gui  esc clears')
  t.match(cursorRows(frame), [/^> - @vltpkg\/gui .* \+1 workspace /])
  frame = await press(esc)
  t.equal(frame[2], '  in src/vsr  esc clears')
  frame = await press(esc)
  t.strictSame(frame.slice(0, 3), lines().slice(0, 3))
  t.equal(frame[2], '')
  t.match(cursorRows(frame), [/^> - @vltpkg\/gui /])

  t.test('in colour', async t => {
    const { press, raw, settled } = mount(t, {
      ...removed,
      color: true,
    })
    await settled(0)
    await press('\t\t')
    t.strictSame(styleAt(raw(), '- src/server'), [BOLD, RED, ON_BLUE])
    t.strictSame(styleAt(raw(), '- src/vsr'), [RED])
    t.strictSame(styleAt(raw(), '2 direct', '- src/vsr'), [RED])
    await press('\r')
    t.strictSame(styleAt(raw(), ' in src/server '), [INVERSE])
    t.strictSame(styleAt(raw(), '+1 workspace'), [DIM])
  })

  t.test('who else a row is for', async t => {
    // an instance of zustand that moved for packages/a, and for k,
    // which packages/c depends on
    const withK = (path: string, peer: string) => {
      const data = read(`peer-variants-regrouped/${path}`)
      const k = pkg('k@1.0.0')
      data.nodes[k] = [0, 'k', 'sha512-x==']
      data.edges[`workspace~packages+c k`] = `prod ^1.0.0 ${k}`
      data.edges[`${k} zustand`] =
        `prod 4.5.5 ~npm~zustand@4.5.5~peer.${peer}`
      return data
    }
    const { press, settled } = mount(
      t,
      propsOf(
        withK('before.json', 'c0063485d4681f35'),
        withK('merged.json', '581514067416abc6'),
      ),
      { columns: 100, rows: 20 },
    )
    await settled(0)
    const rows = (frame: string[]) =>
      frame
        .slice(4, -1)
        .map(l => listPart(l, 100).trimEnd())
        .filter(l => l.includes('~ zustand'))
    let frame = await press('\t\t')
    // packages/b depends on that instance itself, and its own tree is
    // the same
    t.match(
      frame
        .slice(4, -1)
        .map(l => listPart(l, 100).trimEnd())
        .filter(l => l.includes('· packages/')),
      [/^> · packages\/c /, /^ {2}· packages\/a /],
    )
    frame = await press('j\r')
    t.match(frame[2], /^ {2}in packages\/a /)
    t.strictSame(rows(frame), ['  ~ zustand  4.5.5   for k'])
    await press(esc)
    frame = await press('k\r')
    t.match(frame[2], /^ {2}in packages\/c /)
    t.strictSame(rows(frame), [
      '  ~ zustand  4.5.5   for packages/a a…',
    ])
  })

  t.test('www/docs and direct only, at 120x36', async t => {
    const tall = mount(t, {}, { columns: 120, rows: 60 })
    await tall.settled(0)
    // the re-resolutions that land in it, each saying who it is for
    t.match(
      (await tall.press('\t\t\t\t\t\r'))
        .map(l => listPart(l, 120).trimEnd())
        .filter(l => / RE-RESOLVED |^ {2}→ /.test(l)),
      [
        / 3 RE-RESOLVED /,
        /^ {2}→ vscode-languageserver-types +3\.17\.5 → 3\.18\.0 +for @vscode\/emme…$/,
        /^ {2}→ vscode-languageserver-prot… 3\.17\.5 → 3\.18\.2 +for @volar\/langu…$/,
        /^ {2}→ yaml +2\.8\.3 → 2\.9\.0 +for @astrojs\/yam…$/,
      ],
    )
    const { press, settled } = mount(
      t,
      {},
      { columns: 120, rows: 36 },
    )
    await settled(0)
    const frame = await press('\t\t\t\t\t\rd')
    fits(t, frame, 120, 36, 4)
    t.equal(frame[2], '  in www/docs   direct only  esc clears')
    t.matchSnapshot(frame.join('\n'))
  })

  t.test('beside the list: Enter narrows', async t => {
    // a workspace added with 10 dependencies, in a short window
    const { press, settled } = mount(t, pair('vltpkg-a56616c7b'), {
      columns: 100,
      rows: 12,
    })
    await settled(0)
    const frame = await press('\t\t')
    t.match(cursorRows(frame), [/^> \+ src\/project /])
    const pane = frame.slice(3, -1).map(l =>
      Array.from(l)
        .slice(100 - 44)
        .join('')
        .trimEnd(),
    )
    t.strictSame(pane.slice(0, 3), [
      ' + src/project  (@vltpkg/project)',
      ' workspace added',
      ' 10 direct dependencies changed · 10 changes',
    ])
    t.equal(pane.at(-1), '   … ⏎ narrows the list to it')
  })
})

t.test('chips on line 3 at every width', async t => {
  for (const columns of [60, 80, 100, 120, 200]) {
    const { press, settled } = mount(
      t,
      { all: true },
      { columns, rows: 20 },
    )
    await settled(0)
    let frame = await press(`d/${'p'.repeat(4)}`)
    fits(t, frame, columns, 20, 4)
    await press(esc)
    frame = await press('d/a\r')
    fits(t, frame, columns, 20, 4)
    for (let i = 0; i < 4; i++) {
      frame = await press(pageDown)
      fits(t, frame, columns, 20, 4)
    }
  }
})

t.test(
  'a long workspace path gives way to the other chips',
  async t => {
    const long = 'packages/integrations/storage-adapter-s3'
    const moved = edited(
      'workspaces/before.json',
      'workspaces/ws-added.json',
      head => {
        const value = head.edges['workspace~packages+c mri']
        if (!value) throw new Error('no packages/c')
        delete head.edges['workspace~packages+c mri']
        head.edges[`workspace~${long.replaceAll('/', '+')} mri`] =
          value
      },
    )
    for (const columns of [60, 80, 100, 120, 200]) {
      const { press, settled } = mount(t, moved, {
        columns,
        rows: 20,
      })
      await settled(0)
      const frame = await press('G\r/mri\rd')
      fits(t, frame, columns, 20, 4)
      const chips = frame[2] ?? ''
      t.match(
        chips,
        /^ {2}in packages\/\S+ {3}direct only {3}\/mri {2}esc clears$/,
        `${columns} columns`,
      )
      t.equal(
        chips.includes(long),
        columns >= 80,
        `${columns} columns: the path whole when it fits`,
      )
    }
  },
)

t.test('chips in colour', async t => {
  const { press, raw, settled } = mount(t, { color: true })
  await settled(0)
  await press('d/ya')
  t.strictSame(styleAt(raw(), ' direct only '), [INVERSE])
  t.strictSame(styleAt(raw(), ' /ya '), [INVERSE])
  t.strictSame(styleAt(raw(), 'esc clears'), [DIM])
})

t.test('a diff the list has no row for', async t => {
  const same = pair(
    'reinstall-no-change',
    'lockfile.json',
    'lockfile.json',
  )
  const { press, lines, settled } = mount(t, same)
  await settled(0)
  t.equal(lines()[3], ' nothing to list')
  t.match(lines().at(-1), / 0\/0$/)
  t.equal(cursorRows(await press('jG\r\t')).length, 0)

  t.test('only workspaces changed: one of WORKSPACES', async t => {
    const moved = pair(
      'workspaces',
      'ws-moved.json',
      'ws-renamed.json',
    )
    const { lines, press, settled } = mount(t, moved)
    await settled(0)
    const before = lines()
    t.strictSame(before.slice(0, 6), [
      ' LOCKFILE DIFF  ./ws-moved.json → ./ws-renamed.json',
      '',
      '',
      ' 1 WORKSPACES ─────────────────────────────────────────────────────────────────',
      '> → libs/c → packages/c    0 changes',
      '',
    ])
    t.match(before.at(-1), / 1\/1$/)
    // nothing lands in it
    const frame = await press('\r')
    t.strictSame(frame.slice(2, 5), [
      '  in libs/c → packages/c  esc clears',
      '',
      ' nothing matches  esc clears',
    ])
    t.match(frame.at(-1), / 0\/0$/)
    t.strictSame(await press(esc), before, 'Esc: back on its row')
    const { raw, settled: colourSettled } = mount(t, {
      ...moved,
      color: true,
    })
    await colourSettled(0)
    t.strictSame(
      styleAt(raw(), '→ libs/c'),
      [BOLD, WHITE, ON_BLUE],
      'a blue glyph, white on the bar',
    )
  })
})

// severities as the lookup returns them: any word, or none
const advisory = (
  ref: string,
  severity: string | undefined,
  id?: string,
  type = 'cve',
): Advisory => {
  const at = ref.lastIndexOf('@')
  return {
    name: ref.slice(0, at),
    version: ref.slice(at + 1),
    ...(id === undefined ? {} : { id }),
    type,
    severity: severity as Advisory['severity'],
  }
}

/** a diff with the lookup of advisories `--audit` made */
const withLookup = (
  p: AppProps,
  lookup: Partial<Advisories> = {},
): AppProps => {
  const advisories: Advisories = {
    status: 'complete',
    checked: 17,
    unchecked: [],
    introduced: [],
    fixed: [],
    carried: 0,
    ...lookup,
  }
  return { ...p, diff: { ...p.diff, advisories }, advisories }
}

// the showcase pair: a version of MAJOR VERSIONS, of ADDED and
// RE-RESOLVED, two of UPGRADED (one a direct dependency) bring
// advisories in; the version one replaces had one it does not
const introduced = [
  advisory('ansi-regex@6.3.0', 'high', 'CVE-2026-1001'),
  advisory('ansi-regex@6.3.0', 'low', 'CVE-2026-1002'),
  advisory('yaml@2.9.0', 'critical', undefined, 'malware'),
  advisory('prettier@3.9.6', 'unrated', 'CVE-2026-1003'),
  advisory('@astrojs/check@0.9.10', 'medium', 'GHSA-aaaa-bbbb-cccc'),
]
const fixed = [advisory('prettier@3.9.5', 'high', 'CVE-2025-1001')]
const audited = withLookup(props, { introduced, fixed })

/** a lookup in which each registry version new on head brings one in */
const everyNew = (p: AppProps): AppProps =>
  withLookup(p, {
    introduced: p.diff.packages.flatMap(
      ({ kind, name, versions = [] }) =>
        kind ?
          []
        : versions
            .filter(v => v.on === 'head')
            .map(v =>
              advisory(`${name}@${v.version}`, 'high', 'CVE-1'),
            ),
    ),
  })

/**
 * The flag of a row: at the right edge of the list's part of a line,
 * before its last column, if any
 */
const flagOf = (line: string, columns: number) => {
  const part = listPart(line, columns)
  const width = columns - (paneOf(columns) && paneOf(columns) + 1)
  const flag = /(\d+)!$/.exec(part.trimEnd())?.[1]
  return Array.from(part.trimEnd()).length === width - 1 ?
      flag
    : undefined
}

t.test('advisories', async t => {
  const unscanned = (ref: string, side: 'base' | 'head') => {
    const { name, version } = advisory(ref, undefined)
    return { name, version, side, reason: 'unscanned' as const }
  }
  const statuses: [string, AppProps][] = [
    ['complete', audited],
    ['complete, none brought in', withLookup(props)],
    [
      'partial',
      withLookup(props, {
        status: 'partial',
        introduced,
        // a package on both sides is one
        unchecked: [
          unscanned('cliui@8.0.1', 'base'),
          unscanned('wrap-ansi@9.0.2', 'base'),
          unscanned('wrap-ansi@9.0.2', 'head'),
          {
            ...unscanned('x@1.0.0', 'head'),
            reason: 'not-registry',
          },
        ],
      }),
    ],
    [
      'timeout',
      withLookup(props, {
        status: 'timeout',
        introduced: introduced.slice(0, 2),
      }),
    ],
    ['failed', withLookup(props, { status: 'failed', checked: 0 })],
    [
      'complete, nothing checked',
      withLookup(props, {
        checked: 0,
        unchecked: [
          { ...unscanned('yaml@2.9.0', 'head'), reason: 'registry' },
          { ...unscanned('cliui@9.0.1', 'head'), reason: 'registry' },
        ],
      }),
    ],
  ]
  for (const [name, more] of statuses) {
    t.test(name, async t => {
      const { lines, raw, settled } = mount(
        t,
        { ...more, color: true },
        { columns: 120, rows: 36 },
      )
      await settled(0)
      const frame = lines()
      fits(t, frame, 120, 36)
      t.matchSnapshot(frame.join('\n'))
      const is = (text: string, styles: number[], line = text) =>
        t.strictSame(styleAt(raw(), text, line), styles, text)
      const [, second = ''] = frame
      if (name === 'complete') {
        t.match(
          second,
          /^ \+6 added {3}-4 removed {3}13 changed {3}5 advisories {3}1 fixed {3}32 hidden/,
        )
        is('5 advisories', [BOLD, RED])
        is('1 fixed', [GREEN])
        is('SECURITY', [BOLD, RED])
        is('4 SECURITY', [GRAY])
        // the worst severity first, then the most advisories
        t.match(
          frame.slice(3, 9).map(l => listPart(l, 120).trimEnd()),
          [
            /^ 4 SECURITY ─+$/,
            /^ {2}! yaml {2,}2\.9\.0 {2,}1 advisory {2,}1!$/,
            /^ {2}! ansi-regex {2,}6\.3\.0 {2,}2 advisories {2,}2!$/,
            /^ {2}! @astrojs\/check {2,}0\.9\.10 {2,}1 advisory {2,}1!$/,
            /^ {2}! prettier {2,}3\.9\.6 {2,}1 advisory {2,}1!$/,
            /^$/,
          ],
        )
        is('! ansi-regex', [RED], '! ansi-regex')
        is('6.3.0', [RED], '! ansi-regex')
        is('2 advisories', [DIM], '! ansi-regex')
        is('2!', [BOLD, RED], '! ansi-regex')
        is('2!', [BOLD, RED], '▲ ansi-regex')
        is('1!', [BOLD, RED], '+ yaml')
      }
      if (name === 'complete, none brought in') {
        t.match(
          second,
          / {3}13 changed {3}no new advisories {3}32 hidden/,
        )
        is('no new advisories', [GREEN])
        t.notOk(frame.some(l => l.includes('SECURITY')))
        t.notOk(
          frame.some(l => flagOf(l, 120)),
          'no flag',
        )
      }
      if (name === 'partial') {
        // the packages left unchecked, whatever the reason, each once
        t.match(
          second,
          / {3}13 changed {3}5 advisories {3}advisories: 17 of 20 packages checked {3}32 hidden$/,
        )
        is('advisories: 17 of 20 packages checked', [YELLOW])
      }
      if (name === 'timeout') {
        t.match(
          second,
          / {3}2 advisories {3}advisory lookup timed out {3}32 hidden {3}━/,
        )
        is('advisory lookup timed out', [YELLOW])
      }
      if (name === 'failed') {
        t.match(
          second,
          / {3}13 changed {3}advisory lookup failed {3}32 hidden/,
        )
        is('advisory lookup failed', [YELLOW])
        t.notOk(frame.some(l => l.includes('SECURITY')))
      }
      if (name === 'complete, nothing checked') {
        // not that none were found
        t.match(
          second,
          / {3}13 changed {3}advisories: 0 of 2 packages checked {3}32 hidden/,
        )
        is('advisories: 0 of 2 packages checked', [YELLOW])
        t.notOk(second.includes('no new advisories'))
      }
    })
  }

  t.test('what a lookup says stays when line 2 is short', async t => {
    const cases: [string, Partial<Advisories>, string, string][] = [
      [
        'partial',
        {
          status: 'partial',
          introduced,
          fixed,
          unchecked: [unscanned('cliui@8.0.1', 'base')],
        },
        '   5 advisories   1 fixed   17 of 18 checked',
        '   17 of 18 checked',
      ],
      [
        'timeout',
        { status: 'timeout', introduced, fixed },
        '   5 advisories   1 fixed   lookup timed out',
        '   lookup timed out',
      ],
      [
        'failed',
        { status: 'failed', checked: 0 },
        '   advisory lookup failed   32 hidden',
        '   advisory lookup failed',
      ],
    ]
    for (const [name, lookup, at80, at60] of cases) {
      t.test(name, async t => {
        const { lines, resize, raw, settled } = mount(
          t,
          { ...withLookup(props, lookup), color: true },
          { columns: 80, rows: 24 },
        )
        await settled(0)
        const counts = ' +6 added   -4 removed   13 changed'
        t.equal(lines()[1], counts + at80, '80 columns')
        t.equal(
          (await resize(60, 24))[1],
          counts + at60,
          '60 columns',
        )
        t.strictSame(
          styleAt(raw(), at60.trim(), counts),
          [YELLOW],
          'in yellow',
        )
      })
    }
  })

  t.test('a complete lookup that left some out', async t => {
    // packages from no registry or another one are not asked about:
    // the lookup still completed
    const { lines, raw, settled } = mount(
      t,
      {
        ...withLookup(props, {
          unchecked: [
            {
              name: 'x',
              version: '1.0.0',
              side: 'head',
              reason: 'not-registry',
            },
            {
              name: 'yaml',
              version: '2.9.0',
              side: 'head',
              reason: 'registry',
            },
          ],
        }),
        color: true,
      },
      { columns: 120, rows: 36 },
    )
    await settled(0)
    const [, second = ''] = lines()
    t.match(
      second,
      / {3}13 changed {3}no new advisories {3}32 hidden {3}━/,
    )
    t.strictSame(styleAt(raw(), 'no new advisories'), [GREEN])
    t.notOk(second.includes('checked'))
  })

  t.test('the counts of a lookup give way whole', async t => {
    const many = (n: number, ref: string) =>
      Array.from({ length: n }, (_, i) =>
        advisory(ref, 'high', `CVE-2026-${1000 + i}`),
      )
    const { lines, resize, settled } = mount(
      t,
      withLookup(props, {
        introduced: many(23, 'yaml@2.9.0'),
        fixed: many(27, 'prettier@3.9.5'),
      }),
      { columns: 80, rows: 24 },
    )
    await settled(0)
    const counts =
      ' +6 added   -4 removed   13 changed   23 advisories'
    t.equal(
      lines()[1],
      `${counts}   27 fixed   32 hidden`,
      '80 columns',
    )
    t.equal((await resize(62, 24))[1], `${counts}   27 fixed`)
    t.equal((await resize(61, 24))[1], counts, 'never cut')
    t.equal((await resize(60, 24))[1], counts)
  })

  t.test('the detail of a version that brings some', async t => {
    const { press, lines, raw, settled } = mount(
      t,
      { ...audited, color: true },
      { columns: 120, rows: 36 },
    )
    await settled(0)
    const detail = () => lines().map(l => right(l))
    t.strictSame(detail().slice(3, 9), [
      '! yaml  2.9.0',
      '1 advisory this version brings',
      '',
      'ADVISORIES',
      '  critical  malware',
      '',
    ])
    const is = (text: string, styles: number[], line = text) =>
      t.strictSame(styleAt(raw(), text, line), styles, text)
    is('critical', [BOLD, RED])
    await press('j')
    is('high', [BOLD, RED], 'high ')
    is('low', [BOLD, GRAY], 'low ')
    await press('j')
    is('medium', [BOLD, YELLOW], 'medium ')
    // an unknown severity printed as given; what it fixes
    await press('j')
    t.strictSame(detail().slice(6, 9), [
      'ADVISORIES',
      '  unrated  CVE-2026-1003',
      '  fixes 1  CVE-2025-1001',
    ])
    is('unrated', [BOLD, YELLOW], 'unrated ')
    is('fixes 1', [GREEN])
    is('CVE-2025-1001', [DIM])
    // the row of its update says it first too, under the chip of the
    // query
    await press('/prettier\rj')
    t.strictSame(detail().slice(4, 10), [
      '↑ prettier  3.9.5 → 3.9.6',
      'patch update · transitive',
      '',
      'ADVISORIES',
      '  unrated  CVE-2026-1003',
      '  fixes 1  CVE-2025-1001',
    ])
  })

  t.test('d and a workspace keep SECURITY', async t => {
    const { press, settled } = mount(t, audited, {
      columns: 80,
      rows: 24,
    })
    await settled(0)
    let frame = await press('d')
    t.match(
      frame.filter(l => /^ \d+ [A-Z]/.test(l)),
      [/^ 4 SECURITY ─/, /^ 1 UPGRADED ─/],
    )
    await press('d')
    frame = await press('G\r')
    t.match(frame[2], /in www\/docs/)
    t.ok(frame.some(l => l.startsWith(' 4 SECURITY')))
  })

  t.test(
    'the flag on a row of each section that can have one',
    async t => {
      const flags = async (p: AppProps, keys = '') => {
        const { press, lines, settled } = mount(
          t,
          { ...p, all: true },
          { columns: 120, rows: 80 },
        )
        await settled(0)
        if (keys) await press(keys)
        // its glyph, the first word of its name, its flag
        return lines().flatMap(l => {
          const flag = flagOf(l, 120)
          const [, glyph, indent, name] =
            /^[ >] (\S) ( *)(\S+)/.exec(listPart(l, 120)) ?? []
          return flag ? [`${glyph} ${indent}${name} ${flag}`] : []
        })
      }
      t.strictSame(await flags(audited), [
        '! yaml 1',
        '! ansi-regex 2',
        '! @astrojs/check 1',
        '! prettier 1',
        '▲ ansi-regex 2',
        '+ yaml 1',
        '↑ @astrojs/check 1',
        '↑ prettier 1',
        '→ yaml 1',
      ])
      t.strictSame(
        await flags(everyNew(pair('downgrade-patch'))),
        ['! debug 1', '! ms 1', '↓ debug 1', '↓ ms 1'],
        'DOWNGRADED',
      )
      // a family: its packages' together, and each listed under it
      t.strictSame(
        await flags(everyNew(pair('vltpkg-7b624ae1d')), '/keyv\rG\r'),
        [
          '! @keyv/bigmap 1',
          '! @keyv/serialize 1',
          '! keyv 1',
          '+ 11 11',
          '+   @keyv/bigmap 1',
          '+   @keyv/serialize 1',
          '+   keyv 1',
        ],
      )
      // a member of a class hidden by default
      t.strictSame(
        await flags(
          withLookup(props, {
            introduced: [
              advisory('wrap-ansi@9.0.2', 'high', 'CVE-1'),
            ],
          }),
          '/wrap-ansi',
        ),
        ['! wrap-ansi 1', '▲ wrap-ansi 1', '=   wrap-ansi 1'],
      )
    },
  )

  t.test('with a flag, no line is wider than the window', async t => {
    const long = 'p'.repeat(70)
    const named = (version: string) =>
      lock(
        [pkg(`${long}@${version}`), pkg('ok@1.0.0')],
        [
          [root, long, `prod * ${pkg(`${long}@${version}`)}`],
          [root, 'ok', `prod * ${pkg('ok@1.0.0')}`],
        ],
      )
    const cases: [string, AppProps][] = [
      ['vltpkg-f9956d13', { ...everyNew(props), all: true }],
      [
        'a name of 70 characters',
        {
          ...everyNew(
            propsOf(
              named('1.0.0'),
              named('2.0.0-a-very-long-prerelease'),
            ),
          ),
          all: true,
        },
      ],
      ['cells their text fills', everyNew(filled)],
      [
        'a flag of 3 digits',
        withLookup(props, {
          introduced: Array.from({ length: 100 }, (_, i) =>
            advisory('yaml@2.9.0', 'high', `CVE-${i}`),
          ),
        }),
      ],
    ]
    for (const [name, more] of cases) {
      for (const columns of [60, 80, 100, 120, 200]) {
        t.test(`${name}, ${columns} columns`, async t => {
          const { press, lines, settled } = mount(t, more, {
            columns,
            rows: 20,
          })
          await settled(0)
          let frame = lines()
          fits(t, frame, columns, 20)
          // every flag at the right edge of the list, a blank after it
          const ends = (f: string[]) =>
            f.filter(l => flagOf(l, columns)).length
          let flagged = ends(frame)
          for (let i = 0; i < 6; i++) {
            frame = await press(pageDown)
            fits(t, frame, columns, 20)
            flagged += ends(frame)
          }
          t.ok(flagged, 'some rows flagged')
        })
      }
    }
  })

  t.test('in the legend', async t => {
    const { press, settled } = mount(t, audited, {
      columns: 120,
      rows: 40,
    })
    await settled(0)
    const frame = (await press('?')).map(l => l.trimEnd())
    const at = frame.indexOf(
      '   !         check first: the lockfile records something differently',
    )
    t.equal(
      frame[at + 1],
      '   !         an advisory this version brings; a number says how many',
      'the red ! after the yellow one, said apart',
    )
  })

  t.test('without a lookup, no flag column', async t => {
    const { lines, settled } = mount(t, props, {
      columns: 120,
      rows: 36,
    })
    await settled(0)
    t.notOk(lines().some(l => flagOf(l, 120)))
    t.notOk(lines().some(l => l.includes('SECURITY')))
  })

  t.test('a filter that reads advisories is no lookup', async t => {
    // what a filter's own lookup leaves in the diff: it compares
    // nothing, so nothing is said of it
    const { lines, settled } = mount(
      t,
      {
        ...props,
        diff: {
          ...props.diff,
          advisories: {
            status: 'complete',
            checked: 4,
            unchecked: [],
            introduced: [],
            fixed: [],
            carried: 0,
          },
        },
      },
      { columns: 120, rows: 36 },
    )
    await settled(0)
    const frame = lines()
    t.match(
      frame[1],
      /^ \+6 added {3}-4 removed {3}13 changed {3}32 hidden {3}━/,
    )
    t.notOk(frame.some(l => l.includes('advisor')))
    t.notOk(frame.some(l => flagOf(l, 120)))
    t.match(
      listPart(String(frame[4]), 120).trimEnd(),
      /^> ▲ ansi-regex {2,}5\.0\.1 → 6\.3\.0 {2,}www\/docs$/,
      'no flag column',
    )
  })

  t.test('the name of a direct dependency is bold', async t => {
    const { raw, settled } = mount(
      t,
      { ...audited, color: true },
      { columns: 120, rows: 36 },
    )
    await settled(0)
    const is = (text: string, styles: number[], line = text) =>
      t.strictSame(styleAt(raw(), text, line), styles, line)
    is('@astrojs/check', [BOLD], '! @astrojs/check')
    is('@astrojs/check', [BOLD], '↑ @astrojs/check')
    is('ansi-regex', [], '! ansi-regex')
  })

  t.test('without colour', async t => {
    const { lines, raw, settled } = mount(
      t,
      withLookup(props, { status: 'timeout', introduced, fixed }),
      { columns: 80, rows: 24 },
    )
    await settled(0)
    t.notOk(raw().includes('\u{1b}'), 'no escape sequence')
    const frame = lines()
    t.match(
      frame[1],
      / {3}5 advisories {3}1 fixed {3}lookup timed out$/,
    )
    t.match(
      cursorRows(frame),
      [/^> ! yaml {2,}2\.9\.0 {2,}1 advisory {2,}1! *$/],
      'the cursor row, its flag at the right edge',
    )
    t.equal(flagOf(String(cursorRows(frame)[0]), 80), '1')
  })

  t.test('text from a lookup prints as data', async t => {
    const bad =
      '\u{0}\u{7}\u{1b}[2J\u{1b}]8;;https://x.example\u{7}\r\n'
    const odd = '\u{9b}\u{202e}\u{200b}'
    const {
      press,
      raw: frame,
      settled,
    } = mount(
      t,
      withLookup(props, {
        introduced: [
          advisory(
            `aa${bad}@1.0.0${odd}`,
            `high${odd}`,
            undefined,
            `t${odd}`,
          ),
          advisory('prettier@3.9.6', `unrated${bad}`, `CVE-${odd}1`),
        ],
        fixed: [advisory('prettier@3.9.5', 'high', `CVE-${bad}2`)],
      }),
      { columns: 120, rows: 36 },
    )
    await settled(0)
    const clean = (what: string) =>
      t.strictSame(
        frame()
          .split('\n')
          .filter(l => raw.test(l)),
        [],
        what,
      )
    clean('the list and the detail of the first SECURITY row')
    t.match(frame(), /! aa\\u\{0\}\\u\{7\}\\u\{1b\}\[2J/)
    t.match(frame(), /1\.0\.0\\u\{9b\}\\u\{202e\}\\u\{200b\}/)
    t.match(frame(), /high\\u\{9b\}\\u\{202e\}\\u\{200b\}/)
    t.match(frame(), /t\\u\{9b\}\\u\{202e\}\\u\{200b\}/)
    await press('j')
    clean('a row that fixes some')
    t.match(frame(), /unrated\\u\{0\}\\u\{7\}/)
    t.match(frame(), /CVE-\\u\{9b\}\\u\{202e\}\\u\{200b\}1/)
    t.match(frame(), /CVE-\\u\{0\}\\u\{7\}\\u\{1b\}\[2J/)
  })
})

/** a lookup the test settles */
const deferred = () => {
  let settle: (lookup: Advisories) => void = () => {}
  const promise = new Promise<Advisories>(res => {
    settle = res
  })
  return { promise, settle }
}

/**
 * The lookup `s` makes: each call answers with the next of `answers`,
 * and once they are spent never answers
 */
const lookups = (...answers: (() => Promise<Advisories>)[]) => {
  let calls = 0
  const audit = () => {
    calls++
    return answers.shift()?.() ?? new Promise<Advisories>(() => {})
  }
  return { audit, calls: () => calls }
}

/** what a lookup answers: complete, nothing brought in, unless said */
const answer = (lookup: Partial<Advisories> = {}): Advisories => ({
  status: 'complete',
  checked: 17,
  unchecked: [],
  introduced: [],
  fixed: [],
  carried: 0,
  ...lookup,
})

/** the glyph and the name of the cursor's row */
const cursorName = (lines: string[]) =>
  /^> (\S \S+)/.exec(cursorRows(lines)[0] ?? '')?.[1]

const spinning = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] looking up advisories/
/** the short word of a lookup running, in a narrow footer */
const spinningShort = /[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] looking up {3}\? legend/

t.test('the lookup behind s', async t => {
  t.test('one that completes', async t => {
    const pending = deferred()
    const { audit, calls } = lookups(() => pending.promise)
    const { press, lines, settled } = mount(t, { audit })
    await settled(0)
    let frame = lines()
    // `i hidden` and `d direct` give way to it
    t.match(
      frame.at(-1),
      /^ ↑↓ move {3}⏎ open {3}\/ find {3}s advisories {3}\? legend {3}q quit +1\/24$/,
    )
    t.equal(calls(), 0, 'nothing asked until s')
    t.notOk(frame.some(l => l.includes('SECURITY')))

    frame = await press('jjjs')
    t.equal(calls(), 1)
    // longer: `↑↓ move` gives way too
    t.match(
      frame.at(-1),
      /^ ⏎ open {3}\/ find {3}[⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏] looking up advisories {3}\? legend {3}q quit +4\/24$/,
    )
    fits(t, frame, 80, 24)
    t.equal(cursorRows(frame).length, 1)
    // every other key works while it runs: a move, a query
    frame = await press('j')
    t.match(frame.at(-1), / 5\/24$/)
    frame = await press('/ansi')
    t.match(frame[2], /\/ansi/)
    t.match(frame.at(-1), /^ ⏎ keep {3}esc clear/)
    frame = await press('\u{1b}')
    t.match(frame.at(-1), spinning, 'the query cleared')
    t.match(frame.at(-1), / 5\/24$/)
    const row = cursorName(frame)
    t.ok(row)
    await press('s')
    t.equal(calls(), 1, 'one at a time')

    pending.settle(answer({ introduced, fixed }))
    await settled()
    frame = lines()
    // the section, the flag column and the header's counts
    t.match(
      frame[1],
      /^ \+6 added {3}-4 removed {3}13 changed {3}5 advisories {3}1 fixed/,
    )
    t.ok(
      frame.some(l => l.startsWith('  ! yaml ')),
      'SECURITY',
    )
    t.ok(frame.some(l => flagOf(l, 80)))
    // the cursor stays on its row, four rows of SECURITY above it
    t.equal(cursorName(frame), row)
    t.match(frame.at(-1), / 9\/28$/)
    // no hint once it completed, and `s` does nothing
    t.match(
      frame.at(-1),
      /^ ↑↓ move {3}⏎ open {3}\/ find {3}d direct {3}i hidden {3}\? legend {3}q quit +9\/28$/,
    )
    frame = await press('s')
    t.equal(calls(), 1, 'nothing once it completed')
    t.equal(cursorName(frame), row)
  })

  t.test('the cursor never moved stays on its row', async t => {
    const { audit } = lookups(async () => answer({ introduced }))
    const { press, settled } = mount(
      t,
      { audit },
      { columns: 120, rows: 36 },
    )
    await settled(0)
    const frame = await press('s')
    t.match(frame[3], /^ 4 SECURITY/)
    t.equal(
      cursorName(frame),
      '▲ ansi-regex',
      'not the first of SECURITY',
    )
    t.match(frame.at(-1), / 5\/28 *$/)
    fits(t, frame, 120, 36)
  })

  t.test('one that fails, then one that completes', async t => {
    const { audit, calls } = lookups(
      async () => answer({ status: 'failed', checked: 0 }),
      async () => answer({ introduced, fixed }),
    )
    const { press, raw, settled } = mount(
      t,
      { audit, color: true },
      { columns: 120, rows: 36 },
    )
    await settled(0)
    let frame = await press('s')
    t.match(
      frame.at(-1),
      /^ ↑↓ move {3}⏎ read {3}\/ find {3}d direct {3}i hidden {3}s advisories: lookup failed {3}\? legend {3}q quit +1\/24 *$/,
    )
    t.strictSame(
      styleAt(raw(), 'advisories: lookup failed'),
      [RED],
      'in red',
    )
    t.strictSame(styleAt(raw(), 's advisories:'), [BOLD], 'the key')
    // the header says it, as it does with --audit
    t.match(frame[1], / {3}13 changed {3}advisory lookup failed {3}/)
    t.strictSame(styleAt(raw(), 'advisory lookup failed'), [YELLOW])
    t.notOk(frame.some(l => l.includes('SECURITY')))

    // `s` asks again
    frame = await press('s')
    t.equal(calls(), 2)
    t.match(frame[1], / {3}5 advisories {3}1 fixed {3}/)
    t.match(frame[3], /^ 4 SECURITY/)
    t.notOk(frame.at(-1)?.includes('advisories'), 'no hint')
  })

  t.test('one that times out', async t => {
    const { audit, calls } = lookups(async () =>
      answer({
        status: 'timeout',
        introduced: introduced.slice(0, 2),
      }),
    )
    const { press, settled } = mount(
      t,
      { audit },
      { columns: 120, rows: 36 },
    )
    await settled(0)
    const frame = await press('s')
    t.match(frame.at(-1), / {3}s advisories: lookup timed out {3}/)
    // what it found before it timed out
    t.match(
      frame[1],
      / {3}2 advisories {3}advisory lookup timed out {3}32 hidden/,
    )
    t.match(frame[3], /^ 1 SECURITY/)
    await press('s')
    t.equal(calls(), 2, 'asked again')
  })

  t.test('one that throws is one that failed', async t => {
    const { audit } = lookups(async () => {
      throw new Error('offline')
    })
    const { press, settled } = mount(
      t,
      { audit },
      { columns: 120, rows: 36 },
    )
    await settled(0)
    const frame = await press('s')
    t.match(frame.at(-1), / {3}s advisories: lookup failed {3}/)
    t.match(frame[1], / {3}13 changed {3}advisory lookup failed {3}/)
  })

  t.test('at every size', async t => {
    for (const [columns, rows] of [
      [60, 10],
      [80, 24],
      [120, 36],
      [200, 60],
    ] as const) {
      for (const color of [false, true]) {
        t.test(
          `${columns}x${rows}${color ? ', colour' : ''}`,
          async t => {
            const { audit } = lookups()
            const { press, lines, raw, settled } = mount(
              t,
              { audit, color },
              { columns, rows },
            )
            await settled(0)
            fits(t, lines(), columns, rows)
            t.match(lines().at(-1), / s advisories /)
            const frame = await press('s')
            fits(t, frame, columns, rows)
            // too long for the footer of 60 columns, it says less
            t.match(
              frame.at(-1),
              columns > 60 ? spinning : spinningShort,
            )
            if (!color) t.notOk(raw().includes('\u{1b}'), 'no colour')
          },
        )
      }
    }
  })

  t.test('one that is partial has completed', async t => {
    const { audit, calls } = lookups(async () =>
      answer({
        status: 'partial',
        introduced,
        unchecked: [
          {
            name: 'cliui',
            version: '8.0.1',
            side: 'base',
            reason: 'unscanned',
          },
        ],
      }),
    )
    const { press, settled } = mount(
      t,
      { audit },
      { columns: 120, rows: 36 },
    )
    await settled(0)
    let frame = await press('s')
    t.match(frame[3], /^ 4 SECURITY/)
    t.match(
      frame[1],
      / {3}5 advisories {3}advisories: 17 of 18 packages checked {3}/,
    )
    t.notOk(frame.at(-1)?.includes('advisories'), 'no hint')
    frame = await press('s')
    t.equal(calls(), 1, 's does nothing')
    t.notOk(frame.at(-1)?.includes('advisories'))
  })

  t.test('a row a second lookup folds', async t => {
    const low = advisory('@astrojs/check@0.9.10', 'low', 'CVE-1')
    const { audit } = lookups(
      async () => answer({ status: 'timeout', introduced: [low] }),
      async () =>
        answer({
          introduced: [
            low,
            ...[
              'ansi-regex@6.3.0',
              'ansi-styles@6.2.3',
              'cliui@9.0.1',
              'emoji-regex@10.6.0',
              'string-width@7.2.0',
              'strip-ansi@7.2.0',
              'wrap-ansi@9.0.2',
            ].map(ref => advisory(ref, 'high', 'CVE-2')),
          ],
        }),
    )
    const { press, settled } = mount(
      t,
      { audit },
      { columns: 120, rows: 36 },
    )
    await settled(0)
    await press('s')
    let frame = await press('g')
    t.equal(cursorName(frame), '! @astrojs/check')
    frame = await press('s')
    t.match(frame[3], /^ 8 SECURITY/)
    // on the `▾ N more` it folds into, not the first of SECURITY
    t.match(cursorRows(frame)[0], /^> ▾ 2 more/)
  })

  t.test('in a narrow footer, shorter', async t => {
    const cases = [
      ['failed', 64, / {3}s lookup failed {3}\? legend/],
      ['failed', 75, / {3}s advisories: lookup failed {3}\? legend/],
      ['timeout', 67, / {3}s lookup timed out {3}\? legend/],
      [
        'timeout',
        60,
        /^ ⏎ open {3}\/ find {3}\? legend {3}q quit +1\/24$/,
      ],
    ] as const
    for (const [status, columns, footer] of cases) {
      const { audit } = lookups(async () =>
        answer({ status, checked: 0 }),
      )
      const { press, settled } = mount(
        t,
        { audit },
        { columns, rows: 24 },
      )
      await settled(0)
      const frame = await press('s')
      t.match(frame.at(-1), footer, `${status} at ${columns}`)
      fits(t, frame, columns, 24)
    }
  })

  t.test('with --audit there is none to make', async t => {
    const { press, lines, settled } = mount(t, audited, {
      columns: 120,
      rows: 36,
    })
    await settled(0)
    t.notOk(lines().at(-1)?.includes('advisories'))
    const frame = await press('s')
    t.notOk(frame.at(-1)?.includes('advisories'))
    t.equal(cursorName(frame), '! yaml')
  })

  t.test('Ctrl+C while it runs', async t => {
    const pending = deferred()
    const { audit } = lookups(() => pending.promise)
    const { app, press, raw, settled } = mount(t, { audit })
    await settled(0)
    t.match((await press('s')).at(-1), spinning)
    await press('\u{3}')
    t.equal(await app.waitUntilExit(), 130, 'at once')
    // what it returns once the viewer closed is not drawn
    const last = raw()
    pending.settle(answer({ introduced }))
    await settled()
    t.equal(raw(), last)
  })
})

t.test('speed', async t => {
  const after = read('vltpkg-v1.0.1-v1.9.0/after.json')
  const cases: [string, AppProps][] = [
    ['the largest pair', pair('vltpkg-v1.0.1-v1.9.0')],
    ['every package added', propsOf(empty(), after)],
  ]
  for (const [name, more] of cases) {
    t.test(name, async t => {
      // the detail of each row beside the list
      const { press, lines, timed } = mount(
        t,
        { ...more, all: true },
        { columns: 120, rows: 36 },
      )
      await setTimeout(200)
      t.match(lines().at(-1), / 1\/\d+$/)
      t.match(
        (await press('jjjjjjjjjjjjjjjjjjjj')).at(-1),
        / 21\/\d+$/,
        '20 keys in one read',
      )
      // Ink's own drawing included: this only catches a slowdown by
      // orders of magnitude; state.ts times the work of a key
      const took = await timed('j')
      t.ok(took < 1000, `a key drawn in ${Math.round(took)} ms`)
    })
  }
})

t.test('exit', async t => {
  t.test('q', async t => {
    const { app, press, settled } = mount(t)
    await settled(0)
    await press('jq')
    t.equal(await app.waitUntilExit(), 0)
  })
  t.test('Ctrl+C', async t => {
    const { app, press, settled } = mount(t)
    await settled(0)
    await press('\u{3}')
    t.equal(await app.waitUntilExit(), 130)
  })
  t.test('Ctrl+C after other keys in one read', async t => {
    const { app, press, settled } = mount(t)
    await settled(0)
    await press('/jj\u{3}')
    t.equal(await app.waitUntilExit(), 130)
  })
})

/** every row of a diff, and the members of each */
const walk = (rows: ViewerRow[]): ViewerRow[] =>
  rows.flatMap(r => [r, ...('members' in r ? walk(r.members) : [])])

t.test('the cells of every row of every fixture pair', async t => {
  for (const dir of readdirSync(fixtures)) {
    const files = readdirSync(resolve(fixtures, dir)).filter(f =>
      f.endsWith('.json'),
    )
    for (const a of files) {
      for (const b of files) {
        if (a === b) continue
        const { diff } = pair(dir, a, b)
        const cells = cellsOf(diff)
        for (const row of walk(
          viewerRows(diff).sections.flatMap(s => s.rows),
        )) {
          const c = cells(row)
          const text =
            c.kind === 'sentence' ?
              c.text
            : [c.name, c.versions, c.where, ...c.tags].join('  ')
          t.notMatch(text, raw, `${dir} ${a} ${b}: ${row.key}`)
          // the legend says what each tag means
          if (c.kind === 'cells') {
            for (const tag of c.tags) {
              t.ok(
                Object.keys(TAGS).some(
                  k => tag === k || tag.startsWith(`${k} `),
                ),
                `${dir} ${a} ${b}: ${tag}`,
              )
            }
          }
        }
      }
    }
  }
})

t.test("the legend sums up the text's counts", async t => {
  /** the numbers of a text, in order */
  const numbers = (text = '') => text.match(/\d+/g) ?? []
  /** the legend's summary block, a line each */
  const summary = (diff: LockfileDiff) => {
    const lines = legendOf(diff, 200).map(l =>
      l.map(s => s.text).join(''),
    )
    return lines.slice(lines.indexOf('SUMMARY') + 2)
  }
  for (const dir of readdirSync(fixtures)) {
    const files = readdirSync(resolve(fixtures, dir)).filter(f =>
      f.endsWith('.json'),
    )
    for (const a of files) {
      for (const b of files) {
        if (a === b) continue
        const { diff } = pair(dir, a, b)
        if (!diff.differs) continue
        const [, , line] = lockfileDiffDocument(diff).header
        t.strictSame(
          numbers(summary(diff).join(' ')),
          numbers(line),
          `${dir} ${a} ${b}`,
        )
      }
    }
  }
  t.strictSame(
    summary(
      pair('workspaces', 'before.json', 'ws-added.json').diff,
    ).map(l => l.trimEnd()),
    ['  lockfile entries  2 → 3', '  workspaces        3 → 4'],
  )
  // packages changed at the version they had
  const same: LockfileDiff = {
    ...props.diff,
    totals: { ...props.diff.totals, changed: 16 },
  }
  t.strictSame(
    summary(same).map(l => l.trimEnd()),
    [
      '  lockfile entries  80 → 82',
      '  workspaces        2',
      '  changed           13 to another version, 3 at the same version',
    ],
  )
  t.strictSame(
    numbers(summary(same).join(' ')),
    numbers(lockfileDiffDocument(same).header[2]),
  )
  // under a filter, what the text counts of the whole lockfiles
  t.strictSame(
    summary({
      ...props.diff,
      filter: {
        scope: '*',
        kept: 1,
        of: 23,
        head: 1,
        totals: { added: 1, removed: 0, changed: 0 },
      },
    }).map(l => l.trimEnd()),
    ['  lockfile entries  80 → 82', '  workspaces        2'],
  )
})

t.test('the cells of a row', async t => {
  /** the cells of each row, as one line each */
  const said = ({ diff }: AppProps) => {
    const cells = cellsOf(diff)
    return walk(viewerRows(diff).sections.flatMap(s => s.rows)).map(
      row => {
        const c = cells(row)
        return c.kind === 'sentence' ?
            `${c.mark.char} ${c.text}`
          : [
              `${c.mark.char}${c.bold ? '*' : ''} ${c.name}`,
              c.versions,
              c.where,
              c.tags.join(' · '),
            ].join(' | ')
      },
    )
  }

  t.strictSame(
    said(filled),
    [
      '▲* abc | 10.0.0 → 11.0.0-rc.1 | root | direct',
      `↑* ${named30} | 1.0.0 → 1.1.0 | root | direct`,
      '↑* xyz | 1.0.0 → 1.1.0 | src/dss-breadcrumb | direct · dev',
      '· root | 2 direct | 2 changes | ',
      '· src/dss-breadcrumb | 1 direct | 1 change | ',
    ],
    'whole texts: the row cuts them',
  )
  t.strictSame(
    said(
      pair('npm-alias', 'alias-added.json', 'alias-retargeted.json'),
    ),
    [
      '→* foo | ms 2.1.3 → mri 1.2.0 | root | direct',
      '· root | 1 direct | 1 change | ',
    ],
    'a dependency now on another package',
  )
  const missing = (head: LockfileData) => {
    head.edges['file~_d chalk'] = 'prod 4.1.2 MISSING'
  }
  t.strictSame(
    said(
      edited(
        'add-prod-dep/before.json',
        'add-prod-dep/after.json',
        missing,
      ),
    ).filter(c => c.includes('*')),
    ['+* chalk | (unresolved) | root | direct'],
    'an added dependency that resolves to nothing',
  )
  t.strictSame(
    said(
      edited(
        'add-prod-dep/after.json',
        'add-prod-dep/after.json',
        missing,
      ),
    ),
    [
      '→* chalk | chalk 4.1.2 → (unresolved) | root | direct',
      '· root | 1 direct | 1 change | ',
    ],
    'a dependency that no longer resolves',
  )
  t.strictSame(
    said(
      edited(
        'add-prod-dep/before.json',
        'add-prod-dep/after.json',
        head => {
          head.edges['file~_d chalk'] =
            'peerOptional 4.1.2 ~npm~chalk@4.1.2'
          head.edges['file~_d minimist'] =
            'optional 1.2.8 ~npm~minimist@1.2.8'
        },
      ),
    ).filter(c => c.includes('*')),
    [
      '+* chalk | 4.1.2 | root | direct · optional · peer',
      '~* minimist | 1.2.8 | root | direct · optional',
    ],
    'its dependency types',
  )
  t.match(
    said(
      edited(
        'workspaces/before.json',
        'workspaces/ws-added.json',
        head => {
          head.edges['workspace~packages+c mri'] =
            'prod 1.2.0 MISSING'
        },
      ),
    ),
    ['+* mri | (unresolved) | packages/c | direct'],
    'a dependency of an added workspace that resolves to nothing',
  )

  // a minor update of a 0.x version, a direct dependency
  const minor = (version: string) =>
    lock(
      [pkg(`a@${version}`)],
      [[root, 'a', `prod ^${version} ${pkg(`a@${version}`)}`]],
    )
  t.strictSame(
    said(propsOf(minor('0.1.0'), minor('0.2.0'))),
    [
      '↑* a | 0.1.0 → 0.2.0 | root | direct · outside ^0.1.0',
      '· root | 1 direct | 1 change | ',
    ],
    'outside the caret range',
  )

  // a workspace: its path, its direct rows when it has some, and every
  // row that lands in it; one added, removed or moved
  const fixture = (base: string, head: string) =>
    said(pair('workspaces', `${base}.json`, `${head}.json`)).filter(
      c => !c.includes('*'),
    )
  t.strictSame(fixture('before', 'ws-added'), [
    '+ packages/c | 1 direct | 1 change | ',
  ])
  t.strictSame(fixture('ws-added', 'before'), [
    '- packages/c | 1 direct | 1 change | ',
  ])
  t.strictSame(fixture('ws-moved', 'ws-removed'), [
    '- libs/c | 1 direct | 1 change | ',
  ])
  t.strictSame(fixture('ws-moved', 'ws-renamed'), [
    '→ libs/c → packages/c |  | 0 changes | ',
  ])
  t.strictSame(said(pair('transitive-only-update')), [
    '↑ supports-color | 7.1.0 → 7.2.0 | root | ',
    '· root |  | 1 change | ',
  ])

  // an instance a package moved to, whose own dependencies differ
  const p0 = pkg('p@1.0.0')
  const pa = joinDepIDTuple(['registry', 'npm', 'p@1.0.0', 'a'])
  const instance = (to: DepID) =>
    lock(
      [p0, pa, pkg('q@1.0.0'), pkg('q@2.0.0'), pkg('k@1.0.0')],
      [
        [root, 'p', `prod * ${p0}`],
        [root, 'k', `prod * ${pkg('k@1.0.0')}`],
        [pkg('k@1.0.0'), 'p', `prod * ${to}`],
        [pkg('k@1.0.0'), 'pp', `prod * ${to === p0 ? pa : p0}`],
        [p0, 'q', `prod * ${pkg('q@1.0.0')}`],
        [pa, 'q', `prod * ${pkg('q@2.0.0')}`],
      ],
    )
  t.strictSame(
    said(propsOf(instance(p0), instance(pa))).filter(c =>
      c.startsWith('~'),
    ),
    ['~ p | 1.0.0 | for k | ', '~ p | 1.0.0 | for k | '],
    'its two slots swapped',
  )

  // ten dev-only updates under one dependency: one family
  const top = pkg('top@1.0.0')
  const updated = (version: string) => {
    const ids = Array.from({ length: 10 }, (_, i) =>
      pkg(`p${i}@${version}`),
    )
    return lock(
      [top, ...ids],
      [
        [root, 'top', `dev * ${top}`],
        ...ids.map((id, i): Edge => [top, `p${i}`, `prod * ${id}`]),
      ],
    )
  }
  const family = said(propsOf(updated('1.0.0'), updated('1.0.1')))
  t.strictSame(family.slice(0, 2), [
    '↑ 10 dev-only packages | 1.0.0 → 1.0.1 | root | ',
    '↑ p0 | 1.0.0 → 1.0.1 | root | dev',
  ])
})
