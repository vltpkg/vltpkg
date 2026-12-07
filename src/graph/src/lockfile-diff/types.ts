import type { DepID } from '@vltpkg/dep-id'
import type { PackageAlert } from '@vltpkg/security-archive'
import type { ReleaseType } from '@vltpkg/semver'
import type { DependencyTypeShort } from '@vltpkg/types'
import type { Graph } from '../graph.ts'
import type {
  LockfileData,
  LockfilePlatform,
  OptionsChange,
} from '../lockfile/types.ts'

/** One side of the comparison: a parsed lockfile and its graph. */
export type LockfileSide = {
  data: LockfileData
  graph: Graph
}

/**
 * What one side of the diff is. Filled in by whoever read the side:
 * the diff only copies it.
 */
export type Side = {
  /**
   * - `revision`: the lockfile of a commit
   * - `worktree`: the project's own lockfile on disk
   * - `index`: a stage of the lockfile in the git index
   * - `file`: a lockfile at a path
   */
  kind: 'revision' | 'worktree' | 'index' | 'file'
  /** the argument as typed, empty for a side that was implied */
  arg: string
  /** the commit a revision resolved to */
  commit?: string
  /** the commit is the merge base of an `a...b` range */
  mergeBase?: true
  /** the index stage, 0 to 3 */
  stage?: number
  /** a file side: the path as typed */
  path?: string
  /** there is no lockfile there: the side is an empty lockfile */
  absent: boolean
}

/**
 * A difference between the two lockfiles that no entry of the result
 * names, with the raw values. A value is left out when its side has
 * none.
 */
export type Unclassified = {
  kind: 'lockfile' | 'option' | 'node' | 'tuple' | 'edge' | 'importer'
  /**
   * The raw key: a top-level key, an option path (`section`,
   * `section key` or `catalogs <catalog> <dep>`), a node id, a slot of
   * a node (`<id> <field>`, `<id> slot <i>` past the known slots, or
   * `<id> padding` for `null` slots that one side leaves out), an edge
   * key or an importer id.
   */
  key: string
  base?: string
  head?: string
}

/**
 * Record counts of each side, and package counts in `name@version`
 * units: `changed` is a version replaced by another, or a version on
 * both sides whose content changed; `added` and `removed` are the
 * versions that entered or left and are not an end of a replacement.
 */
export type Totals = {
  added: number
  removed: number
  changed: number
  /** lockfile node records */
  entries: { base: number; head: number }
  /** lockfile edge records */
  edges: { base: number; head: number }
  /** importers, 0 for an absent side */
  importers: { base: number; head: number }
}

/** Where a package comes from, as its id says. */
export type PackageKind =
  'registry' | 'git' | 'file' | 'remote' | 'workspace'

/**
 * A package at a version, read from its id. `kind` is left out for
 * registry packages. `name` is the package name, the remote of a git
 * package, else the path or url. `version` is the commit a git package
 * is locked to (else its committish), and empty for directories,
 * tarball urls and workspaces.
 */
export type PackageRef = {
  kind?: Exclude<PackageKind, 'registry'>
  name: string
  version: string
}

/**
 * Under a filter: the side whose selected nodes kept an entry. What the
 * diff removes is only on `base`.
 */
export type Matched = 'base' | 'head' | 'both'

/** The node ids a filter selected in the graph of each side. */
export type SelectedIDs = {
  base: ReadonlySet<DepID>
  head: ReadonlySet<DepID>
}

/**
 * What a filter kept: `kept` of the `of` package entries, and `head`
 * entries of any kind kept by their head side. `totals` counts the kept
 * package entries and content changes as `Totals` counts the whole
 * diff.
 */
export type Filter = {
  /** the selectors as given */
  scope?: string
  target?: string
  kept: number
  of: number
  head: number
  totals: Pick<Totals, 'added' | 'removed' | 'changed'>
}

/** A dependency of an importer. */
export type WorkspaceSlot = {
  name: string
  type: DependencyTypeShort
  /** the spec as the lockfile stores it */
  spec: string
  /** what the dependency resolves to */
  target?: PackageRef
  /** the lockfile records no target for it */
  unresolved?: true
}

/**
 * An importer on one side only, or a removed and an added importer
 * taken to be one workspace that moved. A move is `inferred`: the two
 * have the same dependencies, and no other removed or added importer
 * does. `name` is the importer's name when it has one other than the
 * last segment of its path (for a move, when both sides agree on it).
 * Sorted by `path`, a move by `to`.
 */
export type WorkspaceChange = (
  | {
      change: 'added' | 'removed'
      path: string
      name?: string
      slots: WorkspaceSlot[]
    }
  | {
      change: 'moved'
      from: string
      to: string
      inferred: true
      name?: string
      slots: WorkspaceSlot[]
    }
) & { matched?: Matched }

/**
 * What a content change is about:
 * - a slot of the record, as stored: `name`, `integrity`, `location`,
 *   `platform`, `bins`, `typeTarget`, and `flags` for any other bit,
 *   or flags that are not a number
 * - a flag bit: `dev`, `optional`, and `format` (the Brotli bit: the
 *   artifact is the `tar.br` tarball, else the `tgz` one)
 * - the url the record loads to (the stored one, else the one rebuilt
 *   from the id and that side's options): `origin`, the part of a
 *   registry url before the package's own part; `resolved`, the url,
 *   when it differs in more than its origin and an extension that
 *   follows `format`; `commit`, the commit a git url pins
 */
export type ContentField =
  | 'name'
  | 'integrity'
  | 'origin'
  | 'format'
  | 'resolved'
  | 'commit'
  | 'dev'
  | 'optional'
  | 'flags'
  | 'location'
  | 'platform'
  | 'bins'
  | 'typeTarget'

/**
 * A record whose content changed, with its own values if any: one id
 * on both sides, or two instances of one version under other ids.
 */
export type ContentMember = PackageRef &
  ({ id: DepID } | { base: DepID; head: DepID }) & {
    from?: unknown
    to?: unknown
  }

/**
 * One cause of content changes at ids on both sides, or between two
 * instances of a version, and the records it changed. `origin`,
 * `format`, `dev`, `optional` and `flags` groups hold their values
 * once; any other field's values are on each member.
 * A value is left out when its side has none, and objects have their
 * keys sorted. Sorted by `field`, `change`, values, then `storedOnly`;
 * members by `id` (or `base`), then `head`.
 */
export type ContentChange = {
  field: ContentField
  change: 'added' | 'removed' | 'changed'
  from?: unknown
  to?: unknown
  /**
   * The files differ and both load to the same value: an explicit
   * `resolved` equal to the rebuilt one, a `typeTarget` equal to the
   * derived one, or bin paths equal but for a leading `./`.
   */
  storedOnly?: true
  members: ContentMember[]
  matched?: Matched
}

/**
 * Something one lockfile says that does not agree with itself:
 * - `name`: a registry record stores a name (`found`) that is not
 *   the name in its id
 * - `artifact`: an instance of a version new on head records another
 *   `field` value (`found`, left out when it records none) than the
 *   first instance, whose values the version's `artifact` holds
 * - `flag`: a record stores the `found` flag, and an importer reaches
 *   it without a dev (for `optional`, an optional or peerOptional)
 *   dependency. Said of ids on one side only, and of ids on both sides
 *   whose stored or derived flag changed, once per package and flag,
 *   with the first id.
 * Sorted by `side`, then `id`.
 */
export type Inconsistency = {
  side: 'base' | 'head'
  id: DepID
  package: PackageRef
} & (
  | { kind: 'name'; found: string }
  | { kind: 'artifact'; field: ContentField; found?: unknown }
  | { kind: 'flag'; found: 'dev' | 'optional' }
)

/** One side of a dependency slot. */
export type SlotSide = {
  type: DependencyTypeShort
  /** the spec as the lockfile stores it */
  spec: string
  /**
   * What the slot resolves to. Left out when both sides resolve to the
   * same package: its version or instance change is then a move of
   * that package, which names this slot's package as a consumer.
   */
  target?: PackageRef
  /** the lockfile records no target for it */
  unresolved?: true
}

/**
 * A dependency slot that differs between two instances: only `from`,
 * removed; only `to`, added; both, its type, spec or target changed.
 */
export type SlotChange = {
  name: string
  from?: SlotSide
  to?: SlotSide
}

/** How two versions of one package relate. */
export type Movement = {
  /** `other` when the two are not registry semver versions */
  direction: 'up' | 'down' | 'other'
  /** `diff()` of the two versions */
  releaseType?: ReleaseType
  /** the higher version satisfies `^<the lower one>` */
  withinCaret?: boolean
}

/**
 * An edit to a dependency of importers that are on both sides, grouped
 * across the importers that made the same edit: only `to`, added; only
 * `from`, removed; both, its type, spec or target changed, or a git
 * dependency is locked to another commit under the same spec. Each
 * side says what it resolves to. Sorted by `name`, then by the JSON of
 * the edit.
 */
export type DependencyChange = SlotChange & {
  /** both sides resolve to one package at two versions */
  movement?: Movement
  /** index into `sets`: the importers that made the edit */
  importers: number
  /**
   * The versions added and removed (as `totals` counts them) whose
   * `via` is this edit: its name and the version it resolves to on that
   * side. Its own target is not counted.
   */
  brings: { added: number; removed: number }
  matched?: Matched
}

/** A dependency of an instance that was compared with nothing. */
export type ListedSlot = WorkspaceSlot & {
  /**
   * The instance it resolves to, when the lockfile has several
   * instances of that version on the side.
   */
  id?: DepID
}

/**
 * Instances of a version that were compared with no instance of the
 * other side, with their own dependencies: those of a version on one
 * side only, and those the other side has no counterpart for.
 * Instances with the same dependencies share an entry; instances with
 * none are left out. Sorted by `side`, then the first id.
 */
export type InstanceSlots = {
  /** for a version on both sides: the side the instances are on */
  side?: 'base' | 'head'
  /**
   * The instances, sorted; left out when they are every instance of the
   * version on that side.
   */
  ids?: DepID[]
  /** sorted by `name` */
  slots: ListedSlot[]
}

/**
 * What the lockfile records for a version new on head, read from its
 * first instance by id. A value is left out when the record has none.
 */
export type Artifact = {
  /** a registry package: index into `origins`, the registry url */
  origin?: number
  /** a registry package: the tarball the format flag names */
  format?: 'tgz' | 'tar.br'
  integrity?: string
  /**
   * The url the record stores, else the one it loads from, when it is
   * not where its registry serves that version.
   */
  resolved?: string
  bins?: Record<string, string>
  platform?: LockfilePlatform
  location?: string
  typeTarget?: string
  /**
   * The stored flags, when they hold more than the dev and optional
   * bits and the format bit of a registry package.
   */
  flags?: unknown
}

/**
 * The direct dependency a version hangs under: the nearest one an edit
 * touched, else the nearest one. Ties go to the lowest name, then
 * version, by code unit.
 */
export type Via = {
  /** the dependency's name in its importer */
  name: string
  /** the version it resolves to */
  version: string
  /** an edit of `dependencies` or `workspaces` touched it */
  edit?: true
  /** how many other direct dependencies lead to the version */
  more?: number
}

/**
 * A version with an instance (a lockfile record, one per peer context
 * or modifier) on one side only, with every instance id of that
 * version on each side, sorted. Sorted by `version`.
 */
export type VersionEntry = {
  version: string
  on: 'base' | 'head' | 'both'
  base?: DepID[]
  head?: DepID[]
  /**
   * A version on one side only: the dev and optional flags as stored,
   * `true` when every instance has the flag, else the instances that do.
   */
  dev?: true | DepID[]
  optional?: true | DepID[]
  /** a version on one side only: the names of the bins it declares, sorted */
  bins?: string[]
  /** a version new on head: what it is fetched from */
  artifact?: Artifact
  /** the instances that were compared with nothing, with their slots */
  instances?: InstanceSlots[]
  /** index into `sets`: the importers with a dependency on an instance */
  direct?: { base?: number; head?: number }
  /**
   * index into `sets`: the importers that reach an instance, through
   * workspaces too
   */
  reach?: { base?: number; head?: number }
  /**
   * Reached, and only through dev dependencies, by that side's edges
   * (whatever the stored flag says).
   */
  devOnly?: { base?: true; head?: true }
  /** reached, and only through optional or peerOptional dependencies */
  optionalOnly?: { base?: true; head?: true }
  /** a version on one side only: the direct dependency it hangs under */
  via?: Via
}

/**
 * A version that left, replaced by one that came. Among the versions
 * on base only and on head only, the pair with the most dependency
 * slots moving from one to the other pairs first, each version once
 * (`pairedBy: 'slot'`); a single version left on each side then pairs
 * only when the new one is inside the caret range of the old one
 * (`pairedBy: 'name'`). Sorted by `from`.
 */
export type Replacement = Movement & {
  from: string
  to: string
  pairedBy: 'slot' | 'name'
}

/** A package whose dependency slot moved with a move. */
export type Consumer = PackageRef & {
  /** its own version on base, when it moved too */
  was?: string
  /** the slot name, when it is not the package's name */
  as?: string
  /** the slot is a peer dependency on both sides */
  peer?: true
  /** its spec is a range the new version does not satisfy */
  outside?: true
}

/**
 * Two instances of the package where the head one takes the place of
 * the base one, under another id, and the dependency slots that led
 * there. `base` and `head` are the two ids, each left out when the
 * version entry lists one instance on that side. A move between two
 * instances of one version is listed only when the two differ in
 * their dependencies, or when it says which of several instances a
 * consumer went to. Sorted by `from`, `to`, then the ids.
 */
export type SlotMove = {
  from: string
  to: string
  base?: DepID
  head?: DepID
  /** for two versions that are not a replacement */
  movement?: Movement
  /** index into `sets`: the importers whose slot moved */
  importers?: number
  /** the packages whose slot moved, sorted by name, then version */
  consumers?: Consumer[]
  /**
   * How the two instances' own dependencies differ, sorted by name. In
   * a retarget only between two instances of one version, each side
   * saying what it resolves to.
   */
  dependencies?: SlotChange[]
}

/**
 * The dependency slots that changed at an instance id on both sides.
 * Sorted by `id`.
 */
export type InstanceDependencies = {
  id: DepID
  version: string
  /** sorted by name */
  changes: SlotChange[]
}

/**
 * Everything the diff says about one package: its kind and name, read
 * from its ids. Sorted by `kind` (registry first), then `name`.
 */
export type PackageChange = {
  /** left out for a registry package */
  kind?: Exclude<PackageKind, 'registry'>
  /** the package name; for git the remote, else the path or url */
  name: string
  /** not a registry package: the name the lockfile stores for it */
  label?: string
  /**
   * More or fewer peer variants are versions on both sides with
   * another number of instances.
   */
  versions?: VersionEntry[]
  replacements?: Replacement[]
  moves?: SlotMove[]
  /**
   * Slots that moved from one instance of the package to another where
   * one end is not new or not gone: onto a version or instance that was
   * already locked, or off one that stays. Never counted in `totals`.
   * Sorted as `moves`.
   */
  retargets?: SlotMove[]
  /**
   * Versions whose instances are under other ids and nothing else: as
   * many of them, the same records, the same dependencies. Sorted by
   * version, code-unit order.
   */
  rekeyed?: string[]
  /** the instances on both sides whose own dependencies changed */
  dependencies?: InstanceDependencies[]
  matched?: Matched
}

/**
 * Why a package has no advisory report:
 * - `not-registry`: a git, file, remote or workspace package
 * - `registry`: its registry is not the public npm registry, or the
 *   lockfile resolves it from elsewhere
 * - `malformed`: its id holds no valid registry name and version
 * - `timeout`, `failed`: the lookup timed out or failed
 * - `unscanned`: the lookup came back without a report for it
 */
export type UncheckedReason =
  | 'not-registry'
  | 'registry'
  | 'malformed'
  | 'timeout'
  | 'failed'
  | 'unscanned'

/**
 * An alert of a package that the advisory selector matches. `id` is
 * its CVE id, else its advisory database id, when it has one.
 */
export type Advisory = PackageRef & {
  id?: string
  type: string
  severity: PackageAlert['severity']
}

/**
 * The advisories of the versions a diff brings in, against those of
 * the versions they replace: on head only, `introduced`; on the
 * replaced version only, `fixed`; on both, counted in `carried`.
 * `introduced` and `fixed` are sorted by name, version, id, then
 * type; `unchecked` by side, reason, kind, name, then version.
 */
export type Advisories = {
  /**
   * `partial`: some packages asked about have no report. `checked`
   * counts the `name@version` units with one.
   */
  status: 'complete' | 'partial' | 'timeout' | 'failed'
  checked: number
  unchecked: (PackageRef & {
    side: 'base' | 'head'
    reason: UncheckedReason
  })[]
  introduced: Advisory[]
  fixed: Advisory[]
  carried: number
}

/** What differs between two lockfiles. */
export type LockfileDiff = {
  schemaVersion: 1
  base: Side
  head: Side
  /** the two lockfiles are not the same, by a complete comparison */
  differs: boolean
  /** the diff was cut down to what a filter selected */
  filter?: Filter
  totals: Totals
  /** every importer path of either side: the root first, then sorted */
  importers: string[]
  /** sets of indexes into `importers`, each sorted; sorted */
  sets: number[][]
  /** the registry urls that `artifact` entries point to, sorted */
  origins: string[]
  /** sorted by `kind`, then `key` */
  unclassified: Unclassified[]
  /** what one side says that disagrees with itself, base then head */
  inconsistencies: Inconsistency[]
  /**
   * Every option entry that differs, as stored (defaults and unused
   * registries included), sorted by section, then entry. A registry
   * entry has the number of packages (`name@version`) whose registry
   * url moved the way it did, left out when none did.
   */
  options: (OptionsChange & { packages?: number })[]
  /** importers added, removed or moved, with their dependencies */
  workspaces: WorkspaceChange[]
  /** edits to the dependencies of importers on both sides */
  dependencies: DependencyChange[]
  /**
   * what the records of ids on both sides, or of instances of one
   * version, say differently, grouped by cause
   */
  content: ContentChange[]
  /**
   * The versions (`name@version`) that importers reach on both sides,
   * and only through dev dependencies on one side, under that side
   * (`head`: now dev-only), whatever the stored flags say. Sorted by
   * kind, name, then version.
   */
  devOnly?: { base?: PackageRef[]; head?: PackageRef[] }
  /** the packages with versions that came, went, moved or re-keyed */
  packages: PackageChange[]
  /** the advisory lookup, when one was asked for */
  advisories?: Advisories
}
