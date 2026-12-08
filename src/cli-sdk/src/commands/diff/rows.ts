import type { LockfileDiff, LockfileDiffTypes } from '@vltpkg/graph'

type Advisory = LockfileDiffTypes.Advisory
type Consumer = LockfileDiffTypes.Consumer
type ContentChange = LockfileDiffTypes.ContentChange
type ContentField = LockfileDiffTypes.ContentField
type ContentMember = LockfileDiffTypes.ContentMember
type DependencyChange = LockfileDiffTypes.DependencyChange
type Inconsistency = LockfileDiffTypes.Inconsistency
type InstanceDependencies = LockfileDiffTypes.InstanceDependencies
type Movement = LockfileDiffTypes.Movement
type PackageRef = LockfileDiffTypes.PackageRef
type Replacement = LockfileDiffTypes.Replacement
type SlotChange = LockfileDiffTypes.SlotChange
type SlotMove = LockfileDiffTypes.SlotMove
type SlotSide = LockfileDiffTypes.SlotSide
type Unclassified = LockfileDiffTypes.Unclassified
type VersionEntry = LockfileDiffTypes.VersionEntry
type Via = LockfileDiffTypes.Via

/** a list with a first element */
export type NonEmpty<T> = [T, ...T[]]

/** a version of a package of the diff */
export type VersionRef = PackageRef & {
  /** index into `diff.packages` */
  packageIndex: number
}

/** values by key, in the order of the first value of each key */
const grouped = <T>(values: T[], keyOf: (value: T) => string) => {
  const groups = new Map<string, NonEmpty<T>>()
  for (const value of values) {
    const key = keyOf(value)
    const group = groups.get(key)
    if (group) group.push(value)
    else groups.set(key, [value])
  }
  return groups
}

/**
 * Keys unique among the rows of one diff: the JSON of an id, with the
 * count of the rows before it that share it.
 */
const keys = () => {
  const seen = new Map<string, number>()
  return (id: unknown[]) => {
    const key = JSON.stringify(id)
    const n = seen.get(key) ?? 0
    seen.set(key, n + 1)
    return n ? JSON.stringify([...id, n]) : key
  }
}

/** a package at a version */
const refAt = (
  { kind, name }: Pick<PackageRef, 'kind' | 'name'>,
  version: string,
): PackageRef => (kind ? { kind, name, version } : { name, version })

/** the replacements of the versions of a registry package */
export const replacementsOf = (diff: LockfileDiff, name: string) =>
  diff.packages.find(p => !p.kind && p.name === name)?.replacements ??
  []

/**
 * An edit to a dependency of workspaces on both sides, as values. The
 * strings are the lockfile's, as they are: whoever prints them escapes
 * them.
 */
export type DirectRow = {
  /**
   * Unique among the rows of one diff, and the same for the same edit
   * whatever else the diff holds. Edits that differ only in the url
   * credentials the diff hides are told apart by their order.
   */
  key: string
  /** a dependency of a workspace */
  direct: true
  /** the edit, and its index in `diff.dependencies` */
  change: DependencyChange
  index: number
  /** the dependency's name in its workspaces */
  name: string
  /** `+` added, `-` removed, none for a dependency on both sides */
  sign?: '+' | '-'
  /** what base resolves it to, when base has it and resolves it */
  from?: PackageRef
  /** what head resolves it to, when head has it and resolves it */
  to?: PackageRef
  /** the package the row is about: `to`, else `from` */
  target?: PackageRef
  /**
   * Index into `diff.packages`: the entry of `target`'s package, when
   * the diff has one.
   */
  packageIndex?: number
  /** `from` and `to` are one package at two versions */
  movement?: Movement
  /**
   * A dependency on both sides that does not resolve to one package:
   * another package, or nothing on one side.
   */
  otherPackage?: true
  /** the dependency types of its sides, base first, each once */
  types: SlotSide['type'][]
  /** the specs of its sides, base first, each once */
  specs: string[]
  /** index into `diff.sets`: the workspaces that made the edit */
  set: number
  /**
   * An added dependency on a version that was already locked, or a
   * removed one on a version that stays.
   */
  locked?: 'already' | 'stays'
  /**
   * The versions added and removed under its name at its version on
   * each side: the same for every edit of that name and version.
   */
  brings: DependencyChange['brings']
  /**
   * The bins of a version that came or went, against the version it
   * replaces: none when an end of the row is on both sides.
   */
  bins: { added: string[]; dropped: string[] }
  /**
   * With a movement: the packages that kept their version and whose
   * peer moved with it, in the order of `moves`, repeats included.
   */
  peers: Consumer[]
  /**
   * With a movement: how the dependencies of the two versions differ,
   * in the order of `moves`, repeats included.
   */
  slots: SlotChange[]
  /**
   * With a movement: the moves and retargets of the package between
   * the two versions.
   */
  moves: SlotMove[]
  /** the entry of `from`'s version, when it is on base only */
  gone?: VersionEntry
  /** the entry of `to`'s version, when it is on head only */
  fresh?: VersionEntry
}

/** the bins of one list that the other does not have */
const minus = (a: string[] = [], b: string[] = []) =>
  a.filter(bin => !b.includes(bin))

/** the packages that kept their version, and whose peer moved */
const peersOf = (consumers: Consumer[]) =>
  consumers.filter(c => c.peer && !c.was)

/**
 * One row per edit to the dependencies of workspaces on both sides, in
 * the order of `diff.dependencies`.
 */
export const directRows = (diff: LockfileDiff): DirectRow[] => {
  const packages = new Map<string, number>()
  for (const [i, p] of diff.packages.entries()) {
    packages.set(JSON.stringify([p.kind, p.name]), i)
  }
  const indexOf = (t?: PackageRef) =>
    t && packages.get(JSON.stringify([t.kind, t.name]))
  const packageOf = (t?: PackageRef) => {
    const i = indexOf(t)
    return i === undefined ? undefined : diff.packages[i]
  }
  /** the entry of a version that is on that side only */
  const entry = (on: 'base' | 'head', t?: PackageRef) =>
    t &&
    packageOf(t)?.versions?.find(
      v => v.version === t.version && v.on === on,
    )
  const keyOf = keys()

  return diff.dependencies.map((change, index): DirectRow => {
    const { name, from: a, to: z } = change
    const from = a?.target
    const to = z?.target
    const sign =
      !a ? '+'
      : !z ? '-'
      : undefined
    const movement =
      change.movement && from && to ? change.movement : undefined
    const gone = entry('base', from)
    const fresh = entry('head', to)
    const target = to ?? from
    const packageIndex = indexOf(target)

    // an added dependency on a version already locked, or a removed
    // one on a version that stays
    const locked =
      !target || target.kind === 'workspace' ? undefined
      : sign === '+' && !fresh ? 'already'
      : sign === '-' && !gone ? 'stays'
      : undefined
    const otherPackage =
      !sign && (from?.kind !== to?.kind || from?.name !== to?.name) ?
        true
      : undefined

    const sides = [a, z].filter(s => s !== undefined)
    const bins =
      sign || (gone && fresh) ?
        {
          added: minus(fresh?.bins, gone?.bins),
          dropped: minus(gone?.bins, fresh?.bins),
        }
      : { added: [], dropped: [] }

    const p = movement && packageOf(to)
    const moves = [
      ...(p?.moves ?? []),
      ...(p?.retargets ?? []),
    ].filter(m => m.from === from?.version && m.to === to?.version)

    return {
      key: keyOf(['direct', name, a, z]),
      direct: true,
      change,
      index,
      name,
      sign,
      from,
      to,
      target,
      packageIndex,
      movement,
      otherPackage,
      types: [...new Set(sides.map(s => s.type))],
      specs: [...new Set(sides.map(s => s.spec))],
      set: change.importers,
      locked,
      brings: change.brings,
      bins,
      peers: peersOf(moves.flatMap(m => m.consumers ?? [])),
      slots: moves.flatMap(m => m.dependencies ?? []),
      moves,
      gone,
      fresh,
    }
  })
}

/**
 * A change to the versions of a package that no direct row says, as
 * values. The strings are the lockfile's, as they are: whoever prints
 * them escapes them.
 */
export type TransitiveRow = {
  /**
   * Unique among the rows of one diff: a JSON array led by
   * `'transitive'`, the kind, the package and the versions or the
   * instance it is about.
   */
  key: string
  /** not a dependency of a workspace */
  direct: false
  /**
   * - `replacement`: a version replaced by another
   * - `version`: a version added or removed that replaces nothing and
   *   that nothing replaces
   * - `re-resolution`: dependents moved between two versions that are
   *   not a replacement
   * - `instance`: dependents moved to another instance of one version,
   *   whose own dependencies differ
   * - `dependencies`: an instance on both sides whose own dependencies
   *   changed
   */
  kind:
    | 'replacement'
    | 'version'
    | 're-resolution'
    | 'instance'
    | 'dependencies'
  /**
   * What the text sorts by first: 0 downgrade, 1 major, 2 outside the
   * caret range or not semver, 3 a re-resolution within it or changed
   * dependencies, 4 a replacement within it, 5 added next to a version
   * that stays, 6 added, 7 removed
   */
  rank: number
  /** kind, name, then version: the order inside a rank */
  order: string
  /** index into `diff.packages` */
  packageIndex: number
  /** the package's name */
  name: string
  /** a `version` row: `+` added, `-` removed */
  sign?: '+' | '-'
  /** the version it moves from, or the one removed */
  from?: PackageRef
  /** the version it moves to, or the one added */
  to?: PackageRef
  /** `to`, else `from` */
  target: PackageRef
  /** a replacement's, or a re-resolution's */
  movement?: Movement
  /**
   * Reached only through dev, or optional, dependencies: on its side,
   * and for a replacement on both sides
   */
  only?: 'dev' | 'optional'
  /** a replacement or a version: the direct dependency it hangs under */
  via?: Via
  /**
   * A replacement or a version: index into `diff.sets`, the workspaces
   * that reach it
   */
  set?: number
  /**
   * Rows of one family fold into one row when there are `FOLD` of them
   * (`families`): dev-only or optional-only rows that are not a
   * downgrade or a major, with the same sign, versions, movement,
   * versions it is next to and direct dependency.
   */
  family?: string
  /** a replacement within the caret range: its release type */
  update?: NonNullable<Movement['releaseType']>
  /** a re-resolution that comes with its dependents' own update */
  follows?: true
  /** indexes into `diff.sets`: the workspaces whose dependency moved */
  importers: number[]
  /**
   * The packages whose dependency moved, in the order of `moves`,
   * repeats included. A re-resolution leaves out the peers a direct row
   * names.
   */
  consumers: Consumer[]
  /** the `consumers` that kept their version */
  kept: Consumer[]
  /**
   * The packages that kept their version and whose peer moved with it,
   * in the order of `consumers`, repeats included
   */
  peers: Consumer[]
  /**
   * A version added: the versions that stay, from which a dependency
   * moved to it, each once, in code-unit order
   */
  next: string[]
  /** a re-resolution from a version that stays */
  stays?: true
  /** a re-resolution to a version that was already locked */
  alreadyLocked?: true
  /**
   * How the dependencies of its instances differ, in the order of
   * `moves`, repeats included
   */
  slots: SlotChange[]
  /** the moves it says */
  moves: SlotMove[]
  /** the replacement a `replacement` row says */
  replacement?: Replacement
  /** the entry a `dependencies` row says */
  dependencies?: InstanceDependencies
  /** the entry of `from`'s version, when it is on base only */
  gone?: VersionEntry
  /** the entry of `to`'s version, when it is on head only */
  fresh?: VersionEntry
}

/**
 * A dev-only or optional-only family of this many rows or more is one
 * row.
 */
export const FOLD = 10

/**
 * The families that fold into one row: rows with the same `family`
 * key, when there are `FOLD` of them or more, each family in the order
 * of its first row.
 */
export const families = <T extends { family?: string }>(rows: T[]) =>
  [
    ...grouped(
      rows.filter((r): r is T & { family: string } => !!r.family),
      r => r.family,
    ).values(),
  ].filter(members => members.length >= FOLD)

const versionKey = (
  side: 'base' | 'head',
  { kind, name, version }: PackageRef,
) => JSON.stringify([side, kind, name, version])

const moveKey = (
  { kind, name }: Pick<PackageRef, 'kind' | 'name'>,
  from: string,
  to: string,
) => JSON.stringify([kind, name, from, to])

/** the versions a row of `Workspaces` or `Direct dependencies` names */
const directVersions = (diff: LockfileDiff) => {
  const said = new Set<string>()
  const add = (side: 'base' | 'head', t?: PackageRef) => {
    if (t) said.add(versionKey(side, t))
  }
  for (const d of diff.dependencies) {
    add('base', d.from?.target)
    add('head', d.to?.target)
  }
  for (const w of diff.workspaces) {
    for (const s of w.slots) {
      if (w.change !== 'added') add('base', s.target)
      if (w.change !== 'removed') add('head', s.target)
    }
  }
  return said
}

/**
 * A movement's rank: 0 downgrade, 1 major, 2 outside the caret range
 * or not semver, else `rest`.
 */
const rankOf = (
  { direction, releaseType, withinCaret }: Movement,
  rest: number,
) =>
  direction === 'down' ? 0
  : releaseType?.endsWith('major') ? 1
  : direction === 'other' || !withinCaret ? 2
  : rest

const onlyOf = (
  v: VersionEntry | undefined,
  side: 'base' | 'head',
) =>
  v?.optionalOnly?.[side] ? 'optional'
  : v?.devOnly?.[side] ? 'dev'
  : undefined

/** what the row of a family says, as a key */
const familyOf = ({
  rank,
  sign,
  target,
  replacement: r,
  next,
  only,
  via,
}: Omit<TransitiveRow, 'family'>) =>
  !only || rank < 2 ?
    undefined
  : JSON.stringify([
      sign,
      r && [
        r.from,
        r.to,
        r.direction,
        r.releaseType,
        r.withinCaret,
        target.kind === 'git',
      ],
      next,
      only,
      via && [!!via.edit, via.name, via.more ?? 0],
    ])

/**
 * One row per replacement, version added or removed, re-resolution and
 * change of dependencies that no direct row says, in the order of
 * `diff.packages`, and for each package: replacements, versions, moves,
 * then changed dependencies.
 */
export const transitiveRows = (
  diff: LockfileDiff,
): TransitiveRow[] => {
  const said = directVersions(diff)
  const directMoves = new Set(
    diff.dependencies.flatMap(({ movement, from, to }) =>
      movement && from?.target && to?.target ?
        [moveKey(to.target, from.target.version, to.target.version)]
      : [],
    ),
  )
  const keyOf = keys()
  const rows: TransitiveRow[] = []
  const add = (row: Omit<TransitiveRow, 'family'>) => {
    rows.push({ ...row, family: familyOf(row) })
  }

  for (const [packageIndex, p] of diff.packages.entries()) {
    const versions = new Map(
      (p.versions ?? []).map(v => [v.version, v]),
    )
    const on = (version: string) =>
      versions.get(version)?.on ?? 'both'
    /** the entry of a version that is on that side only */
    const entry = (side: 'base' | 'head', t?: PackageRef) => {
      const v = t && versions.get(t.version)
      return v?.on === side ? v : undefined
    }
    const moves = [...(p.moves ?? []), ...(p.retargets ?? [])]
    /** what every row of the package says */
    const base = (
      kind: TransitiveRow['kind'],
      id: unknown[],
      target: PackageRef,
      from: PackageRef | undefined,
      to: PackageRef | undefined,
      mine: SlotMove[],
      consumers = mine.flatMap(m => m.consumers ?? []),
    ) => {
      const kept = consumers.filter(c => !c.was)
      return {
        key: keyOf(['transitive', kind, p.kind, p.name, ...id]),
        direct: false as const,
        kind,
        order: `${p.kind ?? ''}\0${p.name}\0${(from ?? target).version}`,
        packageIndex,
        name: p.name,
        from,
        to,
        target,
        importers: mine.flatMap(m =>
          m.importers === undefined ? [] : [m.importers],
        ),
        consumers,
        kept,
        peers: peersOf(consumers),
        next: [],
        slots: mine.flatMap(m => m.dependencies ?? []),
        moves: mine,
        gone: entry('base', from),
        fresh: entry('head', to),
      }
    }

    const ends = new Set<string>()
    for (const r of p.replacements ?? []) {
      ends.add(r.from).add(r.to)
      if (directMoves.has(moveKey(p, r.from, r.to))) continue
      const to = versions.get(r.to)
      const only = onlyOf(to, 'head')
      const rank = rankOf(r, 4)
      const target = refAt(p, r.to)
      add({
        ...base(
          'replacement',
          [r.from, r.to],
          target,
          refAt(p, r.from),
          target,
          moves.filter(m => m.from === r.from && m.to === r.to),
        ),
        rank,
        movement: r,
        replacement: r,
        only:
          onlyOf(versions.get(r.from), 'base') === only ? only : (
            undefined
          ),
        via: to?.via,
        set: to?.reach?.head,
        update: rank === 4 ? r.releaseType : undefined,
      })
    }

    for (const v of p.versions ?? []) {
      if (v.on === 'both' || ends.has(v.version)) continue
      const target = refAt(p, v.version)
      if (said.has(versionKey(v.on, target))) continue
      const added = v.on === 'head'
      // the versions that stay, from which a slot moved to this one,
      // in code-unit order, whichever list a move is in
      const next =
        added ?
          [
            ...new Set(
              moves
                .filter(
                  m => m.to === v.version && on(m.from) !== 'base',
                )
                .map(m => m.from),
            ),
          ].sort()
        : []
      add({
        ...base(
          'version',
          [v.version, v.on],
          target,
          added ? undefined : target,
          added ? target : undefined,
          [],
        ),
        sign: added ? '+' : '-',
        rank:
          !added ? 7
          : next.length ? 5
          : 6,
        next,
        only: onlyOf(v, v.on),
        via: v.via,
        set: v.reach?.[v.on],
      })
    }

    for (const m of moves) {
      const from = refAt(p, m.from)
      if (m.from === m.to) {
        // links moved between instances of one version are a folded
        // class
        if (!m.dependencies) continue
        add({
          ...base(
            'instance',
            [m.from, m.base, m.head],
            from,
            from,
            from,
            [m],
          ),
          rank: 3,
        })
        continue
      }
      // a replacement's own move, or an importer's, is a row of its
      // own, and so are the peers a direct row names
      const own = directMoves.has(moveKey(p, m.from, m.to))
      const consumers = (m.consumers ?? []).filter(
        c => !own || !c.peer || c.was,
      )
      if (!m.movement || !consumers.length) continue
      const to = refAt(p, m.to)
      const row = base(
        're-resolution',
        [m.from, m.to, m.base, m.head],
        to,
        from,
        to,
        [m],
        consumers,
      )
      add({
        ...row,
        rank: rankOf(m.movement, 3),
        movement: m.movement,
        stays: on(m.from) === 'base' ? undefined : true,
        alreadyLocked: on(m.to) === 'head' ? undefined : true,
        follows: row.kept.length ? undefined : true,
      })
    }

    for (const d of p.dependencies ?? []) {
      const at = refAt(p, d.version)
      add({
        ...base('dependencies', [d.id], at, at, at, []),
        rank: 3,
        slots: d.changes,
        dependencies: d,
      })
    }
  }
  return rows
}

/**
 * A class of changes the text counts in `Also`, with its members in
 * the order of the diff, repeats included. The strings are the
 * lockfile's, as they are.
 */
export type FoldedRow = {
  /** a JSON array led by `'folded'` and the kind */
  key: string
} & (
  | {
      /** versions under other ids and nothing else */
      kind: 'rekeyed'
      members: VersionRef[]
    }
  | {
      /**
       * versions on both sides with another number of instances: `n`
       * more on head (below 0, fewer)
       */
      kind: 'variants'
      members: (VersionRef & { n: number })[]
    }
  | {
      /**
       * dependencies moved to another instance of one version, and
       * nothing else with them: `links` workspaces and packages
       */
      kind: 'links'
      links: number
      members: (VersionRef & { move: SlotMove })[]
    }
  | {
      /** records stored differently that load the same */
      kind: 'stored'
      field: ContentField
      members: ContentMember[]
      changes: ContentChange[]
    }
  | {
      /**
       * versions reached only through dev dependencies on `side` and
       * not on the other, as the edges say: on head, now dev-only
       */
      kind: 'dev-only'
      side: 'base' | 'head'
      members: PackageRef[]
    }
  | {
      /** records stored with a flag that their side's edges contradict */
      kind: 'flag'
      side: 'base' | 'head'
      flag: 'dev' | 'optional'
      members: PackageRef[]
      inconsistencies: Inconsistency[]
    }
  | {
      /** a stored dev or optional flag added or removed */
      kind: 'stored-flag'
      content: ContentChange
      members: ContentMember[]
    }
)

/**
 * The classes the text counts in `Also`, in its order: re-keyed
 * versions, peer variants, links moved between instances of one
 * version, stored-only content changes by field, now dev-only and no
 * longer dev-only, stored flags the edges contradict, then the stored
 * dev and optional flags that changed. Only the classes with members.
 */
export const foldedRows = (diff: LockfileDiff): FoldedRow[] => {
  const keyOf = keys()
  const rekeyed: VersionRef[] = []
  const variants: (VersionRef & { n: number })[] = []
  const linked: (VersionRef & { move: SlotMove })[] = []
  let links = 0
  const now = [...(diff.devOnly?.head ?? [])]
  const before = [...(diff.devOnly?.base ?? [])]
  for (const [packageIndex, p] of diff.packages.entries()) {
    const at = (version: string) => ({
      ...refAt(p, version),
      packageIndex,
    })
    for (const version of p.rekeyed ?? []) rekeyed.push(at(version))
    for (const v of p.versions ?? []) {
      const n = (v.head?.length ?? 0) - (v.base?.length ?? 0)
      if (v.on === 'both' && n) variants.push({ ...at(v.version), n })
    }
    // a dependency that went to another instance of the same version,
    // and nothing else changed with it
    for (const m of [...(p.moves ?? []), ...(p.retargets ?? [])]) {
      if (m.from !== m.to || m.dependencies) continue
      const importers =
        m.importers === undefined ? undefined : diff.sets[m.importers]
      links += (importers?.length ?? 0) + (m.consumers?.length ?? 0)
      linked.push({ ...at(m.from), move: m })
    }
    // dev-only as each side's edges say, whatever the stored flags
    for (const { from, to } of p.replacements ?? []) {
      const was = p.versions?.find(v => v.version === from)?.devOnly
      const is = p.versions?.find(v => v.version === to)?.devOnly
      if (!was?.base !== !is?.head) {
        ;(is?.head ? now : before).push(refAt(p, to))
      }
    }
  }

  const rows: FoldedRow[] = []
  if (rekeyed.length) {
    rows.push({
      key: keyOf(['folded', 'rekeyed']),
      kind: 'rekeyed',
      members: rekeyed,
    })
  }
  if (variants.length) {
    rows.push({
      key: keyOf(['folded', 'variants']),
      kind: 'variants',
      members: variants,
    })
  }
  if (links) {
    rows.push({
      key: keyOf(['folded', 'links']),
      kind: 'links',
      links,
      members: linked,
    })
  }
  const stored = grouped(
    diff.content.filter(c => c.storedOnly),
    c => c.field,
  )
  for (const [field, changes] of stored) {
    rows.push({
      key: keyOf(['folded', 'stored', field]),
      kind: 'stored',
      field: changes[0].field,
      members: changes.flatMap(c => c.members),
      changes,
    })
  }
  for (const [side, members] of [
    ['head', now],
    ['base', before],
  ] as const) {
    if (members.length) {
      rows.push({
        key: keyOf(['folded', 'dev-only', side]),
        kind: 'dev-only',
        side,
        members,
      })
    }
  }
  for (const side of ['base', 'head'] as const) {
    for (const flag of ['dev', 'optional'] as const) {
      const inconsistencies = diff.inconsistencies.filter(
        i => i.kind === 'flag' && i.side === side && i.found === flag,
      )
      if (inconsistencies.length) {
        rows.push({
          key: keyOf(['folded', 'flag', side, flag]),
          kind: 'flag',
          side,
          flag,
          members: inconsistencies.map(i => i.package),
          inconsistencies,
        })
      }
    }
  }
  for (const c of diff.content) {
    if (c.field !== 'dev' && c.field !== 'optional') continue
    rows.push({
      key: keyOf(['folded', 'stored-flag', c.field, c.change, c.to]),
      kind: 'stored-flag',
      content: c,
      members: c.members,
    })
  }
  return rows
}

/** the fields whose content changes hold their values once */
export const SHARED = new Set<ContentField>([
  'origin',
  'format',
  'flags',
])

/** what needs a look in what a version new on head is fetched from */
export type Cause =
  | { kind: 'integrity' }
  | { kind: 'flags'; flags: unknown }
  | { kind: 'url'; url: string }

/**
 * A row of the text's `Check first`, as values. The strings are the
 * lockfile's, as they are.
 */
export type CheckRow = {
  /**
   * Unique among the check rows of one diff: a JSON array led by
   * `'check'` and the kind
   */
  key: string
} & (
  | {
      /** the differences no entry names of one record */
      kind: 'unclassified'
      /** the record's key, or the node id of a tuple's slots */
      record: string
      differences: NonEmpty<Unclassified>
    }
  | {
      kind: 'option'
      option: LockfileDiff['options'][number]
    }
  | {
      /**
       * Records at a version that stayed, whose content changed: a
       * package's own row (one member, the first of those that say
       * the same), or a bucket of packages that share their before and
       * after values. `integrity`: the integrity that changed with the
       * artifact format of the members of `content`.
       */
      kind: 'content'
      content: ContentChange
      members: NonEmpty<ContentMember>
      integrity: ContentMember[]
    }
  | {
      /** a registry record stored under another name */
      kind: 'name'
      inconsistency: Extract<Inconsistency, { kind: 'name' }>
    }
  | {
      /**
       * Versions new on head fetched from something that needs a look,
       * of the `of` versions new on head
       */
      kind: 'cause'
      cause: Cause
      members: VersionRef[]
      of: number
    }
  | {
      /**
       * The advisories a version brings in that the version it
       * replaces (`from`) does not have
       */
      kind: 'advisory'
      ref: PackageRef
      advisories: NonEmpty<Advisory>
      from?: string
    }
)

/**
 * How `checkRows` tells values apart, to group them and to say a row
 * once. By default as they are; a renderer passes what it prints, so
 * that values it prints alike make one row, as in its text.
 */
export type CheckKeys = {
  /** a package at a version */
  ref: (ref: PackageRef) => string
  /** the before and after values of a content change, or a member's */
  change: (
    content: ContentChange,
    values: { from?: unknown; to?: unknown },
  ) => string
  /** a cause; the causes sort by it */
  cause: (cause: Cause) => string
}

const asIs: CheckKeys = {
  ref: ({ kind, name, version }) =>
    JSON.stringify([kind, name, version]),
  change: ({ change }, { from, to }) =>
    JSON.stringify([change, from, to]),
  // in the text's order: integrity, flags, then urls
  cause: cause =>
    JSON.stringify(
      cause.kind === 'integrity' ? [0]
      : cause.kind === 'flags' ? [1, cause.flags]
      : [2, cause.url],
    ),
}

/** a difference's record: its key, or the node id of a tuple's slot */
const recordOf = ({ kind, key }: Unclassified) =>
  kind === 'tuple' ? key.replace(/ .*/s, '') : key

/**
 * The rows of the text's `Check first`, in its order: differences no
 * entry names, one per record; option changes; content changes at
 * versions that stayed, by bucket; records stored under another name;
 * what versions new on head are fetched from, one row per cause; then
 * the advisories each version brings in. A row that says what an
 * earlier one says is left out: the peer variants of a version share
 * it.
 */
export const checkRows = (
  diff: LockfileDiff,
  same: CheckKeys = asIs,
): CheckRow[] => {
  const rows: CheckRow[] = []
  const seen = new Set<string>()
  const add = (row: CheckRow) => {
    if (seen.has(row.key)) return
    seen.add(row.key)
    rows.push(row)
  }
  const key = (...id: unknown[]) => JSON.stringify(['check', ...id])

  const records = grouped(diff.unclassified, u =>
    JSON.stringify([u.kind, recordOf(u)]),
  )
  for (const differences of records.values()) {
    const [{ kind }] = differences
    const record = recordOf(differences[0])
    add({
      key: key('unclassified', kind, record),
      kind: 'unclassified',
      record,
      differences,
    })
  }

  for (const option of diff.options) {
    const { section, key: entry, from, to, packages } = option
    add({
      key: key('option', section, entry, from, to, packages),
      kind: 'option',
      option,
    })
  }

  // the integrity of a record whose artifact format switched is said
  // with the format
  const idOf = (m: ContentMember) =>
    'id' in m ? m.id : `${m.base} ${m.head}`
  const switched = new Set(
    diff.content
      .filter(c => c.field === 'format')
      .flatMap(c => c.members.map(idOf)),
  )
  const replaced = new Map<string, ContentMember>()
  for (const c of diff.content) {
    if (c.field !== 'integrity' || c.change !== 'changed') continue
    for (const m of c.members) {
      if (switched.has(idOf(m))) replaced.set(idOf(m), m)
    }
  }
  for (const c of diff.content) {
    if (c.storedOnly || c.field === 'dev' || c.field === 'optional') {
      continue
    }
    const shared = SHARED.has(c.field)
    const integrity =
      c.field === 'format' ?
        c.members.flatMap(m => replaced.get(idOf(m)) ?? [])
      : []
    const row = (
      members: NonEmpty<ContentMember>,
      ...id: unknown[]
    ) =>
      add({
        key: key(
          'content',
          c.field,
          c.change,
          ...id,
          !!integrity.length,
        ),
        kind: 'content',
        content: c,
        members,
        integrity,
      })
    if (c.field === 'integrity' && c.change === 'changed') {
      // one row per package
      for (const m of c.members) {
        if (!replaced.has(idOf(m))) {
          row([m], same.ref(m), same.change(c, m))
        }
      }
      continue
    }
    // one row per before and after value; integrity added or removed
    // groups in bulk
    const buckets = grouped(c.members, m =>
      shared || c.field === 'integrity' ? '' : same.change(c, m),
    )
    for (const [what, members] of buckets) {
      const refs = [...new Set(members.map(same.ref))]
      if (refs.length > 1) {
        // a bucket says its packages: buckets of other packages are
        // other rows
        row(
          members,
          'bucket',
          shared ? same.change(c, c) : what,
          members.length,
          refs,
        )
        continue
      }
      // one package: a row of its own
      for (const m of members) {
        row([m], same.ref(m), same.change(c, shared ? c : m))
      }
    }
  }

  for (const i of diff.inconsistencies) {
    if (i.kind !== 'name') continue
    add({
      key: key('name', i.side, same.ref(i.package), i.found),
      kind: 'name',
      inconsistency: i,
    })
  }

  // what a version new on head is fetched from, one row per cause
  let of = 0
  const causes: { cause: Cause; member: VersionRef }[] = []
  for (const [packageIndex, p] of diff.packages.entries()) {
    for (const v of p.versions ?? []) {
      const a = v.artifact
      if (!a) continue
      of++
      const member = { ...refAt(p, v.version), packageIndex }
      const found = (cause: Cause) => causes.push({ cause, member })
      if (!p.kind && a.resolved !== undefined) {
        found({ kind: 'url', url: a.resolved })
      }
      if (!p.kind && a.integrity === undefined) {
        found({ kind: 'integrity' })
      }
      if (a.flags !== undefined)
        found({ kind: 'flags', flags: a.flags })
    }
  }
  const byCause = grouped(causes, ({ cause }) => same.cause(cause))
  // code-unit order
  for (const k of [...byCause.keys()].sort()) {
    const group = byCause.get(k)
    if (group) {
      add({
        key: key('cause', k),
        kind: 'cause',
        cause: group[0].cause,
        members: group.map(({ member }) => member),
        of,
      })
    }
  }

  for (const row of advisoryRows(
    diff,
    diff.advisories?.introduced ?? [],
  )) {
    add(row)
  }
  return rows
}

/** A row of the advisories a version brings in. */
export type AdvisoryRow = Extract<CheckRow, { kind: 'advisory' }>

/**
 * The advisories each version brings in, one row per `name@version` in
 * the order of their first advisory, each with the version it
 * replaces: the rows `checkRows` ends with.
 */
export const advisoryRows = (
  diff: LockfileDiff,
  introduced: Advisory[],
): AdvisoryRow[] =>
  [
    ...grouped(introduced, a =>
      JSON.stringify([a.name, a.version]),
    ).values(),
  ].map(advisories => {
    const [ref] = advisories
    return {
      key: JSON.stringify([
        'check',
        'advisory',
        ref.name,
        ref.version,
      ]),
      kind: 'advisory',
      ref,
      advisories,
      from: replacementsOf(diff, ref.name).find(
        r => r.to === ref.version,
      )?.from,
    }
  })
