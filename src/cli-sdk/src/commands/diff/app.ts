import type {
  Graph,
  LockfileDiff,
  LockfileDiffTypes,
} from '@vltpkg/graph'
import { Box, Text, useApp, useInput, useWindowSize } from 'ink'
import Spinner from 'ink-spinner'
import { styleText } from 'node:util'
import { createElement as $, useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { detailOf, linesOf, reachedOn, words } from './detail.ts'
import type { Para } from './detail.ts'
import type { DirectRow, NonEmpty, TransitiveRow } from './rows.ts'
import {
  advisoryCount,
  queryOpens,
  viewerRows,
  withAdvisories,
  workspaceOf,
} from './sections.ts'
import type {
  Advised,
  Entry,
  Listed,
  ViewerRow,
  ViewerRows,
  WorkspaceDependency,
  WorkspaceRow,
} from './sections.ts'
import { cut, fit, lengthOf, safe, seg, widthOf } from './segs.ts'
import type { Seg } from './segs.ts'
import { actionsOf, listingOf, reduce, startOf } from './state.ts'
import type {
  Line,
  Lookup,
  State,
  Stop,
  ViewerInput,
} from './state.ts'
import { nameText, pkgText } from './text-direct.ts'
import { familyName, nextText } from './text-transitive.ts'
import {
  countsOf,
  filterText,
  pathText,
  plural,
  short,
  sideText,
} from './text.ts'
import {
  ADVISORY_COLOURS,
  BAR,
  BAR_CHAR,
  COUNT_COLOURS,
  CURSOR,
  FEWER,
  GLYPHS,
  hiddenText,
  MORE,
  MUTED,
  NARROWS,
  PANE,
  RULE,
  SECTION_COLOURS,
  TAGS,
} from './theme.ts'
import type { Colour, Mark } from './theme.ts'

type Advisories = LockfileDiffTypes.Advisories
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
  /**
   * What `--audit` looked up. `diff.advisories` is not read: a filter
   * that reads advisories sets it to its own lookup, which compares
   * nothing.
   */
  advisories?: Advisories
  /** without `--audit`, the lookup `s` makes */
  audit?: () => Promise<Advisories>
}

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
      /**
       * The workspaces `where` names, when it names them: narrowed to
       * a workspace, it says how many others there are
       */
      placed?: number[]
      /**
       * The workspaces and packages `for …` names, each as it prints:
       * narrowed to a workspace, it leaves that workspace out
       */
      dependents?: { importer?: number; name: string }[]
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

/** a workspace's path, `root` for the root; a moved one's two */
const workspaceText = ({ path, change }: WorkspaceRow) =>
  change?.change === 'moved' ?
    `${pathText(change.from)} → ${pathText(change.to)}`
  : pathText(path)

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
    more: Pick<PackageCells, 'placed' | 'dependents'> = {},
  ): PackageCells => ({
    kind: 'cells',
    mark: GLYPHS[row.glyph],
    name: safe(name),
    bold: row.direct,
    versions: safe(versions),
    where: safe(where),
    tags: tags.filter(isText).map(safe),
    ...more,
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
      { placed: row.workspaces },
    )
  }

  /** the packages, and the workspaces whose own slot moved */
  const dependentsOf = ({ importers, consumers }: TransitiveRow) => [
    ...[
      ...new Set(
        importers.flatMap(i => diff.sets.slice(i, i + 1).flat()),
      ),
    ]
      .sort((a, b) => a - b)
      .map(importer => ({ importer, name: safe(path(importer)) })),
    ...consumers.map(c => ({
      name: safe(pkgText({ ...c, version: '' })),
    })),
  ]

  const transitive = (row: ViewerRow, r: TransitiveRow) => {
    const { target, from = target, to = target, kind } = r
    // the dependents it is for, or the workspaces it lands in
    const dependents =
      kind === 'instance' || kind === 'dependencies' ?
        dependentsOf(r)
      : undefined
    return cells(
      row,
      pkgText({ ...target, version: '' }),
      versionsText(from, to),
      kind === 're-resolution' ?
        forText(
          (r.follows ? r.consumers : r.kept).map(c =>
            pkgText({ ...c, version: '' }),
          ),
        )
      : dependents ? forText(dependents.map(d => d.name))
      : place(row.workspaces),
      [r.only, outsideText(r.movement, r.from), nextText(r.next)],
      kind === 're-resolution' ? {}
      : dependents ? { dependents }
      : { placed: row.workspaces },
    )
  }

  const of = (row: ViewerRow): Cells => {
    switch (row.kind) {
      case 'advisory': {
        // the version, and how many advisories it brings in
        const { ref, advisories } = row.row
        return cells(
          row,
          pkgText({ ...ref, version: '' }),
          short(ref.version),
          plural(advisories.length, 'advisory', 'advisories'),
          [],
        )
      }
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
      case 'workspace': {
        // the direct rows and every row that land in it
        const { counts } = row
        return cells(
          row,
          workspaceText(row),
          counts.direct ? `${counts.direct} direct` : '',
          plural(counts.changes, 'change'),
          [],
        )
      }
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
          placed: row.workspaces,
        }
      }
    }
  }
  return of
}

type Style =
  | Colour
  | typeof CURSOR.text
  | typeof CURSOR.background
  | 'bold'
  | 'dim'
  | 'inverse'

/** a line as the terminal prints it, on the cursor's bar or not */
const paint = (segs: Seg[], color: boolean, bar = false) =>
  segs
    .map(({ text, colour, bold, dim, inverse, glyph }) => {
      const style: Style[] =
        bar ?
          [
            (glyph && colour !== CURSOR.colour && colour) ||
              CURSOR.text,
            'bold',
            CURSOR.background,
          ]
        : [
            colour,
            bold && 'bold',
            dim && 'dim',
            inverse && 'inverse',
          ].filter((f): f is Style => !!f)
      return color && text && style.length ?
          styleText(style, text, { validateStream: false })
        : text
    })
    .join('')

/**
 * A cell of a row in `width` columns, its last one blank so that two
 * cells never touch: a text that does not fit ends in `…`.
 */
const cell = (text: string, width: number) =>
  `${cut(text, width - 1)} `

/** a line of text that never wraps; an empty one still takes its line */
const line = (key: string, text: string) =>
  $(Text, { key, wrap: 'truncate-end' }, text || ' ')

/** where `where` keeps its 18 columns, the name gives way */
const WHERE = 18

/**
 * The widths of a row's cells, the blank column that ends each one
 * included. `flag` is 0 without a lookup of advisories.
 */
type Widths = {
  name: number
  versions: number
  tags: number
  flag: number
}

/** a row's flag: how many advisories its version brings in, if any */
const flagText = (n: number) => (n ? `${n}!` : '')

/**
 * The widths of the cells of the rows listed: versions 2 columns wider
 * than the longest, at most 20; the name 2 wider than the longest, at
 * most `most`, giving way to where; with a lookup of advisories, the
 * flag 4 columns at the right edge, wider for a flag that needs it; the
 * tags take the rest.
 */
const widthsOf = (
  stops: Stop[],
  cellsOf: (row: ViewerRow) => Cells,
  width: number,
  most: number,
  flagOf?: (row: ViewerRow) => number,
): Widths => {
  let names = 0
  let versions = 0
  let flags = 3
  for (const { entry } of stops) {
    if (entry.kind !== 'row') continue
    if (flagOf) {
      flags = Math.max(flags, flagText(flagOf(entry.row)).length)
    }
    const c = cellsOf(entry.row)
    if (c.kind === 'sentence') continue
    names = Math.max(names, lengthOf(c.name) + (entry.of ? 2 : 0))
    versions = Math.max(versions, lengthOf(c.versions))
  }
  versions = Math.min(20, versions + 2)
  const flag = flagOf ? flags + 1 : 0
  const name = Math.min(
    most,
    names + 2,
    Math.max(8, width - 4 - versions - WHERE - flag),
  )
  return {
    name,
    versions,
    tags: width - 4 - name - versions - WHERE - flag,
    flag,
  }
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

/**
 * Where a row goes, said `within` a workspace: how far past it, or who
 * else it is for
 */
const whereText = (
  { where, placed, dependents }: PackageCells,
  within?: readonly number[],
) => {
  if (!within) return where
  if (placed) {
    const past = placed.filter(i => !within.includes(i)).length
    return past ? `+${plural(past, 'workspace')}` : ''
  }
  return dependents ?
      forText(
        dependents
          .filter(
            d =>
              d.importer === undefined ||
              !within.includes(d.importer),
          )
          .map(d => d.name),
      )
    : where
}

/**
 * The segments of an entry of the list, without its marker. `within` a
 * workspace, where says how far past it the row goes. With a lookup of
 * advisories, a row's flag ends it.
 */
const entrySegs = (
  entry: Entry,
  cellsOf: (row: ViewerRow) => Cells,
  widths: Widths,
  within?: readonly number[],
  flagOf?: (row: ViewerRow) => number,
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
  const { mark, name, bold, versions, tags } = cells
  // a member, under its family or class
  const indent = entry.of ? '  ' : ''
  const tagged = tagsText(tags, widths.tags - 1)
  return [
    glyph(mark),
    seg(cell(indent + name, widths.name), { bold }),
    seg(cell(versions, widths.versions), { colour: mark.colour }),
    seg(cell(whereText(cells, within), WHERE), { dim: true }),
    ...(flagOf ?
      [
        // the flag at the right edge, after a blank column of its own
        seg(
          tagged +
            ' '.repeat(Math.max(0, widths.tags - lengthOf(tagged))),
          { dim: true },
        ),
        seg(
          `${flagText(flagOf(entry.row)).padStart(widths.flag - 1)} `,
          { colour: ADVISORY_COLOURS.advisories, bold: true },
        ),
      ]
    : [seg(tagged, { dim: true })]),
  ]
}

/** one key of the footer: the key bold, its word gray */
type Hint = {
  key: string
  word: string
  /** the hints that do not fit drop, the highest first; 0 stays */
  drop: number
  /** a shorter word, said in its turn to drop before it drops */
  short?: string
  /** a spinner in place of the key: something runs */
  spins?: boolean
  /** the word's colour, when it is not gray */
  colour?: Colour
}

/**
 * The hint of `s`: what it does, a lookup running, or one that did not
 * complete, which `s` asks again; in a narrow footer, without the word
 * `advisories`. None once one has completed, or with `--audit`.
 */
const lookupHint = (
  lookup: Lookup,
  status?: Advisories['status'],
): Hint[] => {
  switch (lookup) {
    case 'idle':
      return [{ key: 's', word: 'advisories', drop: 2 }]
    case 'running':
      return [
        {
          key: '',
          word: 'looking up advisories',
          short: 'looking up',
          drop: 2,
          spins: true,
        },
      ]
    case 'failed': {
      const said = `lookup ${status === 'timeout' ? 'timed out' : 'failed'}`
      return [
        {
          key: 's',
          word: `advisories: ${said}`,
          short: said,
          drop: 2,
          colour: ADVISORY_COLOURS.failed,
        },
      ]
    }
    case 'done':
      return []
  }
}

/** the list's keys: `⏎` reads the detail beside it, or opens it */
const listHints = (pane: boolean, lookup: Hint[]): Hint[] => [
  { key: '↑↓', word: 'move', drop: 3 },
  { key: '⏎', word: pane ? 'read' : 'open', drop: 0 },
  { key: '/', word: 'find', drop: 1 },
  { key: 'd', word: 'direct', drop: 4 },
  { key: 'i', word: 'hidden', drop: 5 },
  ...lookup,
  { key: '?', word: 'legend', drop: 0 },
  { key: 'q', word: 'quit', drop: 0 },
]

/** while the query has the keys, every other key is text */
const QUERY_HINTS: Hint[] = [
  { key: '⏎', word: 'keep', drop: 0 },
  { key: 'esc', word: 'clear', drop: 0 },
]

/** `↑↓` scrolls the legend when it does not fit */
const legendHints = (scrolls: boolean): Hint[] => [
  ...(scrolls ? [{ key: '↑↓', word: 'scroll', drop: 1 }] : []),
  { key: '?', word: 'close', drop: 0 },
  { key: 'q', word: 'quit', drop: 0 },
]

const DETAIL_HINTS: Hint[] = [
  { key: '↑↓', word: 'scroll', drop: 0 },
  { key: 'esc', word: 'back', drop: 0 },
  { key: 'n/p', word: 'next / previous', drop: 1 },
  { key: 'q', word: 'quit', drop: 0 },
]

/**
 * The legend in `width` columns, as the detail lays out lines: every
 * glyph of the list and every tag with what it means, then the counts
 * of the two lockfiles. A meaning that does not fit wraps under itself.
 */
export const legendOf = (
  diff: LockfileDiff,
  width: number,
): Seg[][] => {
  const { entries, importers, more, fewer, other, same } =
    countsOf(diff)
  // as the text's line under its first says them
  const summary: [string, string][] = [
    ['lockfile entries', `${entries.base} → ${entries.head}`],
    [
      'workspaces',
      importers.base === importers.head ?
        String(importers.head)
      : `${importers.base} → ${importers.head}`,
    ],
  ]
  if (more || fewer) {
    summary.push([
      'peer variants',
      [more > 0 && `${more} more`, fewer > 0 && `${fewer} fewer`]
        .filter(isText)
        .join(', '),
    ])
  }
  if (other && same) {
    summary.push([
      'changed',
      `${other} to another version, ${same} at the same version`,
    ])
  }
  const para = (segs: Seg[] = []): Para => ({
    pieces: [segs],
    indent: 0,
    hang: 0,
  })
  /**
   * Its labels in a column 2 wider than the widest, at least 10, then
   * what each means
   */
  type Item = [label: Seg, means: string]
  const block = (items: Item[]): Para[] => {
    const column =
      Math.max(8, ...items.map(([l]) => lengthOf(l.text))) + 2
    return items.map(([label, means]) => ({
      pieces: [
        [{ ...label, text: cut(label.text, column) }],
        ...words(means),
      ],
      indent: 2,
      hang: 2 + column,
    }))
  }
  return linesOf(
    [
      para([seg('LEGEND', { bold: true })]),
      para(),
      ...block(
        [...Object.values(GLYPHS), MORE, FEWER].map((g): Item => [
          seg(g.char, { colour: g.colour, bold: true }),
          g.means,
        ]),
      ),
      para(),
      // a direct dependency's name is bold, a tag dim
      ...block(
        Object.entries(TAGS).map(([tag, means]): Item => [
          seg(tag, tag === 'direct' ? { bold: true } : { dim: true }),
          means,
        ]),
      ),
      para(),
      para([seg('SUMMARY', { bold: true })]),
      para(),
      ...block(
        summary.map(([label, value]): Item => [seg(label), value]),
      ),
    ],
    width,
    true,
  )
}

/** The diff, with what a lookup of advisories says if one was made. */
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

/** The diff, built once: its rows without a lookup of advisories. */
const plainOf = ({ diff, head }: AppProps) => ({
  diff,
  rows: viewerRows(diff, reachedOn(diff, head)),
  cells: once(cellsOf(diff)),
  totals: diff.filter?.totals ?? diff.totals,
  /** the legend in a width */
  legend: once((width: number) => legendOf(diff, width)),
})

/**
 * The diff with a lookup of advisories, made again when one comes: the
 * rows built once, with `SECURITY` first and the same keys
 */
const modelOf = (
  plain: ReturnType<typeof plainOf>,
  { base, head }: AppProps,
  advisories?: Advisories,
) => {
  const { diff, cells } = plain
  const rows = withAdvisories(plain.rows, diff, advisories)
  const { advised } = rows
  return {
    ...plain,
    rows,
    detail: detailOf({ diff, base, head, rows, cells }),
    /** with a lookup, how many advisories a row's version brings in */
    flag:
      advised && ((row: ViewerRow) => advisoryCount(advised, row)),
  }
}

/** a lookup that threw: as one that failed */
const FAILED: Advisories = {
  status: 'failed',
  checked: 0,
  unchecked: [],
  introduced: [],
  fixed: [],
  carried: 0,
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
 * What line 2 says of a lookup of advisories: how many the new
 * versions bring in, or that they bring none, and how many they fix;
 * then, in a long and a short form, a lookup that did not complete or
 * that checked no package
 */
const lookupOf = (
  advised?: Advised,
): { counts: Seg[][]; said?: [long: Seg, short: Seg] } => {
  if (!advised) return { counts: [] }
  const { status, checked, unchecked, introduced, fixed } =
    advised.lookup
  // a package on both sides, or for two reasons, is one
  const left = new Set(
    unchecked.map(u => JSON.stringify([u.kind, u.name, u.version])),
  ).size
  // a complete lookup that checked none is not one that found none
  const said: [long: string, short: string] | undefined =
    status === 'timeout' ?
      ['advisory lookup timed out', 'lookup timed out']
    : status === 'failed' ?
      ['advisory lookup failed', 'lookup failed']
    : status === 'partial' || (!checked && left) ?
      [
        `advisories: ${checked} of ${plural(checked + left, 'package')} checked`,
        `${checked} of ${checked + left} checked`,
      ]
    : undefined
  const counts = [
    introduced.length ?
      seg(plural(introduced.length, 'advisory', 'advisories'), {
        colour: ADVISORY_COLOURS.advisories,
        bold: true,
      })
    : !said &&
      seg('no new advisories', { colour: ADVISORY_COLOURS.fixed }),
    fixed.length > 0 &&
      seg(`${fixed.length} fixed`, {
        colour: ADVISORY_COLOURS.fixed,
      }),
  ]
    .filter((s): s is Seg => !!s)
    .map(s => [s])
  if (!said) return { counts }
  const yellow = (text: string) =>
    seg(text, { colour: ADVISORY_COLOURS.lookup })
  return { counts, said: [yellow(said[0]), yellow(said[1])] }
}

/** A chip of line 3: one that gives way is cut when the line is short. */
type Chip = { text: string; gives?: boolean }

/**
 * Line 3: under a filter, the filter dim; an inverse chip per narrowing
 * of the list, and `esc clears` when Esc undoes one. The filter gives
 * way to the chips, then a chip that gives way to the others.
 */
const chipsLine = (
  m: Model,
  chips: Chip[],
  clears: boolean,
  columns: number,
): Seg[] => {
  const narrowingOf = (list: Chip[]) => [
    ...list.flatMap(c => [
      seg(' '),
      seg(` ${c.text} `, { inverse: true }),
    ]),
    ...(clears ? [seg(' '), seg('esc clears', { dim: true })] : []),
  ]
  // a filter cut to `…` keeps two columns
  const over =
    widthOf(narrowingOf(chips)) - columns + (m.diff.filter ? 2 : 0)
  const narrowing = narrowingOf(
    over > 0 ?
      chips.map(c =>
        c.gives ?
          {
            text: cut(
              c.text,
              Math.max(4, lengthOf(c.text) - over),
            ).trimEnd(),
          }
        : c,
      )
    : chips,
  )
  if (!m.diff.filter) return narrowing
  // the filter gives way to the chips
  const filter = ` ${safe(filterText(m.diff.filter))}`
  const room = columns - widthOf(narrowing) - 1
  return [
    seg(
      chips.length && lengthOf(filter) > room ?
        cut(filter, Math.max(1, room))
      : filter,
      { dim: true },
    ),
    ...(chips.length ? [seg(' '), ...narrowing] : []),
  ]
}

/**
 * `LOCKFILE DIFF`, the two sides and how many packages changed; then
 * the counts and the bar; then, under a filter or while something
 * narrows the list, line 3.
 */
export const Header = ({
  m,
  columns,
  color,
  chips,
  clears,
}: Props & { chips: Chip[]; clears: boolean }): ReactElement => {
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
  const lookup = lookupOf(rows.advised)
  const counts = [
    ...[
      totals.added &&
        seg(`+${totals.added} added`, {
          colour: COUNT_COLOURS.added,
        }),
      totals.removed &&
        seg(`-${totals.removed} removed`, {
          colour: COUNT_COLOURS.removed,
        }),
      totals.changed &&
        seg(`${totals.changed} changed`, {
          colour: COUNT_COLOURS.changed,
        }),
    ]
      .filter((s): s is Seg => !!s)
      .map(s => [s]),
    ...lookup.counts,
  ]
  const hidden =
    rows.hidden ? [[seg(`${rows.hidden} hidden`, { dim: true })]] : []
  const second = (groups: Seg[][]) => [
    seg(' '),
    ...groups.flatMap((g, i) => (i ? [seg('   '), ...g] : g)),
  ]
  // the bar drops under 70 columns, and where it does not fit whole;
  // then the hidden count; then what a lookup says takes its short
  // form and stays, and the counts before it give way whole from the
  // end. Without a lookup's words, its counts give way whole and the
  // package counts are cut.
  const bar = barOf(rows)
  const { said } = lookup
  const long = said ? [[said[0]]] : []
  const short = said ? [[said[1]]] : []
  const drops = said ? counts.length : lookup.counts.length
  const tries = [
    ...(bar.length > 0 && columns >= 70 ?
      [[...counts, ...long, ...hidden, bar]]
    : []),
    [...counts, ...long, ...hidden],
    [...counts, ...long],
    ...Array.from({ length: drops + 1 }, (_, n) => [
      ...counts.slice(0, counts.length - n),
      ...short,
    ]),
  ].map(second)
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
    // the first that fits, else the last
    tries.reduceRight((last, l) =>
      widthOf(l) <= columns ? l : last,
    ),
    ...(diff.filter || chips.length ?
      [chipsLine(m, chips, clears, columns)]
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
  within,
}: Props & {
  entry: Entry
  cursor: boolean
  widths: Widths
  /** the importers of the workspace the list is narrowed to */
  within?: readonly number[]
}): ReactElement => {
  const segs = entrySegs(entry, m.cells, widths, within, m.flag)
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
  // the column a spinner draws itself in
  const spinner = seg(' ')
  const segsOf = (list: Hint[]) => [
    seg(' '),
    ...list.flatMap(h => [
      h.spins ? spinner : seg(h.key, { bold: true }),
      seg(` ${h.word}   `, { colour: h.colour ?? MUTED }),
    ]),
  ]
  let kept = hints
  while (widthOf(segsOf(kept)) > room && kept.some(h => h.drop)) {
    const worst = Math.max(...kept.map(h => h.drop))
    // in its turn, a hint with a shorter word says that first
    const long = kept.find(
      (h): h is Hint & { short: string } =>
        h.drop === worst && !!h.short,
    )
    kept =
      long ?
        kept.map(h =>
          h === long ? { ...h, word: long.short, short: '' } : h,
        )
      : kept.filter(h => h.drop !== worst)
  }
  const segs = fit([...fit(segsOf(kept), room), ...right], columns)
  const at = segs.indexOf(spinner)
  if (at === -1) return line('footer', paint(segs, color))
  const spin = $(Spinner, { type: 'dots' })
  return $(
    Text,
    { key: 'footer', wrap: 'truncate-end' },
    paint(segs.slice(0, at), color),
    color ? $(Text, { bold: true }, spin) : spin,
    paint(segs.slice(at + 1), color),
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

/** the first line of a window of `height` lines that shows `at` */
const windowTop = (at: number, length: number, height: number) =>
  Math.max(0, Math.min(at - Math.floor(height / 2), length - height))

/** the detail is beside the list from this many columns */
const PANE_FROM = 100

/** the width of the detail beside the list: 42% of it, 44 to 64 columns */
const paneOf = (columns: number) =>
  columns < PANE_FROM ? 0 : (
    Math.max(44, Math.min(64, Math.floor(columns * 0.42)))
  )

/**
 * The detail of the cursor's entry: `height` lines of `width` columns,
 * each starting with a blank one. Beside the list, a line in `border`
 * comes before it.
 */
export const Detail = ({
  lines,
  width,
  height,
  color,
  border,
}: {
  lines: Seg[][]
  width: number
  height: number
  color: boolean
  border?: Colour
}): ReactElement =>
  $(
    Box,
    {
      flexDirection: 'column',
      width: width + (border ? 1 : 0),
      flexShrink: 0,
    },
    ...Array.from({ length: height }, (_, i) =>
      line(
        `detail ${i}`,
        (border ?
          paint([seg(PANE.char, { colour: border })], color)
        : '') +
          paint(fit([seg(' '), ...(lines[i] ?? [])], width), color),
      ),
    ),
  )

/**
 * The chip of each narrowing of the list: the workspace, whose path
 * gives way to the others, `direct only`, then the query
 */
const chipsOf = (m: Model, state: State): Chip[] => [
  ...[workspaceOf(m.rows, state.workspace)]
    .filter(row => row !== undefined)
    .map(row => ({
      text: `in ${safe(workspaceText(row))}`,
      gives: true,
    })),
  ...(state.direct ? [{ text: 'direct only' }] : []),
  ...(state.narrowed.includes('query') ?
    [{ text: `/${safe(state.query)}` }]
  : []),
]

/**
 * The lockfile diff in the terminal's window: a header, the rows in
 * sections by kind of change, the detail of the cursor's row beside
 * them from 100 columns, and a footer. Below 100 columns the detail
 * takes the screen when it has the keys. `/` narrows the list as a
 * query is typed, `d` to direct dependencies; the legend is over the
 * screen. Without `--audit`, `s` looks up advisories while every other
 * key works.
 */
export const App = (props: AppProps): ReactElement => {
  const [plain] = useState(() => plainOf(props))
  // with what `--audit` looked up, then with what `s` did
  const [m, setModel] = useState(() =>
    modelOf(plain, props, props.advisories),
  )
  const { audit, color } = props
  const [state, setState] = useState(() =>
    startOf(m.rows, props.all, audit ? 'idle' : 'done'),
  )
  const { columns, rows } = useWindowSize()
  const { exit } = useApp()
  const pane = paneOf(columns)
  // a blank column before it
  const detailWidth = (pane || columns) - 1
  const legend = m.legend(columns - 1)
  /** the header's lines, line 3 and the blank one under them included */
  const headerOf = (s: State) =>
    m.diff.filter || chipsOf(m, s).length ? 4 : 3
  const heightOf = (s: State) => Math.max(1, rows - headerOf(s) - 1)
  const inputOf = (s: State): ViewerInput => ({
    rows: m.rows,
    detailLines: entry =>
      linesOf(m.detail(entry), detailWidth, true).length,
    legendLines: legend.length,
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
  // the lookup of `s`; once the viewer has closed, what it returns is
  // not drawn
  useEffect(() => {
    if (state.lookup !== 'running' || !audit) return
    let open = true
    const run = async () => {
      try {
        return await audit()
      } catch {
        return FAILED
      }
    }
    void run().then(lookup => {
      if (!open) return
      const { status } = lookup
      const next = modelOf(plain, props, lookup)
      // the cursor kept on its row, from the rows it is shown in
      setState(s =>
        reduce(
          s,
          {
            type: 'looked',
            lookup:
              status === 'complete' || status === 'partial' ?
                'done'
              : 'failed',
            rows: next.rows,
          },
          inputOf(s),
        ),
      )
      setModel(next)
    })
    return () => {
      open = false
    }
  }, [state.lookup, audit])

  const height = heightOf(state)
  const { query } = state
  // only the lines in the window are laid out
  const { lines, stops, at } = listingOf(m.rows, state)
  const here = stops[at]
  const keys = state.keys === 'detail'
  const header = $(Header, {
    key: 'header',
    m,
    columns,
    color,
    chips: chipsOf(m, state),
    clears: state.narrowed.length > 0,
  })
  let body: ReactElement[]
  if (state.legend !== undefined) {
    const scroll = Math.min(
      state.legend,
      Math.max(0, legend.length - height),
    )
    body = [
      header,
      $(Detail, {
        key: 'legend',
        lines: legend.slice(scroll, scroll + height),
        width: columns,
        height,
        color,
      }),
    ]
  } else {
    // made only when it is drawn
    const detail =
      here && (pane || keys) ?
        linesOf(m.detail(here.entry), detailWidth, keys)
      : []
    const scroll = Math.min(
      state.scroll,
      Math.max(0, detail.length - height),
    )
    if (keys && !pane) {
      // the detail takes the screen
      body = [
        header,
        $(Detail, {
          key: 'detail',
          lines: detail.slice(scroll, scroll + height),
          width: columns,
          height,
          color,
        }),
      ]
    } else {
      const width = pane ? columns - pane - 1 : columns
      const top = windowTop(here?.line ?? 0, lines.length, height)
      const widths = widthsOf(
        stops,
        m.cells,
        width,
        pane ? 36 : 30,
        m.flag,
      )
      const within = workspaceOf(m.rows, state.workspace)?.workspaces
      // what a list with no row says
      const empty =
        state.narrowed.length || state.direct ?
          [
            seg(' nothing matches', { dim: true }),
            ...(state.narrowed.length ?
              [seg('  esc clears', { dim: true })]
            : []),
          ]
        : [seg(' nothing to list', { dim: true })]
      const list = [
        ...(stops.length ?
          []
        : [line('empty', paint(fit(empty, width), color))]),
        ...lines.slice(top, top + height).map((l: Line, i) =>
          l.kind === 'heading' ?
            $(Heading, {
              key: `heading ${l.section.key}`,
              section: l.section,
              columns: width,
              color,
            })
          : l.kind === 'blank' ? line(`blank ${top + i}`, '')
          : $(Row, {
              key: l.entry.key,
              m,
              columns: width,
              color,
              entry: l.entry,
              cursor: l.stop === at,
              widths,
              within,
            }),
        ),
      ]
      // beside the list, what does not fit says how to read it
      const row =
        here?.entry.kind === 'row' ? here.entry.row : undefined
      const members =
        row && 'members' in row && !queryOpens(row, query) ?
          row.key
        : undefined
      const shown =
        keys ? detail.slice(scroll, scroll + height)
        : detail.length > height ?
          [
            ...detail.slice(0, height - 1),
            [
              seg('  '),
              seg(
                row?.kind === 'workspace' ? `… ${NARROWS}`
                : members === undefined ? '… ⏎ reads the rest'
                : state.openMembers.has(members) ?
                  '… ⏎ folds them in the list'
                : '… ⏎ unfolds them in the list',
                { dim: true },
              ),
            ],
          ]
        : detail
      body =
        pane ?
          [
            header,
            $(
              Box,
              { key: 'body', flexDirection: 'row' },
              $(
                Box,
                { flexDirection: 'column', width, flexShrink: 0 },
                ...list,
              ),
              $(Detail, {
                lines: shown,
                width: pane,
                height,
                color,
                border: keys ? PANE.keys : PANE.colour,
              }),
            ),
          ]
        : [header, ...list]
    }
  }
  const hints =
    state.legend !== undefined ? legendHints(legend.length > height)
    : keys ? DETAIL_HINTS
    : state.keys === 'query' ? QUERY_HINTS
    : listHints(
        !!pane,
        lookupHint(state.lookup, m.rows.advised?.lookup.status),
      )

  return $(
    Box,
    {
      flexDirection: 'column',
      width: columns,
      height: rows,
      overflow: 'hidden',
    },
    $(Box, { flexDirection: 'column', flexGrow: 1 }, ...body),
    $(Footer, {
      hints,
      position: positionOf(stops, at),
      columns,
      color,
    }),
  )
}
