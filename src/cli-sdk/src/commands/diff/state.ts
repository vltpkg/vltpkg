import { CAP, listOf } from './sections.ts'
import type {
  Entry,
  Listed,
  SectionKey,
  ViewerRow,
  ViewerRows,
} from './sections.ts'

/** A screen of the viewer; `entry` indexes the names Search ranks. */
export type Screen =
  | { name: 'list' }
  | { name: 'search'; query: string; cursor: number }
  | { name: 'package'; entry: number; top: number }

export type State = {
  /** the List first, the shown screen last; Esc pops one */
  stack: Screen[]
  /**
   * The key of the List's entry the cursor is on. When that entry is
   * not listed, or none was chosen yet, the cursor is on the first one.
   */
  cursor?: string
  /** the sections listed past their first rows */
  open: ReadonlySet<SectionKey>
  /** the families and hidden classes whose members are listed */
  openMembers: ReadonlySet<string>
  /** `HIDDEN BY DEFAULT` is listed */
  hidden: boolean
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
        | 'tab'
        | 'backTab'
        | 'enter'
        | 'escape'
        | 'left'
        | 'right'
        | 'erase'
        | 'interrupt'
    }
  | { type: 'char'; char: string }

type KeyName = Extract<Action, { type: 'key' }>['key']

export type ViewerInput = {
  /** the rows of the diff, built once */
  rows: ViewerRows
  /** the package entry a row is about, which its Package screen shows */
  packageOf: (row: ViewerRow) => number | undefined
  /** the name of each package entry */
  names: readonly string[]
  /** how many lines the Package screen of an entry has */
  packageLines: (entry: number) => number
  /** how many lines of the screen's list fit on the screen */
  height: number
}

/** the fields of Ink's `Key` the viewer reads */
export type KeyInput = Partial<
  Record<
    | 'upArrow'
    | 'downArrow'
    | 'leftArrow'
    | 'rightArrow'
    | 'pageUp'
    | 'pageDown'
    | 'home'
    | 'end'
    | 'tab'
    | 'shift'
    | 'return'
    | 'escape'
    | 'backspace'
    | 'delete'
    | 'ctrl',
    boolean
  >
>

/**
 * The state the viewer starts in: the List, with `all` every section
 * open. The hidden classes are listed when nothing else is.
 */
export const startOf = (rows: ViewerRows, all = false): State => ({
  stack: [{ name: 'list' }],
  open: new Set(all ? rows.sections.map(s => s.key) : []),
  openMembers: new Set(),
  hidden: rows.sections.every(s => s.key === 'hidden'),
})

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
    : key.tab ?
      key.shift ?
        'backTab'
      : 'tab'
    : key.return ? 'enter'
    : key.escape ? 'escape'
    : key.rightArrow ? 'right'
    : key.leftArrow ? 'left'
    : key.backspace || key.delete ? 'erase'
    : undefined
  if (named) return [keyAction(named)]
  // Ink passes Ctrl+letter as the bare letter
  if (key.ctrl) return input === 'c' ? [keyAction('interrupt')] : []
  return Array.from(input).flatMap((char): Action[] =>
    char === '\r' ? [keyAction('enter')]
    : char === '\t' ? [keyAction('tab')]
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

/** A line of the List under the header. */
export type Line =
  | { kind: 'heading'; section: Listed }
  | {
      kind: 'entry'
      entry: Entry
      /** its place among the entries, from 0 */
      stop: number
    }
  | { kind: 'blank' }

/** An entry of the List: a line the cursor stops on. */
export type Stop = {
  entry: Entry
  /** its line */
  line: number
  /** the index of its section in `list` */
  section: number
}

/** The List as a state shows it. */
export type Listing = {
  list: Listed[]
  /** each section's heading, its entries, a blank line between two */
  lines: Line[]
  stops: Stop[]
  /** the stop the cursor is on; -1 when there is none */
  at: number
}

/** The List of a state: its sections, lines and the cursor's entry. */
export const listingOf = (
  rows: ViewerRows,
  state: State,
): Listing => {
  const list = listOf(rows, {
    hidden: state.hidden,
    open: state.open,
    all: false,
    openMembers: state.openMembers,
  })
  const lines: Line[] = []
  const stops: Stop[] = []
  for (const [section, listed] of list.entries()) {
    if (section) lines.push({ kind: 'blank' })
    lines.push({ kind: 'heading', section: listed })
    for (const entry of listed.entries) {
      stops.push({ entry, line: lines.length, section })
      lines.push({ kind: 'entry', entry, stop: stops.length - 1 })
    }
  }
  const at = stops.findIndex(s => s.entry.key === state.cursor)
  return {
    list,
    lines,
    stops,
    at: at === -1 && stops.length ? 0 : at,
  }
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

/**
 * The stop a move takes the List's cursor to: a row at a time, a
 * window of lines at a time, or to an end.
 */
const moveOn = (
  { stops, at }: Listing,
  { line }: Stop,
  move: string,
  height: number,
) => {
  const last = stops.length - 1
  if (move === 'pageDown') {
    // the last entry in the window below, at least the next one
    const past = stops.findIndex(s => s.line > line + height)
    return Math.min(
      last,
      Math.max(at + 1, past === -1 ? last : past - 1),
    )
  }
  if (move === 'pageUp') {
    const first = stops.findIndex(s => s.line >= line - height)
    return Math.max(0, Math.min(at - 1, first))
  }
  return step(move, at, last, height)
}

/** a set with a value in it, or without it when it was */
const toggled = <T>(set: ReadonlySet<T>, value: T) => {
  const next = new Set(set)
  if (!next.delete(value)) next.add(value)
  return next
}

/** Enter on the List's entry under the cursor */
const enter = (
  state: State,
  listing: Listing,
  { rows, packageOf }: ViewerInput,
): State => {
  const entry = listing.stops[listing.at]?.entry
  if (!entry) return state
  if (entry.kind === 'more') {
    // the rest of the section, from the first row it adds
    const section = listing.list.find(s => s.key === entry.section)
    return {
      ...state,
      open: toggled(state.open, entry.section),
      cursor: section?.rows.at(CAP)?.key,
    }
  }
  if (entry.kind === 'fewer') {
    const next = {
      ...state,
      open: toggled(state.open, entry.section),
    }
    // back on the section's `more` entry
    const more = listingOf(rows, next).stops.find(
      s =>
        s.entry.kind === 'more' && s.entry.section === entry.section,
    )
    return { ...next, cursor: more?.entry.key }
  }
  const { row } = entry
  if ('members' in row) {
    return {
      ...state,
      cursor: entry.key,
      openMembers: toggled(state.openMembers, row.key),
    }
  }
  const pkg = packageOf(row)
  return pkg === undefined ? state : (
      {
        ...state,
        cursor: entry.key,
        stack: [
          ...state.stack,
          { name: 'package', entry: pkg, top: 0 },
        ],
      }
    )
}

/** The state after one action. Pure, never throws. */
export const reduce = (
  state: State,
  action: Action,
  input: ViewerInput,
): State => {
  if (state.exit !== undefined) return state
  const { names, packageLines, height } = input
  const { stack } = state
  const screen = stack[stack.length - 1]
  const show = (shown: Screen): State => ({
    ...state,
    stack: [...stack.slice(0, -1), shown],
  })
  const push = (shown: Screen): State => ({
    ...state,
    stack: [...stack, shown],
  })
  let name =
    action.type === 'key' ?
      action.key
    : (aliases[action.char] ?? action.char)
  if (name === 'interrupt') return { ...state, exit: 130 }
  if (name === 'right' || name === 'left') {
    // in the Search box they do nothing; elsewhere → opens, ← goes back
    if (screen?.name === 'search') return state
    name = name === 'right' ? 'enter' : 'escape'
  }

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

  if (name === 'q') return { ...state, exit: 0 }
  if (name === '/')
    return push({ name: 'search', query: '', cursor: 0 })
  if (name === 'escape') {
    return stack.length > 1 ?
        { ...state, stack: stack.slice(0, -1) }
      : state
  }
  if (screen?.name === 'search') {
    if (name === 'enter') {
      const entry = searchRows(names, screen.query)[screen.cursor]
      return entry === undefined ? state : (
          push({ name: 'package', entry, top: 0 })
        )
    }
    if (!moves.has(name)) return state
    const last = searchRows(names, screen.query).length - 1
    return show({
      ...screen,
      cursor: step(name, screen.cursor, last, height),
    })
  }
  if (screen?.name === 'package') {
    if (!moves.has(name)) return state
    const last = packageLines(screen.entry) - height
    return show({
      ...screen,
      top: step(name, screen.top, last, height),
    })
  }

  const listing = listingOf(input.rows, state)
  const { stops, at } = listing
  if (name === 'enter') return enter(state, listing, input)
  const here = stops[at]
  if (!here) return state
  if (name === 'tab' || name === 'backTab') {
    // the first entry of the next, or the previous, section
    const section = here.section + (name === 'tab' ? 1 : -1)
    const first = stops.find(s => s.section === section)
    return first ? { ...state, cursor: first.entry.key } : state
  }
  if (!moves.has(name)) return state
  const to = stops[moveOn(listing, here, name, height)]
  return { ...state, cursor: to?.entry.key }
}
