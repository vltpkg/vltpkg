import { baseDepID, joinDepIDTuple, splitDepID } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { refOf } from '@vltpkg/graph'
import type {
  Graph,
  LockfileDiff,
  LockfileDiffTypes,
  Node,
} from '@vltpkg/graph'
import { Query } from '@vltpkg/query'
import {
  npmRegistryURL,
  SecurityArchive,
  usesNpmRegistry,
} from '@vltpkg/security-archive'
import type {
  PackageAlert,
  PackageReportData,
  SecurityArchiveLike,
} from '@vltpkg/security-archive'
import { parse } from '@vltpkg/semver'
import type { NodeLike } from '@vltpkg/types'

type Advisories = LockfileDiffTypes.Advisories
type Advisory = LockfileDiffTypes.Advisory
type UncheckedReason = LockfileDiffTypes.UncheckedReason
type Unchecked = Advisories['unchecked'][number]

/**
 * What `--audit` counts as an advisory: the alerts that make a package
 * match this query.
 */
export const AUDIT_SELECTOR =
  ':is(:malware, :cve, :severity(critical), :severity(high), :severity(medium), :severity(low), :squat(critical), :obfuscated)'

type LookupOptions = {
  /**
   * The registries of whoever runs the command, built-in defaults
   * included. Never those of a lockfile: that is what is reviewed.
   */
  registries: Record<string, string>
  /** ms, retries included; the archive's default when left out */
  timeout?: number
}

/**
 * One request for the advisory reports of the packages of each side.
 * A package is asked about only when its id's registry is the public
 * npm registry by the registries given, and the lockfile resolves it
 * from the public npm registry or the one given for `npm`; any other
 * is unchecked, with the reason. A `name@version` is one package,
 * whatever its ids, instances and sides: it is asked about once and
 * its report answers each of its ids in the returned archive. Never
 * throws: a lookup that fails says so in its status.
 */
export const lookupAdvisories = async (
  sides: { base: Iterable<Node>; head: Iterable<Node> },
  { registries, timeout }: LookupOptions,
): Promise<{
  archive: SecurityArchiveLike
  advisories: Advisories
}> => {
  const nodes: [Unchecked['side'], Node, UncheckedReason?][] = []
  // one node per name@version
  const asked = new Map<string, Node>()
  for (const side of ['base', 'head'] as const) {
    for (const node of sides[side]) {
      if (node.importer) continue
      const reason = eligibility(node, registries)
      nodes.push([side, node, reason])
      if (!reason) asked.set(unitOf(node), node)
    }
  }

  const reports = new Map<string, PackageReportData>()
  let status: Advisories['status'] = 'complete'
  if (asked.size) {
    try {
      const found = await SecurityArchive.start({
        nodes: [...asked.values()],
        timeout,
        retries: 1,
        quiet: true,
      })
      if (found.timedOut) status = 'timeout'
      for (const [unit, node] of asked) {
        const report = found.get(node.id)
        if (report) reports.set(unit, report)
      }
    } catch {
      status = 'failed'
    }
  }
  if (status === 'complete' && reports.size < asked.size) {
    status = 'partial'
  }

  const lost: UncheckedReason =
    status === 'timeout' || status === 'failed' ? status : 'unscanned'
  const archive = new Map<DepID, PackageReportData>()
  const unchecked = new Map<string, Unchecked>()
  for (const [side, node, reason] of nodes) {
    const report = reason ? undefined : reports.get(unitOf(node))
    if (report) {
      archive.set(node.id, report)
      continue
    }
    // one entry per package, whatever its ids
    const entry = { ...refOf(node), side, reason: reason ?? lost }
    unchecked.set(JSON.stringify(entry), entry)
  }
  return {
    archive,
    advisories: {
      status,
      checked: reports.size,
      unchecked: [...unchecked.values()].sort(byUnchecked),
      introduced: [],
      fixed: [],
      carried: 0,
    },
  }
}

/**
 * The advisories of the versions a diff brings in on head, against
 * those of the base version each replaces: on head only, introduced;
 * on the replaced version only, fixed; on both, carried. A version
 * with nothing it replaces has all its advisories introduced, and one
 * with no report is compared with nothing.
 */
export const auditLockfileDiff = async (
  diff: LockfileDiff,
  graphs: { base: Graph; head: Graph },
  options: LookupOptions,
): Promise<Advisories> => {
  const pairs: { head: Node; base?: Node }[] = []
  for (const { versions = [], replacements = [] } of diff.packages) {
    // the first instance: a version's instances are one package
    const first = (side: Unchecked['side'], version?: string) => {
      const id = versions.find(v => v.version === version)?.[
        side
      ]?.[0]
      return id === undefined ? undefined : graphs[side].nodes.get(id)
    }
    for (const { version, on } of versions) {
      const head = on === 'head' ? first('head', version) : undefined
      if (!head) continue
      const from = replacements.find(r => r.to === version)?.from
      pairs.push({ head, base: first('base', from) })
    }
  }

  const bases = pairs.flatMap(p => (p.base ? [p.base] : []))
  const { archive, advisories } = await lookupAdvisories(
    { base: bases, head: pairs.map(p => p.head) },
    options,
  )
  const alerts = await selectedAlerts(
    [...bases, ...pairs.map(p => p.head)],
    archive,
  )
  for (const { head, base } of pairs) {
    if (!archive.has(head.id)) continue
    const now = alerts.get(head) ?? new Map<string, Advisory>()
    const was =
      (base && alerts.get(base)) ?? new Map<string, Advisory>()
    for (const [key, advisory] of now) {
      if (was.has(key)) advisories.carried++
      else advisories.introduced.push(advisory)
    }
    for (const [key, advisory] of was) {
      if (!now.has(key)) advisories.fixed.push(advisory)
    }
  }
  advisories.introduced.sort(byAdvisory)
  advisories.fixed.sort(byAdvisory)
  return advisories
}

/**
 * The alerts of each node that make it match {@link AUDIT_SELECTOR},
 * by key: the CVE id, else the advisory id, else the alert type. The
 * query runs once, on stand-ins: one per node and alert type, each
 * with a report of only that type's alerts, so the types whose
 * stand-in matches are what the query reads. A search writes on the
 * nodes it returns, so it never gets the graph's own.
 */
const selectedAlerts = async (
  nodes: Node[],
  archive: SecurityArchiveLike,
) => {
  const view = new Map<DepID, PackageReportData>()
  const standIns: {
    standIn: Node
    node: Node
    alerts: PackageAlert[]
  }[] = []
  for (const node of nodes) {
    const report = archive.get(node.id)
    if (!report) continue
    for (const type of new Set(report.alerts.map(a => a.type))) {
      const id = joinDepIDTuple(['file', String(standIns.length)])
      const alerts = report.alerts.filter(a => a.type === type)
      view.set(id, { ...report, alerts })
      standIns.push({
        standIn: Object.create(node, { id: { value: id } }) as Node,
        node,
        alerts,
      })
    }
  }

  const res = new Map<Node, Map<string, Advisory>>()
  if (!standIns.length) return res
  const { nodes: found } = await new Query({
    nodes: new Set<NodeLike>(standIns.map(s => s.standIn)),
    edges: new Set(),
    importers: new Set(),
    securityArchive: view,
  }).search(AUDIT_SELECTOR, { signal: new AbortController().signal })
  const matched = new Set<NodeLike>(found)
  for (const { standIn, node, alerts } of standIns) {
    if (!matched.has(standIn)) continue
    const own = res.get(node) ?? new Map<string, Advisory>()
    res.set(node, own)
    for (const { type, severity, props } of alerts) {
      const id = advisoryID(props)
      own.set(id ?? type, {
        ...refOf(node),
        ...(id === undefined ? undefined : { id }),
        type,
        severity,
      })
    }
  }
  return res
}

/** the alert's CVE id, else its advisory database id */
const advisoryID = (props: unknown): string | undefined => {
  const { cveId, ghsaId } = (props ?? {}) as Record<string, unknown>
  return (
    typeof cveId === 'string' && cveId ? cveId
    : typeof ghsaId === 'string' && ghsaId ? ghsaId
    : undefined
  )
}

/** why a package is not asked about, if it is not */
const eligibility = (
  node: Node,
  registries: Record<string, string>,
): UncheckedReason | undefined => {
  const [kind, alias] = splitDepID(node.id)
  if (kind !== 'registry') return 'not-registry'
  const { name, version } = refOf(node)
  if (
    !NAME.test(name) ||
    !parse(version) ||
    name !== node.name ||
    version !== node.version ||
    UNSAFE.test(baseDepID(node.id))
  ) {
    return 'malformed'
  }
  const url =
    /^https?:\/\//.test(alias) ? alias
    : Object.hasOwn(registries, alias) ? registries[alias]
    : undefined
  const npm = [npmRegistryURL, registries.npm].flatMap(u =>
    u ? [withSlash(u)] : [],
  )
  if (
    !url ||
    !npm.includes(withSlash(url)) ||
    !npm.some(u => node.resolved?.startsWith(u)) ||
    !usesNpmRegistry(node)
  ) {
    return 'registry'
  }
}

const withSlash = (url: string) =>
  url.endsWith('/') ? url : `${url}/`

/** the `name@version` a registry package is asked about as */
const unitOf = (node: Node) => {
  const { name, version } = refOf(node)
  return `${name}@${version}`
}

/** npm's url-safe package name, legacy uppercase allowed */
const NAME = /^(?:@[\w.!~*'()-]+\/)?[\w.!~*'()-]+$/
/** characters an id is never written with */
const UNSAFE = /['"\\\s\p{Cc}]/u

const cmp = (a = '', b = '') =>
  a < b ? -1
  : a > b ? 1
  : 0

const byAdvisory = (a: Advisory, b: Advisory) =>
  cmp(a.name, b.name) ||
  cmp(a.version, b.version) ||
  cmp(a.id, b.id) ||
  cmp(a.type, b.type)

export const byUnchecked = (a: Unchecked, b: Unchecked) =>
  cmp(a.side, b.side) ||
  cmp(a.reason, b.reason) ||
  cmp(a.kind, b.kind) ||
  cmp(a.name, b.name) ||
  cmp(a.version, b.version)
