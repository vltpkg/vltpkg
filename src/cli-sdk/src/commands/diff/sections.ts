import type { DepID } from '@vltpkg/dep-id'
import type { LockfileDiff, LockfileDiffTypes } from '@vltpkg/graph'
import {
  advisoryRows,
  directRows,
  families,
  foldedRows,
  replacementsOf,
  transitiveRows,
} from './rows.ts'
import type {
  AdvisoryRow,
  CheckRow,
  DirectRow,
  FoldedRow,
  NonEmpty,
  TransitiveRow,
} from './rows.ts'
import { familyName, familyText } from './text-transitive.ts'
import {
  checkFirstRows,
  cmp,
  push,
  refText,
  severityOf,
  severityRank,
} from './text.ts'
import type { TextRow } from './text.ts'

type Advisories = LockfileDiffTypes.Advisories
type Advisory = LockfileDiffTypes.Advisory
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
    { key: 'security', label: 'SECURITY' },
    { key: 'check', label: 'CHECK FIRST' },
    { key: 'major', label: 'MAJOR VERSIONS' },
    { key: 'downgraded', label: 'DOWNGRADED' },
    { key: 'removed', label: 'REMOVED' },
    { key: 'added', label: 'ADDED' },
    { key: 'upgraded', label: 'UPGRADED' },
    { key: 're-resolved', label: 'RE-RESOLVED' },
    { key: 'workspaces', label: 'WORKSPACES' },
    { key: 'hidden', label: 'HIDDEN BY DEFAULT' },
  ]

/**
 * The sections whose rows land in no workspace: direct dependencies
 * only, or a workspace, keep them whole
 */
const WHOLE = new Set<SectionKey>(['security', 'check'])

/** the sections sorted by a rule of their own */
const OWN_ORDER = new Set<SectionKey>([
  'check',
  'workspaces',
  'hidden',
])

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
 * - `security`: a version that brings advisories in
 * - `workspace`: a workspace rows land in
 * - `workspace-added`, `workspace-removed`, `workspace-moved`: a
 *   workspace added, removed, or moved to another path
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
  | 'security'
  | 'workspace'
  | 'workspace-added'
  | 'workspace-removed'
  | 'workspace-moved'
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
       * A version that brings advisories in: the text's row of them,
       * which the viewer says in `SECURITY` and nowhere else
       */
      kind: 'advisory'
      row: AdvisoryRow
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
  | {
      /**
       * A workspace rows land in, or one added, removed or moved: a
       * move is one workspace on its two paths, the importers of
       * `workspaces`
       */
      kind: 'workspace'
      /** its path; where a moved one is now */
      path: string
      /** what happened to it, when it was added, removed or moved */
      change?: WorkspaceChange
      /**
       * The direct rows that land in it, and every row that does, a
       * family counting each of its packages that does
       */
      counts: { direct: number; changes: number }
    }
)

/** a row of `WORKSPACES` */
export type WorkspaceRow = Extract<ViewerRow, { kind: 'workspace' }>

/** a class of changes hidden by default */
type Hidden = Extract<ViewerRow, { count: number }>

/** A section that has rows, in their order. */
export type Section = {
  key: SectionKey
  label: string
  rows: ViewerRow[]
}

/**
 * What a lookup of advisories says of the versions of a diff. A
 * version's advisories are as the lookup returns them.
 */
export type Advised = {
  /** the lookup, as it came */
  lookup: Advisories
  /** the advisories a version brings in */
  brings: (ref: PackageRef) => Advisory[]
  /**
   * The advisories of the version it replaces that it does not have,
   * that version as the lookup paired them
   */
  fixes: (ref: PackageRef) => Advisory[]
}

/** The rows of a diff, built once. */
export type ViewerRows = {
  /** the sections that have rows, `HIDDEN BY DEFAULT` included */
  sections: Section[]
  /** the sum of the counts of the hidden classes */
  hidden: number
  /** with a lookup of advisories, what it says */
  advised?: Advised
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
 * The workspaces, as indexes into `diff.importers`, that reach a
 * package on head: the instances of `ids` it has, else every instance
 * of the package at its version. With `by`, only through those of its
 * dependents: the instances of these packages that depend on it.
 */
export type Reached = (
  ref: PackageRef,
  ids: DepID[],
  by?: PackageRef[],
) => number[]

/** the instances a row is about, when the diff names them */
const instancesOf = (r: TransitiveRow): DepID[] => [
  ...r.moves.flatMap(m => (m.head ? [m.head] : [])),
  ...(r.dependencies ? [r.dependencies.id] : []),
]

/**
 * The packages whose dependency moved, as the row names them: a
 * re-resolution's or an instance's. An instance whose own dependencies
 * changed is for everyone who reaches it.
 */
const movedFor = (r: TransitiveRow) =>
  r.kind === 're-resolution' ?
    r.follows ?
      r.consumers
    : r.kept
  : r.kind === 'instance' ? r.consumers
  : undefined

/**
 * The viewer's rows of a diff, in their sections: built once, then
 * listed by `listOf` each time the switches change. A row the diff
 * gives no reach of its own lands in the workspaces whose own
 * dependency moved, and where `reached` says it is reached on head: a
 * re-resolution, or a move to another instance, through the packages
 * whose dependency moved; an instance whose dependencies changed,
 * wherever it is.
 */
export const viewerRows = (
  diff: LockfileDiff,
  reached?: Reached,
): ViewerRows => {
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
      workspaces:
        r.set === undefined ?
          workspacesOf(
            r.importers,
            reached?.(r.target, instancesOf(r), movedFor(r)),
          )
        : workspacesOf([r.set]),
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
      name: familyName(members.length, head.row.only),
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
  // WORKSPACES: each workspace the rows above land in (a check lands
  // in none, a hidden row is not counted), and each workspace added,
  // removed or moved
  type Tally = WorkspaceRow['counts'] & {
    importers: number[]
    path: string
    change?: WorkspaceChange
  }
  const tallies = new Map<number, Tally>()
  for (const change of diff.workspaces) {
    const paths =
      change.change === 'moved' ?
        [change.from, change.to]
      : [change.path]
    const tally: Tally = {
      importers: paths
        .map(p => diff.importers.indexOf(p))
        .sort((a, b) => a - b),
      path: change.change === 'moved' ? change.to : change.path,
      change,
      direct: 0,
      changes: 0,
    }
    for (const i of tally.importers) tallies.set(i, tally)
  }
  const tallyOf = (i: number) => {
    let tally = tallies.get(i)
    if (!tally) {
      tally = {
        importers: [i],
        path: String(diff.importers[i]),
        direct: 0,
        changes: 0,
      }
      tallies.set(i, tally)
    }
    return tally
  }
  for (const [section, list] of bySection) {
    if (WHOLE.has(section)) continue
    for (const { row } of list) {
      // a family counts each of its packages
      for (const one of row.kind === 'family' ? row.members : [row]) {
        for (const tally of new Set(one.workspaces.map(tallyOf))) {
          tally.changes++
          if (row.direct) tally.direct++
        }
      }
    }
  }
  // the most direct edits first, then the most changes, then path
  const places = [...new Set(tallies.values())].sort(
    (a, b) =>
      b.direct - a.direct ||
      b.changes - a.changes ||
      cmp(a.path, b.path),
  )
  for (const { importers, path, change, direct, changes } of places) {
    put(
      sortable({
        key: JSON.stringify([
          'workspace',
          ...(change?.change === 'moved' ? [change.from] : []),
          path,
        ]),
        section: 'workspaces',
        glyph: change ? `workspace-${change.change}` : 'workspace',
        direct: false,
        workspaces: importers,
        kind: 'workspace',
        path,
        change,
        counts: { direct, changes },
      }),
    )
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
    // checks in the text's order, workspaces and classes by count
    if (!OWN_ORDER.has(key)) list.sort(byRow)
    sections.push({ key, label, rows: list.map(s => s.row) })
  }
  return { sections, hidden: total }
}

/** a package at a version, as a key */
const refKey = ({ kind, name, version }: PackageRef) =>
  JSON.stringify([kind, name, version])

/**
 * The rows of a diff with what a lookup of advisories says: `SECURITY`
 * first, one row per `name@version` that brings advisories in, the
 * worst severity first, then the most advisories, then name and
 * version. The other rows, and every key, are those given, so a
 * cursor on a row stays on it when a lookup comes later; a cursor not
 * yet moved is on the first row, which `SECURITY` then is.
 */
export const withAdvisories = (
  rows: ViewerRows,
  diff: LockfileDiff,
  lookup?: Advisories,
): ViewerRows => {
  if (!lookup) return rows
  const brings = new Map<string, Advisory[]>()
  const fixed = new Map<string, Advisory[]>()
  for (const a of lookup.introduced) push(brings, refKey(a), a)
  for (const a of lookup.fixed) push(fixed, refKey(a), a)
  const advised: Advised = {
    lookup,
    brings: ref => brings.get(refKey(ref)) ?? [],
    fixes: ({ kind, name, version }) => {
      // the version it replaces, as the lookup paired them
      const from =
        kind ? undefined : (
          replacementsOf(diff, name).find(r => r.to === version)?.from
        )
      return from === undefined ?
          []
        : (fixed.get(refKey({ name, version: from })) ?? [])
    },
  }
  const worst = (r: AdvisoryRow) =>
    Math.min(...r.advisories.map(a => severityRank(severityOf(a))))
  // the versions a workspace depends on
  const direct = new Set(
    rows.sections
      .flatMap(s => s.rows)
      .map(r => r.kind === 'direct' && versionOf(r))
      .filter((r): r is PackageRef => !!r)
      .map(refKey),
  )
  const security = advisoryRows(diff, lookup.introduced)
    .map(row => ({ row, worst: worst(row) }))
    .sort(
      (a, b) =>
        a.worst - b.worst ||
        b.row.advisories.length - a.row.advisories.length ||
        cmp(a.row.ref.name, b.row.ref.name) ||
        cmp(a.row.ref.version, b.row.ref.version),
    )
    .map(({ row }): ViewerRow => ({
      key: row.key,
      section: 'security',
      glyph: 'security',
      direct: direct.has(refKey(row.ref)),
      workspaces: [],
      kind: 'advisory',
      row,
    }))
  return {
    ...rows,
    sections: SECTIONS.flatMap(({ key, label }) =>
      key !== 'security' ? rows.sections.filter(s => s.key === key)
      : security.length ? [{ key, label, rows: security }]
      : [],
    ),
    advised,
  }
}

/** the version a row is about: its `to`, or its one version */
export const versionOf = (row: ViewerRow): PackageRef | undefined => {
  switch (row.kind) {
    case 'direct': {
      const [{ from, to }] = row.rows
      return to ?? from
    }
    case 'transitive':
      return row.row.target
    case 'member':
      return row.member
    case 'advisory':
      return row.row.ref
    default:
      return undefined
  }
}

/**
 * How many advisories the version of a row brings in; a family's, its
 * packages'
 */
export const advisoryCount = (advised: Advised, row: ViewerRow) => {
  const refs = new Map(
    (row.kind === 'family' ? row.members : [row]).flatMap(r => {
      const ref = versionOf(r)
      return ref ? [[refKey(ref), ref]] : []
    }),
  )
  return [...refs.values()].reduce(
    (n, ref) => n + advised.brings(ref).length,
    0,
  )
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
 * The names a check row is about, not the words its sentence adds: an
 * option's section and key, a record's key, the packages it counts.
 */
const checkNames = (row: CheckRow): (string | undefined)[] => {
  switch (row.kind) {
    case 'option':
      return [row.option.section, row.option.key]
    case 'unclassified':
      return [row.record]
    case 'name':
      return [row.inconsistency.package.name, row.inconsistency.found]
    case 'advisory':
      return [row.ref.name]
    default:
      return row.members.map(m => m.name)
  }
}

/**
 * Whether a row holds `query` (lower case) in its name: a package's
 * name, a dependency's name in its workspaces, what a check row is
 * about, a workspace's path (`root` for the root, both paths of a
 * moved one), or the name of a member of a family or class.
 */
const holds = (row: ViewerRow, query: string): boolean => {
  const has = (text?: string) =>
    !!text && text.toLowerCase().includes(query)
  switch (row.kind) {
    case 'direct':
      return row.rows.some(
        r => has(r.name) || has(r.from?.name) || has(r.to?.name),
      )
    case 'transitive':
      return has(row.row.name)
    case 'member':
      return has(row.member.name)
    case 'check':
    case 'advisory':
      return checkNames(row.row).some(has)
    case 'workspace':
      return [
        row.change?.change === 'moved' ? row.change.from : undefined,
        row.path,
      ].some(p => has(p === '.' ? 'root' : p))
    default:
      return row.members.some(m => holds(m, query))
  }
}

/** Whether a row lands in one of the importers of `within`. */
const lands = (row: ViewerRow, within: readonly number[]) =>
  row.workspaces.some(i => within.includes(i))

/**
 * The row of `WORKSPACES` with that key: the workspace a list is
 * narrowed to.
 */
export const workspaceOf = (
  rows: ViewerRows,
  key: string | undefined,
): WorkspaceRow | undefined => {
  if (key === undefined) return undefined
  const row = rows.sections
    .find(s => s.key === 'workspaces')
    ?.rows.find(r => r.key === key)
  return row?.kind === 'workspace' ? row : undefined
}

/**
 * Whether a query lists a row's members without Enter: a hidden class
 * only says how many it has, so the members a query finds show.
 */
export const queryOpens = (row: ViewerRow, query: string) =>
  !!query && row.section === 'hidden' && 'members' in row

/**
 * The entries a section lists: its first `CAP` rows and a `more`
 * entry, or every row when it has at most one more than that. Open,
 * every row, then a `fewer` entry when it has more; `uncapped`, every
 * row and neither. A row in `openMembers` lists its members after it;
 * with a query, only those that hold it, and a hidden class lists them
 * anyway; `within` a workspace, only those that land in it.
 */
export const entriesOf = (
  { key, rows }: Section,
  open: boolean | 'uncapped',
  openMembers: ReadonlySet<string>,
  query = '',
  within?: readonly number[],
): Entry[] => {
  const q = query.toLowerCase()
  const long = open !== 'uncapped' && rows.length > CAP + 1
  const entries: Entry[] = []
  for (const row of long && !open ? rows.slice(0, CAP) : rows) {
    entries.push({ kind: 'row', key: row.key, row })
    if (!('members' in row)) continue
    if (!openMembers.has(row.key) && !queryOpens(row, q)) continue
    for (const m of row.members) {
      if (q && !holds(m, q)) continue
      if (within && !lands(m, within)) continue
      entries.push({ kind: 'row', key: m.key, row: m, of: row })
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
  /** every section listed past its first `CAP` rows */
  all: boolean
  /**
   * The sections folded the other way from `all`: listed past their
   * first rows, or with `all` back to them
   */
  open: ReadonlySet<SectionKey>
  /** the keys of the families and classes whose members are listed */
  openMembers: ReadonlySet<string>
  /** only direct dependencies, and the rows to check first */
  direct: boolean
  /**
   * Only the rows whose name holds it, case ignored, hidden rows and
   * family members included, and no section capped; empty, every row
   */
  query: string
  /**
   * The key of a row of `WORKSPACES`: only the rows that land in that
   * workspace, and the rows to check first; `WORKSPACES` is not listed
   */
  workspace?: string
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

/**
 * The sections the list shows, each with the rows the switches keep and
 * its entries. A section left with no row is not shown.
 */
export const listOf = (
  rows: ViewerRows,
  {
    hidden,
    all,
    open,
    openMembers,
    direct,
    query,
    workspace,
  }: Switches,
): Listed[] => {
  const q = query.toLowerCase()
  const within = workspaceOf(rows, workspace)?.workspaces
  const listed: Listed[] = []
  for (const s of rows.sections) {
    // the hidden rows a query finds are listed, `i` or not
    if (s.key === 'hidden' && !hidden && !q) continue
    if (s.key === 'workspaces' && within) continue
    const whole = WHOLE.has(s.key)
    const kept =
      direct || q || within ?
        s.rows.filter(
          r =>
            (!direct || r.direct || whole) &&
            (!q || holds(r, q)) &&
            (!within || whole || lands(r, within)),
        )
      : s.rows
    if (!kept.length) continue
    const section = { ...s, rows: kept }
    listed.push({
      ...section,
      count: kept.length,
      entries: entriesOf(
        section,
        q ? 'uncapped' : all !== open.has(s.key),
        openMembers,
        q,
        within,
      ),
    })
  }
  return listed
}
