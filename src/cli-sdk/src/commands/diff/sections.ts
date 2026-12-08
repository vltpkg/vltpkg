import type { LockfileDiff, LockfileDiffTypes } from '@vltpkg/graph'
import {
  directRows,
  families,
  foldedRows,
  transitiveRows,
} from './rows.ts'
import type {
  CheckRow,
  DirectRow,
  FoldedRow,
  NonEmpty,
  TransitiveRow,
} from './rows.ts'
import { familyText } from './text-transitive.ts'
import { checkFirstRows, cmp, push, refText } from './text.ts'
import type { TextRow } from './text.ts'

type Movement = LockfileDiffTypes.Movement
type PackageRef = LockfileDiffTypes.PackageRef
type WorkspaceChange = LockfileDiffTypes.WorkspaceChange
type WorkspaceSlot = LockfileDiffTypes.WorkspaceSlot

/** The sections of the viewer's list. */
export type SectionKey =
  | 'security'
  | 'check'
  | 'major'
  | 'downgraded'
  | 'removed'
  | 'added'
  | 'upgraded'
  | 're-resolved'
  | 'workspaces'
  | 'hidden'

/** the sections, in the order they print */
export const SECTIONS: readonly { key: SectionKey; label: string }[] =
  [
    { key: 'check', label: 'CHECK FIRST' },
    { key: 'major', label: 'MAJOR VERSIONS' },
    { key: 'downgraded', label: 'DOWNGRADED' },
    { key: 'removed', label: 'REMOVED' },
    { key: 'added', label: 'ADDED' },
    { key: 'upgraded', label: 'UPGRADED' },
    { key: 're-resolved', label: 'RE-RESOLVED' },
    { key: 'hidden', label: 'HIDDEN BY DEFAULT' },
  ]

/**
 * What a row's glyph says:
 * - `major`: a major version, upgrade direction
 * - `downgrade`: a lower version
 * - `removed`, `added`: a version that left or came, replacing nothing
 * - `upgrade`: an update inside the caret range
 * - `outside`: an update outside the caret range, or between versions
 *   that are not semver
 * - `re-resolved`: a dependent that now resolves to another version, or
 *   a dependency that now resolves to another package
 * - `edited`: an instance whose own dependencies changed, or a
 *   dependency whose spec or type changed and nothing else
 * - `check`: a row of `CHECK FIRST`
 * - `hidden`: a class of changes hidden by default, or its member
 */
export type Glyph =
  | 'major'
  | 'downgrade'
  | 'removed'
  | 'added'
  | 'upgrade'
  | 'outside'
  | 're-resolved'
  | 'edited'
  | 'check'
  | 'hidden'

/** A member of a class `foldedRows` returns. */
export type FoldedMember = FoldedRow['members'][number]

/**
 * A dependency of a workspace added or removed, as values: added with
 * its workspace, or removed with it. The strings are the lockfile's.
 */
export type WorkspaceDependency = {
  /**
   * A JSON array led by `'workspace-dependency'`, the workspace's
   * change and path, and the dependency's name
   */
  key: string
  /** the workspace, and its index in `diff.importers` */
  workspace: Extract<WorkspaceChange, { change: 'added' | 'removed' }>
  importer: number
  /** the dependency, as the workspace states it */
  slot: WorkspaceSlot
  /** the dependency's name in its workspace */
  name: string
  /** `+` added with its workspace, `-` removed with it */
  sign: '+' | '-'
  /** what base resolves it to, for one removed */
  from?: PackageRef
  /** what head resolves it to, for one added */
  to?: PackageRef
}

/**
 * A row of the viewer's list, and the values it came from. The strings
 * are the lockfile's, as they are: whoever prints them escapes them.
 * The one exception is a check row's `text`, the text's own sentence,
 * which is already printed as plain data.
 */
export type ViewerRow = {
  /**
   * Unique among the rows of one diff, members included, and the same
   * each time the diff is built: it does not depend on where the row
   * is in a list.
   */
  key: string
  section: SectionKey
  glyph: Glyph
  /** a dependency of a workspace */
  direct: boolean
  /** indexes into `diff.importers`: where it lands, ascending */
  workspaces: number[]
} & (
  | {
      /**
       * The edits of one movement (a dev and a prod edit, say), then
       * the dependencies of workspaces added or removed that say it too
       */
      kind: 'direct'
      rows: NonEmpty<DirectRow | WorkspaceDependency>
    }
  | { kind: 'transitive'; row: TransitiveRow }
  | {
      /** rows the text folds into one, each a `transitive` row */
      kind: 'family'
      members: ViewerRow[]
    }
  | {
      /** a row of the text's `Check first`, and its sentence */
      kind: 'check'
      row: CheckRow
      text: TextRow
    }
  | {
      /**
       * A class of changes hidden by default, with the count its row
       * says and the members it lists, each a `member` row
       */
      kind: 'folded'
      row: FoldedRow
      count: number
      members: ViewerRow[]
    }
  | {
      /**
       * The re-resolutions that follow a dependent's own update, each a
       * `transitive` row
       */
      kind: 'follows'
      count: number
      members: ViewerRow[]
    }
  | { kind: 'member'; of: FoldedRow; member: FoldedMember }
)

/** a class of changes hidden by default */
type Hidden = Extract<ViewerRow, { count: number }>

/** A section that has rows, in their order. */
export type Section = {
  key: SectionKey
  label: string
  rows: ViewerRow[]
}

/** The rows of a diff, built once. */
export type ViewerRows = {
  /** the sections that have rows, `HIDDEN BY DEFAULT` included */
  sections: Section[]
  /** the sum of the counts of the hidden classes */
  hidden: number
}

type Place = [SectionKey, Glyph]

/** a major release type away, whichever the direction */
const major = ({ releaseType }: Movement) =>
  !!releaseType?.endsWith('major')

/** where a version replaced by another goes, as the text ranks it */
const moved = (m: Movement): Place =>
  m.direction === 'down' ? ['downgraded', 'downgrade']
  : major(m) ? ['major', 'major']
  : m.direction === 'other' || !m.withinCaret ?
    ['upgraded', 'outside']
  : ['upgraded', 'upgrade']

const placeOf = (
  r: DirectRow | TransitiveRow | WorkspaceDependency,
): Place => {
  if (r.sign) {
    return r.sign === '+' ?
        ['added', 'added']
      : ['removed', 'removed']
  }
  // the dependents of a version that stays, or a dependency that now
  // resolves to another package
  const again = r.direct ? r.otherPackage : r.kind === 're-resolution'
  if (again) {
    return [
      're-resolved',
      r.movement && major(r.movement) ? 'major' : 're-resolved',
    ]
  }
  return r.movement ? moved(r.movement) : ['re-resolved', 'edited']
}

/** a row with what it is sorted by */
type Sortable = {
  row: ViewerRow
  /** the workspaces it lands in, or the dependents it is for */
  reach: number
  name: string
  from: string
  to: string
}

const sortable = (
  row: ViewerRow,
  name = '',
  { from, to }: { from?: PackageRef; to?: PackageRef } = {},
  reach = row.workspaces.length,
): Sortable => ({
  row,
  reach,
  name,
  from: from?.version ?? '',
  to: to?.version ?? '',
})

/**
 * Direct dependencies first, then the row that reaches the most, then
 * name, then version, in code-unit order.
 */
const byRow = (a: Sortable, b: Sortable) =>
  Number(b.row.direct) - Number(a.row.direct) ||
  b.reach - a.reach ||
  cmp(a.name, b.name) ||
  cmp(a.from, b.from) ||
  cmp(a.to, b.to) ||
  cmp(a.row.key, b.row.key)

/** a dependency's name and the versions it moves between */
const moveOf = (r: DirectRow | WorkspaceDependency) => {
  const at = (t?: PackageRef) => t && [t.kind, t.name, t.version]
  return JSON.stringify(['move', r.name, at(r.from), at(r.to)])
}

/**
 * The edits a row says once: one movement (the dependencies of a
 * workspace added or removed too), or edits alike.
 */
const movementKey = (r: DirectRow | WorkspaceDependency) =>
  'workspace' in r ?
    r.slot.target ?
      moveOf(r)
    : r.key
  : r.movement || (r.sign && r.target) ? moveOf(r)
  : JSON.stringify(['edit', r.name, r.change.from, r.change.to])

/** the classes whose members the text names once */
const NAMED = new Set<FoldedRow['kind']>([
  'stored',
  'dev-only',
  'flag',
  'stored-flag',
])

/** the members a class lists */
const listed = (f: FoldedRow): FoldedMember[] => {
  if (!NAMED.has(f.kind)) return f.members
  const named = new Map<string, FoldedMember>()
  for (const m of f.members) {
    const name = refText(m)
    if (!named.has(name)) named.set(name, m)
  }
  return [...named.values()]
}

/**
 * The viewer's rows of a diff, in their sections: built once, then
 * listed by `listOf` each time the switches change.
 */
export const viewerRows = (diff: LockfileDiff): ViewerRows => {
  /** the importers of sets of `diff.sets`, and more importers */
  const workspacesOf = (sets: number[], more: number[] = []) => {
    const all = new Set(more)
    for (const set of sets) diff.sets[set]?.forEach(i => all.add(i))
    return [...all].sort((a, b) => a - b)
  }
  const union = (rows: ViewerRow[]) =>
    [...new Set(rows.flatMap(r => r.workspaces))].sort(
      (a, b) => a - b,
    )
  const bySection = new Map<SectionKey, Sortable[]>()
  const put = (s: Sortable) => push(bySection, s.row.section, s)

  // the text's own rows and sentences, but the advisories
  for (const { row, text } of checkFirstRows(diff, true)) {
    if (row.kind === 'advisory') continue
    put(
      sortable({
        key: row.key,
        section: 'check',
        glyph: 'check',
        direct: false,
        workspaces: [],
        kind: 'check',
        row,
        text,
      }),
    )
  }

  // one row per movement, whichever workspaces say it
  const edits: (DirectRow | WorkspaceDependency)[] = directRows(diff)
  for (const workspace of diff.workspaces) {
    if (workspace.change === 'moved') continue
    const { change, path } = workspace
    const sign = change === 'added' ? '+' : '-'
    for (const slot of workspace.slots) {
      edits.push({
        key: JSON.stringify([
          'workspace-dependency',
          change,
          path,
          slot.name,
        ]),
        workspace,
        importer: diff.importers.indexOf(path),
        slot,
        name: slot.name,
        sign,
        from: sign === '-' ? slot.target : undefined,
        to: sign === '+' ? slot.target : undefined,
      })
    }
  }
  const movements = new Map<
    string,
    NonEmpty<DirectRow | WorkspaceDependency>
  >()
  for (const r of edits) {
    const key = movementKey(r)
    const same = movements.get(key)
    if (same) same.push(r)
    else movements.set(key, [r])
  }
  for (const same of movements.values()) {
    const [first] = same
    const [section, glyph] = placeOf(first)
    put(
      sortable(
        {
          key: first.key,
          section,
          glyph,
          direct: true,
          workspaces: workspacesOf(
            same.flatMap(r => ('workspace' in r ? [] : [r.set])),
            same.flatMap(r => ('workspace' in r ? [r.importer] : [])),
          ),
          kind: 'direct',
          rows: same,
        },
        first.name,
        first,
      ),
    )
  }

  const transitive = (r: TransitiveRow, hide = false) => {
    const [section, glyph] = placeOf(r)
    const row: ViewerRow = {
      key: r.key,
      section: hide ? 'hidden' : section,
      glyph,
      direct: false,
      workspaces: workspacesOf(
        r.set === undefined ? r.importers : [r.set],
      ),
      kind: 'transitive',
      row: r,
    }
    // a re-resolution reaches the dependents it is for; an instance
    // whose dependencies changed, none
    return sortable(
      row,
      r.name,
      r,
      r.kind === 're-resolution' ? r.kept.length
      : r.kind === 'instance' || r.kind === 'dependencies' ? 0
      : row.workspaces.length,
    )
  }
  const rows = transitiveRows(diff)
  // what the text folds, as it prints
  const folded = new Set<TransitiveRow>()
  for (const [head, ...rest] of families(
    rows.map(row => ({ row, family: familyText(row) })),
  )) {
    const members: NonEmpty<Sortable> = [
      transitive(head.row),
      ...rest.map(({ row }) => transitive(row)),
    ]
    members.sort(byRow)
    for (const { row } of [head, ...rest]) folded.add(row)
    const [first] = members
    const row: ViewerRow = {
      key: JSON.stringify(['family', head.family]),
      section: first.row.section,
      glyph: first.row.glyph,
      direct: false,
      workspaces: union(members.map(m => m.row)),
      kind: 'family',
      members: members.map(m => m.row),
    }
    // by its name as it prints, and its first member's versions
    put({
      ...first,
      row,
      reach: row.workspaces.length,
      name: `${members.length} ${String(head.row.only)}-only packages`,
    })
  }
  const follows: Sortable[] = []
  for (const r of rows) {
    if (folded.has(r)) continue
    if (r.follows) follows.push(transitive(r, true))
    else put(transitive(r))
  }

  // the classes hidden by default
  const hidden: Hidden[] = []
  for (const f of foldedRows(diff)) {
    const members = listed(f)
    hidden.push({
      key: f.key,
      section: 'hidden',
      glyph: 'hidden',
      direct: false,
      workspaces: [],
      kind: 'folded',
      row: f,
      // as the text counts them
      count:
        f.kind === 'links' ? f.links
        : f.kind === 'stored' ? f.members.length
        : members.length,
      members: members.map((member, i) => ({
        key: JSON.stringify(['member', f.key, i]),
        section: 'hidden',
        glyph: 'hidden',
        direct: false,
        workspaces: [],
        kind: 'member',
        of: f,
        member,
      })),
    })
  }
  if (follows.length) {
    const members = follows.sort(byRow).map(s => s.row)
    hidden.push({
      key: JSON.stringify(['hidden', 'follows']),
      section: 'hidden',
      glyph: 'hidden',
      direct: false,
      workspaces: union(members),
      kind: 'follows',
      count: members.length,
      members,
    })
  }
  // the largest class first
  let total = 0
  for (const row of hidden.sort((a, b) => b.count - a.count)) {
    total += row.count
    put(sortable(row))
  }

  const sections: Section[] = []
  for (const { key, label } of SECTIONS) {
    const list = bySection.get(key)
    if (!list) continue
    // checks in the text's order, classes by count
    if (key !== 'check' && key !== 'hidden') list.sort(byRow)
    sections.push({ key, label, rows: list.map(s => s.row) })
  }
  return { sections, hidden: total }
}

/** A section shows this many rows, and says how many more it has. */
export const CAP = 6

/** An entry of the list under a section's heading. */
export type Entry =
  | {
      kind: 'row'
      key: string
      row: ViewerRow
      /** a member, listed under its family or class */
      of?: ViewerRow
    }
  | {
      /** `▾ N more` */
      kind: 'more'
      key: string
      section: SectionKey
      more: number
    }
  | {
      /** `▴ show fewer` */
      kind: 'fewer'
      key: string
      section: SectionKey
    }

/**
 * The entries a section lists: its first `CAP` rows and a `more`
 * entry, or every row when it has at most one more than that. Open,
 * every row, then a `fewer` entry when it has more. A row in
 * `openMembers` lists its members after it.
 */
export const entriesOf = (
  { key, rows }: Section,
  open: boolean,
  openMembers: ReadonlySet<string>,
): Entry[] => {
  const long = rows.length > CAP + 1
  const entries: Entry[] = []
  for (const row of long && !open ? rows.slice(0, CAP) : rows) {
    entries.push({ kind: 'row', key: row.key, row })
    if ('members' in row && openMembers.has(row.key)) {
      for (const m of row.members) {
        entries.push({ kind: 'row', key: m.key, row: m, of: row })
      }
    }
  }
  if (long) {
    entries.push(
      open ?
        {
          kind: 'fewer',
          key: JSON.stringify(['fewer', key]),
          section: key,
        }
      : {
          kind: 'more',
          key: JSON.stringify(['more', key]),
          section: key,
          more: rows.length - CAP,
        },
    )
  }
  return entries
}

/** What the list shows. */
export type Switches = {
  /** list `HIDDEN BY DEFAULT` */
  hidden: boolean
  /** the sections listed past their first `CAP` rows */
  open: ReadonlySet<SectionKey>
  /** every section listed past its first `CAP` rows */
  all: boolean
  /** the keys of the families and classes whose members are listed */
  openMembers: ReadonlySet<string>
}

/** A section as the list shows it. */
export type Listed = Section & {
  /**
   * The heading's count: its rows, a family or a hidden class
   * counting one, so it agrees with what `▾ N more` opens.
   */
  count: number
  entries: Entry[]
}

/** The sections the list shows, each with its entries. */
export const listOf = (
  rows: ViewerRows,
  { hidden, open, all, openMembers }: Switches,
): Listed[] =>
  rows.sections
    .filter(s => hidden || s.key !== 'hidden')
    .map(s => ({
      ...s,
      count: s.rows.length,
      entries: entriesOf(s, all || open.has(s.key), openMembers),
    }))
