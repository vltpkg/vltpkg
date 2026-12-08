import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type { LockfileData } from '@vltpkg/graph'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import {
  CAP,
  viewerRows,
} from '../../../src/commands/diff/sections.ts'
import type {
  ViewerRow,
  ViewerRows,
} from '../../../src/commands/diff/sections.ts'
import {
  actionsOf,
  firstRowOf,
  listingOf,
  reduce,
  searchRows,
  startOf,
} from '../../../src/commands/diff/state.ts'
import type {
  Action,
  KeyInput,
  State,
  ViewerInput,
} from '../../../src/commands/diff/state.ts'

const fixtures = resolve(
  import.meta.dirname,
  '../../../../graph/test/fixtures/lockfile-diff',
)

const read = (dir: string, name: string) =>
  JSON.parse(
    readFileSync(resolve(fixtures, dir, name), 'utf8'),
  ) as LockfileData

/** the rows of two lockfiles */
const rowsFrom = (base: LockfileData, head: LockfileData) => {
  const side = (data: LockfileData) => ({
    data,
    graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
  })
  return viewerRows(
    lockfileDiff(side(base), side(head), {
      base: { kind: 'file', arg: 'a', path: 'a', absent: false },
      head: { kind: 'file', arg: 'b', path: 'b', absent: false },
    }),
  )
}

/** the rows of two fixture files */
const rowsOf = (
  dir: string,
  base = 'before.json',
  head = 'after.json',
) => rowsFrom(read(dir, base), read(dir, head))

// 9 MAJOR VERSIONS (6 and a `more`), 4 REMOVED, 6 ADDED, 4 UPGRADED,
// 3 RE-RESOLVED: 24 entries; 4 classes hidden
const showcase = rowsOf('vltpkg-f9956d13')
// 7 MAJOR VERSIONS, a family in REMOVED and in ADDED
const families = rowsOf('vltpkg-7b624ae1d')
// hidden classes only
const drift = rowsOf('format-drift')
// one row of CHECK FIRST
const check = rowsOf(
  'catalog',
  'after.json',
  'unused-entry-added.json',
)
const empty: ViewerRows = { sections: [], hidden: 0 }

const names = ['react', '@rollup/rollup-x', 'b', 'a']

/** the package entry of a transitive row, as the viewer finds it */
const packageOf = (row: ViewerRow) =>
  row.kind === 'transitive' ? row.row.packageIndex : undefined

const inputOf = (
  rows: ViewerRows,
  more: Partial<ViewerInput> = {},
): ViewerInput => ({
  rows,
  packageOf,
  names,
  // the first row's detail has 10 lines, any other 2
  detailLines: entry =>
    entry.key === showcase.sections[0]?.rows[0]?.key ? 10 : 2,
  height: 3,
  ...more,
})

const input = inputOf(showcase)
const initial = startOf(showcase)

const run = (
  state: State,
  actions: Action[],
  vi: ViewerInput = input,
): State => actions.reduce((s, a) => reduce(s, a, vi), state)

/** one read of the terminal */
const press = (
  text: string,
  state: State = initial,
  key: KeyInput = {},
  vi: ViewerInput = input,
) => run(state, actionsOf(text, key), vi)

const named = (
  key: KeyInput,
  state: State = initial,
  vi: ViewerInput = input,
) => press('', state, key, vi)

const shown = (state: State) => state.stack[state.stack.length - 1]

/** the stop the cursor is on, and its entry */
const at = (state: State, rows: ViewerRows = showcase) => {
  const { stops, at } = listingOf(rows, state)
  return { at, entry: stops[at]?.entry }
}

/** the text of the entry the cursor is on: its name, or what it is */
const on = (state: State, rows: ViewerRows = showcase) => {
  const { entry } = at(state, rows)
  return (
    !entry ? undefined
    : entry.kind !== 'row' ? `${entry.kind} ${entry.section}`
    : entry.row.kind === 'transitive' ? entry.row.row.name
    : entry.row.kind === 'direct' ? entry.row.rows[0].name
    : entry.row.kind
  )
}

t.test('actionsOf', async t => {
  t.strictSame(
    actionsOf('jjjjj', {}),
    Array.from('jjjjj', char => ({ type: 'char', char })),
  )
  t.equal(at(press('jjjjj')).at, 5, 'one read moves five rows')
  t.strictSame(actionsOf('jj\r', {}).at(-1), {
    type: 'key',
    key: 'enter',
  })
  t.strictSame(actionsOf('j\tk', {})[1], { type: 'key', key: 'tab' })
  const interrupt = { type: 'key', key: 'interrupt' }
  t.strictSame(actionsOf('j\x03k', {}), [
    { type: 'char', char: 'j' },
    interrupt,
    { type: 'char', char: 'k' },
  ])
  t.strictSame(actionsOf('c', { ctrl: true }), [interrupt])
  t.strictSame(actionsOf('a', { ctrl: true }), [], 'other Ctrl keys')

  const keys: [KeyInput, string][] = [
    [{ upArrow: true }, 'up'],
    [{ downArrow: true }, 'down'],
    [{ pageUp: true }, 'pageUp'],
    [{ pageDown: true }, 'pageDown'],
    [{ home: true }, 'home'],
    [{ end: true }, 'end'],
    [{ tab: true }, 'tab'],
    [{ tab: true, shift: true }, 'backTab'],
    [{ return: true }, 'enter'],
    [{ rightArrow: true }, 'right'],
    [{ escape: true }, 'escape'],
    [{ leftArrow: true }, 'left'],
    [{ backspace: true }, 'erase'],
    [{ delete: true }, 'erase'],
  ]
  for (const [key, name] of keys) {
    t.strictSame(actionsOf('', key), [{ type: 'key', key: name }])
  }
  t.strictSame(actionsOf('\r', { return: true }), [
    { type: 'key', key: 'enter' },
  ])

  t.strictSame(
    actionsOf('a\bb\x1bc\x7fd\u{200b}e\u{202e}f', {}).map(a =>
      a.type === 'char' ? a.char : a.key,
    ),
    ['a', 'b', 'c', 'd', 'e', 'f'],
    'backspace, ESC, DEL, zero-width and bidi characters are dropped',
  )
  t.strictSame(actionsOf('\u{1F600}', {}), [
    { type: 'char', char: '\u{1F600}' },
  ])
})

t.test('startOf', async t => {
  t.strictSame(initial, {
    stack: [{ name: 'list' }],
    open: new Set(),
    openMembers: new Set(),
    hidden: false,
    keys: 'list',
    scroll: 0,
  })
  t.strictSame(
    startOf(showcase, true).open,
    new Set(showcase.sections.map(s => s.key)),
    '--all opens every section',
  )
  t.equal(
    startOf(showcase, true).hidden,
    false,
    'and leaves the hidden unlisted',
  )
  t.strictSame(
    listingOf(showcase, startOf(showcase, true)).list.map(s => s.key),
    ['major', 'removed', 'added', 'upgraded', 're-resolved'],
  )
  t.equal(startOf(drift).hidden, true, 'every row hidden: listed')
  t.equal(startOf(check).hidden, false)
})

t.test('listingOf', async t => {
  const { list, lines, stops, at } = listingOf(showcase, initial)
  t.strictSame(
    list.map(s => s.key),
    ['major', 'removed', 'added', 'upgraded', 're-resolved'],
    'the hidden classes are not listed',
  )
  t.equal(stops.length, 24)
  t.equal(at, 0, 'on the first entry')
  // a heading, its entries, and a blank line between two sections
  t.strictSame(
    lines.slice(0, 10).map(l => l.kind),
    [
      'heading',
      ...Array<string>(7).fill('entry'),
      'blank',
      'heading',
    ],
  )
  t.strictSame(
    stops.slice(5, 9).map(s => [s.line, s.section, s.entry.kind]),
    [
      [6, 0, 'row'],
      [7, 0, 'more'],
      [10, 1, 'row'],
      [11, 1, 'row'],
    ],
  )
  for (const [i, line] of lines.entries()) {
    if (line.kind === 'entry') t.equal(stops[line.stop]?.line, i)
  }
  const [, second] = stops
  t.equal(
    listingOf(showcase, { ...initial, cursor: second?.entry.key }).at,
    1,
    'the cursor by its key',
  )
  t.equal(
    listingOf(showcase, { ...initial, cursor: 'gone' }).at,
    0,
    'a key no longer listed: the first entry',
  )
  t.equal(listingOf(empty, initial).at, -1, 'no entry')
  t.strictSame(listingOf(empty, initial).lines, [])
  t.strictSame(
    listingOf(drift, startOf(drift)).list.map(s => s.key),
    ['hidden'],
  )
})

t.test('moves over entries only', async t => {
  t.equal(at(press('k')).at, 0)
  t.equal(at(named({ upArrow: true })).at, 0)
  t.equal(at(named({ downArrow: true })).at, 1)
  t.equal(
    on(press('jjjjjj')),
    'more major',
    'a `more` entry is a stop',
  )
  t.equal(
    on(press('jjjjjjj')),
    'color-convert',
    'past the blank line',
  )
  t.equal(at(press('G')).at, 23)
  t.equal(at(press('Gj')).at, 23)
  t.equal(at(press('Gk')).at, 22)
  t.equal(at(named({ end: true })).at, 23)
  t.equal(at(named({ home: true }, press('G'))).at, 0)
  t.equal(at(press('Gg')).at, 0)

  // a window of 3 lines down from line 1: the entries of lines 2 to 4
  const down = named({ pageDown: true })
  t.equal(at(down).at, 3)
  // from the `more` entry on line 7, lines 8 to 10 hold one entry
  t.equal(at(named({ pageDown: true }, press('jjjjjj'))).at, 7)
  // at least the next entry, when the window holds none
  const tall: ViewerInput = { ...input, height: 1 }
  t.equal(at(named({ pageDown: true }, press('jjjjjj'), tall)).at, 7)
  t.equal(at(named({ pageDown: true }, press('G'))).at, 23)
  t.equal(at(named({ pageUp: true }, down)).at, 0)
  // up from line 10: lines 7 to 9 hold the `more` entry
  t.equal(at(named({ pageUp: true }, press('jjjjjjj'))).at, 6)
  const five: ViewerInput = { ...input, height: 5 }
  t.equal(at(named({ pageUp: true }, press('jjjjjjj'), five)).at, 4)
  t.equal(at(named({ pageUp: true }, press('jjjjjjj'), tall)).at, 6)
  t.equal(at(named({ pageUp: true })).at, 0)

  t.strictSame(
    press('jG', startOf(empty), {}, inputOf(empty)),
    startOf(empty),
    'no entry to move to',
  )
  t.strictSame(named({ backspace: true }), initial)
  t.strictSame(press('x'), initial, 'other characters')
})

t.test('Tab and Shift+Tab', async t => {
  const tab = { tab: true }
  const back = { tab: true, shift: true }
  t.equal(on(named(tab)), 'color-convert')
  t.equal(on(named(tab, press('jjj'))), 'color-convert')
  t.equal(on(press('\t\t')), 'get-east-asian-width', 'in one read')
  t.equal(on(named(back, press('\t\tj'))), 'color-convert')
  t.equal(on(named(back, press('\t'))), 'ansi-regex')
  t.strictSame(named(back), initial, 'no section before the first')
  const last = press('G')
  t.strictSame(named(tab, last), last, 'no section after the last')
  t.strictSame(
    named(tab, startOf(empty), inputOf(empty)),
    startOf(empty),
  )
})

t.test('Enter on the list', async t => {
  // `▾ 3 more`: the rest, from the first row it adds
  const more = press('jjjjjj')
  t.equal(on(more), 'more major')
  const opened = press('\r', more)
  t.strictSame(opened.open, new Set(['major']))
  const major = showcase.sections.find(s => s.key === 'major')
  t.equal(opened.cursor, major?.rows.at(CAP)?.key)
  t.equal(at(opened).at, 6)
  t.equal(
    named({ rightArrow: true }, more).cursor,
    opened.cursor,
    '→',
  )

  // `▴ show fewer`: folds, back on `▾ 3 more`
  const fewer = press('jjj', opened)
  t.equal(on(fewer), 'fewer major')
  const folded = press('\r', fewer)
  t.strictSame(folded.open, new Set())
  t.equal(on(folded), 'more major')
  t.equal(at(folded).at, 6)

  t.test('--all: every section open, and each folds', async t => {
    const all = startOf(showcase, true)
    const end = press('jjjjjjjjj', all)
    t.equal(on(end), 'fewer major')
    t.equal(on(press('\r', end)), 'more major')
  })

  t.test('a family lists its members, and folds them', async t => {
    const vi = inputOf(families)
    const start = startOf(families)
    // 7 MAJOR VERSIONS, all listed: no `more`
    const family = press('jjjjjjj', start, {}, vi)
    t.equal(on(family, families), 'family')
    const open = press('\r', family, {}, vi)
    t.equal(open.cursor, family.cursor, 'the cursor stays on it')
    t.equal(open.openMembers.size, 1)
    const member = at(press('j', open, {}, vi), families).entry
    t.equal(member?.kind === 'row' && member.of?.kind, 'family')
    t.equal(
      at(press('\t', open, {}, vi), families).at,
      8 + 25,
      'Tab past its members',
    )
    // a member is a package: its detail takes the keys
    t.equal(press('j\r', open, {}, vi).keys, 'detail')
    const closed = press('\r', open, {}, vi)
    t.equal(closed.openMembers.size, 0)
    t.equal(closed.cursor, family.cursor)
  })

  t.test('a hidden class lists its members', async t => {
    const vi = inputOf(drift)
    const state = press('\r', startOf(drift), {}, vi)
    t.equal(state.openMembers.size, 1)
    t.equal(at(press('j', state, {}, vi), drift).entry?.kind, 'row')
  })

  t.test('a row gives its detail the keys', async t => {
    const detail = press('\r')
    const entry = at(initial).entry
    t.strictSame(detail, {
      ...initial,
      cursor: entry?.key,
      keys: 'detail',
      scroll: 0,
    })
    t.strictSame(
      named({ rightArrow: true }),
      detail,
      '→ gives them too',
    )
    t.strictSame(named({ leftArrow: true }, detail), {
      ...detail,
      keys: 'list',
    })
    const vi = inputOf(check)
    t.equal(
      press('\r', startOf(check), {}, vi).keys,
      'detail',
      'a check row',
    )
    t.strictSame(
      press('\r', startOf(empty), {}, inputOf(empty)),
      startOf(empty),
      'no entry',
    )
  })
})

t.test('the cursor stays on its row', async t => {
  // the third row of REMOVED
  const row = press('jjjjjjjjj')
  const { entry } = at(row)
  t.equal(at(row).at, 9)
  // the section above it opens: three more entries above
  const open: State = { ...row, open: new Set(['major']) }
  t.equal(at(open).entry?.key, entry?.key)
  t.equal(at(open).at, 12)
  t.equal(at(press('kkk\r', row)).at, 6, 'Enter on its `more`')
  t.equal(at(press('kkk\rjjjjjj', row)).entry?.key, entry?.key)
  // and folds
  t.equal(at(press('kkk\r', open)).at, 6)
  // a window of another height
  const resized = reduce(
    row,
    { type: 'char', char: 'x' },
    { ...input, height: 30 },
  )
  t.equal(at(resized).entry?.key, entry?.key)
})

t.test('search', async t => {
  t.strictSame(press('/').stack, [
    { name: 'list' },
    { name: 'search', query: '', cursor: 0 },
  ])
  const typed = press('/qjaG/\t')
  t.strictSame(shown(typed), {
    name: 'search',
    query: 'qjaG/',
    cursor: 0,
  })
  t.equal(typed.exit, undefined)

  const erase = { backspace: true }
  t.strictSame(shown(named(erase, press('/a\u{1F600}'))), {
    name: 'search',
    query: 'a',
    cursor: 0,
  })
  t.strictSame(shown(named(erase, press('/'))), {
    name: 'search',
    query: '',
    cursor: 0,
  })

  // '' lists every name: @rollup/rollup-x, a, b, react
  const hits = named({ downArrow: true }, press('/'))
  t.strictSame(shown(hits), { name: 'search', query: '', cursor: 1 })
  t.strictSame(shown(press('r', hits)), {
    name: 'search',
    query: 'r',
    cursor: 0,
  })
  t.strictSame(shown(named(erase, hits)), {
    name: 'search',
    query: '',
    cursor: 0,
  })
  t.strictSame(shown(named({ end: true }, hits)), {
    name: 'search',
    query: '',
    cursor: 3,
  })
  t.strictSame(shown(named({ upArrow: true }, hits)), {
    name: 'search',
    query: '',
    cursor: 0,
  })
  t.strictSame(shown(named({ downArrow: true }, press('/zz'))), {
    name: 'search',
    query: 'zz',
    cursor: 0,
  })
  t.strictSame(named({ tab: true }, hits), hits, 'Tab does nothing')

  // in the box → and ← do nothing
  const react = press('/react')
  t.strictSame(named({ rightArrow: true }, react), react, '→')
  t.strictSame(named({ leftArrow: true }, react), react, '←')
  const none = press('/zz')
  t.strictSame(named({ return: true }, none), none, 'no hits')

  const list = press('jj/x')
  const back = named({ escape: true }, list)
  t.strictSame(back.stack, [{ name: 'list' }])
  t.equal(at(back).at, 2, 'back on the same row')
  t.strictSame(named({ escape: true }), initial)
})

t.test('search: Enter reads the first row of a package', async t => {
  const [major, , removed] = showcase.sections
  const rows = major?.rows ?? []
  const row = (i: number) => rows[i]?.key
  /** the package entry 0 is what these rows are about */
  const about =
    (...keys: (string | undefined)[]) =>
    (r: ViewerRow) =>
      keys.includes(r.key) ? 0 : undefined
  const enter = (vi: ViewerInput, state = initial) =>
    named({ return: true }, press('/react', state, {}, vi), vi)

  const first = enter(inputOf(showcase, { packageOf: about(row(1)) }))
  t.strictSame(first, {
    ...initial,
    cursor: row(1),
    keys: 'detail',
    scroll: 0,
  })
  t.equal(at(first).at, 1)
  t.equal(
    enter(
      inputOf(showcase, {
        packageOf: about(removed?.rows[0]?.key, row(2)),
      }),
    ).cursor,
    row(2),
    'the first in the order of the list',
  )

  // past the first 6 rows: its section opens
  const past = enter(inputOf(showcase, { packageOf: about(row(7)) }))
  t.strictSame(past.open, new Set(['major']))
  t.equal(at(past).entry?.key, row(7))
  t.equal(
    enter(
      inputOf(showcase, { packageOf: about(row(7)) }),
      startOf(showcase, true),
    ).open.size,
    showcase.sections.length,
    'an open section stays open',
  )

  // a member: its family lists it
  const [, , family] = families.sections
  const fam = family?.rows.find(r => r.kind === 'family')
  const member = fam && 'members' in fam ? fam.members[3] : undefined
  const listed = enter(
    inputOf(families, { packageOf: about(member?.key) }),
    startOf(families),
  )
  t.strictSame(listed.openMembers, new Set([fam?.key]))
  t.equal(at(listed, families).entry?.key, member?.key)

  // a member of a hidden class: the hidden rows are listed
  const hidden = showcase.sections.find(s => s.key === 'hidden')
  const cls = hidden?.rows.find(r => 'members' in r)
  const one = cls && 'members' in cls ? cls.members[0] : undefined
  const shownHidden = enter(
    inputOf(showcase, { packageOf: about(one?.key) }),
  )
  t.equal(shownHidden.hidden, true)
  t.equal(at(shownHidden).entry?.key, one?.key)

  // a package no row is about: the list, where it was
  const nowhere = inputOf(showcase, { packageOf: () => undefined })
  const typed = press('/react', press('j'), {}, nowhere)
  t.strictSame(named({ return: true }, typed, nowhere), press('j'))
  // no package at all: nothing
  const none = press('/zz', initial, {}, nowhere)
  t.strictSame(named({ return: true }, none, nowhere), none)
  t.equal(
    firstRowOf(showcase, () => undefined, 0),
    undefined,
  )
})

t.test('the detail has the keys', async t => {
  const detail = press('\r')
  t.equal(detail.keys, 'detail')
  // 10 lines, 3 on the screen
  t.equal(press('j', detail).scroll, 1)
  t.equal(press('jk', detail).scroll, 0)
  t.equal(press('k', detail).scroll, 0)
  const down = named({ pageDown: true }, detail)
  t.equal(down.scroll, 3)
  t.equal(named({ pageDown: true }, down).scroll, 6)
  t.equal(press('G', detail).scroll, 7)
  t.equal(named({ pageUp: true }, press('G', detail)).scroll, 4)
  t.equal(named({ end: true }, detail).scroll, 7)
  t.equal(named({ home: true }, down).scroll, 0)
  t.equal(press('g', down).scroll, 0)
  t.equal(at(press('jjj', detail)).at, 0, 'the cursor stays')
  t.equal(
    press('G', press('n', detail)).scroll,
    0,
    'shorter than the screen',
  )

  // n and p: the next and previous rows, `▾ N more` skipped
  t.equal(at(press('n', detail)).at, 1)
  t.equal(press('jn', detail).scroll, 0, 'from its first line')
  t.equal(press('nnnnn', detail).keys, 'detail')
  t.equal(on(press('nnnnnn', detail)), 'color-convert')
  t.equal(on(press('nnnnnnp', detail)), 'strip-ansi')
  t.strictSame(press('p', detail), detail, 'no row before the first')
  const end = press('\r', press('G'))
  t.strictSame(press('n', end), end, 'no row after the last')

  // other keys do nothing; Esc and ← give the keys back
  for (const key of ['\r', '\t', '/', 'x', 'd']) {
    t.strictSame(press(key, detail), detail, JSON.stringify(key))
  }
  t.strictSame(named({ rightArrow: true }, detail), detail, '→')
  const back = named({ escape: true }, press('jj', detail))
  t.strictSame(back, { ...detail, keys: 'list' })
  t.strictSame(named({ leftArrow: true }, detail), back)

  // a resize that leaves it past its last line: from where it is drawn
  const tall = inputOf(showcase, { height: 8 })
  const past = press('G', detail)
  t.equal(past.scroll, 7)
  t.equal(
    press('k', past, {}, tall).scroll,
    1,
    'its last line, less one',
  )
  t.equal(press('j', past, {}, tall).scroll, 2)

  // no entry: nothing to scroll
  const none: State = { ...startOf(empty), keys: 'detail' }
  t.strictSame(press('jG', none, {}, inputOf(empty)), none)
})

t.test('exit', async t => {
  t.equal(press('q').exit, 0)
  const ctrlC = { ctrl: true }
  t.equal(press('c', initial, ctrlC).exit, 130)
  t.equal(press('c', press('/ab'), ctrlC).exit, 130, 'in the box too')
  t.equal(press('\x03', press('\r')).exit, 130, 'in the detail')
  t.equal(press('\x03', press('/react')).exit, 130)
  t.equal(press('q', press('\r')).exit, 0, 'in the detail')
  t.equal(
    press('q', press('/react')).exit,
    undefined,
    'text in the box',
  )

  const quit = press('jjq')
  t.equal(at(quit).at, 2)
  t.equal(quit.exit, 0)
  const done = press('q')
  t.equal(press('j/', done), done, 'nothing after exit')
  t.equal(press('c', done, ctrlC), done)
})

t.test('a key on the largest diffs', async t => {
  const after = read('vltpkg-v1.0.1-v1.9.0', 'after.json')
  const none: LockfileData = {
    lockfileVersion: 1,
    options: {},
    nodes: {},
    edges: {},
  }
  const cases: [string, ViewerRows][] = [
    ['the largest pair', rowsOf('vltpkg-v1.0.1-v1.9.0')],
    ['every package added', rowsFrom(none, after)],
  ]
  for (const [name, rows] of cases) {
    const vi = inputOf(rows, { height: 30 })
    let state = startOf(rows, true)
    const took: number[] = []
    // a key, then the listing the viewer draws
    for (let i = 0; i < 20; i++) {
      const start = performance.now()
      state = reduce(state, { type: 'char', char: 'j' }, vi)
      listingOf(rows, state)
      took.push(performance.now() - start)
    }
    t.equal(at(state, rows).at, 20, `${name}: 20 rows down`)
    const median = took.sort((a, b) => a - b)[10] ?? 0
    t.ok(median < 16, `${name}: ${median.toFixed(2)} ms a key`)
  }
})

t.test('searchRows', async t => {
  const list = [
    '@astrojs/check',
    'react',
    '@rollup/rollup-x',
    'rollup',
    'Rollup',
    'b',
    'B',
    'a',
    'grove',
  ]
  t.strictSame(searchRows(list, 'ro'), [4, 3, 2, 0, 8])
  t.strictSame(searchRows(list, 'rollup'), [4, 3, 2])
  t.strictSame(searchRows(list, 'REACT'), [1])
  t.strictSame(searchRows(list, ''), [0, 2, 6, 4, 7, 5, 8, 1, 3])
  t.strictSame(searchRows(['b', 'a', 'b'], 'b'), [0, 2])
  t.strictSame(searchRows(['b', 'a', 'b'], ''), [1, 0, 2])
  t.strictSame(searchRows(list, 'zz'), [])
})
