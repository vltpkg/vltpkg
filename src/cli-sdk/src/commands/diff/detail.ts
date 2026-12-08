import type { DepID } from '@vltpkg/dep-id'
import { importerPath, refOf, routes } from '@vltpkg/graph'
import type {
  Graph,
  LockfileDiff,
  LockfileDiffTypes,
  RouteHop,
} from '@vltpkg/graph'
import type { Cells } from './app.ts'
import type {
  DirectRow,
  FoldedRow,
  NonEmpty,
  TransitiveRow,
} from './rows.ts'
import type {
  Advised,
  Entry,
  Reached,
  ViewerRow,
  ViewerRows,
  WorkspaceDependency,
  WorkspaceRow,
} from './sections.ts'
import {
  columnsOf,
  fit,
  lengthOf,
  safe,
  seg,
  widthOf,
} from './segs.ts'
import type { Seg } from './segs.ts'
import { movementWords, pkgText } from './text-direct.ts'
import {
  consumerText,
  storedFlagText,
  viaText,
} from './text-transitive.ts'
import {
  cmp,
  FIELD_WORDS,
  pathText,
  plural,
  push,
  severityOf,
  severityRank,
  short,
} from './text.ts'
import {
  ADVISORY_COLOURS,
  COUNT_COLOURS,
  GLYPHS,
  HEADING,
  MISSING,
  NARROWS,
  ROUTE,
  severityColour,
} from './theme.ts'
import type { Mark } from './theme.ts'

type Advisory = LockfileDiffTypes.Advisory
type Consumer = LockfileDiffTypes.Consumer
type Movement = LockfileDiffTypes.Movement
type PackageRef = LockfileDiffTypes.PackageRef
type SlotChange = LockfileDiffTypes.SlotChange
type SlotSide = LockfileDiffTypes.SlotSide
type Via = LockfileDiffTypes.Via
type WorkspaceSlot = LockfileDiffTypes.WorkspaceSlot

/**
 * A line of the detail before it is laid out to a width: pieces that
 * go on one line while they fit, each kept whole unless it is wider
 * than the line.
 */
export type Para = {
  pieces: Seg[][]
  /** columns before its first line */
  indent: number
  /** columns before each line it wraps to */
  hang: number
  /**
   * - `value`: one line, cut with `…` beside the list, wrapped in full
   *   when the detail has the keys
   * - `whole`: always wrapped in full
   */
  long?: 'value' | 'whole'
  /** at most this many lines, the last saying how many pieces it leaves out */
  most?: number
  /** the text between two pieces that a line does not end in */
  sep?: string
}

const para = (
  pieces: Seg[][],
  more: Partial<Omit<Para, 'pieces'>> = {},
): Para => ({ pieces, indent: 2, hang: 2, ...more })

/** a value that, wrapped, goes on deeper than it starts */
const valuePara = (segs: Seg[]) =>
  para([segs], { long: 'value', hang: 4 })

const blank = (n: number): Seg[] => (n ? [seg(' '.repeat(n))] : [])

/** a line without the spaces, or the `sep`, it ends in */
const trimmed = (line: Seg[], sep?: string): Seg[] => {
  const out = [...line]
  for (let last = out.pop(); last; last = out.pop()) {
    if (last.text === sep) continue
    const text = last.text.replace(/ +$/, '')
    if (text) return [...out, { ...last, text }]
  }
  return out
}

/** the first `n` columns of a line, and the rest */
const split = (segs: Seg[], n: number): [Seg[], Seg[]] => {
  const head: Seg[] = []
  let left = n
  for (const [i, s] of segs.entries()) {
    if (lengthOf(s.text) <= left) {
      head.push(s)
      left -= lengthOf(s.text)
      continue
    }
    let kept = ''
    let rest = ''
    for (const char of s.text) {
      if (!rest && columnsOf(char) <= left) {
        kept += char
        left -= columnsOf(char)
      } else rest += char
    }
    return [
      [...head, { ...s, text: kept }],
      [{ ...s, text: rest }, ...segs.slice(i + 1)],
    ]
  }
  return [head, []]
}

/** a para's lines, each with how many pieces start on it */
const flow = (
  { pieces, indent, hang, sep }: Para,
  width: number,
  wrap: boolean,
) => {
  const lines: { segs: Seg[]; starts: number }[] = []
  let line = { segs: blank(indent), starts: 0 }
  let col = indent
  // where the line's text starts: past it, a piece that does not fit
  // goes to the next line
  let start = indent
  const next = () => {
    lines.push({ ...line, segs: trimmed(line.segs, sep) })
    line = { segs: blank(hang), starts: 0 }
    col = start = hang
  }
  for (const piece of pieces) {
    const fits = () => col + widthOf(trimmed(piece, sep)) <= width
    if (col > start && !fits()) next()
    line.starts++
    if (fits()) {
      line.segs.push(...piece)
      col += widthOf(piece)
    } else if (!wrap) {
      // cut where the line ends
      line.segs.push(...fit(piece, width - col))
      col = width
    } else {
      // in full, a line at a time; a line holds at least a character
      let [head, rest] = split(piece, Math.max(2, width - col))
      while (rest.length) {
        line.segs.push(...head)
        next()
        ;[head, rest] = split(rest, Math.max(2, width - col))
      }
      line.segs.push(...head)
      col += widthOf(head)
    }
  }
  lines.push({ ...line, segs: trimmed(line.segs) })
  return lines
}

/**
 * The detail's lines in `width` columns. Beside the list a long value
 * is cut; `full`, when the detail has the keys, wraps it in full. A
 * list of `most` lines says how many it leaves out either way.
 */
export const linesOf = (
  paras: Para[],
  width: number,
  full: boolean,
): Seg[][] =>
  paras.flatMap(p => {
    if (p.long === 'value' && !full) {
      return [
        trimmed(fit([...blank(p.indent), ...p.pieces.flat()], width)),
      ]
    }
    const wrap = full || p.long === 'whole'
    const lines = flow(p, width, wrap)
    const { most = lines.length } = p
    if (lines.length <= most) return lines.map(l => l.segs)
    // the pieces of its first lines, and how many more
    for (
      let kept = lines
        .slice(0, most)
        .reduce((n, l) => n + l.starts, 0);
      ;
      kept--
    ) {
      const shorter = flow(
        {
          ...p,
          pieces: [
            ...p.pieces.slice(0, kept),
            [seg(`… ${p.pieces.length - kept} more`, { dim: true })],
          ],
        },
        width,
        wrap,
      )
      if (shorter.length <= most) return shorter.map(l => l.segs)
    }
  })

/** What the detail is drawn from. */
export type DetailInput = {
  diff: LockfileDiff
  base: Graph
  head: Graph
  /** the rows of the diff, built once */
  rows: ViewerRows
  /** what the list says of a row */
  cells: (row: ViewerRow) => Cells
}

/** a row about a package */
type PackageRow = Exclude<
  ViewerRow,
  { kind: 'check' | 'folded' | 'follows' | 'workspace' }
>

/** what the detail says of a package row, read from the row */
type Subject = {
  /** the package at the version the row is about */
  target?: PackageRef
  /** a move between two versions */
  from?: PackageRef
  to?: PackageRef
  packageIndex?: number
  /** the release type and direction, or what happened to it */
  words: string[]
  /** `direct dependency` or `transitive` */
  kind?: string
  /** said after its tags */
  more: string[]
  via?: Via
  /**
   * The workspaces (as indexes into `diff.sets`) and packages it moved
   * for
   */
  dependents?: { sets: number[]; consumers: Consumer[] }
  /** index into `diff.sets`: the workspaces that reach it */
  set?: number
  /**
   * The workspaces its row lands in, when the row says them: a direct
   * dependency, or a row the diff gives no reach of its own
   */
  reach?: number[]
  workspaces: number[]
  brings?: DirectRow['brings']
  slots: SlotChange[]
  peers: Consumer[]
}

const isDirectRow = (
  r: DirectRow | WorkspaceDependency,
): r is DirectRow => !('workspace' in r)

const isTransitive = (
  r: ViewerRow,
): r is Extract<ViewerRow, { kind: 'transitive' }> =>
  r.kind === 'transitive'

const isCells = (c: Cells): c is Extract<Cells, { kind: 'cells' }> =>
  c.kind === 'cells'

const isText = (text: string | false | undefined): text is string =>
  !!text

const signWords = (sign?: '+' | '-') =>
  sign === '+' ? 'added' : 'removed'

/** `major update`, `patch downgrade`, `other version` */
const moveWords = (m: Movement, from: PackageRef) =>
  m.direction === 'other' ?
    movementWords(m, from)
  : `${String(m.releaseType)} ${m.direction === 'down' ? 'downgrade' : 'update'}`

/** what an edit of a workspace's dependency did */
const editWords = (r: DirectRow): string[] =>
  r.sign ? [signWords(r.sign)]
  : r.movement && r.from ? [moveWords(r.movement, r.from)]
  : r.otherPackage ? ['another package']
  : [
      r.specs.length > 1 && `spec ${r.specs.join(' → ')}`,
      r.types.length > 1 && r.types.join(' → '),
    ].filter(isText)

const transitiveWords = (r: TransitiveRow): string[] => {
  const { target, from = target } = r
  const moved = [r.movement]
    .filter(m => m !== undefined)
    .map(m => moveWords(m, from))
  switch (r.kind) {
    case 'replacement':
      return moved
    case 'version':
      return [signWords(r.sign)]
    case 're-resolution':
      return [...moved, 're-resolved']
    case 'instance':
      return ['moved to another instance']
    case 'dependencies':
      return ['its dependencies changed']
  }
}

/** the class of changes hidden by default a member is in */
const classWords = (f: FoldedRow): string => {
  switch (f.kind) {
    case 'rekeyed':
      return 're-keyed'
    case 'variants':
      return 'more or fewer peer variants'
    case 'links':
      return 'links moved between instances of one version'
    case 'stored':
      return `stored differently (${FIELD_WORDS[f.field]})`
    case 'dev-only':
      return f.side === 'head' ? 'now dev-only' : 'no longer dev-only'
    case 'flag':
      return `${f.side} lockfile: stored with the ${f.flag} flag`
    case 'stored-flag':
      return storedFlagText(f.content)
  }
}

const transitiveSubject = (
  r: TransitiveRow,
  workspaces: number[],
): Subject => {
  const { target, from = target, to = target } = r
  return {
    target,
    from,
    to,
    packageIndex: r.packageIndex,
    words: transitiveWords(r),
    kind: 'transitive',
    more: [
      r.stays && `${short(from.version)} stays`,
      r.alreadyLocked && `${short(to.version)} was already locked`,
    ].filter(isText),
    via: r.via,
    // as the list's `for` says them
    dependents:
      r.kind === 're-resolution' ?
        { sets: [], consumers: r.follows ? r.consumers : r.kept }
      : r.kind === 'instance' || r.kind === 'dependencies' ?
        { sets: r.importers, consumers: r.consumers }
      : undefined,
    set: r.set,
    // a re-resolution, or an instance, where the list says it lands
    reach: r.set === undefined ? workspaces : undefined,
    workspaces,
    slots: r.slots,
    peers: r.peers,
  }
}

const subjectOf = (row: PackageRow): Subject => {
  switch (row.kind) {
    case 'direct': {
      const [first] = row.rows
      const [r] = row.rows.filter(isDirectRow)
      const { from, to } = first
      return {
        target: to ?? from,
        from,
        to,
        packageIndex: r?.packageIndex,
        words: r ? editWords(r) : [signWords(first.sign)],
        kind: 'direct dependency',
        more: [],
        reach: row.workspaces,
        workspaces: row.workspaces,
        // the same for every edit of one movement: taken once
        brings: r?.brings,
        slots: r?.slots ?? [],
        peers: r?.peers ?? [],
      }
    }
    case 'transitive':
      return transitiveSubject(row.row, row.workspaces)
    case 'member':
      return {
        target: row.member,
        words: [classWords(row.of)],
        more: [],
        workspaces: [],
        slots: [],
        peers: [],
      }
    case 'advisory': {
      const { ref, advisories } = row.row
      return {
        target: ref,
        words: [
          `${plural(advisories.length, 'advisory', 'advisories')} this version brings`,
        ],
        more: [],
        workspaces: [],
        slots: [],
        peers: [],
      }
    }
    case 'family': {
      // what its members share: their versions, how they got here
      const members = row.members.filter(isTransitive)
      return {
        words: members
          .slice(0, 1)
          .flatMap(m => transitiveWords(m.row)),
        kind: 'transitive',
        more: [],
        via: members[0]?.row.via,
        workspaces: row.workspaces,
        slots: [],
        peers: [],
      }
    }
  }
}

/** between the words of the second line */
const SEP = ' · '

const heading = (label: string): Para[] => [
  para([], { indent: 0 }),
  para([[seg(label, { bold: true, colour: HEADING })]], {
    indent: 0,
  }),
]

/** one piece per word, each with the spaces after it */
export const words = (text: string, style: Omit<Seg, 'text'> = {}) =>
  text.split(/(?<= )(?=[^ ])/).map(w => [seg(w, style)])

/** a list with `join` after every item but the last */
const joined = (items: Seg[][], join: Seg) =>
  items.map((item, i) =>
    i < items.length - 1 ? [...item, join] : item,
  )

const glyph = (mark: Mark) =>
  seg(`${mark.char} `, { colour: mark.colour })

/**
 * A row as the list says it: its glyph, its name and its versions, or
 * its sentence, wrapped in full.
 */
const rowPara = (
  c: Cells,
  { indent = 2, bold = false, versions = true } = {},
) =>
  isCells(c) ?
    para(
      [
        [glyph(c.mark), seg(c.name, { bold }), seg('  ')],
        ...(versions ?
          [[seg(c.versions, { colour: c.mark.colour })]]
        : []),
      ],
      { indent, hang: indent + 2 },
    )
  : para([[glyph(c.mark)], ...words(c.text, { bold })], {
      indent,
      hang: indent + 2,
      long: 'whole',
    })

/** what a missing severity says */
const NO_SEVERITY = '(none)'

/**
 * The advisories a version brings in, by severity as the lookup says
 * each, the known ones first, with their identifiers: the CVE id, else
 * the advisory id, else the alert type. Then how many the version it
 * replaces had that it does not, and theirs.
 */
const advisoryParas = (brings: Advisory[], fixes: Advisory[]) => {
  const idOf = (a: Advisory) => safe(a.id ?? a.type)
  const bySeverity = new Map<string, string[]>()
  for (const a of brings) push(bySeverity, severityOf(a), idOf(a))
  const groups: [label: Seg, ids: string[], dim: boolean][] = [
    ...[...bySeverity]
      .sort(
        ([a], [b]) => severityRank(a) - severityRank(b) || cmp(a, b),
      )
      .map(([severity, ids]): [Seg, string[], boolean] => [
        seg(severity ? safe(severity) : NO_SEVERITY, {
          colour: severityColour(severity),
          bold: true,
        }),
        ids,
        false,
      ]),
    ...(fixes.length ?
      [
        [
          seg(`fixes ${fixes.length}`, {
            colour: ADVISORY_COLOURS.fixed,
          }),
          fixes.map(idOf),
          true,
        ] satisfies [Seg, string[], boolean],
      ]
    : []),
  ]
  // the identifiers in a column 2 wider than the widest label, at most
  // as wide as `critical` and 2: a longer label has them under it
  const column =
    Math.min(
      Math.max(7, ...groups.map(([label]) => lengthOf(label.text))),
      8,
    ) + 2
  return groups.flatMap(([label, ids, dim]) => {
    const pieces = ids
      .sort(cmp)
      .map((id, i) => [
        seg(i < ids.length - 1 ? `${id}  ` : id, { dim }),
      ])
    const pad = column - lengthOf(label.text)
    return pad >= 2 ?
        [
          para([[label, seg(' '.repeat(pad))], ...pieces], {
            hang: 2 + column,
          }),
        ]
      : [
          para([[label]]),
          para(pieces, { indent: 2 + column, hang: 2 + column }),
        ]
  })
}

/**
 * The packages of a family that bring advisories in or fix some, each
 * version once, with how many: its own detail says which
 */
const memberParas = (advised: Advised, members: ViewerRow[]) => {
  const versions = new Map(
    members.filter(isTransitive).map(m => {
      const { kind, name, version } = m.row.target
      return [JSON.stringify([kind, name, version]), m]
    }),
  )
  return [...versions.values()].flatMap(m => {
    const { target } = m.row
    const brings = advised.brings(target).length
    const fixes = advised.fixes(target).length
    if (!brings && !fixes) return []
    const mark = GLYPHS[m.glyph]
    return [
      para(
        [
          [
            glyph(mark),
            seg(safe(pkgText({ ...target, version: '' }))),
            seg('  '),
          ],
          [
            seg(safe(short(target.version)), { colour: mark.colour }),
            seg('  '),
          ],
          ...(brings ?
            [
              [
                seg(plural(brings, 'advisory', 'advisories'), {
                  colour: ADVISORY_COLOURS.advisories,
                  bold: true,
                }),
                seg('  '),
              ],
            ]
          : []),
          ...(fixes ?
            [
              [
                seg(`fixes ${fixes}`, {
                  colour: ADVISORY_COLOURS.fixed,
                }),
              ],
            ]
          : []),
        ],
        { hang: 4 },
      ),
    ]
  })
}

/** a dependency of the package that differs between its versions */
const slotPara = ({ name, from, to }: SlotChange) => {
  // the package of the slot's own name by its version only
  const end = (s: SlotSide) =>
    !s.target ?
      s.unresolved ?
        '(unresolved)'
      : ''
    : !s.target.kind && s.target.name === name ?
      short(s.target.version)
    : pkgText(s.target)
  const what =
    from && to ?
      [
        from.spec !== to.spec && `${from.spec} → ${to.spec}`,
        end(from) !== end(to) && `${end(from)} → ${end(to)}`,
        from.type !== to.type && `${from.type} → ${to.type}`,
      ]
        .filter(isText)
        .join(', ')
    : [from, to]
        .filter(s => s !== undefined)
        .map(s => s.spec + (s.type === 'prod' ? '' : ` (${s.type})`))
        .join('')
  return para(
    [
      [
        glyph(
          !from ? GLYPHS.added
          : !to ? GLYPHS.removed
          : GLYPHS.edited,
        ),
        seg(safe(name)),
        seg('  '),
      ],
      [seg(safe(what), { dim: true })],
    ],
    { long: 'value', hang: 4 },
  )
}

/** a dependency of a workspace added or removed with it */
const workspaceSlotPara = (
  mark: Mark,
  { name, type, target }: WorkspaceSlot,
) =>
  para(
    [
      [glyph(mark), seg(safe(name)), seg('  ')],
      [
        seg(
          safe(
            (!target ? '(unresolved)'
            : !target.kind && target.name === name ?
              short(target.version)
            : pkgText(target)) +
              (type === 'prod' ? '' : ` (${type})`),
          ),
          { dim: true },
        ),
      ],
    ],
    { long: 'value', hang: 4 },
  )

/** a package's key among the instances of a graph */
const refKey = ({ kind, name, version }: PackageRef) =>
  JSON.stringify([kind, name, version])

/** the instances of each package at a version, by graph */
const made = new WeakMap<Graph, Map<string, DepID[]>>()
const idsOf = (graph: Graph) => {
  const known = made.get(graph)
  if (known) return known
  const ids = new Map<string, DepID[]>()
  for (const node of graph.nodes.values()) {
    push(ids, refKey(refOf(node)), node.id)
  }
  made.set(graph, ids)
  return ids
}

/**
 * `raw` as the diff says it: the diff says a url without its
 * credentials, each as `***`
 */
const sameAs = (said: string, raw: string) => {
  const parts = said.split('***')
  let at = 0
  for (const [i, part] of parts.entries()) {
    const found =
      i === 0 ? 0
      : i === parts.length - 1 ? raw.length - part.length
      : raw.indexOf(part, at)
    if (found < at || !raw.startsWith(part, found)) return false
    at = found + part.length
  }
  return at === raw.length
}

/** the ids of a package at a version in a graph, if it has some */
const idsAt = (graph: Graph, ref: PackageRef) => {
  const ids = idsOf(graph)
  const key = refKey(ref)
  if (ids.has(key) || !key.includes('***')) return ids.get(key)
  // a url said without its credentials
  const found = [...ids]
    .filter(([k]) => sameAs(key, k))
    .flatMap(([, list]) => list)
  return found.length ? found : undefined
}

/**
 * Where a package is reached in a graph: the workspaces, as indexes
 * into `diff.importers`, that depend on the instances of `ids` the
 * graph has, else on any instance of it at its version, through other
 * packages and workspaces too. With `by`, only through the instances
 * of those packages that depend on it. Under `--scope`, only the
 * workspaces the diff names, which are those inside the scope.
 */
export const reachedOn = (
  diff: LockfileDiff,
  graph: Graph,
): Reached => {
  const inside =
    diff.filter?.scope === undefined ?
      undefined
    : new Set(diff.sets.flat())
  return (ref, ids, by) => {
    const at = ids.filter(id => graph.nodes.has(id))
    const through =
      by && new Set(by.flatMap(d => idsAt(graph, d) ?? []))
    // every package and workspace above them, walking the edges back
    const above = new Set(
      (at.length ? at : (idsAt(graph, ref) ?? []))
        .map(id => graph.nodes.get(id))
        .filter(node => node !== undefined)
        .flatMap(node => [...node.edgesIn].map(e => e.from))
        .filter(node => !through || through.has(node.id)),
    )
    for (const node of above) {
      for (const { from } of node.edgesIn) above.add(from)
    }
    return [...above]
      .filter(node => graph.importers.has(node))
      .map(node => diff.importers.indexOf(importerPath(node.id)))
      .filter(i => !inside || inside.has(i))
      .sort((a, b) => a - b)
  }
}

/** one way down from the workspaces, and the workspaces that take it */
type Way = { hops: RouteHop[]; importers: NonEmpty<DepID> }

/** the routes to a package, and the side they were read on */
type Found = {
  side: 'head' | 'base'
  /** the importers that reach it */
  reached: DepID[]
  ways: Way[]
}

/**
 * The detail of the rows of a diff, as blocks of lines, each said only
 * when it has something to say. Made again only when the cursor moves
 * to another entry.
 */
export const detailOf = ({
  diff,
  base,
  head,
  rows,
  cells,
}: DetailInput) => {
  const graphs = { base, head }
  const all = rows.sections.flatMap(s => s.rows)

  /**
   * The routes to a package at a version: on head, on base for a
   * version that left. Hops from a workspace to a workspace are left
   * out, routes with the same hops are one, the shortest first.
   */
  const waysOf = (ref: PackageRef): Found => {
    for (const side of ['head', 'base'] as const) {
      const graph = graphs[side]
      const ids = idsAt(graph, ref)
      if (!ids) continue
      const importers = new Set([...graph.importers].map(n => n.id))
      const ways = new Map<string, Way>()
      const reached = new Set<DepID>()
      for (const { importer, hops } of ids.flatMap(id =>
        routes(graph, id),
      )) {
        reached.add(importer)
        // from the first hop that is not a workspace
        const first = hops.findIndex(h => !importers.has(h.id))
        const down = first === -1 ? [] : hops.slice(first)
        const key = JSON.stringify(down.map(h => [h.name, h.version]))
        // an importer that takes it to two instances is said once
        const way = ways.get(key)
        if (!way) ways.set(key, { hops: down, importers: [importer] })
        else if (!way.importers.includes(importer)) {
          way.importers.push(importer)
        }
      }
      return {
        side,
        reached: [...reached],
        ways: [...ways.values()]
          .filter(w => w.hops.length)
          .sort((a, b) => a.hops.length - b.hops.length),
      }
    }
    // in neither lockfile's graph
    return { side: 'head', reached: [], ways: [] }
  }

  /** the re-resolutions hidden from the list, by the move they follow */
  const following = new Map<string, ViewerRow[]>()
  for (const row of all) {
    if (row.kind !== 'follows') continue
    for (const m of row.members.filter(isTransitive)) {
      const moves = new Set(
        m.row.consumers.map(c =>
          JSON.stringify([c.kind, c.name, c.was, c.version]),
        ),
      )
      for (const move of moves) push(following, move, m)
    }
  }

  /** each package's re-keyed versions and peer variant counts */
  const books = new Map<number, Para[]>()
  const book = (
    {
      packageIndex,
      version,
    }: { packageIndex: number; version: string },
    words: string,
  ) =>
    push(
      books,
      packageIndex,
      para([
        [seg(safe(short(version))), seg(`  ${words}`, { dim: true })],
      ]),
    )
  for (const row of all) {
    if (row.kind !== 'folded') continue
    const f = row.row
    if (f.kind === 'rekeyed') {
      for (const m of f.members) book(m, 're-keyed')
    }
    if (f.kind === 'variants') {
      for (const m of f.members) {
        book(
          m,
          m.n > 0 ?
            plural(m.n, 'more peer variant')
          : plural(-m.n, 'fewer peer variant'),
        )
      }
    }
  }

  const pathsOf = (list: number[]) =>
    list.map(i => safe(pathText(String(diff.importers[i]))))

  /** the workspace, or how many take a way */
  const whoOf = ([first, ...more]: NonEmpty<DepID>) =>
    more.length ?
      `${more.length + 1} workspaces`
    : safe(pathText(importerPath(first)))

  const packageDetail = (row: PackageRow): Para[] => {
    const s = subjectOf(row)
    const c = cells(row)
    const { mark } = c
    const out: Para[] = [
      rowPara(c, { indent: 0, bold: true }),
      para(
        joined(
          [
            ...s.words.map(safe),
            ...[s.kind].filter(isText),
            ...[c]
              .filter(isCells)
              .flatMap(c => c.tags.filter(t => t !== 'direct')),
            ...s.more.map(safe),
          ].map(w => [seg(w, { dim: true })]),
          seg(SEP, { dim: true }),
        ),
        { indent: 0, hang: 0, sep: SEP },
      ),
    ]

    const { target, dependents } = s
    // what a lookup says of its version: first on a row of `SECURITY`;
    // of a family, which of its packages bring some in or fix some
    const { advised } = rows
    const advisories = (target && advised?.brings(target)) ?? []
    const fixes = (target && advised?.fixes(target)) ?? []
    const said =
      advised && row.kind === 'family' ?
        memberParas(advised, row.members)
      : advisories.length || fixes.length ?
        advisoryParas(advisories, fixes)
      : []
    if (said.length) out.push(...heading('ADVISORIES'), ...said)

    const found = target && waysOf(target)
    const ways = found?.ways ?? []
    // the workspaces and the packages it moved for
    const names = [
      ...new Set([
        ...pathsOf(
          [
            ...new Set(
              (dependents?.sets ?? []).flatMap(i =>
                diff.sets.slice(i, i + 1).flat(),
              ),
            ),
          ].sort((a, b) => a - b),
        ),
        ...(dependents?.consumers ?? []).map(c =>
          safe(consumerText(c)),
        ),
      ]),
    ]
    const why: Para[] =
      names.length ?
        [
          para(
            joined(
              names.map((n, i) =>
                i ? [seg(n)] : [seg('for ', { dim: true }), seg(n)],
              ),
              seg(', ', { dim: true }),
            ),
            { hang: 6 },
          ),
        ]
      : []
    // routes of one hop say no more than where it reaches
    if (ways.some(w => w.hops.length > 1)) {
      for (const { hops, importers } of ways.slice(0, 3)) {
        why.push(
          para([[seg(whoOf(importers))]]),
          para(
            hops.map((h, i) => {
              const last = i === hops.length - 1
              return [
                ...(i ?
                  []
                : [
                    seg(`${ROUTE.branch} `, { colour: ROUTE.colour }),
                  ]),
                seg(safe(h.name), { bold: last }),
                ...[h.version]
                  .filter(isText)
                  .map(v =>
                    seg(
                      ` ${safe(short(v))}`,
                      last ? { colour: mark.colour } : { dim: true },
                    ),
                  ),
                ...(last ?
                  []
                : [seg(` ${ROUTE.join} `, { colour: ROUTE.colour })]),
              ]
            }),
            { hang: 5 },
          ),
        )
      }
      if (ways.length > 3) {
        why.push(
          para([
            [
              seg(plural(ways.length - 3, 'more route'), {
                dim: true,
              }),
            ],
          ]),
        )
      }
    } else if (!ways.length && s.via) {
      why.push(para(words(safe(viaText(s.via)))))
    }
    if (why.length) out.push(...heading('WHY IT IS HERE'), ...why)

    // its version's entry: where it reaches, what it is fetched from
    const index =
      s.packageIndex ??
      diff.packages.findIndex(
        p => p.kind === target?.kind && p.name === target?.name,
      )
    const entry = diff.packages[index]?.versions?.find(
      v => v.version === target?.version,
    )
    const set = (found && entry?.reach?.[found.side]) ?? s.set
    const reached = found?.reached ?? []
    const paths = pathsOf(
      s.reach ??
        (set !== undefined ? diff.sets.slice(set, set + 1).flat()
        : reached.length ?
          reached
            .map(id => diff.importers.indexOf(importerPath(id)))
            .sort((a, b) => a - b)
        : s.workspaces),
    )
    if (paths.length) {
      out.push(...heading('REACHES'))
      const every =
        paths.length === diff.importers.length ? 'all ' : ''
      out.push(
        ...(paths.length === 1 ?
          [para([paths.map(p => seg(p))])]
        : [
            para([[seg(`${every}${paths.length} workspaces`)]]),
            para(
              joined(
                paths.map(p => [seg(p, { dim: true })]),
                seg(', ', { dim: true }),
              ),
              { most: 3 },
            ),
          ]),
      )
    }

    const { brings } = s
    if (brings && brings.added + brings.removed) {
      out.push(
        ...heading('BRINGS'),
        para([
          [
            brings.added &&
              seg(`+${brings.added} `, {
                colour: COUNT_COLOURS.added,
              }),
            brings.removed &&
              seg(`-${brings.removed} `, {
                colour: COUNT_COLOURS.removed,
              }),
            seg(
              brings.added + brings.removed === 1 ?
                'package'
              : 'packages',
              { dim: true },
            ),
          ].filter(s => !!s),
        ]),
      )
    }

    const deps = new Map(
      s.slots.map(slot => {
        const line = slotPara(slot)
        return [JSON.stringify(line.pieces), line]
      }),
    )
    if (deps.size) {
      out.push(...heading('ITS DEPENDENCIES'), ...deps.values())
    }

    const peers = new Map(
      s.peers.map(c => [
        JSON.stringify([c.kind, c.name, c.version]),
        c,
      ]),
    )
    const { from, to } = s
    const follows = new Set(
      (from &&
        to &&
        following.get(
          JSON.stringify([
            to.kind,
            to.name,
            from.version,
            to.version,
          ]),
        )) ??
        [],
    )
    if (peers.size || follows.size) {
      out.push(...heading('ALSO MOVED'))
      for (const c of peers.values()) {
        out.push(
          para([
            [
              seg(safe(pkgText({ ...c, version: '' }))),
              seg(` ${safe(short(c.version))}`, { dim: true }),
              seg('  peer', { dim: true }),
            ],
          ]),
        )
      }
      for (const m of follows) out.push(rowPara(cells(m)))
    }

    const a = entry?.artifact
    if (a) {
      const origin = diff.origins.at(a.origin ?? diff.origins.length)
      out.push(
        ...heading('ARTIFACT'),
        ...[origin]
          .filter(isText)
          .map(o =>
            para([
              [
                seg(
                  safe(
                    o.replace(/^[a-z]+:\/\//i, '').replace(/\/$/, ''),
                  ),
                ),
                a.format && seg(`  .${a.format}`, { dim: true }),
              ].filter(s => !!s),
            ]),
          ),
        valuePara([
          a.integrity ?
            seg(safe(a.integrity), { dim: true })
          : seg('no integrity recorded', { colour: MISSING }),
        ]),
        ...[a.resolved]
          .filter(isText)
          .map(url => valuePara([seg(safe(url), { dim: true })])),
      )
    }

    const kept = books.get(index) ?? []
    if (kept.length) out.push(...heading('BOOKKEEPING'), ...kept)

    if (row.kind === 'family') {
      // their versions when line 1 does not say them
      const shared = isCells(c) && !!c.versions
      out.push(
        ...heading(plural(row.members.length, 'PACKAGE', 'PACKAGES')),
        ...row.members.map(m =>
          rowPara(cells(m), { versions: !shared }),
        ),
      )
    }
    return out
  }

  /** a row of `CHECK FIRST`: its sentence, and what it counts */
  const checkDetail = (
    row: Extract<ViewerRow, { kind: 'check' }>,
  ): Para[] => {
    const { members = [], sub = [] } = row.text
    const value = (line: string) => valuePara([seg(safe(line))])
    return [
      rowPara(cells(row), { indent: 0, bold: true }),
      ...(sub.length ?
        [...heading('INTEGRITY'), ...sub.map(value)]
      : []),
      ...(members.length ?
        [
          ...heading(
            row.row.kind === 'unclassified' ?
              plural(members.length, 'DIFFERENCE', 'DIFFERENCES')
            : plural(members.length, 'PACKAGE', 'PACKAGES'),
          ),
          ...members.map(value),
        ]
      : []),
    ]
  }

  /**
   * A row of `WORKSPACES`: its path and the name of one added, removed
   * or moved, what happened to it, how many rows land in it, and the
   * dependencies of one added or removed
   */
  const workspaceDetail = (row: WorkspaceRow): Para[] => {
    const { change, counts } = row
    const slots =
      change?.change === 'added' || change?.change === 'removed' ?
        change.slots.map(slot =>
          workspaceSlotPara(GLYPHS[change.change], slot),
        )
      : undefined
    const first = rowPara(cells(row), {
      indent: 0,
      bold: true,
      versions: false,
    })
    return [
      change?.name === undefined ?
        first
      : {
          ...first,
          pieces: [...first.pieces, [seg(`(${safe(change.name)})`)]],
        },
      para(
        joined(
          [
            !change ? 'workspace'
            : change.change === 'moved' ?
              'workspace moved, inferred from its dependencies'
            : `workspace ${change.change}`,
            counts.direct > 0 &&
              `${plural(
                counts.direct,
                'direct dependency',
                'direct dependencies',
              )} changed`,
            plural(counts.changes, 'change'),
            slots?.length === 0 && 'no dependencies',
          ]
            .filter(isText)
            .map(w => [seg(w, { dim: true })]),
          seg(SEP, { dim: true }),
        ),
        { indent: 0, hang: 0, sep: SEP },
      ),
      ...(slots?.length ?
        [...heading('ITS DEPENDENCIES'), ...slots]
      : []),
      para([], { indent: 0 }),
      para([[seg(NARROWS, { dim: true })]], { indent: 0 }),
    ]
  }

  const make = (entry: Entry): Para[] => {
    if (entry.kind !== 'row') {
      return [
        para(
          [
            [
              seg(
                entry.kind === 'more' ?
                  `⏎ lists ${plural(entry.more, 'more row')}`
                : '⏎ folds the section',
                { dim: true },
              ),
            ],
          ],
          { indent: 0 },
        ),
      ]
    }
    const { row } = entry
    switch (row.kind) {
      case 'check':
        return checkDetail(row)
      case 'workspace':
        return workspaceDetail(row)
      case 'folded':
      case 'follows': {
        // what the class is, and its members, each said once: links
        // move between instances of one version more than once
        const members = new Map(
          row.members.map(m => {
            const line = rowPara(cells(m))
            return [JSON.stringify(line.pieces), line]
          }),
        )
        return [
          rowPara(cells(row), { indent: 0, bold: true }),
          ...heading(plural(members.size, 'PACKAGE', 'PACKAGES')),
          ...members.values(),
        ]
      }
      default:
        return packageDetail(row)
    }
  }

  // routes are walked again only when the cursor moves; a `▾ N more`
  // says how many rows it lists, which a narrowing changes
  let last: { key: string; paras: Para[] } | undefined
  return (entry: Entry): Para[] => {
    const key =
      entry.kind === 'more' ?
        JSON.stringify([entry.key, entry.more])
      : entry.key
    if (last?.key !== key) last = { key, paras: make(entry) }
    return last.paras
  }
}
