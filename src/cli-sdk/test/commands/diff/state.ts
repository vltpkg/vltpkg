import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type { LockfileData, LockfileDiffTypes } from '@vltpkg/graph'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import {
  CAP,
  viewerRows,
  withAdvisories,
} from '../../../src/commands/diff/sections.ts'
import type { ViewerRows } from '../../../src/commands/diff/sections.ts'
import {
  actionsOf,
  listingOf,
  reduce,
  startOf,
  switchesOf,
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

/** the diff of two lockfiles */
const diffFrom = (base: LockfileData, head: LockfileData) => {
  const side = (data: LockfileData) => ({
    data,
    graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
  })
  return lockfileDiff(side(base), side(head), {
    base: { kind: 'file', arg: 'a', path: 'a', absent: false },
    head: { kind: 'file', arg: 'b', path: 'b', absent: false },
  })
}

/** the rows of two lockfiles */
const rowsFrom = (base: LockfileData, head: LockfileData) =>
  viewerRows(diffFrom(base, head))

/** the rows of two fixture files */
const rowsOf = (
  dir: string,
  base = 'before.json',
  head = 'after.json',
) => rowsFrom(read(dir, base), read(dir, head))

// 9 MAJOR VERSIONS (6 and a `more`), 4 REMOVED, 6 ADDED, 4 UPGRADED,
// 3 RE-RESOLVED: 24 entries; 4 classes hidden
const showcaseDiff = diffFrom(
  read('vltpkg-f9956d13', 'before.json'),
  read('vltpkg-f9956d13', 'after.json'),
)
const showcase = viewerRows(showcaseDiff)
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
// 1 CHECK FIRST, 3 MAJOR VERSIONS, 7 REMOVED, 10 ADDED (6 and a
// `more`), 4 UPGRADED, then www/docs and infra/benchmark in WORKSPACES
const two = rowsOf('vltpkg-v1.0.1-v1.9.0')

const inputOf = (
  rows: ViewerRows,
  more: Partial<ViewerInput> = {},
): ViewerInput => ({
  rows,
  // the first row's detail has 10 lines, any other 2
  detailLines: entry =>
    entry.key === showcase.sections[0]?.rows[0]?.key ? 10 : 2,
  legendLines: 10,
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
    : entry.row.kind === 'workspace' ? entry.row.path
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
    ['a', 'erase', 'b', 'c', 'erase', 'd', 'e', 'f'],
    'backspace and DEL erase; ESC, zero-width and bidi characters are dropped',
  )
  t.strictSame(actionsOf('\u{1F600}', {}), [
    { type: 'char', char: '\u{1F600}' },
  ])
})

t.test('startOf', async t => {
  t.strictSame(initial, {
    all: false,
    open: new Set(),
    openMembers: new Set(),
    hidden: false,
    direct: false,
    narrowed: [],
    query: '',
    keys: 'list',
    scroll: 0,
    lookup: 'idle',
  })
  t.equal(
    startOf(showcase, false, 'done').lookup,
    'done',
    'nothing for `s` to look up',
  )
  const all = startOf(showcase, true)
  t.equal(all.all, true, '--all opens every section')
  t.equal(all.hidden, true, 'and lists the hidden rows')
  t.strictSame(
    listingOf(showcase, all).list.map(s => [
      s.key,
      s.entries.at(-1)?.kind,
    ]),
    [
      ['major', 'fewer'],
      ['removed', 'row'],
      ['added', 'row'],
      ['upgraded', 'row'],
      ['re-resolved', 'row'],
      ['workspaces', 'row'],
      ['hidden', 'row'],
    ],
  )
  t.equal(startOf(drift).hidden, true, 'every row hidden: listed')
  t.equal(startOf(check).hidden, false)
})

t.test('listingOf', async t => {
  const { list, lines, stops, at } = listingOf(showcase, initial)
  t.strictSame(
    list.map(s => s.key),
    [
      'major',
      'removed',
      'added',
      'upgraded',
      're-resolved',
      'workspaces',
    ],
    'the hidden classes are not listed',
  )
  t.equal(stops.length, 25)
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
  t.equal(at(press('G')).at, 24)
  t.equal(at(press('Gj')).at, 24)
  t.equal(at(press('Gk')).at, 23)
  t.equal(at(named({ end: true })).at, 24)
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
  t.equal(at(named({ pageDown: true }, press('G'))).at, 24)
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

/** the names of the rows a state lists, members indented */
const names = (state: State, rows: ViewerRows = showcase) =>
  listingOf(rows, state).stops.map(({ entry }) =>
    entry.kind !== 'row' ? entry.kind
    : entry.row.kind === 'transitive' ?
      `${entry.of ? '  ' : ''}${entry.row.row.name}`
    : entry.row.kind === 'member' ? `  ${entry.row.member.name}`
    : entry.row.kind === 'workspace' ? entry.row.path
    : entry.row.kind,
  )

t.test('the query', async t => {
  const open = press('/')
  t.equal(open.keys, 'query')
  t.strictSame(open.narrowed, ['query'])
  t.equal(open.query, '')
  t.strictSame(
    names(open),
    names(initial),
    'an empty query narrows nothing',
  )

  // each character narrows the list as it is typed
  t.strictSame(
    ['ya', 'yarg', 'yargs-'].map(q => names(press(`/${q}`))),
    [
      [
        'yargs',
        'yargs-parser',
        'yaml',
        'yaml',
        'folded',
        '  yargs-parser',
        '  yargs',
        'folded',
        '  volar-service-yaml',
        'folded',
        '  yargs-parser',
        '  yargs',
      ],
      [
        'yargs',
        'yargs-parser',
        'folded',
        '  yargs-parser',
        '  yargs',
        'folded',
        '  yargs-parser',
        '  yargs',
      ],
      [
        'yargs-parser',
        'folded',
        '  yargs-parser',
        'folded',
        '  yargs-parser',
      ],
    ],
  )
  t.equal(press('/YARGS').query, 'YARGS')
  t.strictSame(
    names(press('/YARGS')),
    names(press('/yargs')),
    'any case',
  )
  t.strictSame(names(press('/zzz')), [], 'nothing matches')

  // every character is text, `q` too
  const text = press('/qjaG/?dikn')
  t.equal(text.query, 'qjaG/?dikn')
  t.strictSame(
    { ...text, query: '' },
    {
      ...initial,
      cursor: at(initial).entry?.key,
      keys: 'query',
      narrowed: ['query'],
    },
    'no other key',
  )
  t.equal(
    press('/a\u{1F600}b').query,
    'a\u{1F600}b',
    'a paste lands whole',
  )
  // Backspace erases one character
  const erase = { backspace: true }
  t.equal(named(erase, press('/a\u{1F600}')).query, 'a')
  t.equal(named(erase, press('/')).query, '')
  t.equal(press('/ab\x7fc').query, 'ac', 'in one read')
  t.strictSame(
    named(erase, press('d')),
    press('d'),
    'nothing to erase in the list',
  )

  // the List's moves move its cursor while the query has the keys
  const yarg = press('/yarg')
  const down = named({ downArrow: true }, yarg)
  t.equal(at(down).at, 1)
  t.equal(down.keys, 'query')
  t.equal(at(named({ end: true }, yarg)).at, 7)
  t.equal(at(named({ tab: true }, yarg)).at, 2, 'Tab')

  // Enter keeps the query and gives the keys back to the List
  const kept = named({ return: true }, down)
  t.strictSame(kept, { ...down, keys: 'list' })
  t.equal(at(press('j', kept)).at, 2, 'j moves again')
  t.equal(press('q', kept).exit, 0, 'q quits again')
  t.strictSame(
    named({ return: true }, open),
    { ...initial, cursor: at(initial).entry?.key },
    'an empty query: nothing to keep',
  )
  // `/` again: the same query, to type more of it
  const again = press('/', kept)
  t.equal(again.keys, 'query')
  t.equal(press('s', again).query, 'yargs')

  // Esc clears it, typed or kept
  const cleared = named({ escape: true }, down)
  t.strictSame(cleared.narrowed, [])
  t.equal(cleared.keys, 'list')
  t.strictSame(
    named({ escape: true }, kept),
    { ...kept, narrowed: [], query: '', open: new Set(['major']) },
    'its row stays listed: its section opens',
  )
  t.strictSame(named({ escape: true }), initial, 'nothing to undo')
  t.strictSame(named({ leftArrow: true }), initial)
  // → keeps it, ← clears it, as Enter and Esc
  t.strictSame(named({ rightArrow: true }, down), kept, '→ keeps it')
  t.strictSame(
    named({ leftArrow: true }, down),
    cleared,
    '← clears it',
  )

  // a hidden class lists what a query finds: Enter reads it
  const cls = press('j', kept)
  t.equal(on(cls), 'folded')
  const reads = press('\r', cls)
  t.equal(reads.keys, 'detail')
  t.equal(reads.openMembers, cls.openMembers)
})

t.test('the cursor stays on its row through a narrowing', async t => {
  // ansi-styles, the second row of MAJOR VERSIONS
  const row = press('j')
  t.equal(on(row), 'ansi-styles')
  // the rows of MAJOR VERSIONS that hold `ansi`: still on it
  t.equal(on(press('/ansi', row)), 'ansi-styles')
  t.equal(at(press('/ansi', row)).at, 1)
  t.equal(
    on(named({ escape: true }, press('/ansi', row))),
    'ansi-styles',
  )
  // gone: on the first row; back on it as the query widens again
  const gone = press('/yarg', row)
  t.equal(on(gone), 'yargs')
  t.equal(on(press('\x7f\x7f\x7f\x7f', gone)), 'ansi-styles')
  t.equal(at(press('/zzz', row)).at, -1, 'no row at all')
  // Esc while it is typed: where it was
  t.strictSame(named({ escape: true }, gone), row)
  // the arrows moved it: on that row, its section opened to list it
  const moved = named({ downArrow: true }, gone)
  t.equal(on(moved), 'yargs-parser')
  const back = named({ escape: true }, moved)
  t.equal(on(back), 'yargs-parser')
  t.strictSame(back.open, new Set(['major']))
  // every section open but this one, folded by itself: it opens again
  const folded = press('/yarg\r', press('ajjjjjjjjj\rg'))
  t.strictSame(folded.open, new Set(['major']))
  const reopened = named({ escape: true }, folded)
  t.equal(on(reopened), 'yargs')
  t.strictSame(reopened.open, new Set())
  t.equal(reopened.all, true)
  // a row the kept query found, past the first rows of its section:
  // Esc while more of the query is typed lists it, as Esc in the list
  const yargs = press('/yargs\r')
  t.equal(on(yargs), 'yargs')
  const past = named({ escape: true }, press('/x', yargs))
  t.equal(on(past), 'yargs')
  t.strictSame(past, named({ escape: true }, yargs))
  t.strictSame(past.open, new Set(['major']))
  // moved by the keys to a row the query alone lists, then erased:
  // the first entry, and a query typed anew starts from it
  const typed = named({ end: true }, press('/y'))
  t.equal(on(typed), 'member')
  const erased = named({ backspace: true }, typed)
  t.equal(on(erased), 'ansi-regex')
  t.equal(on(press('a', erased)), 'ansi-regex', 'not the member')
  t.equal(
    named({ escape: true }, erased).cursor,
    undefined,
    'Esc: no row lists it, the first entry',
  )
  // Esc with nothing typed, or from a `▾ N more`: where it was
  t.strictSame(named({ escape: true }, press('/')), initial)
  t.equal(
    on(named({ escape: true }, press('/zz', press('jjjjjj')))),
    'more major',
  )
  // kept with nothing listed: its key, for what lists it again
  const nothing = press('/zz\r', press('jjjjjj'))
  t.equal(at(nothing).at, -1)
  t.equal(on(named({ escape: true }, nothing)), 'more major')
  const elsewhere = named({ escape: true }, press('d', nothing))
  t.equal(
    on(elsewhere),
    '@astrojs/check',
    'not listed: the first entry',
  )
  t.notOk('cursor' in elsewhere)
  const yargsGone = press('/x\r', press('/yargs\r'))
  t.equal(at(yargsGone).at, -1)
  t.equal(
    on(named({ escape: true }, yargsGone)),
    'yargs',
    'its row, by its key',
  )
  // kept, the row it shows; cleared, still on it
  const kept = named({ return: true }, gone)
  t.equal(on(kept), 'yargs')
  const cleared = named({ escape: true }, kept)
  t.equal(on(cleared), 'yargs')
  t.strictSame(cleared.open, new Set(['major']))
  // d: the first row; d again, where it is
  t.equal(on(press('d', row)), '@astrojs/check', 'd: gone')
  t.equal(on(press('dd', row)), '@astrojs/check', 'd again')
  t.equal(on(press('d', press('\t\t\tj'))), '@astrojs/check')
  t.equal(
    on(press('d', press('jjjjjj'))),
    '@astrojs/check',
    'from a `more` entry',
  )
  // i: the hidden rows go, and the cursor with them
  const hidden = press('iG')
  t.equal(on(hidden), 'follows')
  t.equal(on(press('i', hidden)), 'ansi-regex')
  // a: folded past the first rows, on its section's `▾ N more`
  const last = press('aGk')
  t.equal(on(last), 'yaml')
  t.equal(on(press('a', last)), 'yaml', 'a short section')
  t.equal(on(press('a', press('ajjjjjjj'))), 'more major')
  t.equal(on(press('ajjjjjjjjj')), 'fewer major')
  t.equal(
    on(press('a', press('ajjjjjjjjj'))),
    'more major',
    'from its `▴ show fewer`, as Enter',
  )
  // opened from its `▾ N more`: the first row it adds, as Enter
  const more = press('jjjjjj')
  t.equal(on(more), 'more major')
  t.equal(press('a', more).cursor, press('\r', more).cursor)
  t.equal(at(press('a', more)).at, CAP)

  // d: a transitive row gone from a section that keeps rows, and its
  // `▾ N more`: the first entry, not one of its section's
  const largest = rowsOf('vltpkg-v1.0.1-v1.9.0')
  const { stops, list } = listingOf(largest, startOf(largest))
  const added = list.findIndex(s => s.key === 'added')
  const transitive = stops.find(
    s =>
      s.section === added &&
      s.entry.kind === 'row' &&
      !s.entry.row.direct,
  )?.entry.key
  t.ok(transitive && added > 0)
  const direct = press(
    'd',
    { ...startOf(largest), cursor: transitive },
    {},
    inputOf(largest),
  )
  t.ok(
    listingOf(largest, direct).list.some(s => s.key === 'added'),
    'its section stays',
  )
  t.notOk('cursor' in direct, 'its row gone: the first entry')
  t.equal(at(direct, largest).at, 0)
  const directed: ViewerRows = {
    ...largest,
    sections: largest.sections.map(s => ({
      ...s,
      rows: s.rows.map(r => ({ ...r, direct: r.key !== transitive })),
    })),
  }
  const capped = press(
    'd',
    { ...startOf(directed), cursor: transitive },
    {},
    inputOf(directed),
  )
  t.ok(
    listingOf(directed, capped).stops.some(
      s => s.entry.kind === 'more' && s.entry.section === 'added',
    ),
    'its section keeps its `▾ N more`',
  )
  t.notOk('cursor' in capped, 'not folded: gone')

  // a member of a family, and of a hidden class
  const vi = inputOf(families)
  const fam = press('jjjjjjj\rj', startOf(families), {}, vi)
  t.equal(at(fam, families).entry?.kind, 'row')
  const member = at(fam, families).entry?.key
  const found = press('/e\r', fam, {}, vi)
  t.equal(
    at(found, families).entry?.key,
    member,
    'listed while found',
  )
  const again = press('/', found, {}, vi)
  t.equal(
    at(named({ escape: true }, again, vi), families).entry?.key,
    member,
    'and when the query clears',
  )
  // found in a hidden class: gone with the query, `i` off
  const one = press('/yarg\rjjj')
  t.equal(on(one), 'member')
  t.equal(on(named({ escape: true }, one)), 'ansi-regex')
  // with `i` on, its class lists it
  const shown = named({ escape: true }, press('i/yarg\rjjj'))
  t.equal(on(shown), 'member')
  t.equal(shown.openMembers.size, 1)
})

t.test('d, i and a', async t => {
  // direct only: the one direct dependency
  const direct = press('d')
  t.equal(direct.direct, true)
  t.strictSame(names(direct), ['direct'])
  t.equal(press('dd').direct, false)
  t.strictSame(
    named({ escape: true }, direct),
    direct,
    'Esc: a switch',
  )

  // the hidden rows
  const hidden = press('i')
  t.equal(hidden.hidden, true)
  t.equal(listingOf(showcase, hidden).list.at(-1)?.key, 'hidden')
  t.equal(press('ii').hidden, false)
  t.strictSame(named({ escape: true }, hidden), hidden)

  // every section open, then all folded back
  const all = press('a')
  t.equal(all.all, true)
  t.equal(names(all).length, 28, 'MAJOR VERSIONS lists all 9')
  t.equal(names(all).at(9), 'fewer')
  t.equal(names(press('aa')).length, names(initial).length)
  t.strictSame(named({ escape: true }, all), all)
  // a section opened by itself folds with the rest, and opens again
  const one = press('jjjjjj\r')
  t.strictSame(one.open, new Set(['major']))
  t.strictSame(press('a', one).open, new Set(), 'all open')
  t.equal(names(press('aa', one)).length, names(initial).length)
  // with every section open, `▴ show fewer` folds one
  const fold = press('jjjjjjjjj\r', all)
  t.equal(on(fold), 'more major')
  t.strictSame(fold.open, new Set(['major']))

  // narrowings combine
  t.strictSame(names(press('d/astro')), ['direct'])
  t.strictSame(names(press('d/yarg')), [])
  t.strictSame(names(press('/astro\rd')), ['direct'])
  // and the List's switches say what it lists
  t.strictSame(switchesOf(press('/yarg\rdia')), {
    hidden: true,
    all: true,
    open: new Set(),
    openMembers: new Set(),
    direct: true,
    query: 'yarg',
    workspace: undefined,
  })
})

t.test('the legend', async t => {
  const legend = press('?')
  t.equal(legend.legend, 0)
  t.strictSame(press('??'), initial, '? closes it')
  t.strictSame(named({ escape: true }, legend), initial, 'Esc too')
  t.strictSame(named({ leftArrow: true }, legend), initial, '← too')
  t.equal(press('q', legend).exit, 0)
  t.equal(press('\x03', legend).exit, 130)
  // 10 lines, 3 on the screen
  t.equal(press('j', legend).legend, 1)
  t.equal(at(press('j', legend)).at, 0, 'the cursor stays')
  t.equal(press('G', legend).legend, 7)
  t.equal(press('Gk', legend).legend, 6)
  t.equal(named({ pageDown: true }, legend).legend, 3)
  t.equal(named({ home: true }, press('G', legend)).legend, 0)
  // a resize that leaves it past its last line
  const tall = inputOf(showcase, { height: 8 })
  t.equal(press('k', press('G', legend), {}, tall).legend, 1)
  for (const key of ['\r', '\t', '/', 'x', 'd', 'i', 'a', 'n']) {
    t.strictSame(press(key, legend), legend, JSON.stringify(key))
  }
  t.equal(press('/?').legend, undefined, 'in the query, text')
})

t.test('Esc undoes one thing, the latest first', async t => {
  // a query kept, the detail of its first row, the legend over it
  const all = press('/yarg\r\r?')
  t.equal(all.legend, 0)
  t.equal(all.keys, 'detail')
  t.equal(all.query, 'yarg')
  const esc = { escape: true }
  const one = named(esc, all)
  t.equal(one.legend, undefined, 'the legend')
  t.equal(one.keys, 'detail')
  const two = named(esc, one)
  t.equal(two.keys, 'list', 'the detail')
  t.equal(two.query, 'yarg')
  const three = named(esc, two)
  t.strictSame(three.narrowed, [], 'the query')
  t.strictSame(named(esc, three), three, 'nothing more')
  // the switches stay
  t.equal(named(esc, named(esc, press('di/x\r'))).direct, true)
})

t.test('a workspace narrows the list', async t => {
  const vi = inputOf(two)
  const start = startOf(two)
  const p = (text: string, state = start) =>
    press(text, state, {}, vi)
  const key = (k: KeyInput, state: State) => named(k, state, vi)
  const esc = { escape: true }
  const docs = p('Gk')
  t.equal(on(docs, two), 'www/docs')
  t.equal(on(p('G'), two), 'infra/benchmark')

  // Enter: the rows that land in it, and the checks
  const narrowed = key({ return: true }, docs)
  t.strictSame(narrowed.narrowed, ['workspace'])
  t.equal(
    narrowed.workspace,
    JSON.stringify(['workspace', 'www/docs']),
  )
  t.equal(narrowed.cursor, undefined, 'on the first entry')
  t.equal(switchesOf(narrowed).workspace, narrowed.workspace)
  const { list } = listingOf(two, narrowed)
  t.strictSame(
    list.map(s => [s.key, s.count]),
    [
      ['check', 1],
      ['removed', 7],
      ['added', 8],
      ['upgraded', 2],
    ],
    'no WORKSPACES, no MAJOR VERSIONS',
  )
  t.ok(
    list.every(
      s =>
        s.key === 'check' ||
        s.rows.every(r => r.workspaces.includes(3)),
    ),
    'each lands in www/docs',
  )
  t.strictSame(key({ rightArrow: true }, docs), narrowed, '→ too')

  // Esc: out of it, back on its row
  t.strictSame(key(esc, narrowed), docs)
  t.strictSame(key({ leftArrow: true }, narrowed), docs, '← too')
  // moved in it: on the row it is on, its section opened to list it
  const moved = key({ return: true }, p('jjjjjjjjjjjjjj', narrowed))
  t.equal(on(moved, two), 'esbuild')
  t.strictSame(moved.open, new Set(['added']))
  const out = key(esc, moved)
  t.strictSame(out.narrowed, [])
  t.equal(out.workspace, undefined)
  t.equal(on(out, two), 'esbuild')
  t.equal(at(out, two).at, 17)

  // a query on top: Esc clears it, then leaves the workspace
  const cookie = p('/cook\r', narrowed)
  t.strictSame(cookie.narrowed, ['workspace', 'query'])
  t.strictSame(names(cookie, two), ['cookie', 'cookie'])
  const one = key(esc, cookie)
  t.strictSame(one.narrowed, ['workspace'])
  t.equal(one.query, '')
  t.equal(on(one, two), 'cookie')
  t.strictSame(names(one, two), names(narrowed, two))
  const none = key(esc, one)
  t.strictSame(none.narrowed, [])
  t.equal(on(none, two), 'cookie')
  // the legend, the detail, the query, the workspace: the latest first
  const four = p('/cook\r\r?', narrowed)
  t.equal(four.legend, 0)
  t.equal(four.keys, 'detail')
  const undo = [1, 2, 3, 4].map(n =>
    Array.from({ length: n }).reduce<State>(s => key(esc, s), four),
  )
  t.strictSame(
    undo.map(s => [
      s.legend !== undefined,
      s.keys,
      s.narrowed.join(' '),
    ]),
    [
      [false, 'detail', 'workspace query'],
      [false, 'list', 'workspace query'],
      [false, 'list', 'workspace'],
      [false, 'list', ''],
    ],
  )

  // a workspace a kept query lists by its path: the query found it,
  // so Enter narrows to it without the query
  const www = p('/www\r')
  t.strictSame(names(www, two), ['www/docs'], 'its path')
  t.strictSame(names(p('/root\r'), two), [], 'no row lands in root')
  const found = key({ return: true }, www)
  t.strictSame(found.narrowed, ['workspace'])
  t.equal(found.query, '')
  t.strictSame(names(found, two), names(narrowed, two), 'its rows')
  t.strictSame(key(esc, found).narrowed, [])
  t.equal(on(key(esc, found), two), 'www/docs')
  // a query typed in it narrows it further
  t.strictSame(p('/cook\r', found).narrowed, ['workspace', 'query'])

  // d: its direct dependencies; Esc leaves the workspace, not d
  const direct = p('d', narrowed)
  t.strictSame(
    listingOf(two, direct).stops.map(s =>
      on({ ...direct, cursor: s.entry.key }, two),
    ),
    [
      'check',
      '@astrojs/vercel',
      '@radix-ui/react-scroll-area',
      'astro',
      'fumadocs-mdx',
      'radix-ui',
      'shadcn',
    ],
  )
  const left = key(esc, direct)
  t.equal(left.direct, true)
  t.strictSame(left.narrowed, [])
  t.ok(
    !listingOf(two, p('d')).list.some(s => s.key === 'workspaces'),
    'direct only: no WORKSPACES',
  )
  // i: a hidden class lands in no workspace
  t.strictSame(names(p('i', narrowed), two), names(narrowed, two))

  // in a workspace's detail, Enter narrows the list to it too
  const detail = p('Gkk\r')
  t.equal(detail.keys, 'detail')
  t.strictSame(key({ return: true }, detail), detail, 'a package')
  const read = p('n', detail)
  t.equal(on(read, two), 'www/docs')
  t.equal(read.keys, 'detail')
  t.strictSame(key({ return: true }, read), narrowed)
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
  t.equal(press('?', detail).legend, 0, '? opens the legend over it')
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

t.test('the lookup of advisories behind s', async t => {
  const cve = (
    name: string,
    version: string,
    severity: LockfileDiffTypes.Advisory['severity'] = 'high',
  ): LockfileDiffTypes.Advisory => ({
    name,
    version,
    id: `CVE-${name}`,
    type: 'cve',
    severity,
  })
  /** the rows once a lookup returned what it brings in */
  const lookup = (
    introduced: LockfileDiffTypes.Advisory[],
    status: LockfileDiffTypes.Advisories['status'] = 'complete',
    rows = showcase,
    diff = showcaseDiff,
  ) =>
    withAdvisories(rows, diff, {
      status,
      checked: 17,
      unchecked: [],
      introduced,
      fixed: [],
      carried: 0,
    })
  // SECURITY first
  const advised = lookup([
    cve('yaml', '2.9.0'),
    cve('ansi-regex', '6.3.0'),
  ])
  t.equal(advised.sections[0]?.key, 'security')
  const looked = (
    lookup: 'done' | 'failed',
    rows: ViewerRows = advised,
  ): Action => ({ type: 'looked', lookup, rows })
  /** the state once a lookup returned, and the row it is on then */
  const back = (
    state: State,
    lookup: 'done' | 'failed' = 'done',
    rows: ViewerRows = advised,
  ) => {
    const next = reduce(state, looked(lookup, rows), input)
    return { next, on: at(next, rows).entry?.key }
  }
  const escape = { escape: true }

  const running = press('s')
  t.equal(running.lookup, 'running')
  t.strictSame(press('s', running), running, 'one at a time')

  // never moved: on the row it was shown on, not the first of SECURITY
  const first = at(initial).entry?.key
  const done = back(running)
  t.equal(done.next.lookup, 'done')
  t.equal(done.on, first)
  t.equal(on(done.next, advised), 'ansi-regex')
  t.equal(done.next.cursor, undefined, 'still never moved')
  t.strictSame(press('s', done.next), done.next, 'once it completed')
  // the pin holds until the cursor moves or the List changes
  const advisedInput = inputOf(advised)
  t.strictSame(
    named({ escape: true }, press('?', done.next), advisedInput),
    done.next,
  )
  const down = press('j', done.next, {}, advisedInput)
  t.equal(at(down, advised).entry?.key, at(press('j')).entry?.key)
  t.equal(down.pin, undefined)
  t.equal(press('i', done.next, {}, advisedInput).pin, undefined)
  t.equal(
    on(press('i', done.next, {}, advisedInput), advised),
    'ansi-regex',
  )

  // moved, then a lookup
  const moved = press('jjjjjjjjjs')
  t.equal(at(moved).at, 9)
  t.equal(back(moved).on, at(moved).entry?.key)
  t.strictSame(back(moved).next, { ...moved, lookup: 'done' })

  // every other key works while it runs: a move, a query
  const busy = press('jj/yaml', running)
  t.equal(busy.lookup, 'running')
  t.equal(busy.query, 'yaml')
  t.equal(busy.keys, 'query')
  const found = back(busy)
  t.equal(found.next.query, 'yaml', 'the query stays')
  t.equal(found.next.keys, 'query')
  t.equal(found.on, at(busy).entry?.key)
  t.equal(at(press('jjj', running)).at, 3)
  t.equal(press('d', running).direct, true)

  // what Esc goes back to is kept: the row a query hides
  const hid = press('jjj/yaml', running)
  const hidden = at(press('jjj', running)).entry?.key
  t.not(at(hid).entry?.key, hidden, 'the query hides its row')
  const hidBack = back(hid).next
  t.equal(at(hidBack, advised).entry?.key, at(hid).entry?.key)
  t.equal(
    at(named(escape, hidBack, advisedInput), advised).entry?.key,
    hidden,
    'Esc: back on the row the query hid',
  )
  t.equal(named(escape, hidBack, advisedInput).pin, undefined)

  // and a workspace it was never moved in
  const wsDiff = diffFrom(
    read('workspaces', 'before.json'),
    read('workspaces', 'ws-added.json'),
  )
  const ws = viewerRows(wsDiff)
  const wsInput = inputOf(ws)
  const inWs = press('sj\r', startOf(ws), {}, wsInput)
  t.equal(inWs.workspace, '["workspace","packages/c"]')
  t.equal(inWs.cursor, undefined)
  const wsLooked = lookup([], 'complete', ws, wsDiff)
  const wsBack = reduce(inWs, looked('done', wsLooked), wsInput)
  t.equal(wsBack.cursor, undefined)
  t.equal(
    at(named(escape, wsBack, inputOf(wsLooked)), wsLooked).entry?.key,
    '["workspace","packages/c"]',
    "Esc: back on the workspace's row",
  )

  // one that failed or timed out: `s` asks again
  const failed = back(running, 'failed').next
  t.equal(failed.lookup, 'failed')
  const again = press('s', failed)
  t.equal(again.lookup, 'running')
  t.equal(back(again).next.lookup, 'done')

  // a row of SECURITY a second lookup folds: on its `▾ N more`; one it
  // drops: on the first entry
  const timedOut = lookup([cve('yaml', '2.9.0', 'low')], 'timeout')
  const onYaml = press(
    'gs',
    reduce(running, looked('failed', timedOut), input),
    {},
    inputOf(timedOut),
  )
  t.equal(
    at(onYaml, timedOut).entry?.key,
    '["check","advisory","yaml","2.9.0"]',
  )
  t.equal(onYaml.lookup, 'running')
  const worse = lookup([
    cve('yaml', '2.9.0', 'low'),
    ...[
      'ansi-regex',
      'ansi-styles',
      'cliui',
      'emoji-regex',
      'string-width',
      'strip-ansi',
      'wrap-ansi',
    ].map(name => cve(name, '9.9.9')),
  ])
  // seven are listed whole
  t.equal(worse.sections[0]?.rows.length, CAP + 2)
  const folded = reduce(
    onYaml,
    looked('done', worse),
    inputOf(timedOut),
  )
  t.equal(on(folded, worse), 'more security')
  t.equal(folded.pin, undefined)
  const gone = reduce(
    onYaml,
    looked('done', lookup([])),
    inputOf(timedOut),
  )
  t.equal(gone.cursor, undefined)
  t.equal(on(gone, lookup([])), 'ansi-regex')
  // never moved, on such a row: pinned to its `▾ N more`
  const firstFolded = reduce(
    { ...onYaml, cursor: undefined },
    looked('done', worse),
    inputOf(timedOut),
  )
  t.equal(firstFolded.cursor, undefined)
  t.equal(on(firstFolded, worse), 'more security')

  // what returns when none runs, or once the viewer closed, is ignored
  t.strictSame(reduce(initial, looked('done'), input), initial)
  const closed = press('\x03', running)
  t.equal(closed.exit, 130, 'Ctrl+C while it runs')
  t.strictSame(reduce(closed, looked('done'), input), closed)
  t.equal(press('q', running).exit, 0)

  // nothing listed: no cursor to pin
  const none: State = { ...startOf(empty), lookup: 'running' }
  t.strictSame(reduce(none, looked('done', empty), inputOf(empty)), {
    ...none,
    lookup: 'done',
  })
  // nothing listed once it returned: nothing pinned
  const only: State = {
    ...startOf(advised),
    direct: true,
    query: 'yaml',
    narrowed: ['query'],
    lookup: 'running',
  }
  t.equal(listingOf(advised, only).stops.length, 1)
  t.equal(listingOf(showcase, only).stops.length, 0)
  for (const cursor of [undefined, 'gone']) {
    t.strictSame(
      reduce(
        { ...only, cursor },
        looked('done', showcase),
        inputOf(advised),
      ),
      { ...only, cursor, lookup: 'done' },
    )
  }

  // `s` is a key of the List: text in the query, nothing elsewhere
  const detail = press('\r')
  t.strictSame(press('s', detail), detail, 'the detail')
  t.equal(press('/s').query, 's')
  t.equal(press('/s').lookup, 'idle')
  const legend = press('?')
  t.strictSame(press('s', legend), legend, 'the legend')
  // with --audit, or no lookup to make
  const audited = startOf(showcase, false, 'done')
  t.strictSame(press('s', audited), audited)
})

t.test('exit', async t => {
  t.equal(press('q').exit, 0)
  const ctrlC = { ctrl: true }
  t.equal(press('c', initial, ctrlC).exit, 130)
  t.equal(
    press('c', press('/ab'), ctrlC).exit,
    130,
    'in the query too',
  )
  t.equal(press('\x03', press('\r')).exit, 130, 'in the detail')
  t.equal(press('\x03', press('/react')).exit, 130)
  t.equal(press('q', press('\r')).exit, 0, 'in the detail')
  t.equal(
    press('q', press('/react')).exit,
    undefined,
    'text in the query',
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
    // a character of a query, then Backspace: each lists again
    state = reduce(state, { type: 'char', char: '/' }, vi)
    const typed: number[] = []
    for (const char of 'aeiouaeiou') {
      for (const action of [
        { type: 'char', char },
        { type: 'key', key: 'erase' },
      ] as const) {
        const start = performance.now()
        state = reduce(state, action, vi)
        listingOf(rows, state)
        typed.push(performance.now() - start)
      }
    }
    t.equal(state.query, '')
    const slow = typed.sort((a, b) => a - b)[10] ?? 0
    t.ok(slow < 16, `${name}: ${slow.toFixed(2)} ms a character`)
  }
})

t.test('the List is laid out again only when it changes', async t => {
  const first = listingOf(showcase, initial)
  const moved = listingOf(showcase, press('jj'))
  t.equal(moved.list, first.list, 'a move: the same')
  t.equal(moved.at, 2)
  const direct = listingOf(showcase, press('d'))
  t.not(direct.list, first.list, 'a switch: again')
  t.strictSame(listingOf(showcase, initial).list, first.list)
  t.strictSame(
    listingOf(showcase, { ...initial, open: new Set() }).list,
    first.list,
    'an equal set: again, alike',
  )
})
