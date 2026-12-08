import type {
  Graph,
  LockfileDiff,
  LockfileDiffTypes,
} from '@vltpkg/graph'
import { styleText } from 'node:util'
import { escapeUntrusted as esc } from './escape.ts'
import { checkRows, foldedRows, SHARED } from './rows.ts'
import type { Cause, CheckKeys, CheckRow } from './rows.ts'
import {
  alsoSection,
  directSection,
  pkgText,
  placeText,
} from './text-direct.ts'
import { inFullSection } from './text-full.ts'
import { allOnlyRows, transitiveSection } from './text-transitive.ts'

type Advisory = LockfileDiffTypes.Advisory
type ContentChange = LockfileDiffTypes.ContentChange
type ContentField = LockfileDiffTypes.ContentField
type Filter = LockfileDiffTypes.Filter
type PackageRef = LockfileDiffTypes.PackageRef
type Side = LockfileDiffTypes.Side
type Unclassified = LockfileDiffTypes.Unclassified
type WorkspaceChange = LockfileDiffTypes.WorkspaceChange
type WorkspaceSlot = LockfileDiffTypes.WorkspaceSlot

export type TextOptions = {
  /** list every member of a fold */
  all?: boolean
  /** bold titles, green and red signs: nothing depends on colour */
  color?: boolean
  /** wrap rows at spaces to this width; nothing wraps without it */
  columns?: number
  /** the graphs of the two sides: `In full` needs their routes */
  graphs?: { base: Graph; head: Graph }
}

/** One row of a section. */
export type TextRow = {
  sign?: '+' | '-'
  /** padded to the widest cell of their column in the section */
  cells: string[]
  /** lines under the row */
  sub?: string[]
  /** what the row folds, listed only with `all` */
  members?: string[]
}

export type TextSection = {
  title: string
  rows: TextRow[]
}

/** The static text of a lockfile diff, before it is laid out. */
export type TextDocument = {
  header: string[]
  sections: TextSection[]
}

/** a fold names its members when it has this many or fewer */
export const NAMES = 10

/** a filter prints its packages in full when it kept this many or fewer */
const IN_FULL = 5

export const FIELD_WORDS: Record<ContentField, string> = {
  name: 'stored name',
  integrity: 'integrity',
  origin: 'registry url',
  format: 'artifact format',
  resolved: 'resolved',
  commit: 'git commit',
  dev: 'dev flag',
  optional: 'optional flag',
  flags: 'flags',
  location: 'location',
  platform: 'platform',
  bins: 'bins',
  typeTarget: 'types target',
}

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`

/** code-unit order, whatever the locale */
export const cmp = (a: string, b: string) =>
  a < b ? -1
  : a > b ? 1
  : 0

/** a commit as its first 7 characters, any other version as it is */
export const short = (version: string) =>
  /^[0-9a-f]{40,64}$/.test(version) ?
    version.slice(0, 7)
  : esc(version)

/** a package at a version: `name@version`, else its kind and name */
export const refText = ({ kind, name, version }: PackageRef) =>
  !kind ?
    `${esc(name)}@${short(version)}`
  : `${kind} ${esc(name)}${version ? `#${short(version)}` : ''}`

/** a side of the diff, as the first line of the text says it */
export const sideText = (s: Side) => {
  const arg = esc(s.arg)
  const commit = String(s.commit)
  const sha = esc(commit.slice(0, 7))
  const name =
    s.kind === 'worktree' ? 'working tree'
    : s.kind === 'index' ? `index stage ${String(s.stage)}`
    : s.kind === 'file' ? arg
    : s.mergeBase ? `merge base of ${arg} (${sha})`
    : commit.startsWith(s.arg) ? sha
    : `${arg} (${sha})`
  return s.absent ? `${name} (no lockfile)` : name
}

/** npm's sentence, in npm's words */
const sentence = ({ added, removed, changed }: Filter['totals']) => {
  const msg: string[] = []
  if (added) msg.push(`added ${plural(added, 'package')}`)
  if (removed) {
    if (added) msg.push(changed ? ', ' : ', and ')
    msg.push(`removed ${plural(removed, 'package')}`)
  }
  if (changed) {
    if (added || removed) msg.push(', and ')
    msg.push(`changed ${plural(changed, 'package')}`)
  }
  return msg.join('') || 'no packages added, removed or changed'
}

/**
 * The counts of the text's line under its first, as values: the
 * lockfile entries and workspaces of each side, then, from the package
 * entries a filter cuts, the peer variants more and fewer and the
 * changed packages that moved to another version or stayed at theirs.
 */
export const countsOf = (diff: LockfileDiff) => {
  const { totals, packages } = diff
  const { entries, importers } = totals
  const counts = {
    entries,
    importers,
    more: 0,
    fewer: 0,
    other: 0,
    same: 0,
  }
  if (diff.filter) return counts
  counts.other = packages.reduce(
    (n, p) => n + (p.replacements?.length ?? 0),
    0,
  )
  counts.same = totals.changed - counts.other
  for (const f of foldedRows(diff)) {
    if (f.kind !== 'variants') continue
    for (const { n } of f.members) {
      if (n > 0) counts.more += n
      else counts.fewer -= n
    }
  }
  return counts
}

const counts = (diff: LockfileDiff) => {
  const { entries, importers, more, fewer, other, same } =
    countsOf(diff)
  return (
    `${entries.base} → ${entries.head} lockfile entries, ` +
    (importers.base === importers.head ?
      plural(importers.head, 'workspace')
    : `${importers.base} → ${importers.head} workspaces`) +
    (more ? `, ${plural(more, 'more peer variant')}` : '') +
    (fewer ? `, ${plural(fewer, 'fewer peer variant')}` : '') +
    (other && same ?
      `, changed: ${other} to another version, ${same} at the same version`
    : '')
  )
}

const valueText = (field: ContentField, value: unknown) =>
  field === 'format' ? `.${String(value)}`
  : field === 'commit' ? short(String(value))
  : typeof value === 'string' ? esc(value)
  : esc(JSON.stringify(value))

export const push = <K, T>(map: Map<K, T[]>, key: K, value: T) => {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

const SEVERITIES = ['critical', 'high', 'medium', 'low']

/** an advisory's severity as the lookup returns it, which may be none */
export const severityOf = (a: Advisory) =>
  (a.severity as string | undefined) ?? ''

/**
 * A severity's place, as the lookup says it: the known ones first, then
 * other words, then none
 */
export const severityRank = (severity: string) => {
  const i = SEVERITIES.indexOf(severity)
  return (
    i !== -1 ? i
    : severity ? SEVERITIES.length
    : SEVERITIES.length + 1
  )
}

/** the identifiers of advisories by severity: `high A, B; medium C` */
const severityWords = (list: Advisory[]) => {
  const ids = new Map<string, string[]>()
  for (const a of list) push(ids, severityOf(a), esc(a.id ?? a.type))
  return [...ids]
    .sort(
      ([a], [b]) => severityRank(a) - severityRank(b) || cmp(a, b),
    )
    .map(
      ([severity, list]) =>
        (severity ? `${esc(severity)} ` : '') +
        list.sort(cmp).join(', '),
    )
    .join('; ')
}

/**
 * Advisories by package, each package with how many it has and its
 * identifiers grouped by severity: `high A, B; medium C`.
 */
export const advisoryGroups = (list: Advisory[]) => {
  const packages = new Map<
    string,
    { ref: Advisory; list: Advisory[] }
  >()
  for (const a of list) {
    const key = JSON.stringify([a.name, a.version])
    const p = packages.get(key) ?? { ref: a, list: [] }
    packages.set(key, p)
    p.list.push(a)
  }
  return [...packages.values()].map(({ ref, list }) => ({
    ref,
    count: list.length,
    words: severityWords(list),
  }))
}

/** what a content change did to its values, or to a member's */
const changeText = (
  { field, change }: ContentChange,
  { from, to }: { from?: unknown; to?: unknown },
) => {
  const value = (v: unknown) => valueText(field, v)
  return (
    change === 'added' ? `added ${value(to)}`
    : change === 'removed' ? `removed (was ${value(from)})`
    : `${value(from)} → ${value(to)}`
  )
}

const causeText = (cause: Cause) =>
  cause.kind === 'url' ?
    `url ${esc(cause.url)} is not where its registry serves it`
  : cause.kind === 'integrity' ? 'no integrity'
  : `unknown flag bits in stored flags ${valueText('flags', cause.flags)}`

/** how `Check first` tells values apart: as it prints them */
const printed: CheckKeys = {
  ref: refText,
  change: changeText,
  cause: causeText,
}

const unclassifiedValues = (u: Unclassified) =>
  `${u.base === undefined ? '(none)' : esc(u.base)} → ` +
  (u.head === undefined ? '(none)' : esc(u.head))

/**
 * A row of `Check first` as the text says it, one sentence. With
 * `all`, a group lists its members; else it names them when they are
 * few, and says that `--all` lists them.
 */
export const checkText = (
  row: CheckRow,
  diff: LockfileDiff,
  all = false,
): TextRow => {
  // names the members of a group, or folds them when there are more
  // than `inline`
  const group = (
    text: string,
    names: string[],
    inline = NAMES,
  ): TextRow =>
    names.length <= inline ?
      { cells: [`${text}: ${names.join(', ')}`] }
    : {
        cells: [all ? text : `${text} (--all lists them)`],
        members: names,
      }

  switch (row.kind) {
    case 'unclassified': {
      // a difference no entry names, with its raw key
      const { record, differences } = row
      const [u, ...more] = differences
      return more.length ?
          group(
            `unclassified ${u.kind} ${esc(record)}  ${differences.length} differences`,
            differences.map(
              s =>
                `${esc(s.key.slice(record.length + 1))}  ${unclassifiedValues(s)}`,
            ),
            0,
          )
        : {
            cells: [
              `unclassified ${u.kind} ${esc(u.key)}  ${unclassifiedValues(u)}`,
            ],
          }
    }
    case 'option': {
      const o = row.option
      const value = (v: string | undefined, none: string) =>
        v === undefined ? none : `"${esc(v)}"`
      return {
        cells: [
          `option ${esc(o.section)}:` +
            (o.key === undefined ? '' : ` ${esc(o.key)}`) +
            ` ${value(o.from, '(missing)')} → ${value(o.to, '(removed)')}` +
            (o.packages ?
              `  (${plural(o.packages, 'package')} moved with it)`
            : ''),
        ],
      }
    }
    case 'content': {
      const { content: c, members, integrity } = row
      const [m, ...more] = members
      if (c.field === 'integrity' && c.change === 'changed') {
        return {
          cells: [
            `${refText(m)}  integrity replaced  ${changeText(c, m)}`,
          ],
        }
      }
      const words = FIELD_WORDS[c.field]
      const shared = SHARED.has(c.field)
      const tail =
        integrity.length ? ', integrity differs with it' : ''
      const said: TextRow =
        more.length ?
          group(
            `${words}  ` +
              (shared ? changeText(c, c)
              : c.field === 'integrity' ? c.change
              : changeText(c, m)) +
              `${tail}  ` +
              `${members.length} of ${diff.totals.entries.head} lockfile entries`,
            [...new Set(members.map(refText))],
          )
        : {
            cells: [
              `${refText(m)}  ${words}  ${changeText(c, shared ? c : m)}${tail}`,
            ],
          }
      return all && integrity.length ?
          {
            ...said,
            sub: [
              ...new Set(
                integrity.map(
                  r =>
                    `${refText(r)}  integrity ${esc(String(r.from))} → ${esc(String(r.to))}`,
                ),
              ),
            ],
          }
        : said
    }
    case 'name': {
      const i = row.inconsistency
      return {
        cells: [
          `${i.side} lockfile: ${refText(i.package)} is stored under the name "${esc(i.found)}"`,
        ],
      }
    }
    case 'cause': {
      const cause = causeText(row.cause)
      const names = row.members.map(refText)
      const [one, ...more] = names
      return one && !more.length ?
          { cells: [`${one}  ${cause}`] }
        : group(
            `${cause}  ${names.length} of ${row.of} new versions`,
            names,
          )
    }
    case 'advisory': {
      // what a version brings in that the version it replaces does
      // not have
      const { ref, advisories, from } = row
      const count = advisories.length
      return {
        cells: [
          `${pkgText(ref)}  ${plural(count, 'advisory', 'advisories')} ` +
            (from !== undefined ? `that ${short(from)} does not have`
            : count === 1 ? 'comes with it'
            : 'come with it') +
            `: ${severityWords(advisories)}`,
        ],
      }
    }
  }
}

/**
 * The rows of `Check first`, each with its sentence (`checkText`), as
 * the text prints them: values that print alike are one row, and a
 * sentence prints once.
 */
export const checkFirstRows = (diff: LockfileDiff, all = false) => {
  const rows: { row: CheckRow; text: TextRow }[] = []
  const seen = new Set<string>()
  for (const row of checkRows(diff, printed)) {
    const text = checkText(row, diff, all)
    const said = text.cells.join('  ')
    if (seen.has(said)) continue
    seen.add(said)
    rows.push({ row, text })
  }
  return rows
}

export const pathText = (path: string) =>
  path === '.' ? 'root' : esc(path)

const named = (path: string, name: string | undefined) =>
  name === undefined ?
    pathText(path)
  : `${pathText(path)} (${esc(name)})`

const slotText = ({ name, type, target }: WorkspaceSlot) =>
  `${esc(name)} ` +
  (!target ? '(unresolved)'
  : !target.kind && target.name === name ? short(target.version)
  : `(${refText(target)})`) +
  (type === 'prod' ? '' : ` (${type})`)

const workspaceRow = (w: WorkspaceChange): TextRow =>
  w.change === 'moved' ?
    {
      cells: [
        `${pathText(w.from)} → ${named(w.to, w.name)}`,
        'moved (inferred from its dependencies)',
      ],
    }
  : {
      sign: w.change === 'added' ? '+' : '-',
      cells: [
        named(w.path, w.name),
        w.slots.length ?
          `${plural(w.slots.length, 'dependency', 'dependencies')}: ` +
          w.slots.map(slotText).join(', ')
        : 'no dependencies',
      ],
    }

/**
 * The rows of the static text of a lockfile diff: what was compared,
 * npm's sentence and the record counts, then each section that has
 * rows. Every string that came from a lockfile, a ref, a path or an
 * option is escaped.
 */
export const lockfileDiffDocument = (
  diff: LockfileDiff,
  { all = false, graphs }: TextOptions = {},
): TextDocument => {
  const { filter } = diff
  const header = [
    `vlt-lock.json  ${sideText(diff.base)} → ${sideText(diff.head)}` +
      (filter ? `  (${filterText(filter)})` : ''),
  ]
  if (!diff.differs) {
    return { header: [...header, 'No changes.'], sections: [] }
  }
  const kept =
    diff.packages.length +
    diff.dependencies.length +
    diff.workspaces.length +
    diff.content.length
  header.push(
    !filter ?
      sentence(diff.totals)
    : (kept ?
        `filtered: ${sentence(filter.totals)}`
      : 'filtered: nothing the diff changed matches') +
        `  (unfiltered: ${sentence(diff.totals)})`,
    counts(diff),
  )
  const also = alsoSection(diff, { all })
  // shared, so `all` lists a set of workspaces on its first row only
  const where = placeText(diff, all)
  const sections = [
    {
      title: 'Check first',
      rows: checkFirstRows(diff, all).map(r => r.text),
    },
    { title: 'Workspaces', rows: diff.workspaces.map(workspaceRow) },
    directSection(diff, { all }, where),
    transitiveSection(diff, { all }, where),
    { ...also, rows: [...also.rows, ...allOnlyRows(diff, { all })] },
  ]
  // the few packages a filter kept, each with all there is to say
  if (filter && graphs && diff.packages.length <= IN_FULL) {
    sections.push(inFullSection(diff, diff.packages, graphs, { all }))
  }
  return { header, sections: sections.filter(s => s.rows.length) }
}

/** the filter of a narrowed diff, as the text says it */
export const filterText = ({ scope, target, kept, of }: Filter) =>
  [
    ...(scope === undefined ? [] : [`--scope=${esc(scope)}`]),
    ...(target === undefined ? [] : [`--target=${esc(target)}`]),
  ].join(' ') + `: ${kept} of ${plural(of, 'changed package')}`

/**
 * `lead` and `text`, broken at spaces of `text` to fit `columns`, the
 * later lines indented by `indent`. A word longer than the room is
 * not cut.
 */
const wrap = (
  lead: string,
  text: string,
  indent: number,
  columns: number | undefined,
) => {
  const lines: string[] = []
  while (columns && lead.length + text.length > columns) {
    let cut = text.lastIndexOf(' ', columns - lead.length)
    if (cut <= 0) cut = text.indexOf(' ', columns - lead.length)
    if (cut <= 0) break
    lines.push(lead + text.slice(0, cut).trimEnd())
    text = text.slice(cut).trimStart()
    lead = ' '.repeat(indent)
  }
  lines.push(lead + text)
  return lines
}

/**
 * The static text of a lockfile diff: the same on a terminal and in a
 * pipe, but for colour and the width it wraps to.
 */
export const lockfileDiffText = (
  diff: LockfileDiff,
  options: TextOptions = {},
): string => renderText(lockfileDiffDocument(diff, options), options)

/** a text document laid out in columns, its sections in order */
export const renderText = (
  { header, sections }: TextDocument,
  { all = false, color = false, columns }: TextOptions = {},
): string => {
  const paint = (format: 'bold' | 'green' | 'red', text: string) =>
    color ? styleText(format, text, { validateStream: false }) : text
  const out = header.flatMap(line => wrap('', line, 2, columns))
  for (const { title, rows } of sections) {
    out.push('', paint('bold', title))
    // the last cell of a row is never padded, and a cell over 48
    // characters does not widen its column
    const widths: number[] = []
    const width = (i: number) => widths[i] ?? 0
    for (const { cells } of rows) {
      for (const [i, cell] of cells.slice(0, -1).entries()) {
        widths[i] = Math.max(
          width(i),
          cell.length <= 48 ? cell.length : 0,
        )
      }
    }
    for (const { sign, cells, sub = [], members } of rows) {
      const text = cells
        .map((cell, i) =>
          i < cells.length - 1 ? cell.padEnd(width(i)) : cell,
        )
        .join('  ')
      const [first = '', ...rest] = wrap(
        `  ${sign ?? ' '} `,
        text,
        6,
        columns,
      )
      out.push(
        sign ?
          `  ${paint(sign === '+' ? 'green' : 'red', sign)}${first.slice(3)}`
        : first,
        ...rest,
      )
      for (const line of sub)
        out.push(...wrap('      ', line, 8, columns))
      if (all && members) {
        out.push(...wrap('      ', members.join(', '), 6, columns))
      }
    }
  }
  return out.join('\n')
}
