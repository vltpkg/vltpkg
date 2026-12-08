import type { LockfileDiff, LockfileDiffTypes } from '@vltpkg/graph'
import { escapeUntrusted as esc } from './escape.ts'
import { directRows, foldedRows, replacementsOf } from './rows.ts'
import type { DirectRow, FoldedRow } from './rows.ts'
import {
  advisoryGroups,
  cmp,
  FIELD_WORDS,
  NAMES,
  pathText,
  plural,
  push,
  refText,
  short,
} from './text.ts'
import type { TextOptions, TextRow, TextSection } from './text.ts'

type Advisories = LockfileDiffTypes.Advisories
type Movement = LockfileDiffTypes.Movement
type PackageRef = LockfileDiffTypes.PackageRef
type SlotChange = LockfileDiffTypes.SlotChange
type SlotMove = LockfileDiffTypes.SlotMove
type SlotSide = LockfileDiffTypes.SlotSide
type UncheckedReason = LockfileDiffTypes.UncheckedReason

const unique = (list: string[]) => [...new Set(list)].sort(cmp)

/** the first names of a list, all of them with `all` */
export const capped = (names: string[], all: boolean) =>
  all || names.length <= NAMES ?
    names.join(', ')
  : `${names.slice(0, NAMES).join(', ')} and ${names.length - NAMES} more (--all lists them)`

/** a package and its version, as a row says it */
export const pkgText = ({ kind, name, version }: PackageRef) =>
  (kind ? `${kind} ${esc(name)}` : esc(name)) +
  (version ? ` ${short(version)}` : '')

/** a slot's name, and its package when that is not one of that name */
export const nameText = (name: string, target?: PackageRef) =>
  esc(name) +
  (!target ? ''
  : target.kind ? ` (${target.kind} ${esc(target.name)})`
  : target.name === name ? ''
  : ` (${esc(target.name)})`)

const versionText = (target?: PackageRef) =>
  !target ? ' (unresolved)'
  : target.version ? ` ${short(target.version)}`
  : ''

export const movementWords = (
  { direction, releaseType, withinCaret }: Movement,
  from: PackageRef,
) => {
  if (direction === 'other') {
    return from.kind === 'git' ? 'other commit' : 'other version'
  }
  const size = String(releaseType)
  return (
    direction === 'down' ? `${size} downgrade`
    : withinCaret === false && !size.endsWith('major') ?
      `${size}, outside ^${esc(from.version)}`
    : size
  )
}

const endText = (s: SlotSide) =>
  s.target ? pkgText(s.target)
  : s.unresolved ? '(unresolved)'
  : ''

/** a dependency of an instance that differs on the other side */
export const changeText = ({ name, from, to }: SlotChange) => {
  if (from && to) {
    const type =
      from.type === to.type ? to.type : `${from.type} → ${to.type}`
    const parts = [
      from.spec === to.spec ?
        ''
      : `spec ${esc(from.spec)} → ${esc(to.spec)}`,
      endText(from) === endText(to) ?
        ''
      : `${endText(from)} → ${endText(to)}`,
    ]
    return [
      `${esc(name)} (${type})`,
      parts.filter(Boolean).join(', '),
    ]
      .filter(Boolean)
      .join('  ')
  }
  // one side only: added or removed
  const [side = ''] = [from, to]
    .filter(s => s !== undefined)
    .map(
      s =>
        nameText(name, s.target) +
        versionText(s.target) +
        ` (${s.type} ${esc(s.spec)})`,
    )
  return `${from ? '-' : '+'} ${side}`
}

/** a direct row as the text says it */
const directRow = (
  r: DirectRow,
  all: boolean,
  where: (set: number) => string,
): TextRow => {
  const { name, sign, from, to, target, movement, locked } = r
  const end = (t?: PackageRef) => (t ? pkgText(t) : '(unresolved)')
  const first =
    movement && from && to ?
      `${nameText(name, to)} ${short(from.version)} → ${short(to.version)}`
    : r.otherPackage ? `${esc(name)}  ${end(from)} → ${end(to)}`
    : nameText(name, target) +
      versionText(target) +
      (!locked ? ''
      : locked === 'already' ? ' (already locked)'
      : ' (stays locked)')

  const specs = [...new Set(r.specs.map(esc))]
  const notes = [
    movement && from ? movementWords(movement, from) : '',
    r.types.join(' → '),
    sign || specs.length > 1 ? `spec ${specs.join(' → ')}` : '',
  ]

  const extra: string[] = []
  const { added, removed } = r.brings
  if (added || removed) {
    extra.push(
      [added ? `+${added}` : '', removed ? `-${removed}` : '']
        .filter(Boolean)
        .join(' ') +
        (added + removed === 1 ? ' package' : ' packages'),
    )
  }
  if (r.bins.added.length) {
    extra.push(`adds bin ${r.bins.added.map(esc).join(', ')}`)
  }
  if (r.bins.dropped.length) {
    extra.push(`drops bin ${r.bins.dropped.map(esc).join(', ')}`)
  }

  const sub: string[] = []
  const peers = unique(r.peers.map(pkgText))
  if (peers.length) sub.push(`now the peer of ${capped(peers, all)}`)
  if (all) sub.push(...new Set(r.slots.map(changeText)))

  return {
    sign,
    cells: [
      first,
      notes.filter(Boolean).join(', '),
      where(r.set),
      ...(extra.length ? [extra.join(', ')] : []),
    ],
    sub,
  }
}

/**
 * `Direct dependencies`: one row per edit to the dependencies of
 * workspaces on both sides, grouped across the workspaces that made
 * it, never folded.
 */
export const directSection = (
  diff: LockfileDiff,
  { all = false }: TextOptions = {},
  where = placeText(diff, all),
): TextSection => ({
  title: 'Direct dependencies',
  rows: directRows(diff).map(r => directRow(r, all, where)),
})

/** the importer paths of a set, as rows print them */
export const pathsOf = (
  { sets, importers }: LockfileDiff,
  set: number,
) => {
  const { [set]: rows = [] } = sets
  return rows.map(i => pathText(String(importers[i])))
}

/**
 * The workspaces of a set as a row says them: the path of one, else a
 * count. With `all`, a set of several workspaces is listed once.
 */
export const placeText = (diff: LockfileDiff, all: boolean) => {
  const listed = new Set<number>()
  return (set: number) => {
    const paths = pathsOf(diff, set)
    const [first = '', ...more] = paths
    if (!more.length) return first
    const count =
      (paths.length === diff.importers.length ? 'all ' : '') +
      `${paths.length} workspaces`
    if (!all || listed.has(set)) return count
    listed.add(set)
    return `${count}: ${paths.join(', ')}`
  }
}

/** a class of changes `Also` counts: stored flags are said elsewhere */
type AlsoRow = Exclude<FoldedRow, { kind: 'stored-flag' }>

/**
 * What the `Also` row of a class of changes says of `n` of them, before
 * its members: the viewer's row of the class says the same.
 */
export const alsoText = (f: AlsoRow, n: number) => {
  switch (f.kind) {
    case 'rekeyed':
      return `${plural(n, 'package')} re-keyed: other instance ids, same version, artifact and dependencies`
    case 'variants':
      return `${plural(n, 'package')} with more or fewer peer variants`
    case 'links':
      return `${plural(n, 'dependency link')} moved between instances of one version`
    case 'stored':
      return `${plural(n, 'record')} stored differently and loading the same (${FIELD_WORDS[f.field]})`
    case 'dev-only':
      return `${plural(n, 'package')} ${f.side === 'head' ? 'now' : 'no longer'} dev-only`
    case 'flag':
      return `${f.side} lockfile: ${plural(n, 'package')} stored with the ${f.flag} flag and reached without ${f.flag === 'dev' ? 'a dev' : 'an optional'} dependency`
  }
}

/** `Also`: one counted line per class of change the text folds. */
export const alsoSection = (
  diff: LockfileDiff,
  { all = false }: TextOptions = {},
): TextSection => {
  const rows: TextRow[] = []
  const counted = (text: string) =>
    all ? text : `${text} (--all lists them)`
  const fold = (text: string, members: string[]) => {
    rows.push({ cells: [counted(text)], members })
  }
  /** the workspaces and packages whose dependency moved */
  const linked = (m: SlotMove) => [
    ...(m.importers === undefined ? [] : pathsOf(diff, m.importers)),
    ...(m.consumers ?? []).map(refText),
  ]

  for (const f of foldedRows(diff)) {
    if (f.kind === 'rekeyed') {
      fold(alsoText(f, f.members.length), f.members.map(refText))
    } else if (f.kind === 'variants') {
      const variants = f.members.map(
        m => `${refText(m)} (${m.n > 0 ? '+' : ''}${m.n})`,
      )
      rows.push({
        cells: [
          `${alsoText(f, variants.length)}: ${capped(variants, all)}`,
        ],
      })
    } else if (f.kind === 'links') {
      // a dependency that went to another instance of the same
      // version, and nothing else changed with it
      rows.push({
        cells: [counted(alsoText(f, f.links))],
        sub:
          all ?
            f.members.map(
              m => `${refText(m)}  for ${linked(m.move).join(', ')}`,
            )
          : [],
      })
    } else if (f.kind === 'stored') {
      fold(
        alsoText(f, f.members.length),
        unique(f.members.map(refText)),
      )
    } else if (f.kind === 'dev-only') {
      // dev-only as each side's edges say, whatever the stored flags
      const names = unique(f.members.map(refText))
      if (f.side === 'head') {
        fold(alsoText(f, names.length), names)
      } else {
        rows.push({
          cells: [
            `${alsoText(f, names.length)}: ${capped(names, all)}`,
          ],
        })
      }
    } else if (f.kind === 'flag' && all) {
      // stored flags that the edges contradict
      const names = unique(f.members.map(refText))
      rows.push({
        cells: [`${alsoText(f, names.length)}: ${names.join(', ')}`],
      })
    }
  }

  if (diff.advisories) {
    rows.push(advisoryRow(diff, diff.advisories, all))
  }
  return { title: 'Also', rows }
}

const REASON_WORDS: Record<UncheckedReason, string> = {
  'not-registry': 'not from a registry',
  registry: 'not from the public npm registry',
  malformed: 'with an invalid name or version',
  timeout: 'timed out',
  failed: 'failed',
  unscanned: 'with no report yet',
}

/** the outcome of a lookup of advisories, whatever it was */
const advisoryRow = (
  diff: LockfileDiff,
  {
    status,
    checked,
    unchecked,
    introduced,
    fixed,
    carried,
  }: Advisories,
  all: boolean,
): TextRow => {
  // nothing came back: the request is what is said
  const lost =
    !checked && (status === 'timeout' || status === 'failed') ?
      status
    : undefined
  const byReason = new Map<UncheckedReason, string[]>()
  for (const u of unchecked) {
    if (u.reason !== lost) {
      push(byReason, u.reason, `${pkgText(u)} (${u.side})`)
    }
  }
  const notChecked = [...byReason].map(([reason, names]) => {
    const list = unique(names)
    return (
      `${list.length} ${REASON_WORDS[reason]}` +
      (all || list.length <= NAMES ?
        `: ${list.join(', ')}`
      : ' (--all lists them)')
    )
  })
  const on = advisoryGroups(introduced).length
  const text =
    (lost ?
      `advisories were not looked up: the request ${lost === 'timeout' ? 'timed out' : 'failed'} (${plural(unchecked.filter(u => u.reason === lost).length, 'package')} not checked)`
    : [
        `advisories: ${plural(checked, 'package')} checked`,
        introduced.length ?
          `${introduced.length} introduced on ${plural(on, 'package')}`
        : '',
        fixed.length ? `${fixed.length} fixed` : '',
        carried ? `${carried} carried` : '',
      ]
        .filter(Boolean)
        .join(', ')) +
    (notChecked.length ?
      `; not checked: ${notChecked.join('; ')}`
    : '') +
    (fixed.length && !all ? ' (--all lists what was fixed)' : '')
  const sub = (all ? advisoryGroups(fixed) : []).map(
    ({ ref, words }) => {
      const to = replacementsOf(diff, ref.name).find(
        r => r.from === ref.version,
      )?.to
      return `fixed: ${refText(ref)}${to === undefined ? '' : ` → ${short(to)}`} (${words})`
    },
  )
  return { cells: [text], sub }
}
