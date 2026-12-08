import { CAP, listOf, queryOpens } from './sections.ts'
import type {
  Entry,
  Listed,
  SectionKey,
  Switches,
  ViewerRows,
  WorkspaceRow,
} from './sections.ts'

/**
 * Something that narrows the list, which Esc undoes: the query, the
 * rows whose name holds its text; a workspace, the rows that land in
 * it.
 */
export type Narrowing = 'query' | 'workspace'

export type State = {
  /**
   * The key of the List's entry the cursor is on. When that entry is
   * not listed, or none was chosen yet, the cursor is on the one of
   * `pin`, else on the first one.
   */
  cursor?: string
  /**
   * Where the cursor was when the rows of a lookup came, while the
   * entry of `cursor` is not listed. Gone once the cursor moves or the
   * List changes; `cursor` still says where Esc goes back to.
   */
  pin?: string
  /** every section listed past its first rows: `a`, `--all` */
  all: boolean
  /** the sections folded the other way from `all` */
  open: ReadonlySet<SectionKey>
  /** the families and hidden classes whose members are listed */
  openMembers: ReadonlySet<string>
  /** `HIDDEN BY DEFAULT` is listed: `i` */
  hidden: boolean
  /** only the direct dependencies are listed: `d` */
  direct: boolean
  /** what narrows the list, the latest last: Esc undoes it first */
  narrowed: Narrowing[]
  /** the query's text, while `narrowed` has it */
  query: string
  /** the key of the workspace's row, while `narrowed` has it */
  workspace?: string
  /**
   * Who has the keys: the List, the detail of its cursor's entry, or
   * the query, which takes every character as text
   */
  keys: 'list' | 'detail' | 'query'
  /** the first line of the detail on the screen, while it has the keys */
  scroll: number
  /** the first line of the legend on the screen, while it is open */
  legend?: number
  /**
   * The lookup of advisories `s` makes: none yet, one running, one that
   * completed, or one that failed or timed out, which `s` asks again.
   * `done` too when `--audit` made it, or there is none to make.
   */
  lookup: Lookup
  /** set when the viewer closes, to this exit code */
  exit?: 0 | 130
}

export type Lookup = 'idle' | 'running' | 'done' | 'failed'

/** what one read of the terminal does */
export type Press =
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

/** a key or a character, or the lookup `s` made returned these rows */
export type Action =
  | Press
  | {
      type: 'looked'
      lookup: Extract<Lookup, 'done' | 'failed'>
      rows: ViewerRows
    }

type KeyName = Extract<Press, { type: 'key' }>['key']

export type ViewerInput = {
  /** the rows of the diff, built once */
  rows: ViewerRows
  /** how many lines the detail of an entry has, with the keys */
  detailLines: (entry: Entry) => number
  /** how many lines the legend has */
  legendLines: number
  /** how many lines of the list, the detail or the legend fit */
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
 * open and the hidden rows listed. The hidden rows are listed when
 * nothing else is. `lookup` is `done` when `s` has nothing to look up.
 */
export const startOf = (
  rows: ViewerRows,
  all = false,
  lookup: Lookup = 'idle',
): State => ({
  all,
  open: new Set(),
  openMembers: new Set(),
  hidden: all || rows.sections.every(s => s.key === 'hidden'),
  direct: false,
  narrowed: [],
  query: '',
  keys: 'list',
  scroll: 0,
  lookup,
})

const keyAction = (key: KeyName): Press => ({ type: 'key', key })

/**
 * The actions of one read of the terminal. Ink sets a named key only
 * when the read is that one key; anything else is walked character by
 * character, so keys that arrive together all count.
 */
export const actionsOf = (input: string, key: KeyInput): Press[] => {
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
  return Array.from(input).flatMap((char): Press[] =>
    char === '\r' ? [keyAction('enter')]
    : char === '\t' ? [keyAction('tab')]
    : char === '\x03' ? [keyAction('interrupt')]
    : char === '\x7f' || char === '\b' ? [keyAction('erase')]
    : /[\p{Cc}\p{Cf}]/u.test(char) ? []
    : [{ type: 'char', char }],
  )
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

/** what a state lists */
export const switchesOf = (state: State): Switches => ({
  hidden: state.hidden,
  all: state.all,
  open: state.open,
  openMembers: state.openMembers,
  direct: state.direct,
  query: state.query,
  workspace: state.workspace,
})

/** two states list the same entries of the same rows */
const sameSwitches = (a: Switches, b: Switches) =>
  Object.entries(a).every(([k, v]) => b[k as keyof Switches] === v)

/** the last listing of each diff's rows, and its switches */
const laid = new WeakMap<
  ViewerRows,
  { switches: Switches; listing: Omit<Listing, 'at'> }
>()

/**
 * The List of a state: its sections, lines and the cursor's entry.
 * Laid out again only when the switches change.
 */
export const listingOf = (
  rows: ViewerRows,
  state: State,
): Listing => {
  const switches = switchesOf(state)
  let last = laid.get(rows)
  if (!last || !sameSwitches(switches, last.switches)) {
    const list = listOf(rows, switches)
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
    last = { switches, listing: { list, lines, stops } }
    laid.set(rows, last)
  }
  const { stops } = last.listing
  const find = (key?: string) =>
    stops.findIndex(s => s.entry.key === key)
  // its key not listed: where a lookup's rows left it, else the first
  const at = find(state.cursor)
  const shown = at === -1 ? find(state.pin) : at
  return {
    ...last.listing,
    at: shown === -1 && stops.length ? 0 : shown,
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

/** the sections folded the other way from `all`, `section` open */
const opened = ({ all, open }: State, section: SectionKey) => {
  const next = new Set(open)
  if (all) next.delete(section)
  else next.add(section)
  return next
}

/** the state without the query, narrowed as it is otherwise */
const unqueried = (state: State): State => ({
  ...state,
  narrowed: state.narrowed.filter(n => n !== 'query'),
  query: '',
})

/**
 * Narrowed to a workspace: the List from its first entry. A query on
 * lists a workspace only when its path holds the text, so the query
 * goes: it found the workspace, it is not a name to look for in it.
 * Esc goes back to the workspace's row from there.
 */
const narrowTo = (state: State, row: WorkspaceRow): State => {
  const { cursor: _, ...rest } = unqueried(state)
  return {
    ...rest,
    narrowed: [
      ...rest.narrowed.filter(n => n !== 'workspace'),
      'workspace',
    ],
    workspace: row.key,
    keys: 'list',
    scroll: 0,
  }
}

/** Enter on the List's entry under the cursor */
const enter = (
  state: State,
  listing: Listing,
  { rows }: ViewerInput,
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
  if (row.kind === 'workspace') return narrowTo(state, row)
  // a hidden class lists what a query finds: Enter reads it
  if ('members' in row && !queryOpens(row, state.query)) {
    return {
      ...state,
      cursor: entry.key,
      openMembers: toggled(state.openMembers, row.key),
    }
  }
  return { ...state, cursor: entry.key, keys: 'detail', scroll: 0 }
}

/** A key while the detail has the keys. */
const detailKey = (
  state: State,
  name: string,
  { stops, at }: Listing,
  { detailLines, height }: ViewerInput,
): State => {
  if (name === 'escape') return { ...state, keys: 'list', scroll: 0 }
  const here = stops[at]
  // a workspace's detail: Enter narrows the List to it
  if (name === 'enter') {
    const entry = here?.entry
    return entry?.kind === 'row' && entry.row.kind === 'workspace' ?
        narrowTo(state, entry.row)
      : state
  }
  if (name === 'n' || name === 'p') {
    // the next, or the previous, row of the List
    const rows = stops.filter(
      (s, i) =>
        s.entry.kind === 'row' && (name === 'n' ? i > at : i < at),
    )
    const to = name === 'n' ? rows[0] : rows.at(-1)
    return to ? { ...state, cursor: to.entry.key, scroll: 0 } : state
  }
  if (!here || !moves.has(name)) return state
  const last = Math.max(0, detailLines(here.entry) - height)
  // from where it is drawn: a resize can leave it past the last line
  const from = Math.min(state.scroll, last)
  return { ...state, scroll: step(name, from, last, height) }
}

/** the entry of a row of the diff by its key, a member under its row */
const rowEntry = (
  rows: ViewerRows,
  key?: string,
): Entry | undefined => {
  for (const s of rows.sections) {
    for (const row of s.rows) {
      if (row.key === key) return { kind: 'row', key: row.key, row }
      const member =
        'members' in row ?
          row.members.find(m => m.key === key)
        : undefined
      if (member) {
        return { kind: 'row', key: member.key, row: member, of: row }
      }
    }
  }
  return undefined
}

/**
 * The next state of a change to what the List shows. Its cursor stays
 * on an entry: with `pin` the one the cursor is shown on, else (or
 * when none is) the one of its key, listed or not. While that entry is
 * listed, by its key; when it is not, with `reveal` (a narrowing that
 * goes) on its row, its family or its section opened to list it; else
 * on the first row `a` lists past its `▾ N more` (as Enter does), on
 * the `▾ N more` it folds into (as `▴` does), or, its row gone, on the
 * first entry. `next` lists the rows `after`, when they changed.
 */
const settled = (
  state: State,
  next: State,
  rows: ViewerRows,
  { pin = true, reveal = false, after = rows } = {},
): State => {
  const { stops, at } = listingOf(rows, state)
  const { list, stops: now } = listingOf(after, next)
  // nothing listed: nothing to stay on, its key kept for what lists it
  if (!now.length) return next
  // with no entry shown, the row of its key
  const entry =
    (pin ?
      stops[at]?.entry
    : stops.find(s => s.entry.key === state.cursor)?.entry) ??
    rowEntry(rows, state.cursor)
  if (!entry) {
    // no row: a `▾`/`▴` entry while it is listed, else the first entry
    const { cursor, ...first } = next
    return now.some(t => t.entry.key === cursor) ? next : first
  }
  const kept = { ...next, cursor: entry.key }
  if (now.some(t => t.entry.key === entry.key)) return kept
  const listed = (s: State) =>
    listingOf(after, s).stops.some(t => t.entry.key === entry.key)
  const section =
    entry.kind === 'row' ? entry.row.section : entry.section
  if (reveal && entry.kind === 'row') {
    const members =
      entry.of ?
        {
          ...kept,
          openMembers: new Set([...kept.openMembers, entry.of.key]),
        }
      : kept
    if (listed(members)) return members
    const open = { ...members, open: opened(members, section) }
    if (listed(open)) return open
  }
  const rest = list.find(s => s.key === section)?.rows ?? []
  const of = entry.kind === 'row' ? (entry.of ?? entry.row).key : ''
  // folded past the first rows of its section, not gone: on its
  // `▾ N more`, as `▴` does
  const folded =
    entry.kind === 'fewer' || rest.slice(CAP).some(r => r.key === of)
  const more = now.find(
    t => t.entry.kind === 'more' && t.entry.section === section,
  )?.entry.key
  // opened past its `▾ N more`: the first row it adds, as Enter does
  const to =
    entry.kind === 'more' ? rest.at(CAP)?.key
    : folded ? more
    : undefined
  if (now.some(t => t.entry.key === to))
    return { ...next, cursor: to }
  // its row gone: the first entry
  const { cursor: _, ...first } = next
  return first
}

/**
 * Esc on the List: the latest narrowing goes. The cursor stays on its
 * row; out of a workspace it was never moved in, back on the
 * workspace's row.
 */
const undo = (state: State, rows: ViewerRows): State => {
  const last = state.narrowed.at(-1)
  if (last === 'query') {
    return settled(state, unqueried(state), rows, { reveal: true })
  }
  if (last !== 'workspace') return state
  const { workspace, ...rest } = state
  return settled(
    { ...state, cursor: state.cursor ?? workspace },
    { ...rest, narrowed: state.narrowed.filter(n => n !== last) },
    rows,
    { pin: false, reveal: true },
  )
}

/**
 * An action while the query has the keys: every character is text,
 * Backspace erases one, Enter or `→` keeps the query and Esc or `←`
 * clears it; the List's moves are not handled here.
 */
const queryAction = (
  state: State,
  action: Press,
  { rows }: ViewerInput,
): State | undefined => {
  // the cursor's key stays while it is typed: a row a character hides
  // comes back with Backspace, or Esc
  const { query } = state
  if (action.type === 'char') {
    const typed = { ...state, query: query + action.char }
    if (query) return typed
    // an empty query starts from the entry the cursor is shown on
    const { stops, at } = listingOf(rows, state)
    return { ...typed, cursor: stops[at]?.entry.key }
  }
  switch (action.key) {
    case 'erase':
      return {
        ...state,
        query: Array.from(query).slice(0, -1).join(''),
      }
    case 'enter':
    case 'right':
      // on the row it shows; an empty query: nothing to keep
      return settled(
        state,
        { ...(query ? state : unqueried(state)), keys: 'list' },
        rows,
      )
    case 'escape':
    case 'left':
      return settled(
        state,
        { ...unqueried(state), keys: 'list' },
        rows,
        {
          pin: false,
          reveal: true,
        },
      )
  }
  return undefined
}

/** A key while the legend is open: `?` or Esc closes it. */
const legendKey = (
  state: State,
  legend: number,
  name: string,
  { legendLines, height }: ViewerInput,
): State => {
  if (name === '?' || name === 'escape') {
    const { legend: _, ...closed } = state
    return closed
  }
  if (name === 'q') return { ...state, exit: 0 }
  if (!moves.has(name)) return state
  const last = Math.max(0, legendLines - height)
  const from = Math.min(legend, last)
  return { ...state, legend: step(name, from, last, height) }
}

/**
 * `/`: the query takes the keys, a new one or the one kept, and is the
 * latest narrowing
 */
const query = (state: State): State => ({
  ...state,
  keys: 'query',
  narrowed: [...state.narrowed.filter(n => n !== 'query'), 'query'],
})

/**
 * The lookup `s` made returned `after`, the rows it brings: the cursor
 * stays on the entry it is shown on, also when `SECURITY` comes first.
 * A row a new `SECURITY` folds is on its `▾ N more`, one it drops on
 * the first entry. A cursor on its own entry keeps it as its key; else
 * (none chosen yet, or its row hidden) the entry is pinned, and
 * `cursor` still says where Esc goes back to.
 */
const looked = (
  state: State,
  { lookup, rows: after }: Extract<Action, { type: 'looked' }>,
  { rows }: ViewerInput,
): State => {
  if (state.lookup !== 'running') return state
  const { pin: _, ...next } = { ...state, lookup }
  const { stops, at } = listingOf(rows, state)
  const shown = stops[at]?.entry.key
  // nothing listed: its key kept for what lists it
  if (shown === undefined) return next
  const kept = settled(state, next, rows, { after })
  if (shown === state.cursor) return kept
  const { cursor } = kept
  return cursor === undefined || cursor === state.cursor ?
      next
    : { ...next, pin: cursor }
}

/** The state after a key or a character. */
const pressed = (
  state: State,
  action: Press,
  input: ViewerInput,
): State => {
  if (action.type === 'key' && action.key === 'interrupt') {
    return { ...state, exit: 130 }
  }
  if (state.keys === 'query') {
    const next = queryAction(state, action, input)
    if (next) return next
  }
  let name =
    action.type === 'key' ?
      action.key
    : (aliases[action.char] ?? action.char)
  // → opens, ← goes back
  if (name === 'right') name = 'enter'
  if (name === 'left') name = 'escape'
  if (state.legend !== undefined) {
    return legendKey(state, state.legend, name, input)
  }
  if (name === 'q') return { ...state, exit: 0 }
  if (name === '?') return { ...state, legend: 0 }
  const listing = listingOf(input.rows, state)
  if (state.keys === 'detail') {
    return detailKey(state, name, listing, input)
  }
  const { rows } = input
  switch (name) {
    case 'escape':
      return undo(state, rows)
    case '/':
      return query(state)
    case 'd':
      return settled(
        state,
        { ...state, direct: !state.direct },
        rows,
        {
          reveal: state.direct,
        },
      )
    case 'i':
      return settled(state, { ...state, hidden: !state.hidden }, rows)
    case 'a':
      return settled(
        state,
        { ...state, all: !state.all, open: new Set() },
        rows,
      )
    case 's':
      // once, and again after one that did not complete
      return state.lookup === 'idle' || state.lookup === 'failed' ?
          { ...state, lookup: 'running' }
        : state
    case 'enter':
      return enter(state, listing, input)
  }
  const { stops, at } = listing
  const here = stops[at]
  if (!here) return state
  if (name === 'tab' || name === 'backTab') {
    // the first entry of the next, or the previous, section
    const section = here.section + (name === 'tab' ? 1 : -1)
    const first = stops.find(s => s.section === section)
    return first ? { ...state, cursor: first.entry.key } : state
  }
  if (!moves.has(name)) return state
  const to = stops[moveOn(listing, here, name, input.height)]
  return { ...state, cursor: to?.entry.key }
}

/** The state after one action. Pure, never throws. */
export const reduce = (
  state: State,
  action: Action,
  input: ViewerInput,
): State => {
  if (state.exit !== undefined) return state
  if (action.type === 'looked') return looked(state, action, input)
  const next = pressed(state, action, input)
  // a pin holds until the cursor moves or the List changes
  if (
    next.pin === undefined ||
    (next.cursor === state.cursor &&
      sameSwitches(switchesOf(next), switchesOf(state)))
  ) {
    return next
  }
  const { pin: _, ...unpinned } = next
  return unpinned
}
