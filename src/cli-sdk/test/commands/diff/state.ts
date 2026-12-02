import t from 'tap'
import {
  actionsOf,
  initialState,
  reduce,
  searchRows,
} from '../../../src/commands/diff/state.ts'
import type {
  Action,
  KeyInput,
  State,
  ViewerInput,
} from '../../../src/commands/diff/state.ts'
import type {
  TextDocument,
  TextRow,
} from '../../../src/commands/diff/text.ts'

const row = (text: string, more: Partial<TextRow> = {}): TextRow => ({
  cells: [text],
  ...more,
})

// seven rows over three sections
const doc: TextDocument = {
  header: ['vlt-lock.json  a → b', '2 packages changed', '7 records'],
  sections: [
    {
      title: 'Check first',
      rows: [row('c0'), row('c1', { members: ['x', 'y'] })],
    },
    {
      title: 'Direct dependencies',
      rows: [row('d0', { sub: ['under d0'] }), row('d1'), row('d2')],
    },
    { title: 'Transitive', rows: [row('t0'), row('t1')] },
  ],
}

const names = ['react', '@rollup/rollup-x', 'b', 'a']

const input: ViewerInput = {
  doc,
  names,
  packageLines: entry => (entry === 0 ? 10 : 2),
  height: 3,
}

const run = (
  state: State,
  actions: Action[],
  vi: ViewerInput = input,
): State => actions.reduce((s, a) => reduce(s, a, vi), state)

/** one read of the terminal */
const press = (
  text: string,
  state: State = initialState,
  key: KeyInput = {},
  vi: ViewerInput = input,
) => run(state, actionsOf(text, key), vi)

const named = (key: KeyInput, state: State = initialState) =>
  press('', state, key)

const shown = (state: State) => state.stack[state.stack.length - 1]

t.test('actionsOf', async t => {
  t.strictSame(
    actionsOf('jjjjj', {}),
    Array.from('jjjjj', char => ({ type: 'char', char })),
  )
  t.equal(press('jjjjj').cursor, 5, 'one read moves five rows')
  t.strictSame(actionsOf('jj\r', {}).at(-1), {
    type: 'key',
    key: 'enter',
  })
  const interrupt = { type: 'key', key: 'interrupt' }
  t.strictSame(actionsOf('j\x03k', {}), [
    { type: 'char', char: 'j' },
    interrupt,
    { type: 'char', char: 'k' },
  ])
  t.strictSame(actionsOf('c', { ctrl: true }), [interrupt])
  t.strictSame(actionsOf('a', { ctrl: true }), [], 'other Ctrl keys')

  const keys: [keyof KeyInput, string][] = [
    ['upArrow', 'up'],
    ['downArrow', 'down'],
    ['pageUp', 'pageUp'],
    ['pageDown', 'pageDown'],
    ['home', 'home'],
    ['end', 'end'],
    ['return', 'enter'],
    ['escape', 'escape'],
    ['backspace', 'erase'],
    ['delete', 'erase'],
  ]
  for (const [field, key] of keys) {
    t.strictSame(actionsOf('', { [field]: true }), [
      { type: 'key', key },
    ])
  }
  t.strictSame(actionsOf('\r', { return: true }), [
    { type: 'key', key: 'enter' },
  ])

  t.strictSame(
    actionsOf('a\tb\x1bc\x7fd\u200be\u202ef', {}).map(a =>
      a.type === 'char' ? a.char : a.key,
    ),
    ['a', 'b', 'c', 'd', 'e', 'f'],
    'tab, ESC, DEL, zero-width and bidi characters are dropped',
  )
  t.strictSame(actionsOf('\u{1F600}', {}), [
    { type: 'char', char: '\u{1F600}' },
  ])
})

t.test('list', async t => {
  t.equal(press('k').cursor, 0)
  t.equal(named({ upArrow: true }).cursor, 0)
  t.equal(named({ downArrow: true }).cursor, 1)
  t.equal(press('jjjjjjjjj').cursor, 6, 'rows of every section')
  t.equal(
    press('G').cursor,
    6,
    'titles and header lines are not stops',
  )
  t.equal(press('Gk').cursor, 5)

  const down = named({ pageDown: true })
  t.equal(down.cursor, 3)
  t.equal(named({ pageDown: true }, down).cursor, 6)
  t.equal(named({ pageUp: true }, press('G')).cursor, 3)
  t.equal(named({ pageUp: true }, down).cursor, 0)
  t.equal(named({ end: true }).cursor, 6)
  t.equal(named({ home: true }, down).cursor, 0)
  t.equal(press('g', down).cursor, 0)

  const empty: ViewerInput = {
    ...input,
    doc: { header: ['No changes.'], sections: [] },
  }
  t.equal(press('jG', initialState, {}, empty).cursor, 0)
  t.equal(press('ajG', initialState, {}, empty).cursor, 0)
  t.strictSame(press('\r', initialState, {}, empty), initialState)
  t.strictSame(named({ backspace: true }), initialState)
  t.strictSame(press('x'), initialState, 'other characters')
})

t.test('folds', async t => {
  const open = press('j\r')
  t.strictSame(open.expanded, [1])
  t.strictSame(press('\r', open).expanded, [])
  t.strictSame(press('\r'), initialState, 'a row with no members')
  const all = press('aj\r')
  t.equal(all.all, true)
  t.strictSame(all.expanded, [], 'every fold is open already')
  t.equal(press('aa').all, false)

  // the cursor stops on each member line of an open fold
  const at = (s: State) => [s.cursor, s.member]
  t.strictSame(at(press('j', open)), [1, 1])
  t.strictSame(at(press('jjj', open)), [2, 0])
  t.strictSame(at(press('jjjk', open)), [1, 2])
  t.strictSame(at(press('G', open)), [6, 0])
  t.strictSame(at(named({ pageDown: true }, open)), [2, 0])
  t.strictSame(at(press('ajj')), [1, 1], 'with every fold open')
  t.strictSame(at(press('ajja')), [1, 0])
  const closed = press('jj\r', open)
  t.strictSame(
    at(closed),
    [1, 0],
    'Enter on a member closes its fold',
  )
  t.strictSame(closed.expanded, [])
  t.strictSame(
    at(press('x', { ...open, member: 5 })),
    [1, 2],
    'no further than the last member',
  )

  // `--all` adds rows: the next document is shorter
  const long: ViewerInput = {
    ...input,
    doc: {
      ...doc,
      sections: [
        ...doc.sections,
        { title: 'More', rows: [row('m0'), row('m1')] },
      ],
    },
  }
  const end = press('aGa', initialState, {}, long)
  t.equal(end.cursor, 8)
  t.equal(end.all, false)
  t.equal(press('x', end).cursor, 6)
  t.equal(press('k', end).cursor, 5)
})

t.test('search', async t => {
  t.strictSame(press('/').stack, [
    { name: 'list' },
    { name: 'search', query: '', cursor: 0 },
  ])
  const typed = press('/qjaG/')
  t.strictSame(shown(typed), {
    name: 'search',
    query: 'qjaG/',
    cursor: 0,
  })
  t.equal(typed.exit, undefined)
  t.equal(typed.all, false)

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

  const pkg = named({ return: true }, hits)
  t.strictSame(shown(pkg), { name: 'package', entry: 3, top: 0 })
  t.strictSame(shown(named({ return: true }, press('/react'))), {
    name: 'package',
    entry: 0,
    top: 0,
  })
  const none = press('/zz')
  t.strictSame(named({ return: true }, none), none, 'no hits')

  t.strictSame(shown(named({ escape: true }, pkg)), shown(hits))
  t.strictSame(shown(named({ escape: true }, press('/react\r'))), {
    name: 'search',
    query: 'react',
    cursor: 0,
  })

  const list = press('j\rjjj/x')
  const back = named({ escape: true }, list)
  t.strictSame(back.stack, [{ name: 'list' }])
  t.equal(back.cursor, 2)
  t.strictSame(back.expanded, [1])
  t.strictSame(named({ escape: true }), initialState)
})

t.test('package', async t => {
  const pkg = press('/react\r')
  const top = (state: State) => {
    const s = shown(state)
    return s?.name === 'package' ? s.top : -1
  }
  t.equal(top(pkg), 0)
  t.equal(top(press('j', pkg)), 1)
  t.equal(top(press('jk', pkg)), 0)
  t.equal(top(press('k', pkg)), 0)
  const down = named({ pageDown: true }, pkg)
  t.equal(top(down), 3)
  t.equal(top(named({ pageDown: true }, down)), 6)
  t.equal(top(press('G', pkg)), 7, '10 lines, 3 on the screen')
  t.equal(top(named({ pageUp: true }, press('G', pkg))), 4)
  t.equal(top(named({ end: true }, pkg)), 7)
  t.equal(top(named({ home: true }, down)), 0)
  t.equal(top(press('g', down)), 0)
  t.equal(
    top(press('G', press('/b\r'))),
    0,
    'shorter than the screen',
  )
  t.strictSame(named({ return: true }, pkg), pkg)

  const again = press('/', pkg)
  t.equal(again.stack.length, 4)
  t.strictSame(shown(again), { name: 'search', query: '', cursor: 0 })
})

t.test('exit', async t => {
  t.equal(press('q').exit, 0)
  const ctrlC = { ctrl: true }
  t.equal(press('c', initialState, ctrlC).exit, 130)
  t.equal(press('c', press('/ab'), ctrlC).exit, 130, 'in the box too')
  t.equal(press('\x03', press('/react\r')).exit, 130)
  t.equal(press('\x03', press('/react')).exit, 130)

  const quit = press('jjq')
  t.equal(quit.cursor, 2)
  t.equal(quit.exit, 0)
  const done = press('q')
  t.equal(press('j/', done), done, 'nothing after exit')
  t.equal(press('c', done, ctrlC), done)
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
