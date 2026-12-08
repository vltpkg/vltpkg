import type {
  Graph,
  LockfileDiff,
  LockfileDiffTypes,
} from '@vltpkg/graph'
import { Box, Text, useApp, useInput, useWindowSize } from 'ink'
import { styleText } from 'node:util'
import { createElement as $, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { escapeUntrusted } from './escape.ts'
import type { DirectRow, NonEmpty, TransitiveRow } from './rows.ts'
import { viewerRows } from './sections.ts'
import type {
  Entry,
  Listed,
  ViewerRow,
  ViewerRows,
  WorkspaceDependency,
} from './sections.ts'
import {
  actionsOf,
  listingOf,
  reduce,
  searchRows,
  startOf,
} from './state.ts'
import type { Line, State, Stop, ViewerInput } from './state.ts'
import { nameText, pkgText } from './text-direct.ts'
import { inFullSection } from './text-full.ts'
import { familyName, nextText } from './text-transitive.ts'
import {
  filterText,
  pathText,
  plural,
  renderText,
  short,
  sideText,
} from './text.ts'
import {
  BAR,
  BAR_CHAR,
  COUNT_COLOURS,
  CURSOR,
  FEWER,
  GLYPHS,
  hiddenText,
  MORE,
  MUTED,
  RULE,
  SECTION_COLOURS,
} from './theme.ts'
import type { Colour, Mark } from './theme.ts'

type Movement = LockfileDiffTypes.Movement
type PackageRef = LockfileDiffTypes.PackageRef

export type AppProps = {
  diff: LockfileDiff
  base: Graph
  head: Graph
  /** colours, bold and dim; without, the cursor row starts with `>` */
  color: boolean
  /** every section open from the start, as `--all` */
  all: boolean
}

/**
 * A string from a lockfile, a ref, a path or an option, printed as
 * plain data: every string cell of the viewer goes through it.
 */
const safe = (text: string) => escapeUntrusted(text)

/** what a row of the list says, its strings printed as plain data */
export type Cells =
  | {
      /** a row of `CHECK FIRST`, or a class of hidden changes */
      kind: 'sentence'
      mark: Mark
      text: string
      dim: boolean
    }
  | {
      kind: 'cells'
      mark: Mark
      name: string
      /** a dependency of a workspace */
      bold: boolean
      versions: string
      where: string
      tags: string[]
    }

type PackageCells = Extract<Cells, { kind: 'cells' }>

const isDirectRow = (
  r: DirectRow | WorkspaceDependency,
): r is DirectRow => !('workspace' in r)

const isTransitive = (
  r: ViewerRow,
): r is Extract<ViewerRow, { kind: 'transitive' }> =>
  r.kind === 'transitive'

const isText = (tag: string | false | undefined): tag is string =>
  !!tag

/** two versions of a package, or one */
const versionsText = (from: PackageRef, to: PackageRef) =>
  from === to ?
    short(to.version)
  : `${short(from.version)} → ${short(to.version)}`

/** `outside ^1.2.3`: an update past the caret range of its version */
const outsideText = (m?: Movement, from?: PackageRef) =>
  !!from &&
  m?.direction === 'up' &&
  m.withinCaret === false &&
  !String(m.releaseType).endsWith('major') &&
  `outside ^${from.version}`

/** `for <dependent>` and `and N more` */
const forText = (names: string[]) => {
  const [first, ...more] = new Set(names)
  return first === undefined ? '' : (
      `for ${first}` + (more.length ? ` and ${more.length} more` : '')
    )
}

/**
 * The cells of each row of a diff: the name, the versions, where it
 * lands and its tags, or one sentence.
 */
export const cellsOf = (diff: LockfileDiff) => {
  const { importers } = diff
  const path = (i: number) => pathText(String(importers[i]))
  /** the workspace, `N workspaces` or `all N workspaces` */
  const place = (workspaces: number[]) => {
    const [first, ...more] = workspaces
    return (
      first === undefined ? ''
      : !more.length ? path(first)
      : `${workspaces.length === importers.length ? 'all ' : ''}${workspaces.length} workspaces`
    )
  }
  const cells = (
    row: ViewerRow,
    name: string,
    versions: string,
    where: string,
    tags: (string | false | undefined)[],
  ): PackageCells => ({
    kind: 'cells',
    mark: GLYPHS[row.glyph],
    name: safe(name),
    bold: row.direct,
    versions: safe(versions),
    where: safe(where),
    tags: tags.filter(isText).map(safe),
  })

  const direct = (
    row: ViewerRow,
    edits: NonEmpty<DirectRow | WorkspaceDependency>,
  ) => {
    // a dependency that now resolves to another package is said with
    // no other edit
    const [first] = edits
    const [r] = edits.filter(isDirectRow)
    const target = first.to ?? first.from
    const end = (t?: PackageRef) => (t ? pkgText(t) : '(unresolved)')
    const types = new Set(
      edits.flatMap(e => (isDirectRow(e) ? e.types : [e.slot.type])),
    )
    const peerOptional = types.has('peerOptional')
    return cells(
      row,
      r?.otherPackage ? first.name : nameText(first.name, target),
      r?.otherPackage ? `${end(r.from)} → ${end(r.to)}`
      : r?.movement && r.from && r.to ? versionsText(r.from, r.to)
      : target ? short(target.version)
      : '(unresolved)',
      place(row.workspaces),
      [
        'direct',
        types.has('dev') && 'dev',
        (types.has('optional') || peerOptional) && 'optional',
        (types.has('peer') || peerOptional) && 'peer',
        outsideText(r?.movement, r?.from),
        r?.locked && `${r.locked} locked`,
      ],
    )
  }

  const transitive = (row: ViewerRow, r: TransitiveRow) => {
    const { target, from = target, to = target, kind } = r
    const where =
      kind === 're-resolution' ?
        forText(
          (r.follows ? r.consumers : r.kept).map(c =>
            pkgText({ ...c, version: '' }),
          ),
        )
      : kind === 'instance' || kind === 'dependencies' ?
        forText([
          ...row.workspaces.map(path),
          ...r.consumers.map(c => pkgText({ ...c, version: '' })),
        ])
      : place(row.workspaces)
    return cells(
      row,
      pkgText({ ...target, version: '' }),
      versionsText(from, to),
      where,
      [r.only, outsideText(r.movement, r.from), nextText(r.next)],
    )
  }

  const of = (row: ViewerRow): Cells => {
    switch (row.kind) {
      case 'check':
        return {
          kind: 'sentence',
          mark: GLYPHS[row.glyph],
          text: safe(row.text.cells.join('  ')),
          dim: false,
        }
      case 'folded':
      case 'follows':
        return {
          kind: 'sentence',
          mark: GLYPHS[row.glyph],
          text: safe(hiddenText(row)),
          dim: true,
        }
      case 'member':
        return cells(
          row,
          pkgText({ ...row.member, version: '' }),
          short(row.member.version),
          '',
          [],
        )
      case 'direct':
        return direct(row, row.rows)
      case 'transitive':
        return transitive(row, row.row)
      case 'family': {
        // what its members share, but the name: the label says how many
        // packages, reached only through which dependencies
        const members = row.members.filter(isTransitive)
        const said = members.map(m => transitive(m, m.row))
        const versions = new Set(said.map(c => c.versions))
        const only = members.map(m => m.row.only).find(isText)
        return {
          ...cells(
            row,
            familyName(row.members.length, only),
            '',
            '',
            [],
          ),
          versions: versions.size === 1 ? [...versions].join('') : '',
          where: safe(place(row.workspaces)),
          tags: said
            .slice(0, 1)
            .flatMap(c => c.tags.filter(t => t !== only)),
        }
      }
    }
  }
  return of
}

/**
 * The package entry a row is about, which its Package screen shows:
 * none for a row of `CHECK FIRST`, a family or a class.
 */
export const packageOf = (diff: LockfileDiff) => {
  const indexes = new Map(
    diff.packages.map((p, i) => [
      JSON.stringify([p.kind, p.name]),
      i,
    ]),
  )
  const find = (t?: PackageRef) =>
    t && indexes.get(JSON.stringify([t.kind, t.name]))
  return (row: ViewerRow): number | undefined =>
    row.kind === 'transitive' ? row.row.packageIndex
    : row.kind === 'member' ? find(row.member)
    : row.kind === 'direct' ?
      row.rows
        .map(r =>
          isDirectRow(r) ? r.packageIndex : find(r.to ?? r.from),
        )
        .find(i => i !== undefined)
    : undefined
}

type Style =
  | Colour
  | typeof CURSOR.text
  | typeof CURSOR.background
  | 'bold'
  | 'dim'

/** a run of text in one style */
type Seg = {
  text: string
  colour?: Colour
  bold?: boolean
  dim?: boolean
  /** a glyph keeps its colour on the cursor's bar */
  glyph?: boolean
}

const seg = (text: string, more: Omit<Seg, 'text'> = {}): Seg => ({
  text,
  ...more,
})

/** characters a terminal draws in no column of their own */
const zero = /[\p{Mn}\p{Me}\p{Cf}\p{Default_Ignorable_Code_Point}]/u

/** a regional indicator: two of them are a flag, in two columns */
const regional = /[\u{1f1e6}-\u{1f1ff}]/u

/** characters a terminal draws in two columns: wide or fullwidth, emoji */
const wide =
  /[\p{Emoji_Presentation}\u{1100}-\u{115f}\u{2329}\u{232a}\u{2630}-\u{2637}\u{268a}-\u{268f}\u{2e80}-\u{303e}\u{3041}-\u{3247}\u{3250}-\u{a4c6}\u{a960}-\u{a97c}\u{ac00}-\u{d7a3}\u{f900}-\u{faff}\u{fe10}-\u{fe19}\u{fe30}-\u{fe6b}\u{ff01}-\u{ff60}\u{ffe0}-\u{ffe6}\u{16fe0}-\u{1b2fb}\u{1d300}-\u{1d376}\u{1f200}-\u{1f265}\u{20000}-\u{3fffd}]/u

/** the columns a character takes on a terminal */
const columnsOf = (char: string) =>
  zero.test(char) ? 0
  : wide.test(char) && !regional.test(char) ? 2
  : 1

/** the columns a text takes on a terminal */
const lengthOf = (text: string) =>
  Array.from(text).reduce((n, char) => n + columnsOf(char), 0)

const widthOf = (segs: Seg[]) =>
  segs.reduce((n, s) => n + lengthOf(s.text), 0)

/** `text` in `width` columns: cut to end in `…`, or padded */
const cut = (text: string, width: number) => {
  const length = lengthOf(text)
  if (length <= width) return text + ' '.repeat(width - length)
  let kept = ''
  let left = width - 1
  for (const char of text) {
    const n = columnsOf(char)
    if (n > left) break
    kept += char
    left -= n
  }
  // a wide character that did not fit leaves a column
  return `${kept}…${' '.repeat(left)}`
}

/**
 * A cell of a row in `width` columns, its last one blank so that two
 * cells never touch: a text that does not fit ends in `…`.
 */
const cell = (text: string, width: number) =>
  `${cut(text, width - 1)} `

/** a line in exactly `width` columns: cut to end in `…`, or padded */
const fit = (segs: Seg[], width: number): Seg[] => {
  const out: Seg[] = []
  let left = Math.max(0, width)
  for (const s of segs) {
    const n = lengthOf(s.text)
    if (n > left) {
      // the run it cuts ends in `…`
      if (left) out.push({ ...s, text: cut(s.text, left) })
      return out
    }
    out.push(s)
    left -= n
  }
  return [...out, seg(' '.repeat(left))]
}

/** a line as the terminal prints it, on the cursor's bar or not */
const paint = (segs: Seg[], color: boolean, bar = false) =>
  segs
    .map(({ text, colour, bold, dim, glyph }) => {
      const style: Style[] =
        bar ?
          [
            (glyph && colour !== CURSOR.colour && colour) ||
              CURSOR.text,
            'bold',
            CURSOR.background,
          ]
        : [colour, bold && 'bold', dim && 'dim'].filter(
            (f): f is Style => !!f,
          )
      return color && text && style.length ?
          styleText(style, text, { validateStream: false })
        : text
    })
    .join('')

/** a line of text that never wraps; an empty one still takes its line */
const line = (key: string, text: string) =>
  $(Text, { key, wrap: 'truncate-end' }, text || ' ')

/** where `where` keeps its 18 columns, the name gives way */
const WHERE = 18

/**
 * The widths of a row's cells, the blank column that ends each one
 * included.
 */
type Widths = { name: number; versions: number; tags: number }

/**
 * The widths of the cells of the rows listed: versions 2 columns wider
 * than the longest, at most 20; the name 2 wider than the longest, at
 * most 30, giving way to where; the tags take the rest.
 */
const widthsOf = (
  stops: Stop[],
  cellsOf: (row: ViewerRow) => Cells,
  width: number,
): Widths => {
  let names = 0
  let versions = 0
  for (const { entry } of stops) {
    if (entry.kind !== 'row') continue
    const c = cellsOf(entry.row)
    if (c.kind === 'sentence') continue
    names = Math.max(names, lengthOf(c.name) + (entry.of ? 2 : 0))
    versions = Math.max(versions, lengthOf(c.versions))
  }
  versions = Math.min(20, versions + 2)
  const name = Math.min(
    30,
    names + 2,
    Math.max(8, width - 4 - versions - WHERE),
  )
  return { name, versions, tags: width - 4 - name - versions - WHERE }
}

/** as many whole tags as fit in `width`, `direct` first */
const tagsText = (tags: string[], width: number) => {
  let text = ''
  for (const tag of tags) {
    const next = text ? `${text} · ${tag}` : tag
    if (lengthOf(next) > width) break
    text = next
  }
  return text
}

const glyph = (mark: Mark) =>
  seg(`${mark.char} `, { colour: mark.colour, glyph: true })

/** the segments of an entry of the list, without its marker */
const entrySegs = (
  entry: Entry,
  cellsOf: (row: ViewerRow) => Cells,
  widths: Widths,
): Seg[] => {
  if (entry.kind === 'more') {
    return [glyph(MORE), seg(`${entry.more} more`, { dim: true })]
  }
  if (entry.kind === 'fewer') {
    return [glyph(FEWER), seg('show fewer', { dim: true })]
  }
  const cells = cellsOf(entry.row)
  if (cells.kind === 'sentence') {
    return [glyph(cells.mark), seg(cells.text, { dim: cells.dim })]
  }
  const { mark, name, bold, versions, where, tags } = cells
  // a member, under its family or class
  const indent = entry.of ? '  ' : ''
  return [
    glyph(mark),
    seg(cell(indent + name, widths.name), { bold }),
    seg(cell(versions, widths.versions), { colour: mark.colour }),
    seg(cell(where, WHERE), { dim: true }),
    seg(tagsText(tags, widths.tags - 1), { dim: true }),
  ]
}

/** one key of the footer: the key bold, its word gray */
type Hint = {
  key: string
  word: string
  /** the hints that do not fit drop, the highest first; 0 stays */
  drop: number
}

const LIST_HINTS: Hint[] = [
  { key: '↑↓', word: 'move', drop: 2 },
  { key: '⏎', word: 'open', drop: 0 },
  { key: '/', word: 'find', drop: 1 },
  { key: 'q', word: 'quit', drop: 0 },
]

const SEARCH_HINTS: Hint[] = [
  { key: '↑↓', word: 'move', drop: 0 },
  { key: '⏎', word: 'open', drop: 0 },
  { key: 'esc', word: 'back', drop: 0 },
]

const PACKAGE_HINTS: Hint[] = [
  { key: '↑↓', word: 'scroll', drop: 0 },
  { key: 'esc', word: 'back', drop: 0 },
  { key: 'q', word: 'quit', drop: 0 },
]

/** The diff, built once. */
type Model = ReturnType<typeof modelOf>

/** `make(key)`, made the first time a key is asked for */
const once = <K, V>(make: (key: K) => V) => {
  const made = new Map<K, V>()
  return (key: K) => {
    let value = made.get(key)
    if (value === undefined) made.set(key, (value = make(key)))
    return value
  }
}

const modelOf = ({ diff, base, head, color, all }: AppProps) => {
  const rows = viewerRows(diff)
  const cells = once(cellsOf(diff))
  const totals = diff.filter?.totals ?? diff.totals
  return {
    diff,
    rows,
    cells,
    totals,
    /** the header's lines, the blank one under them included */
    header: diff.filter ? 4 : 3,
    names: diff.packages.map(p => p.name),
    packageOf: packageOf(diff),
    /** the `In full` lines of a package entry */
    inFull: once((entry: number) =>
      renderText(
        {
          header: [],
          sections: [
            inFullSection(
              diff,
              diff.packages.slice(entry, entry + 1),
              { base, head },
              { all },
            ),
          ],
        },
        { color },
      )
        .split('\n')
        .slice(1),
    ),
  }
}

/** the header's bar: one run of `━` per kind of change, 24 in all */
const barOf = (rows: ViewerRows): Seg[] => {
  const counts = BAR.map(key =>
    (rows.sections.find(s => s.key === key)?.rows ?? []).reduce(
      (n, r) => n + (r.kind === 'family' ? r.members.length : 1),
      0,
    ),
  )
  const total = counts.reduce((a, b) => a + b, 0)
  if (!total) return []
  let cells = counts.map(
    n => n && Math.max(1, Math.round((n / total) * 24)),
  )
  // the longest run takes or gives what rounding left over
  for (
    let over = cells.reduce((a, b) => a + b, 0) - 24;
    over;
    over -= Math.sign(over)
  ) {
    const longest = cells.indexOf(Math.max(...cells))
    cells = cells.map((n, i) =>
      i === longest ? n - Math.sign(over) : n,
    )
  }
  return BAR.flatMap((key, i) => {
    const n = cells[i]
    return n ?
        [seg(BAR_CHAR.repeat(n), { colour: SECTION_COLOURS[key] })]
      : []
  })
}

type Props = { m: Model; columns: number; color: boolean }

/**
 * `LOCKFILE DIFF`, the two sides and how many packages changed; then
 * the counts and the bar; under a filter, the filter.
 */
export const Header = ({
  m,
  columns,
  color,
}: Props): ReactElement => {
  const { diff, totals, rows } = m
  const changed = totals.added + totals.removed + totals.changed
  // two spaces before it, however long the sides are
  const right =
    changed ?
      [
        seg('  '),
        seg(`${plural(changed, 'package')} changed `, { dim: true }),
      ]
    : []
  const sides = `${safe(sideText(diff.base))} → ${safe(sideText(diff.head))}`
  const counts = [
    totals.added &&
      seg(`+${totals.added} added`, { colour: COUNT_COLOURS.added }),
    totals.removed &&
      seg(`-${totals.removed} removed`, {
        colour: COUNT_COLOURS.removed,
      }),
    totals.changed &&
      seg(`${totals.changed} changed`, {
        colour: COUNT_COLOURS.changed,
      }),
    rows.hidden && seg(`${rows.hidden} hidden`, { dim: true }),
  ]
    .filter((s): s is Seg => !!s)
    .map(s => [s])
  const second = (groups: Seg[][]) => [
    seg(' '),
    ...groups.flatMap((g, i) => (i ? [seg('   '), ...g] : g)),
  ]
  // the bar drops under 70 columns, and where it does not fit whole
  const bar = barOf(rows)
  const withBar = second([...counts, bar])
  const lines = [
    [
      ...fit(
        [
          seg(' LOCKFILE DIFF', { bold: true }),
          seg(`  ${sides}`, { dim: true }),
        ],
        columns - widthOf(right),
      ),
      ...right,
    ],
    bar.length > 0 && columns >= 70 && widthOf(withBar) <= columns ?
      withBar
    : second(counts),
    ...(diff.filter ?
      [[seg(` ${safe(filterText(diff.filter))}`, { dim: true })]]
    : []),
    [],
  ]
  return $(
    Box,
    { flexDirection: 'column' },
    ...lines.map((segs, i) =>
      line(String(i), paint(fit(segs, columns), color)),
    ),
  )
}

/** a section's count gray, its label bold in its colour, then a rule */
export const Heading = ({
  section,
  columns,
  color,
}: {
  section: Listed
  columns: number
  color: boolean
}): ReactElement => {
  const head = [
    seg(` ${section.count} `, { colour: MUTED }),
    seg(section.label, {
      bold: true,
      colour: SECTION_COLOURS[section.key],
    }),
  ]
  const rule = RULE.char.repeat(
    Math.max(0, columns - widthOf(head) - 2),
  )
  return line(
    section.key,
    paint(
      fit(
        [...head, seg(` ${rule}`, { colour: RULE.colour })],
        columns,
      ),
      color,
    ),
  )
}

/**
 * An entry of the list. The cursor's is a blue bar, its glyph in its
 * own colour; without colour it starts with `>`.
 */
export const Row = ({
  entry,
  m,
  columns,
  color,
  cursor,
  widths,
}: Props & {
  entry: Entry
  cursor: boolean
  widths: Widths
}): ReactElement => {
  const segs = entrySegs(entry, m.cells, widths)
  return line(
    entry.key,
    paint(
      fit(
        [seg(cursor && !color ? `${CURSOR.marker} ` : '  '), ...segs],
        columns,
      ),
      color,
      cursor,
    ),
  )
}

/** the keys of the screen, and where the cursor is at the right */
export const Footer = ({
  hints,
  position,
  columns,
  color,
}: {
  hints: Hint[]
  position: string
  columns: number
  color: boolean
}): ReactElement => {
  const right = [seg(` ${position} `, { dim: true })]
  const room = columns - widthOf(right)
  const segsOf = (list: Hint[]) => [
    seg(' '),
    ...list.flatMap(h => [
      seg(h.key, { bold: true }),
      seg(` ${h.word}   `, { colour: MUTED }),
    ]),
  ]
  let kept = hints
  while (widthOf(segsOf(kept)) > room && kept.some(h => h.drop)) {
    const worst = Math.max(...kept.map(h => h.drop))
    kept = kept.filter(h => h.drop !== worst)
  }
  return line(
    'footer',
    paint(
      fit([...fit(segsOf(kept), room), ...right], columns),
      color,
    ),
  )
}

/**
 * The cursor's place among the rows listed: a `▾`/`▴` entry is not
 * counted, and says the place of the row before it.
 */
const positionOf = (stops: Stop[], at: number) => {
  const rows = (list: Stop[]) =>
    list.filter(s => s.entry.kind === 'row').length
  return `${rows(stops.slice(0, at + 1))}/${rows(stops)}`
}

/** what a list with no row says: the workspaces that changed */
const emptyText = ({ workspaces }: LockfileDiff) =>
  (['added', 'removed', 'moved'] as const)
    .map(change => ({
      change,
      n: workspaces.filter(w => w.change === change).length,
    }))
    .filter(({ n }) => n > 0)
    .map(({ change, n }) => `${plural(n, 'workspace')} ${change}`)
    .join(', ') || 'nothing to list'

/** the first line of a window of `height` lines that shows `at` */
const windowTop = (at: number, length: number, height: number) =>
  Math.max(0, Math.min(at - Math.floor(height / 2), length - height))

/**
 * The lockfile diff in the terminal's window: a header, the rows in
 * sections by kind of change, and a footer. A search over the package
 * names and the `In full` lines of a package are screens of their own.
 */
export const App = (props: AppProps): ReactElement => {
  const [m] = useState(() => modelOf(props))
  const [state, setState] = useState(() => startOf(m.rows, props.all))
  const { columns, rows } = useWindowSize()
  const { exit } = useApp()
  const { color } = props
  const heightOf = (s: State) => {
    const name = s.stack[s.stack.length - 1]?.name
    const top =
      name === 'search' ? 1
      : name === 'package' ? 0
      : m.header
    return Math.max(1, rows - top - 1)
  }
  const inputOf = (s: State): ViewerInput => ({
    rows: m.rows,
    packageOf: m.packageOf,
    names: m.names,
    packageLines: entry => m.inFull(entry).length,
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
  const shared = { m, columns, color }
  const mark = (text: string) => {
    const marked = `>${text.slice(1)}`
    return color ?
        styleText('inverse', marked, { validateStream: false })
      : marked
  }
  const screen = state.stack[state.stack.length - 1]
  let body: ReactElement[]
  let hints: Hint[]
  let position: string
  if (screen?.name === 'search') {
    const hits = searchRows(m.names, screen.query)
    const cursor = Math.min(screen.cursor, hits.length - 1)
    const top = windowTop(cursor, hits.length, height)
    body = [
      line('query', `/${safe(screen.query)}`),
      ...hits.slice(top, top + height).map((entry, i) => {
        const [, text = ''] = m.inFull(entry)
        return line(
          String(entry),
          top + i === cursor ? mark(text) : text,
        )
      }),
    ]
    hints = SEARCH_HINTS
    position = `${cursor + 1}/${hits.length}`
  } else if (screen?.name === 'package') {
    const lines = m.inFull(screen.entry)
    const top = Math.min(
      screen.top,
      Math.max(0, lines.length - height),
    )
    body = lines
      .slice(top, top + height)
      .map((text, i) => line(String(top + i), text))
    hints = PACKAGE_HINTS
    position = `${top + 1}/${lines.length}`
  } else {
    // only the lines in the window are laid out
    const { lines, stops, at } = listingOf(m.rows, state)
    const top = windowTop(stops[at]?.line ?? 0, lines.length, height)
    const widths = widthsOf(stops, m.cells, columns)
    body = [
      $(Header, { key: 'header', ...shared }),
      ...(stops.length ?
        []
      : [
          line(
            'empty',
            paint(
              fit(
                [seg(` ${emptyText(m.diff)}`, { dim: true })],
                columns,
              ),
              color,
            ),
          ),
        ]),
      ...lines.slice(top, top + height).map((l: Line, i) =>
        l.kind === 'heading' ?
          $(Heading, {
            key: `heading ${l.section.key}`,
            section: l.section,
            columns,
            color,
          })
        : l.kind === 'blank' ? line(`blank ${top + i}`, '')
        : $(Row, {
            key: l.entry.key,
            ...shared,
            entry: l.entry,
            cursor: l.stop === at,
            widths,
          }),
      ),
    ]
    hints = LIST_HINTS
    position = positionOf(stops, at)
  }

  return $(
    Box,
    {
      flexDirection: 'column',
      width: columns,
      height: rows,
      overflow: 'hidden',
    },
    $(Box, { flexDirection: 'column', flexGrow: 1 }, ...body),
    $(Footer, { hints, position, columns, color }),
  )
}
