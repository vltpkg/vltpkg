import t from 'tap'
import { baseDepID, joinDepIDTuple } from '@vltpkg/dep-id'
import { Graph } from '@vltpkg/graph'
import { parse, parseRange } from '@vltpkg/semver'
import { Spec } from '@vltpkg/spec'
import { buildAuditResult, findFixTargets } from '../../src/result.ts'
import type { DepID } from '@vltpkg/dep-id'
import type { Version } from '@vltpkg/semver'
import type { Node } from '@vltpkg/graph'
import type {
  PackageAlert,
  PackageReportData,
} from '@vltpkg/security-archive'
import type { AuditLevel } from '../../src/alerts.ts'
import type { AuditResult, FixLookup } from '../../src/result.ts'

export const specOptions = {
  registry: 'https://registry.npmjs.org/',
  registries: {
    npm: 'https://registry.npmjs.org/',
    custom: 'https://custom.example.com/',
  },
}

export const newGraph = () =>
  new Graph({
    projectRoot: t.testdirName,
    ...specOptions,
    mainManifest: { name: 'my-project', version: '1.0.0' },
  })

/** Place `name@version` as a dependency of `from`. */
export const place = (
  graph: Graph,
  from: Node,
  name: string,
  version: string,
  {
    spec = `^${version}`,
    as = name,
    manifest = {},
  }: {
    spec?: string
    as?: string
    manifest?: Record<string, unknown>
  } = {},
): Node => {
  const node = graph.placePackage(
    from,
    'prod',
    Spec.parse(as, spec, specOptions),
    { name, version, ...manifest },
  )
  if (!node) throw new Error(`could not place ${name}@${version}`)
  return node
}

/** A dependency of the project that is not from a registry. */
export const placeOther = (
  graph: Graph,
  name: string,
  { version, git = false }: { version?: string; git?: boolean } = {},
): Node => {
  const spec =
    git ? `github:a/${name}` : `https://x.example.com/${name}.tgz`
  const node = graph.addNode(
    git ?
      joinDepIDTuple(['git', `github:a/${name}`, ''])
    : joinDepIDTuple(['remote', spec]),
    version ? { name, version } : { name },
  )
  graph.addEdge(
    'prod',
    Spec.parse(name, spec, specOptions),
    graph.mainImporter,
    node,
  )
  return node
}

// feed answers are untrusted, so props are loosely typed here
export const alert = (
  type: string,
  over: Omit<Partial<PackageAlert>, 'props'> & {
    props?: object
  } = {},
): PackageAlert =>
  ({
    key: `${type}-${Math.random()}`,
    type,
    severity: 'high',
    category: 'vulnerability',
    ...over,
  }) as PackageAlert

export const cve = (
  id: string,
  props: Record<string, unknown> = {},
  over: Partial<PackageAlert> = {},
) =>
  alert('cve', {
    props: {
      lastPublish: '2026-01-01',
      cveId: id,
      vulnerableVersionRange: '< 1.0.1',
      firstPatchedVersionIdentifier: '1.0.1',
      ...props,
    },
    ...over,
  })

export type Reports = Map<Node, unknown[] | undefined>

/**
 * What the registry and the feed say about fix candidates. Every
 * version in `published` is published (default {@link defaultPublished}),
 * `deprecated` lists `name@version`s, `reports` gives the alerts of a
 * `name@version` (`undefined`: the feed has no data) and every other
 * candidate is clean. `fail` makes one of the lookups reject.
 */
export type LookupScript = {
  published?: string[]
  deprecated?: string[]
  reports?: Record<string, unknown[] | undefined>
  /** what a range resolves to; by default the highest version allowed */
  resolved?: Record<string, string | undefined>
  fail?: 'versions' | 'reports' | 'resolve'
}

export const defaultPublished = [
  '0.0.8',
  '0.2.4',
  '1.0.0',
  '1.0.1',
  '1.0.2',
  '1.2.0',
  '1.5.0',
  '2.0.0-beta.1',
  '2.0.0',
  '4.17.21',
  '4.17.22',
  '4.18.0',
  '4.18.1',
]

export const scriptedLookup = (
  {
    published = defaultPublished,
    deprecated = [],
    reports = {},
    resolved = {},
    fail,
  }: LookupScript,
  asked: string[] = [],
): FixLookup => ({
  versions: async node => {
    if (fail === 'versions') throw new Error('offline')
    return new Map(
      published.map(v => [
        v,
        deprecated.includes(`${node.name}@${v}`),
      ]),
    )
  },
  resolve: async (node, range) => {
    if (fail === 'resolve') throw new Error('offline')
    if (range in resolved) return resolved[range]
    const allowed = parseRange(range)
    let highest: Version | undefined
    for (const v of published) {
      const version = parse(v)
      if (
        version &&
        allowed &&
        !version.prerelease &&
        !deprecated.includes(`${node.name}@${v}`) &&
        version.satisfies(allowed) &&
        (!highest || version.greaterThan(highest))
      ) {
        highest = version
      }
    }
    return highest && String(highest)
  },
  reports: async wanted => {
    if (fail === 'reports') throw new Error('offline')
    return wanted.map(({ node, version }) => {
      const key = `${node.name}@${version}`
      asked.push(key)
      if (!(key in reports)) return { alerts: [] } as never
      const alerts = reports[key]
      return alerts && ({ alerts } as unknown as PackageReportData)
    })
  },
})

/**
 * Run the audit over a graph. Packages in `reports` have security data
 * (their alerts); `undefined` alerts store a report without an alerts
 * array. Every package with data counts as matched by the query unless
 * `flagged` says otherwise. Fixes are checked with `lookup`.
 */
export const audit = async (
  graph: Graph,
  reports: Reports,
  {
    auditLevel = 'low',
    importers = [...graph.importers],
    flagged,
    warn,
    lookup = {},
    subgraph,
    savePrefix,
  }: {
    auditLevel?: AuditLevel
    importers?: Node[]
    flagged?: Node[]
    warn?: (message: string) => void
    lookup?: LookupScript
    subgraph?: { within: Set<Node>; importers: Set<Node> }
    savePrefix?: string
  } = {},
): Promise<AuditResult> => {
  const data = new Map<DepID, PackageReportData>()
  for (const [node, alerts] of reports) {
    data.set(baseDepID(node.id), {
      id: node.id,
      author: [],
      size: 0,
      type: 'npm',
      name: node.name,
      version: node.version ?? '',
      license: 'MIT',
      alerts,
      score: {
        overall: 1,
        license: 1,
        maintenance: 1,
        quality: 1,
        supplyChain: 1,
        vulnerability: 1,
      },
    } as PackageReportData)
  }
  const archive = {
    has: (id: DepID) => data.has(baseDepID(id)),
    get: (id: DepID) => data.get(baseDepID(id)),
  }
  const nodes = [...graph.nodes.values()]
  const flaggedIds = new Set(
    flagged ? flagged.map(n => baseDepID(n.id)) : data.keys(),
  )
  return buildAuditResult({
    auditLevel,
    importers,
    nodes,
    subgraph,
    flagged: flaggedIds,
    archive,
    targets: await findFixTargets({
      importers,
      nodes,
      subgraph,
      flagged: flaggedIds,
      archive,
      lookup: scriptedLookup(lookup),
      savePrefix,
    }),
    warn,
  })
}

export const packages = (result: AuditResult) =>
  Object.values(result.summary).flat()

export const onlyPackage = (result: AuditResult) => {
  const [pkg, ...rest] = packages(result)
  if (!pkg || rest.length) throw new Error('expected one package')
  return pkg
}

/** Bytes below 0x20 other than a newline, i.e. terminal controls. */
export const controlBytes = (s: string) => {
  const found: number[] = []
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i)
    if (code < 0x20 && code !== 0x0a) found.push(code)
  }
  return found
}
