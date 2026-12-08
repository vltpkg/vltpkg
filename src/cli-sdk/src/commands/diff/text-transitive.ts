import type { LockfileDiff, LockfileDiffTypes } from '@vltpkg/graph'
import { escapeUntrusted as esc } from './escape.ts'
import { families, FOLD, foldedRows, transitiveRows } from './rows.ts'
import type { TransitiveRow } from './rows.ts'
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
type ContentChange = LockfileDiffTypes.ContentChange
type PackageRef = LockfileDiffTypes.PackageRef
type SlotMove = LockfileDiffTypes.SlotMove
type Via = LockfileDiffTypes.Via
type WorkspaceSlot = LockfileDiffTypes.WorkspaceSlot

/** a row of the section, before it is folded */
type Item = {
  /** see `TransitiveRow` */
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
  /** what the row of its family says, as it prints */
  family?: string
}

/** the direct dependency a version hangs under, as a row says it */
export const viaText = (via?: Via) =>
  !via ? '' : (
    `${via.edit ? 'via' : 'under'} ${esc(via.name)}` +
    (via.more ? ` and ${via.more} more` : '')
  )

/** a dependent, its version, and the one it had when it moved too */
export const consumerText = (c: Consumer) =>
  pkgText(c) +
  (c.was ? ` (was ${short(c.was)})` : '') +
  (c.as ? ` as ${esc(c.as)}` : '')

/** a row's cells, without the empty ones it ends with */
const cellsOf = (...cells: string[]) => {
  while (cells.length > 1 && !cells.at(-1)) cells.pop()
  return cells
}

/** two versions of a package, as a row says them */
const moveText = (from: PackageRef, to: PackageRef) =>
  `${short(from.version)} → ${short(to.version)}`

/** the versions a version added is next to, as its row says them */
export const nextText = (next: string[]) => {
  const list = [...new Set(next.map(short))].sort(cmp)
  return list.length ? `next to ${list.join(', ')}` : ''
}

/**
 * What the row of a stored dev or optional flag added or removed says
 * before its packages: the viewer's row of the class says the same.
 */
export const storedFlagText = ({ field, to }: ContentChange) =>
  `stored ${field} flag ${to ? 'added' : 'removed'}`

/** the name a family row says: `25 optional-only packages` */
export const familyName = (count: number, only?: string) =>
  `${count} ${String(only)}-only packages`

/**
 * What the row of a family says, as it prints: the rows that print
 * alike are one family, whatever their raw values. None for a row that
 * is in no family.
 */
export const familyText = (r: TransitiveRow) => {
  if (r.family === undefined) return undefined
  const { target, from = target, to = target, replacement } = r
  return JSON.stringify([
    r.sign,
    replacement ? moveText(from, to) : '',
    replacement ? movementWords(replacement, from) : nextText(r.next),
    r.only,
    viaText(r.via),
  ])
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
  const forText = (names: string[]) =>
    names.length ? `for ${capped([...new Set(names)], all)}` : ''
  /** the importers and packages whose slot moved */
  const dependents = (m: SlotMove, consumers = m.consumers ?? []) => [
    ...(m.importers === undefined ? [] : pathsOf(diff, m.importers)),
    ...consumers.map(consumerText),
  ]
  const subOf = (r: TransitiveRow) =>
    all ? [...new Set(r.slots.map(changeText))] : []

  const itemOf = (r: TransitiveRow): Item => {
    const {
      target,
      from = target,
      to = target,
      replacement,
      movement,
    } = r
    const name = pkgText({ ...target, version: '' })
    const item = {
      rank: r.rank,
      order: r.order,
      sign: r.sign,
      sub: [],
      words: '',
      by: '',
      at: '',
      move: '',
    }
    if (r.kind === 'replacement' && replacement) {
      const move = moveText(from, to)
      return {
        ...item,
        what: `${name} ${move}`,
        move,
        words: movementWords(replacement, from),
        only: r.only,
        by: viaText(r.via),
        set: r.set,
        dependents:
          all ? forText(r.moves.flatMap(m => dependents(m))) : '',
        sub: subOf(r),
        update: r.update,
      }
    }
    if (r.kind === 'version') {
      return {
        ...item,
        what: `${name} ${short(target.version)}`,
        words: nextText(r.next),
        only: r.only,
        by: viaText(r.via),
        set: r.set,
      }
    }
    if (r.kind === 're-resolution' && movement) {
      return {
        ...item,
        what: `${name} ${moveText(from, to)}`,
        words: movementWords(movement, from),
        by: forText(
          all ?
            r.moves.flatMap(m => dependents(m, r.consumers))
          : (r.follows ? r.consumers : r.kept).map(consumerText),
        ),
        at: [
          r.stays ? `${short(from.version)} stays` : '',
          r.alreadyLocked ?
            `${short(to.version)} was already locked`
          : '',
        ]
          .filter(Boolean)
          .join(', '),
        sub: subOf(r),
        retarget: r.follows,
      }
    }
    // an instance whose own dependencies changed
    return {
      ...item,
      what: refText(target),
      words: 'its dependencies changed',
      by: forText(r.moves.flatMap(m => dependents(m))),
      sub: r.slots.map(changeText),
    }
  }
  const items = transitiveRows(diff).map((r): Item => ({
    ...itemOf(r),
    family: familyText(r),
  }))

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
  // same words and the same direct dependency, as they print
  for (const members of families(items)) {
    const [i] = members
    fold(
      cellsOf(
        familyName(members.length, i.only) +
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
  for (const f of foldedRows(diff)) {
    if (f.kind !== 'stored-flag') continue
    const names = [...new Set(f.members.map(refText))].sort(cmp)
    rows.push({
      cells: [`${storedFlagText(f.content)}: ${names.join(', ')}`],
    })
  }
  return rows
}
