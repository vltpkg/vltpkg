import type {
  Graph,
  LockfileDiff,
  LockfileDiffTypes,
} from '@vltpkg/graph'
import { styleText } from 'node:util'
import { escapeUntrusted as esc } from './escape.ts'
import {
  alsoSection,
  directSection,
  peerVariants,
  pkgText,
  placeText,
} from './text-direct.ts'
import { inFullSection } from './text-full.ts'
import { allOnlyRows, transitiveSection } from './text-transitive.ts'

type Advisory = LockfileDiffTypes.Advisory
type ContentField = LockfileDiffTypes.ContentField
type ContentMember = LockfileDiffTypes.ContentMember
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

/** the fields whose groups hold their values once */
const SHARED = new Set<ContentField>(['origin', 'format', 'flags'])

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

const sideText = (s: Side) => {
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

const counts = (diff: LockfileDiff) => {
  const { totals, packages } = diff
  const { entries, importers } = totals
  const records =
    `${entries.base} → ${entries.head} lockfile entries, ` +
    (importers.base === importers.head ?
      plural(importers.head, 'workspace')
    : `${importers.base} → ${importers.head} workspaces`)
  // the rest is counted from the package entries, which a filter cuts
  if (diff.filter) return records
  const other = packages.reduce(
    (n, p) => n + (p.replacements?.length ?? 0),
    0,
  )
  const same = totals.changed - other
  let more = 0
  let fewer = 0
  for (const { n } of peerVariants(diff)) {
    if (n > 0) more += n
    else fewer -= n
  }
  return (
    records +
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

/** a severity's place: the known ones first, then other words, then none */
const rank = (severity: string) => {
  const i = SEVERITIES.indexOf(severity)
  return (
    i !== -1 ? i
    : severity ? SEVERITIES.length
    : SEVERITIES.length + 1
  )
}

/**
 * Advisories by package, each package with how many it has and its
 * identifiers grouped by severity: `high A, B; medium C`.
 */
export const advisoryGroups = (list: Advisory[]) => {
  const packages = new Map<
    string,
    { ref: Advisory; count: number; ids: Map<string, string[]> }
  >()
  for (const a of list) {
    const key = JSON.stringify([a.name, a.version])
    const p = packages.get(key) ?? {
      ref: a,
      count: 0,
      ids: new Map<string, string[]>(),
    }
    packages.set(key, p)
    p.count++
    // as the lookup returns it, which may be none
    const severity = (a.severity as string | undefined) ?? ''
    push(p.ids, severity, esc(a.id ?? a.type))
  }
  return [...packages.values()].map(({ ref, count, ids }) => ({
    ref,
    count,
    words: [...ids]
      .sort(([a], [b]) => rank(a) - rank(b) || cmp(a, b))
      .map(
        ([severity, list]) =>
          (severity ? `${esc(severity)} ` : '') +
          list.sort(cmp).join(', '),
      )
      .join('; '),
  }))
}

/** the replacements of the versions of a registry package */
export const replacementsOf = (diff: LockfileDiff, name: string) =>
  diff.packages.find(p => !p.kind && p.name === name)?.replacements ??
  []

const checkFirst = (diff: LockfileDiff, all: boolean) => {
  const rows: TextRow[] = []
  // a text prints once: the peer variants of a version share it
  const seen = new Set<string>()
  const add = (r: TextRow) => {
    const text = r.cells.join('  ')
    if (seen.has(text)) return
    seen.add(text)
    rows.push(r)
  }
  const row = (text: string) => add({ cells: [text] })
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

  // a difference no entry names, with its raw key: one row per record
  const records = new Map<string, Unclassified[]>()
  for (const u of diff.unclassified) {
    const record =
      u.kind === 'tuple' ? u.key.replace(/ .*/s, '') : u.key
    push(records, `${u.kind} ${record}`, u)
  }
  const values = (u: Unclassified) =>
    `${u.base === undefined ? '(none)' : esc(u.base)} → ` +
    (u.head === undefined ? '(none)' : esc(u.head))
  for (const [record, list] of records) {
    const [u, ...more] = list
    if (u && !more.length) {
      row(`unclassified ${u.kind} ${esc(u.key)}  ${values(u)}`)
      continue
    }
    const id = record.slice(record.indexOf(' ') + 1)
    add(
      group(
        `unclassified ${esc(record)}  ${list.length} differences`,
        list.map(
          s => `${esc(s.key.slice(id.length + 1))}  ${values(s)}`,
        ),
        0,
      ),
    )
  }

  for (const o of diff.options) {
    const value = (v: string | undefined, none: string) =>
      v === undefined ? none : `"${esc(v)}"`
    row(
      `option ${esc(o.section)}:` +
        (o.key === undefined ? '' : ` ${esc(o.key)}`) +
        ` ${value(o.from, '(missing)')} → ${value(o.to, '(removed)')}` +
        (o.packages ?
          `  (${plural(o.packages, 'package')} moved with it)`
        : ''),
    )
  }

  // the integrity of a record whose artifact format switched is said
  // on the format row
  const keyOf = (m: ContentMember) =>
    'id' in m ? m.id : `${m.base} ${m.head}`
  const switched = new Set(
    diff.content
      .filter(c => c.field === 'format')
      .flatMap(c => c.members.map(keyOf)),
  )
  const replaced = new Map<string, ContentMember>()
  for (const c of diff.content) {
    if (c.field !== 'integrity' || c.change !== 'changed') continue
    for (const m of c.members) {
      if (switched.has(keyOf(m))) replaced.set(keyOf(m), m)
    }
  }
  const entries = diff.totals.entries.head
  for (const c of diff.content) {
    if (c.storedOnly || c.field === 'dev' || c.field === 'optional') {
      continue
    }
    const words = FIELD_WORDS[c.field]
    const value = (v: unknown) => valueText(c.field, v)
    const change = ({
      from,
      to,
    }: {
      from?: unknown
      to?: unknown
    }) =>
      c.change === 'added' ? `added ${value(to)}`
      : c.change === 'removed' ? `removed (was ${value(from)})`
      : `${value(from)} → ${value(to)}`
    if (c.field === 'integrity' && c.change === 'changed') {
      // one row per package
      for (const m of c.members) {
        if (replaced.has(keyOf(m))) continue
        row(`${refText(m)}  integrity replaced  ${change(m)}`)
      }
      continue
    }
    const shared = SHARED.has(c.field)
    const integrity = [
      ...new Set(
        c.members.flatMap(m => {
          const r = c.field === 'format' && replaced.get(keyOf(m))
          return r ?
              [
                `${refText(r)}  integrity ${esc(String(r.from))} → ${esc(String(r.to))}`,
              ]
            : []
        }),
      ),
    ]
    const tail = integrity.length ? ', integrity differs with it' : ''
    // one row per before and after value; integrity added or removed
    // groups in bulk
    const buckets = new Map<string, ContentMember[]>()
    for (const m of c.members) {
      push(
        buckets,
        shared ? change(c)
        : c.field === 'integrity' ? c.change
        : change(m),
        m,
      )
    }
    for (const [what, members] of buckets) {
      const names = [...new Set(members.map(refText))]
      const said: TextRow[] =
        names.length === 1 ?
          members.map(m => ({
            cells: [
              `${refText(m)}  ${words}  ${change(shared ? c : m)}${tail}`,
            ],
          }))
        : [
            group(
              `${words}  ${what}${tail}  ` +
                `${members.length} of ${entries} lockfile entries`,
              names,
            ),
          ]
      for (const r of said) {
        add(all && integrity.length ? { ...r, sub: integrity } : r)
      }
    }
  }

  for (const i of diff.inconsistencies) {
    if (i.kind !== 'name') continue
    row(
      `${i.side} lockfile: ${refText(i.package)} is stored under the name "${esc(i.found)}"`,
    )
  }

  // what a version new on head is fetched from, one row per cause
  const causes = new Map<string, string[]>()
  let added = 0
  for (const p of diff.packages) {
    for (const v of p.versions ?? []) {
      const a = v.artifact
      if (!a) continue
      added++
      const name = refText({ ...p, version: v.version })
      if (!p.kind && a.resolved !== undefined) {
        push(
          causes,
          `url ${esc(a.resolved)} is not where its registry serves it`,
          name,
        )
      }
      if (!p.kind && a.integrity === undefined) {
        push(causes, 'no integrity', name)
      }
      if (a.flags !== undefined) {
        push(
          causes,
          `unknown flag bits in stored flags ${valueText('flags', a.flags)}`,
          name,
        )
      }
    }
  }
  for (const [cause, names] of [...causes].sort(([a], [b]) =>
    cmp(a, b),
  )) {
    const [one, ...more] = names
    add(
      one && !more.length ?
        { cells: [`${one}  ${cause}`] }
      : group(
          `${cause}  ${names.length} of ${added} new versions`,
          names,
        ),
    )
  }

  // what a version brings in that the version it replaces does not have
  for (const { ref, count, words } of advisoryGroups(
    diff.advisories?.introduced ?? [],
  )) {
    const from = replacementsOf(diff, ref.name).find(
      r => r.to === ref.version,
    )?.from
    row(
      `${pkgText(ref)}  ${plural(count, 'advisory', 'advisories')} ` +
        (from !== undefined ? `that ${short(from)} does not have`
        : count === 1 ? 'comes with it'
        : 'come with it') +
        `: ${words}`,
    )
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
    { title: 'Check first', rows: checkFirst(diff, all) },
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

const filterText = ({ scope, target, kept, of }: Filter) =>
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
