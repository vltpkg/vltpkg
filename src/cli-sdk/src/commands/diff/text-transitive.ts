import type { LockfileDiff, LockfileDiffTypes } from '@vltpkg/graph'
import { escapeUntrusted as esc } from './escape.ts'
import {
  capped,
  changeText,
  movementWords,
  pathsOf,
  pkgText,
  placeText,
} from './text-direct.ts'
import { cmp, pathText, plural, refText, short } from './text.ts'
import type { TextOptions, TextRow, TextSection } from './text.ts'

type Consumer = LockfileDiffTypes.Consumer
type Movement = LockfileDiffTypes.Movement
type PackageRef = LockfileDiffTypes.PackageRef
type SlotMove = LockfileDiffTypes.SlotMove
type VersionEntry = LockfileDiffTypes.VersionEntry
type Via = LockfileDiffTypes.Via
type WorkspaceSlot = LockfileDiffTypes.WorkspaceSlot

/** a fold stands for at least this many rows */
const FOLD = 10

/** a row of the section, before it is folded */
type Item = {
  /** see `rankOf`, then 5 next to a present version, 6 added, 7 removed */
  rank: number
  /** name, then version: the order inside a rank */
  order: string
  sign?: '+' | '-'
  /** `name 1.0.0 → 2.0.0`, `name 1.0.0` or `name@1.0.0` */
  what: string
  /** the versions, which the rows of a family share */
  move: string
  words: string
  /** reached only through dev, or optional, dependencies on its side */
  only?: 'dev' | 'optional'
  /** `via`, `under` or `for` */
  by: string
  /** the versions that stay */
  at: string
  /** index into `sets`: the workspaces that reach it, in place of `at` */
  set?: number
  /** with `all`, the dependents of a replacement */
  dependents?: string
  sub: string[]
  /** an update within the caret range, of this release type */
  update?: string
  /** a re-resolution that comes with its dependents' own update */
  retarget?: true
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

const viaText = (via?: Via) =>
  !via ? '' : (
    `${via.edit ? 'via' : 'under'} ${esc(via.name)}` +
    (via.more ? ` and ${via.more} more` : '')
  )

const consumerText = (c: Consumer) =>
  pkgText(c) +
  (c.was ? ` (was ${short(c.was)})` : '') +
  (c.as ? ` as ${esc(c.as)}` : '')

const onlyOf = (
  v: VersionEntry | undefined,
  side: 'base' | 'head',
) =>
  v?.optionalOnly?.[side] ? 'optional'
  : v?.devOnly?.[side] ? 'dev'
  : undefined

const versionKey = (
  side: 'base' | 'head',
  { kind, name, version }: PackageRef,
) => JSON.stringify([side, kind, name, version])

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

/** a row's cells, without the empty ones it ends with */
const cellsOf = (...cells: string[]) => {
  while (cells.length > 1 && !cells.at(-1)) cells.pop()
  return cells
}

/**
 * `Transitive`: one row per replacement, addition, removal,
 * re-resolution and change of dependencies that no direct row says.
 * Downgrades, majors, moves outside the caret range, production
 * packages and re-resolutions for a dependent that kept its version
 * are always listed. Updates within the caret range, dev-only or
 * optional-only families and re-resolutions that come with their
 * dependent's update fold into one counted row each from 10 rows;
 * `all` lists them under it.
 */
export const transitiveSection = (
  diff: LockfileDiff,
  { all = false }: TextOptions = {},
  where = placeText(diff, all),
): TextSection => {
  const said = directVersions(diff)
  const moveKey = (
    { kind, name }: Pick<PackageRef, 'kind' | 'name'>,
    from: string,
    to: string,
  ) => JSON.stringify([kind, name, from, to])
  const directMoves = new Set(
    diff.dependencies.flatMap(({ movement, from, to }) =>
      movement && from?.target && to?.target ?
        [moveKey(to.target, from.target.version, to.target.version)]
      : [],
    ),
  )
  const forText = (names: string[]) =>
    names.length ? `for ${capped([...new Set(names)], all)}` : ''
  /** the importers and packages whose slot moved */
  const dependents = (m: SlotMove, consumers = m.consumers ?? []) => [
    ...(m.importers === undefined ? [] : pathsOf(diff, m.importers)),
    ...consumers.map(consumerText),
  ]
  /** a direct row moves between the two versions */
  const directMove = (
    p: Pick<PackageRef, 'kind' | 'name'>,
    from: string,
    to: string,
  ) => directMoves.has(moveKey(p, from, to))
  const subOf = (moves: SlotMove[]) =>
    all ?
      [
        ...new Set(
          moves.flatMap(m => (m.dependencies ?? []).map(changeText)),
        ),
      ]
    : []

  const items: Item[] = []
  for (const p of diff.packages) {
    const name = pkgText({ ...p, version: '' })
    const versions = new Map(
      (p.versions ?? []).map(v => [v.version, v]),
    )
    const on = (version: string) =>
      versions.get(version)?.on ?? 'both'
    const moves = [...(p.moves ?? []), ...(p.retargets ?? [])]
    const between = (from: string, to: string) =>
      moves.filter(m => m.from === from && m.to === to)
    const base = (version: string) =>
      ({
        order: `${p.kind ?? ''}\0${p.name}\0${version}`,
        sub: [],
        words: '',
        by: '',
        at: '',
        move: '',
      }) satisfies Partial<Item>

    const ends = new Set<string>()
    for (const r of p.replacements ?? []) {
      ends.add(r.from).add(r.to)
      if (directMove(p, r.from, r.to)) continue
      const to = versions.get(r.to)
      const only = onlyOf(to, 'head')
      const rank = rankOf(r, 4)
      const mine = between(r.from, r.to)
      const move = `${short(r.from)} → ${short(r.to)}`
      items.push({
        ...base(r.from),
        rank,
        what: `${name} ${move}`,
        move,
        words: movementWords(r, { ...p, version: r.from }),
        only:
          onlyOf(versions.get(r.from), 'base') === only ? only : (
            undefined
          ),
        by: viaText(to?.via),
        set: to?.reach?.head,
        dependents:
          all ? forText(mine.flatMap(m => dependents(m))) : '',
        sub: subOf(mine),
        update: rank === 4 ? r.releaseType : undefined,
      })
    }

    for (const v of p.versions ?? []) {
      if (v.on === 'both' || ends.has(v.version)) continue
      if (said.has(versionKey(v.on, { ...p, version: v.version }))) {
        continue
      }
      // the versions that stay, from which a slot moved to this one
      const next =
        v.on === 'head' ?
          [
            ...new Set(
              moves
                .filter(
                  m => m.to === v.version && on(m.from) !== 'base',
                )
                .map(m => short(m.from)),
            ),
          ].sort(cmp)
        : []
      items.push({
        ...base(v.version),
        rank:
          v.on === 'base' ? 7
          : next.length ? 5
          : 6,
        sign: v.on === 'head' ? '+' : '-',
        what: `${name} ${short(v.version)}`,
        words: next.length ? `next to ${next.join(', ')}` : '',
        only: onlyOf(v, v.on),
        by: viaText(v.via),
        set: v.reach?.[v.on],
      })
    }

    for (const m of moves) {
      if (m.from === m.to) {
        // links moved between instances of one version are an `Also`
        // count
        if (!m.dependencies) continue
        items.push({
          ...base(m.from),
          rank: 3,
          what: refText({ ...p, version: m.from }),
          words: 'its dependencies changed',
          by: forText(dependents(m)),
          sub: m.dependencies.map(changeText),
        })
        continue
      }
      // a replacement's own move, or an importer's, is a row of its
      // own, and so are the peers a direct row names
      const own = directMove(p, m.from, m.to)
      const consumers = (m.consumers ?? []).filter(
        c => !own || !c.peer || c.was,
      )
      if (!m.movement || !consumers.length) continue
      const kept = consumers.filter(c => !c.was)
      items.push({
        ...base(m.from),
        rank: rankOf(m.movement, 3),
        what: `${name} ${short(m.from)} → ${short(m.to)}`,
        words: movementWords(m.movement, { ...p, version: m.from }),
        by: forText(
          all ?
            dependents(m, consumers)
          : (kept.length ? kept : consumers).map(consumerText),
        ),
        at: [
          on(m.from) === 'base' ? '' : `${short(m.from)} stays`,
          on(m.to) === 'head' ? '' : (
            `${short(m.to)} was already locked`
          ),
        ]
          .filter(Boolean)
          .join(', '),
        sub: subOf([m]),
        retarget: kept.length ? undefined : true,
      })
    }

    for (const d of p.dependencies ?? []) {
      items.push({
        ...base(d.version),
        rank: 3,
        what: refText({ ...p, version: d.version }),
        words: 'its dependencies changed',
        sub: d.changes.map(changeText),
      })
    }
  }

  const byOrder = (a: Item, b: Item) => cmp(a.order, b.order)
  const rest = new Set(items)
  const folds: (TextRow | Item)[] = []
  const fold = (
    cells: string[],
    members: Item[],
    sign?: '+' | '-',
  ) => {
    if (members.length < FOLD) return
    for (const m of members) rest.delete(m)
    const last = cells.length - 1
    if (!all) cells[last] = `${cells[last]} (--all lists them)`
    members.sort(byOrder)
    if (all) folds.push({ sign, cells }, ...members)
    else
      folds.push({ sign, cells, members: members.map(m => m.what) })
  }

  // a dev-only or optional-only family: the same versions or sign, the
  // same words and the same direct dependency
  const families = new Map<string, { i: Item; members: Item[] }>()
  for (const i of items) {
    if (!i.only || i.rank < 2) continue
    const key = JSON.stringify([
      i.sign,
      i.move,
      i.words,
      i.only,
      i.by,
    ])
    const family = families.get(key)
    if (family) family.members.push(i)
    else families.set(key, { i, members: [i] })
  }
  for (const { i, members } of families.values()) {
    fold(
      cellsOf(
        `${members.length} ${i.only}-only packages` +
          (i.move ? ` ${i.move}` : ''),
        i.words,
        i.by,
      ),
      members,
      i.sign,
    )
  }

  const updates = [...rest].filter(i => i.update)
  const types = new Map<string, number>()
  for (const { update } of updates) {
    types.set(String(update), (types.get(String(update)) ?? 0) + 1)
  }
  fold(
    [
      `${updates.length} updates within range: ` +
        [...types]
          .sort(([a, n], [b, m]) => m - n || cmp(a, b))
          .map(([type, n]) => `${n} ${type}`)
          .join(', '),
    ],
    updates,
  )
  const retargets = [...rest].filter(i => i.retarget)
  fold(
    [
      `${retargets.length} re-resolutions that come with their dependent's own update`,
    ],
    retargets,
  )

  // in the order they print, so a shared set lists its workspaces on
  // the first row
  const row = (i: TextRow | Item): TextRow =>
    !('rank' in i) ? i : (
      {
        sign: i.sign,
        cells: cellsOf(
          i.what,
          [i.words, i.only].filter(Boolean).join(', '),
          i.by,
          i.set === undefined ? i.at : where(i.set),
          i.dependents ?? '',
        ),
        sub: i.sub,
      }
    )
  return {
    title: 'Transitive',
    rows: [
      ...[...rest].sort((a, b) => a.rank - b.rank || byOrder(a, b)),
      ...folds,
    ].map(row),
  }
}

export const listedText = ({
  name,
  type,
  spec,
  target,
}: WorkspaceSlot) =>
  `${esc(name)} ${type === 'prod' ? '' : `(${type}) `}${esc(spec)} → ` +
  (!target ? '(unresolved)'
  : !target.kind && target.name === name ? short(target.version)
  : refText(target))

/**
 * With `all`, the rows `Also` ends with: what each version new on head
 * is fetched from, the dependencies of every workspace and instance
 * that was compared with nothing, and the stored dev and optional
 * flags that changed.
 */
export const allOnlyRows = (
  diff: LockfileDiff,
  { all = false }: TextOptions = {},
): TextRow[] => {
  if (!all) return []
  const json = (value: unknown) => esc(JSON.stringify(value))
  const artifacts: string[] = []
  const lone: string[] = []
  for (const w of diff.workspaces) {
    if (w.change === 'moved' || !w.slots.length) continue
    lone.push(
      `${w.change === 'added' ? '+' : '-'} ${pathText(w.path)}  ` +
        w.slots.map(listedText).join(', '),
    )
  }
  for (const p of diff.packages) {
    for (const v of p.versions ?? []) {
      const at = refText({ ...p, version: v.version })
      const a = v.artifact
      if (a) {
        // the flags as the lockfile stores them, which say nothing of
        // what is dev-only
        const flag = (word: string, ids?: true | string[]) =>
          !ids ? ''
          : ids === true ? `stored ${word} flag`
          : `stored ${word} flag on ${ids.length} of ${plural(Number(v.head?.length), 'instance')}`
        artifacts.push(
          [
            at,
            a.origin === undefined ?
              ''
            : esc(String(diff.origins[a.origin])),
            a.format ? `.${a.format}` : '',
            a.resolved === undefined ? '' : esc(a.resolved),
            a.integrity === undefined ?
              '(no integrity)'
            : esc(a.integrity),
            a.bins ? `bins ${json(a.bins)}` : '',
            a.platform ? `platform ${json(a.platform)}` : '',
            a.location === undefined ?
              ''
            : `location ${esc(a.location)}`,
            a.typeTarget === undefined ?
              ''
            : `types target ${esc(a.typeTarget)}`,
            a.flags === undefined ?
              ''
            : `unknown flags ${json(a.flags)}`,
            flag('dev', v.dev),
            flag('optional', v.optional),
          ]
            .filter(Boolean)
            .join('  '),
        )
      }
      for (const g of v.instances ?? []) {
        const side = g.side ?? (v.on === 'base' ? 'base' : 'head')
        const some =
          g.ids ?
            ` (${g.ids.length} of ${plural(Number(v[side]?.length), 'instance')})`
          : ''
        lone.push(
          `${side === 'head' ? '+' : '-'} ${at}${some}  ` +
            g.slots.map(listedText).join(', '),
        )
      }
    }
  }
  const rows: TextRow[] = []
  if (artifacts.length) {
    rows.push({
      cells: [
        `artifacts of the ${plural(artifacts.length, 'new version')}:`,
      ],
      // in package order: by name, then version
      sub: artifacts,
    })
  }
  if (lone.length) {
    rows.push({
      cells: [
        'dependencies of the added and removed packages and instances:',
      ],
      sub: lone.sort((a, b) => cmp(a.slice(2), b.slice(2))),
    })
  }
  for (const c of diff.content) {
    if (c.field !== 'dev' && c.field !== 'optional') continue
    const names = [...new Set(c.members.map(refText))].sort(cmp)
    rows.push({
      cells: [
        `stored ${c.field} flag ${c.to ? 'added' : 'removed'}: ${names.join(', ')}`,
      ],
    })
  }
  return rows
}
