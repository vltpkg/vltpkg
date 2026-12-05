import type { Graph, LockfileDiff } from '@vltpkg/graph'
import { Box, Text, useApp, useInput, useWindowSize } from 'ink'
import { styleText } from 'node:util'
import { createElement as $, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import {
  actionsOf,
  initialState,
  reduce,
  searchRows,
} from './state.ts'
import type { State, ViewerInput } from './state.ts'
import { inFullSection } from './text-full.ts'
import { lockfileDiffDocument, renderText } from './text.ts'
import type { TextDocument } from './text.ts'

export type AppProps = {
  diff: LockfileDiff
  base: Graph
  head: Graph
  /** the static text's colours, and an inverse cursor row */
  color: boolean
  /** every fold open from the start, as `--all` */
  all: boolean
}

/** `make(key)`, made the first time a key is asked for */
const once = <K, V>(make: (key: K) => V) => {
  const made = new Map<K, V>()
  return (key: K) => {
    let value = made.get(key)
    if (value === undefined) made.set(key, (value = make(key)))
    return value
  }
}

/** the documents, built once for each value of `all` */
const model = ({ diff, base, head, color }: AppProps) => {
  const textLines = (doc: TextDocument) =>
    renderText(doc, { color }).split('\n')
  const doc = once((all: boolean) =>
    lockfileDiffDocument(diff, { all }),
  )
  return {
    doc,
    names: diff.packages.map(p => p.name),
    /** each section's title, and the lines of each of its rows */
    list: once((all: boolean) =>
      doc(all).sections.map(section => {
        const [, title = '', ...rest] = textLines({
          header: [],
          sections: [section],
        })
        let at = 0
        return {
          title,
          rows: section.rows.map(({ sub = [], members = [] }) => ({
            lines: rest.slice(at, (at += 1 + sub.length)),
            members,
          })),
        }
      }),
    ),
    /** the `In full` lines of a package entry */
    inFull: once((all: boolean) =>
      once((entry: number) =>
        textLines({
          header: [],
          sections: [
            inFullSection(
              diff,
              diff.packages.slice(entry, entry + 1),
              { base, head },
              { all },
            ),
          ],
        }).slice(1),
      ),
    ),
  }
}

/** the first line of a window of `height` lines that shows `at` */
const windowTop = (at: number, length: number, height: number) =>
  Math.max(0, Math.min(at - Math.floor(height / 2), length - height))

/**
 * The lockfile diff in the terminal's window: the static text as a
 * list, a search over the package names, and the `In full` lines of a
 * package. Every string comes from the documents the text prints.
 */
export const App = (props: AppProps): ReactElement => {
  const [m] = useState(() => model(props))
  const [state, setState] = useState<State>({
    ...initialState,
    all: props.all,
  })
  const { columns, rows } = useWindowSize()
  const { exit } = useApp()
  const heightOf = (s: State) => {
    const name = s.stack[s.stack.length - 1]?.name
    const top =
      name === 'search' ? 1
      : name === 'package' ? 0
      : m.doc(s.all).header.length
    return Math.max(1, rows - top - 1)
  }
  const inputOf = (s: State): ViewerInput => ({
    doc: m.doc(s.all),
    names: m.names,
    packageLines: entry => m.inFull(s.all)(entry).length,
    height: heightOf(s),
  })

  useInput((input, key) => {
    setState(s =>
      actionsOf(input, key).reduce(
        (next, action) => reduce(next, action, inputOf(next)),
        s,
      ),
    )
  })
  useEffect(() => {
    if (state.exit !== undefined) exit(state.exit)
  }, [state.exit, exit])

  const height = heightOf(state)
  const mark = (text: string) => {
    const marked = `>${text.slice(1)}`
    return props.color ?
        styleText('inverse', marked, { validateStream: false })
      : marked
  }
  const screen = state.stack[state.stack.length - 1]
  let shown: string[]
  let keys: string
  let at: string
  if (screen?.name === 'search') {
    const hits = searchRows(m.names, screen.query)
    const cursor = Math.min(screen.cursor, hits.length - 1)
    const top = windowTop(cursor, hits.length, height)
    shown = [
      `/${screen.query}`,
      ...hits.slice(top, top + height).map((entry, i) => {
        const [, text = ''] = m.inFull(state.all)(entry)
        return top + i === cursor ? mark(text) : text
      }),
    ]
    keys = '↑↓ move  ⏎ open  esc back'
    at = `${cursor + 1}/${hits.length}`
  } else if (screen?.name === 'package') {
    const lines = m.inFull(state.all)(screen.entry)
    const top = Math.min(
      screen.top,
      Math.max(0, lines.length - height),
    )
    shown = lines.slice(top, top + height)
    keys = '↑↓ scroll  esc back  q quit'
    at = `${top + 1}/${lines.length}`
  } else {
    // `row` and `member` mark the lines the cursor stops on
    const body: { text: string; row?: number; member?: number }[] = []
    let row = 0
    for (const { title, rows: list } of m.list(state.all)) {
      body.push({ text: '' }, { text: title })
      for (const {
        lines: [first = '', ...sub],
        members,
      } of list) {
        const open = state.all || state.expanded.includes(row)
        body.push(
          { text: first, row, member: 0 },
          ...sub.map(text => ({ text })),
          ...(open ? members : []).map((name, i) => ({
            text: `      ${name}`,
            row,
            member: i + 1,
          })),
        )
        row++
      }
    }
    const cursor = Math.min(state.cursor, row - 1)
    const isCursor = (l: { row?: number; member?: number }) =>
      l.row === cursor && l.member === state.member
    const top = windowTop(
      body.findIndex(isCursor),
      body.length,
      height,
    )
    shown = [
      ...m.doc(state.all).header,
      ...body
        .slice(top, top + height)
        .map(l => (isCursor(l) ? mark(l.text) : l.text)),
    ]
    keys = '↑↓ move  ⏎ unfold  / search  a all  q quit'
    at = `${cursor + 1}/${row}`
  }

  return $(
    Box,
    {
      flexDirection: 'column',
      width: columns,
      height: rows,
      overflow: 'hidden',
    },
    $(
      Box,
      { flexDirection: 'column', flexGrow: 1 },
      ...shown.map((text, i) =>
        // an empty Text takes no line
        $(Text, { key: i, wrap: 'truncate-end' }, text || ' '),
      ),
    ),
    $(
      Box,
      { height: 1, justifyContent: 'space-between' },
      $(Text, { wrap: 'truncate-end' }, keys),
      $(Text, null, `  ${at}`),
    ),
  )
}
