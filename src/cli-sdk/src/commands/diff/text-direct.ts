import type { LockfileDiff, LockfileDiffTypes } from '@vltpkg/graph'
import { escapeUntrusted as esc } from './escape.ts'
import {
  cmp,
  FIELD_WORDS,
  NAMES,
  pathText,
  plural,
  refText,
  short,
} from './text.ts'
import type { TextOptions, TextRow, TextSection } from './text.ts'

type ContentField = LockfileDiffTypes.ContentField
type DependencyChange = LockfileDiffTypes.DependencyChange
type Movement = LockfileDiffTypes.Movement
type PackageChange = LockfileDiffTypes.PackageChange
type PackageRef = LockfileDiffTypes.PackageRef
type SlotChange = LockfileDiffTypes.SlotChange
type SlotSide = LockfileDiffTypes.SlotSide

const unique = (list: string[]) => [...new Set(list)].sort(cmp)

/** the first names of a list, all of them with `all` */
const capped = (names: string[], all: boolean) =>
  all || names.length <= NAMES ?
    names.join(', ')
  : `${names.slice(0, NAMES).join(', ')} and ${names.length - NAMES} more (--all lists them)`

/** a package and its version, as a row says it */
const pkgText = ({ kind, name, version }: PackageRef) =>
  (kind ? `${kind} ${esc(name)}` : esc(name)) +
  (version ? ` ${short(version)}` : '')

/** a slot's name, and its package when that is not one of that name */
const nameText = (name: string, target?: PackageRef) =>
  esc(name) +
  (!target ? ''
  : target.kind ? ` (${target.kind} ${esc(target.name)})`
  : target.name === name ? ''
  : ` (${esc(target.name)})`)

const versionText = (target?: PackageRef) =>
  !target ? ' (unresolved)'
  : target.version ? ` ${short(target.version)}`
  : ''

const movementWords = (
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
const changeText = ({ name, from, to }: SlotChange) => {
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
        `${s.type} ${esc(s.spec)} ` +
        (s.target ? `→ ${pkgText(s.target)}` : '(unresolved)'),
    )
  return `${from ? '-' : '+'} ${esc(name)}  ${side}`
}

/** the bins of one list that the other does not have */
const minus = (a: string[] = [], b: string[] = []) =>
  a.filter(bin => !b.includes(bin))

/**
 * `Direct dependencies`: one row per edit to the dependencies of
 * workspaces on both sides, grouped across the workspaces that made
 * it, never folded.
 */
export const directSection = (
  diff: LockfileDiff,
  { all = false }: TextOptions = {},
): TextSection => {
  const packages = new Map<string, PackageChange>()
  for (const p of diff.packages) {
    packages.set(JSON.stringify([p.kind, p.name]), p)
  }
  const packageOf = (t: PackageRef) =>
    packages.get(JSON.stringify([t.kind, t.name]))
  /** the entry of a version that is on that side only */
  const entry = (on: 'base' | 'head', t?: PackageRef) =>
    t &&
    packageOf(t)?.versions?.find(
      v => v.version === t.version && v.on === on,
    )

  // with `all`, a set of several workspaces is listed once
  const listed = new Set<number>()
  const where = (set: number) => {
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

  const row = (d: DependencyChange): TextRow => {
    const { from: a, to: z } = d
    const at = a?.target
    const zt = z?.target
    const sign =
      !a ? '+'
      : !z ? '-'
      : undefined
    const move =
      d.movement && at && zt ?
        { movement: d.movement, from: at, to: zt }
      : undefined
    const gone = entry('base', at)
    const fresh = entry('head', zt)

    const target = zt ?? at
    // an added dependency on a version already locked, or a removed
    // one on a version that stays
    const locked =
      sign &&
      target &&
      target.kind !== 'workspace' &&
      !(sign === '+' ? fresh : gone)
    const same = at?.kind === zt?.kind && at?.name === zt?.name
    const end = (t?: PackageRef) => (t ? pkgText(t) : '(unresolved)')
    const first =
      move ?
        `${nameText(d.name, move.to)} ${short(move.from.version)} → ${short(move.to.version)}`
      : !sign && !same ? `${esc(d.name)}  ${end(at)} → ${end(zt)}`
      : nameText(d.name, target) +
        versionText(target) +
        (!locked ? ''
        : sign === '+' ? ' (already locked)'
        : ' (stays locked)')

    const sides = [a, z].filter(s => s !== undefined)
    const specs = [...new Set(sides.map(s => esc(s.spec)))]
    const notes = [
      move ? movementWords(move.movement, move.from) : '',
      [...new Set(sides.map(s => s.type))].join(' → '),
      sign || specs.length > 1 ? `spec ${specs.join(' → ')}` : '',
    ]

    const extra: string[] = []
    const { added, removed } = d.brings
    if (added || removed) {
      extra.push(
        [added ? `+${added}` : '', removed ? `-${removed}` : '']
          .filter(Boolean)
          .join(' ') +
          (added + removed === 1 ? ' package' : ' packages'),
      )
    }
    // the bins of a version that came or went: none when an end of the
    // row is on both sides
    if (sign || (move && gone && fresh)) {
      const adds = minus(fresh?.bins, gone?.bins)
      const drops = minus(gone?.bins, fresh?.bins)
      if (adds.length)
        extra.push(`adds bin ${adds.map(esc).join(', ')}`)
      if (drops.length) {
        extra.push(`drops bin ${drops.map(esc).join(', ')}`)
      }
    }

    const sub: string[] = []
    if (move) {
      const p = packageOf(move.to)
      const moves = [
        ...(p?.moves ?? []),
        ...(p?.retargets ?? []),
      ].filter(
        m => m.from === move.from.version && m.to === move.to.version,
      )
      // packages that kept their version, and whose peer moved with it
      const peers = unique(
        moves.flatMap(m =>
          (m.consumers ?? [])
            .filter(c => c.peer && !c.was)
            .map(pkgText),
        ),
      )
      if (peers.length)
        sub.push(`now the peer of ${capped(peers, all)}`)
      if (all) {
        sub.push(
          ...new Set(
            moves.flatMap(m =>
              (m.dependencies ?? []).map(changeText),
            ),
          ),
        )
      }
    }

    return {
      sign,
      cells: [
        first,
        notes.filter(Boolean).join(', '),
        where(d.importers),
        ...(extra.length ? [extra.join(', ')] : []),
      ],
      sub,
    }
  }

  return {
    title: 'Direct dependencies',
    rows: diff.dependencies.map(row),
  }
}

/** the importer paths of a set, as rows print them */
const pathsOf = ({ sets, importers }: LockfileDiff, set: number) => {
  const { [set]: rows = [] } = sets
  return rows.map(i => pathText(String(importers[i])))
}

/**
 * Versions on both sides with another number of instances, and how
 * many more (or, below 0, fewer) head has.
 */
export const peerVariants = (diff: LockfileDiff) =>
  diff.packages.flatMap(p =>
    (p.versions ?? []).flatMap(v => {
      const n = (v.head?.length ?? 0) - (v.base?.length ?? 0)
      return v.on === 'both' && n ?
          [{ name: refText({ ...p, version: v.version }), n }]
        : []
    }),
  )

/** `Also`: one counted line per class of change the text folds. */
export const alsoSection = (
  diff: LockfileDiff,
  { all = false }: TextOptions = {},
): TextSection => {
  const rows: TextRow[] = []
  const counted = (text: string) =>
    all ? text : `${text} (--all lists them)`
  const fold = (text: string, members: string[]) => {
    if (members.length) rows.push({ cells: [counted(text)], members })
  }

  const rekeyed = diff.packages.flatMap(p =>
    (p.rekeyed ?? []).map(version => refText({ ...p, version })),
  )
  fold(
    `${plural(rekeyed.length, 'package')} re-keyed: other instance ids, same version, artifact and dependencies`,
    rekeyed,
  )

  const variants = peerVariants(diff).map(
    ({ name, n }) => `${name} (${n > 0 ? '+' : ''}${n})`,
  )
  if (variants.length) {
    rows.push({
      cells: [
        `${plural(variants.length, 'package')} with more or fewer peer variants: ${capped(variants, all)}`,
      ],
    })
  }

  // a dependency that went to another instance of the same version,
  // and nothing else changed with it
  let links = 0
  const linked: string[] = []
  for (const p of diff.packages) {
    for (const m of [...(p.moves ?? []), ...(p.retargets ?? [])]) {
      if (m.from !== m.to || m.dependencies) continue
      const who = [
        ...(m.importers === undefined ?
          []
        : pathsOf(diff, m.importers)),
        ...(m.consumers ?? []).map(refText),
      ]
      links += who.length
      linked.push(
        `${refText({ ...p, version: m.from })}  for ${who.join(', ')}`,
      )
    }
  }
  if (links) {
    rows.push({
      cells: [
        counted(
          `${plural(links, 'dependency link')} moved between instances of one version`,
        ),
      ],
      sub: all ? linked : [],
    })
  }

  const stored = new Map<ContentField, PackageRef[]>()
  for (const c of diff.content) {
    if (c.storedOnly) {
      stored.set(c.field, [
        ...(stored.get(c.field) ?? []),
        ...c.members,
      ])
    }
  }
  for (const [field, members] of stored) {
    fold(
      `${plural(members.length, 'record')} stored differently and loading the same (${FIELD_WORDS[field]})`,
      unique(members.map(refText)),
    )
  }

  // dev-only as that side's edges say: a stored flag they contradict
  // does not count
  const key = ({ kind, name, version }: PackageRef) =>
    JSON.stringify([kind, name, version])
  const misflagged = new Set(
    diff.inconsistencies.flatMap(i =>
      i.kind === 'flag' && i.found === 'dev' ?
        [`${i.side} ${key(i.package)}`]
      : [],
    ),
  )
  const now: string[] = []
  const before: string[] = []
  for (const c of diff.content) {
    if (c.field !== 'dev') continue
    const side = c.to === true ? 'head' : 'base'
    for (const m of c.members) {
      if (!misflagged.has(`${side} ${key(m)}`)) {
        ;(side === 'head' ? now : before).push(refText(m))
      }
    }
  }
  for (const p of diff.packages) {
    for (const { from, to } of p.replacements ?? []) {
      const was = p.versions?.find(v => v.version === from)?.devOnly
      const is = p.versions?.find(v => v.version === to)?.devOnly
      if (!was?.base !== !is?.head) {
        ;(is?.head ? now : before).push(
          refText({ ...p, version: to }),
        )
      }
    }
  }
  const nowNames = unique(now)
  const beforeNames = unique(before)
  fold(`${plural(nowNames.length, 'package')} now dev-only`, nowNames)
  if (beforeNames.length) {
    rows.push({
      cells: [
        `${plural(beforeNames.length, 'package')} no longer dev-only: ${capped(beforeNames, all)}`,
      ],
    })
  }

  // stored flags that the edges contradict
  if (all) {
    for (const side of ['base', 'head'] as const) {
      for (const flag of ['dev', 'optional'] as const) {
        const names = unique(
          diff.inconsistencies.flatMap(i =>
            i.kind === 'flag' && i.side === side && i.found === flag ?
              [refText(i.package)]
            : [],
          ),
        )
        if (names.length) {
          rows.push({
            cells: [
              `${side} lockfile: ${plural(names.length, 'package')} stored with the ${flag} flag and reached without ${flag === 'dev' ? 'a dev' : 'an optional'} dependency: ${names.join(', ')}`,
            ],
          })
        }
      }
    }
  }
  return { title: 'Also', rows }
}
