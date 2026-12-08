import type { LockfileDiff, LockfileDiffTypes } from '@vltpkg/graph'

type Consumer = LockfileDiffTypes.Consumer
type DependencyChange = LockfileDiffTypes.DependencyChange
type Movement = LockfileDiffTypes.Movement
type PackageRef = LockfileDiffTypes.PackageRef
type SlotChange = LockfileDiffTypes.SlotChange
type SlotMove = LockfileDiffTypes.SlotMove
type SlotSide = LockfileDiffTypes.SlotSide
type VersionEntry = LockfileDiffTypes.VersionEntry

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
  const seen = new Map<string, number>()
  /** the edit's JSON, with its count of earlier edits that share it */
  const keyOf = (edit: unknown[]) => {
    const key = JSON.stringify(edit)
    const n = seen.get(key) ?? 0
    seen.set(key, n + 1)
    return n ? JSON.stringify([...edit, n]) : key
  }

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
      // packages that kept their version, and whose peer moved with it
      peers: moves.flatMap(m =>
        (m.consumers ?? []).filter(c => c.peer && !c.was),
      ),
      slots: moves.flatMap(m => m.dependencies ?? []),
      moves,
      gone,
      fresh,
    }
  })
}
