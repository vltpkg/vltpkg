import { splitDepID } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import type { Edge, Graph, Node } from '@vltpkg/graph'
import type { LoadedConfig } from '../../config/index.ts'
import {
  clean,
  compare,
  doc,
  fence,
  kv,
  MAX_DOC,
  MAX_INLINE,
  pkgId,
  projectLabel,
  truncated,
} from '../../markdown.ts'
import type { SelfUpdate } from '../../self-update.ts'
import type { ViewFn } from '../../view.ts'
import type { InstallResult } from '../install.ts'
import { diffOf, installSummary } from './summary.ts'

/** rows of the fence, as many as fit a document with its other lines */
const MAX_ROWS_CHARS = MAX_DOC - 4_000
/** the most rows of other than direct dependencies listed one by one */
const MAX_TRANSITIVE = 20
/** package names listed on the `needs build` line */
const MAX_BUILD_NAMES = 20
const REST = '`vlt ls` and `vlt query` list what is installed'

type Row = {
  mark: '+' | '~' | '-'
  name: string
  direct: boolean
  text: string
}

/**
 * The `markdown` view of `install`, `ci`, `update` and `uninstall`: a
 * summary line with the counts, one fenced row per package added (`+`),
 * changed (`~`) or removed (`-`), direct dependencies first with their
 * saved range, then the packages left to build. Other packages are
 * listed when there are {@link MAX_TRANSITIVE} or fewer, else counted.
 */
export const installMarkdownView: ViewFn<Partial<InstallResult>> = (
  i,
  _,
  conf,
) => {
  const { graph, self } = i
  // `vlt install -g vlt` handed off, or `vlt uninstall -g vlt` refused
  if (self && !('graph' in i)) return kv([selfPair(self)])

  const diff = i.diff ?? diffOf(i)
  const summary = installSummary({ diff, upToDate: i.upToDate })
  const many = (graph?.importers.size ?? 0) > 1
  // removed packages that an importer depended on
  const wasDirect = new Set<string>()
  for (const { from, to } of diff?.edges.delete ?? []) {
    if (from.importer && to) wasDirect.add(pkgId(to.name, to.version))
  }
  const rows: Row[] = [
    ...summary.add
      .flatMap(e => {
        const node = summary.nodes.get(e)
        // replayed entries and optional packages left out are not added
        return node && inPlace(node) ?
            [row('+', e.name, pkgId(e.name, e.version), node, many)]
          : []
      })
      .sort(byRow),
    ...summary.change
      .map(e => {
        const to = clean(e.to ?? 'unknown', { max: MAX_INLINE })
        const text = `${pkgId(e.name, e.from)} -> ${to}`
        return row('~', e.name, text, summary.nodes.get(e), many)
      })
      .sort(byRow),
    ...summary.remove
      .map(e => {
        const id = pkgId(e.name, e.version)
        return { ...row('-', e.name, id), direct: wasDirect.has(id) }
      })
      .sort(byRow),
  ]
  const count = (mark: Row['mark']) =>
    rows.filter(r => r.mark === mark).length
  const status =
    graph && !diff ? 'lockfile saved, node_modules not changed'
    : rows.length ?
      `added ${count('+')}, changed ${count('~')}, removed ${count('-')}`
    : 'up to date'
  const head = `${projectOf(conf, graph)}: ${status}`

  const listed = listedRows(rows)
  const shown = fitRows(listed)
  const cut =
    shown.length < listed.length ?
      `\n${truncated(shown.length, listed.length, 'rows', REST)}`
    : ''
  const pending = i.buildQueue?.length ?? 0
  const g = i.global ? ' -g' : ''
  const them = pending === 1 ? 'that package' : 'those packages'
  return doc(
    `${head}${cut}`,
    fence(shown.join('\n'), 'text'),
    kv([
      ['needs build', buildNames(i.buildQueue, graph)],
      [
        'next',
        pending ?
          `\`vlt build${g}\` runs the install scripts of ${them}`
        : undefined,
      ],
    ]),
  )
}

/**
 * True when an added node is on disk: extracted by this install, or a
 * link to a folder outside the store. An optional package of another
 * platform that the lockfile holds is neither.
 */
const inPlace = (node: Node): boolean =>
  !node.inVltStore() || node.extracted

/**
 * What an importer declares: the range, the type when it is not `prod`,
 * and the whole spec of an alias (`alias@npm:name@range`).
 */
const declared = (edge: Edge, to: Node): string => {
  const range = clean(edge.spec.bareSpec, { max: MAX_INLINE })
  const type = edge.type === 'prod' ? '' : ` ${edge.type}`
  const alias = edge.name !== to.name ? `${pkgId(edge.name)}@` : ''
  return `${alias}${range}${type}`
}

/**
 * The importers that depend on a node: ` (^1.0.0)`, or with several
 * importers ` <- a (^1.0.0), b (^1.0.0 dev)`. Empty when none does.
 */
const dependents = (node: Node, many: boolean): string => {
  const found: string[] = []
  for (const edge of node.edgesIn) {
    if (!edge.from.importer) continue
    const spec = `(${declared(edge, node)})`
    found.push(many ? `${pkgId(edge.from.name)} ${spec}` : spec)
  }
  if (!found.length) return ''
  return `${many ? ' <-' : ''} ${found.sort(compare).join(', ')}`
}

const row = (
  mark: Row['mark'],
  name: string,
  text: string,
  node?: Node,
  many = false,
): Row => {
  const deps = node ? dependents(node, many) : ''
  return {
    mark,
    name,
    direct: !!deps,
    text: `${mark} ${text}${deps}`,
  }
}

/** direct dependencies first, then by name and text */
const byRow = (a: Row, b: Row): number =>
  Number(b.direct) - Number(a.direct) ||
  compare(a.name, b.name) ||
  compare(a.text, b.text)

/**
 * Every row, or when more than {@link MAX_TRANSITIVE} rows are not
 * direct dependencies, the direct rows of each mark and a line that
 * counts the others.
 */
const listedRows = (rows: Row[]): string[] => {
  const transitive = rows.filter(r => !r.direct)
  if (transitive.length <= MAX_TRANSITIVE)
    return rows.map(r => r.text)
  return (['+', '~', '-'] as const).flatMap(mark => {
    const direct = rows
      .filter(r => r.mark === mark && r.direct)
      .map(r => r.text)
    const rest = transitive.filter(r => r.mark === mark).length
    if (!rest) return direct
    const more = direct.length ? ' more' : ''
    const unit = rest === 1 ? 'package' : 'packages'
    return [...direct, `${mark} ${rest}${more} ${unit}`]
  })
}

/** as many rows as fit the document */
const fitRows = (rows: string[]): string[] => {
  let length = 0
  const kept: string[] = []
  for (const text of rows) {
    length += text.length + 1
    if (length > MAX_ROWS_CHARS) break
    kept.push(text)
  }
  return kept
}

const projectOf = (conf: LoadedConfig, graph?: Graph): string => {
  if (conf.globalRoot) return 'global'
  // an up-to-date install builds no graph
  const { packageJson, projectRoot } = conf.options
  return projectLabel(
    graph?.mainImporter.manifest ??
      packageJson.maybeRead(projectRoot),
    projectRoot,
  )
}

/**
 * `name@version` of the packages left to build. When the list is cut,
 * or a package cannot be named, the count comes first.
 */
const buildNames = (queue: DepID[] = [], graph?: Graph): string => {
  const names: string[] = []
  for (const id of queue) {
    const node = graph?.nodes.get(id)
    if (node) {
      names.push(pkgId(node.name, node.version))
      continue
    }
    // no graph on an up-to-date install: a registry id names both parts
    const [type, , spec] = splitDepID(id)
    if (type === 'registry') names.push(pkgId(spec))
  }
  const shown = names.sort(compare).slice(0, MAX_BUILD_NAMES)
  const more = queue.length - shown.length
  const count = `${queue.length} package${queue.length === 1 ? '' : 's'}`
  return (
    !more ? shown.join(', ')
    : shown.length ? `${count}: ${shown.join(', ')} (+${more} more)`
    : count
  )
}

const selfPair = (self: SelfUpdate): readonly [string, string] =>
  self.status === 'refused' ?
    ['vlt not updated', clean(self.message, { max: MAX_INLINE * 2 })]
  : [
      `vlt ${self.status}`,
      self.from === self.to ?
        clean(self.to)
      : `${clean(self.from)} -> ${clean(self.to)}`,
    ]
