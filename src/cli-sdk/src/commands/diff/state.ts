import type { TextDocument } from './text.ts'

/** A screen of the viewer; `entry` indexes the names Search ranks. */
export type Screen =
  | { name: 'list' }
  | { name: 'search'; query: string; cursor: number }
  | { name: 'package'; entry: number; top: number }

export type State = {
  /** the List first, the shown screen last; Esc pops one */
  stack: Screen[]
  /** the List's row, over the rows of every section */
  cursor: number
  /** the line of the cursor row's open fold it is on, from 1; 0 on the row */
  member: number
  /** List rows whose fold is open */
  expanded: readonly number[]
  /** every fold open, as `--all` */
  all: boolean
  /** set when the viewer closes, to this exit code */
  exit?: 0 | 130
}

export type Action =
  | {
      type: 'key'
      key:
        | 'up'
        | 'down'
        | 'pageUp'
        | 'pageDown'
        | 'home'
        | 'end'
        | 'enter'
        | 'escape'
        | 'erase'
        | 'interrupt'
    }
  | { type: 'char'; char: string }

type KeyName = Extract<Action, { type: 'key' }>['key']

export type ViewerInput = {
  /** the text document, built with `{ all: state.all }` */
  doc: TextDocument
  /** the name of each package entry */
  names: readonly string[]
  /** how many lines the Package screen of an entry has */
  packageLines: (entry: number) => number
  /** how many rows fit on the screen */
  height: number
}

/** the fields of Ink's `Key` the viewer reads */
export type KeyInput = Partial<
  Record<
    | 'upArrow'
    | 'downArrow'
    | 'pageUp'
    | 'pageDown'
    | 'home'
    | 'end'
    | 'return'
    | 'escape'
    | 'backspace'
    | 'delete'
    | 'ctrl',
    boolean
  >
>

export const initialState: State = {
  stack: [{ name: 'list' }],
  cursor: 0,
  member: 0,
  expanded: [],
  all: false,
}

const keyAction = (key: KeyName): Action => ({ type: 'key', key })

/**
 * The actions of one read of the terminal. Ink sets a named key only
 * when the read is that one key; anything else is walked character by
 * character, so keys that arrive together all count.
 */
export const actionsOf = (input: string, key: KeyInput): Action[] => {
  const named: KeyName | undefined =
    key.upArrow ? 'up'
    : key.downArrow ? 'down'
    : key.pageUp ? 'pageUp'
    : key.pageDown ? 'pageDown'
    : key.home ? 'home'
    : key.end ? 'end'
    : key.return ? 'enter'
    : key.escape ? 'escape'
    : key.backspace || key.delete ? 'erase'
    : undefined
  if (named) return [keyAction(named)]
  // Ink passes Ctrl+letter as the bare letter
  if (key.ctrl) return input === 'c' ? [keyAction('interrupt')] : []
  return Array.from(input).flatMap((char): Action[] =>
    char === '\r' ? [keyAction('enter')]
    : char === '\x03' ? [keyAction('interrupt')]
    : /[\p{Cc}\p{Cf}]/u.test(char) ? []
    : [{ type: 'char', char }],
  )
}

/**
 * The indexes of the names that hold `query`: exact match, then
 * prefix, then prefix of the part after the last `/`, then the rest;
 * ties in code-unit order of the name, then by index.
 */
export const searchRows = (
  names: readonly string[],
  query: string,
): number[] => {
  const q = query.toLowerCase()
  const rank = (name: string) => {
    const n = name.toLowerCase()
    return (
      n === q ? 0
      : n.startsWith(q) ? 1
      : n.slice(n.lastIndexOf('/') + 1).startsWith(q) ? 2
      : n.includes(q) ? 3
      : 4
    )
  }
  return names
    .map((name, i) => ({ name, i, rank: rank(name) }))
    .filter(h => h.rank < 4)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (a.name < b.name ? -1
        : a.name > b.name ? 1
        : 0),
    )
    .map(h => h.i)
}

const aliases: Record<string, KeyName> = {
  j: 'down',
  k: 'up',
  g: 'home',
  G: 'end',
}

/** where a move takes a cursor at `at` of `0..last` */
const step = (
  move: string,
  at: number,
  last: number,
  height: number,
) =>
  Math.max(
    0,
    Math.min(
      last,
      move === 'down' ? at + 1
      : move === 'up' ? at - 1
      : move === 'pageDown' ? at + height
      : move === 'pageUp' ? at - height
      : move === 'home' ? 0
      : last,
    ),
  )

const moves = new Set([
  'up',
  'down',
  'pageUp',
  'pageDown',
  'home',
  'end',
])

/** The state after one action. Pure, never throws. */
export const reduce = (
  state: State,
  action: Action,
  { doc, names, packageLines, height }: ViewerInput,
): State => {
  if (state.exit !== undefined) return state
  const rows = doc.sections.flatMap(s => s.rows)
  const cursor = Math.min(state.cursor, Math.max(0, rows.length - 1))
  /** how many member lines a row shows */
  const opened = (row: number) =>
    state.all || state.expanded.includes(row) ?
      (rows[row]?.members?.length ?? 0)
    : 0
  const now = {
    ...state,
    cursor,
    member: Math.min(state.member, opened(cursor)),
  }
  const { stack } = now
  const screen = stack[stack.length - 1]
  const show = (shown: Screen): State => ({
    ...now,
    stack: [...stack.slice(0, -1), shown],
  })
  const push = (shown: Screen): State => ({
    ...now,
    stack: [...stack, shown],
  })
  const name =
    action.type === 'key' ?
      action.key
    : (aliases[action.char] ?? action.char)
  if (name === 'interrupt') return { ...now, exit: 130 }

  // in the Search box every character is text
  if (screen?.name === 'search') {
    if (action.type === 'char') {
      const query = screen.query + action.char
      return show({ ...screen, query, cursor: 0 })
    }
    if (name === 'erase') {
      const query = Array.from(screen.query).slice(0, -1).join('')
      return show({ ...screen, query, cursor: 0 })
    }
  }

  if (name === 'q') return { ...now, exit: 0 }
  if (name === 'a') return { ...now, all: !now.all, member: 0 }
  if (name === '/')
    return push({ name: 'search', query: '', cursor: 0 })
  if (name === 'escape') {
    return stack.length > 1 ?
        { ...now, stack: stack.slice(0, -1) }
      : now
  }
  if (name === 'enter') {
    if (screen?.name === 'search') {
      const entry = searchRows(names, screen.query)[screen.cursor]
      return entry === undefined ? now : (
          push({ name: 'package', entry, top: 0 })
        )
    }
    if (
      screen?.name === 'package' ||
      !rows[cursor]?.members ||
      now.all
    ) {
      return now
    }
    const expanded =
      now.expanded.includes(cursor) ?
        now.expanded.filter(i => i !== cursor)
      : [...now.expanded, cursor]
    return { ...now, expanded, member: 0 }
  }

  if (!moves.has(name)) return now
  if (screen?.name === 'search') {
    const last = searchRows(names, screen.query).length - 1
    return show({
      ...screen,
      cursor: step(name, screen.cursor, last, height),
    })
  }
  if (screen?.name === 'package') {
    const last = packageLines(screen.entry) - height
    return show({
      ...screen,
      top: step(name, screen.top, last, height),
    })
  }
  // the cursor stops on each line of an open fold
  const lines = rows.flatMap((_, row) =>
    Array.from({ length: 1 + opened(row) }, (_, member) => ({
      row,
      member,
    })),
  )
  const at = lines.findIndex(
    l => l.row === cursor && l.member === now.member,
  )
  const { row = 0, member = 0 } =
    lines[step(name, at, lines.length - 1, height)] ?? {}
  return { ...now, cursor: row, member }
}
