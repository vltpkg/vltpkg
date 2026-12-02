import type { DependencyTypeShort } from '@vltpkg/types'
import type { Graph } from '../graph.ts'
import type {
  LockfileData,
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
   * a node (`<id> slot <i>`, or `<id> padding` for `null` slots that
   * one side leaves out), an edge key or an importer id.
   */
  key: string
  base?: string
  head?: string
}

/** Record counts of each side. */
export type Totals = {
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
export type WorkspaceChange =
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

/** What differs between two lockfiles. */
export type LockfileDiff = {
  schemaVersion: 1
  base: Side
  head: Side
  /** the two lockfiles are not the same, by a complete comparison */
  differs: boolean
  totals: Totals
  /** every importer path of either side: the root first, then sorted */
  importers: string[]
  /** sorted by `kind`, then `key` */
  unclassified: Unclassified[]
  /**
   * every option entry that differs, as stored (defaults and unused
   * registries included), sorted by section, then entry
   */
  options: OptionsChange[]
  /** importers added, removed or moved, with their dependencies */
  workspaces: WorkspaceChange[]
}
