import { lstatSync, readdirSync, statSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { baseDepID, splitDepID } from '@vltpkg/dep-id'
import { error } from '@vltpkg/error-cause'
import {
  actual,
  assertVltInstalled,
  getDependencies,
  GraphModifier,
} from '@vltpkg/graph'
import { PackageInfoClient } from '@vltpkg/package-info'
import { pickManifest } from '@vltpkg/pick-manifest'
import { Query } from '@vltpkg/query'
import { SecurityArchive } from '@vltpkg/security-archive'
import { Monorepo } from '@vltpkg/workspaces'
import { auditQuery } from './alerts.ts'
import { buildAuditResult, findFixTargets } from './result.ts'
import { safeText } from './safe-text.ts'
import { createStubVersion } from './stub-version.ts'
import type { AuditLevel } from './alerts.ts'
import type { AuditResult, FixLookup } from './result.ts'
import type { DepID } from '@vltpkg/dep-id'
import type {
  ActualLoadOptions,
  Edge,
  Graph,
  Node,
} from '@vltpkg/graph'
import type { PackageInfoClientOptions } from '@vltpkg/package-info'
import type {
  PackageReportData,
  SecurityArchiveLike,
} from '@vltpkg/security-archive'
import type { Packument } from '@vltpkg/types'

/**
 * The importers to audit: every importer, or only the selected
 * workspaces, the way `vlt query` applies `--workspace` and
 * `--workspace-group`.
 */
const selectImporters = (
  options: AuditProjectOptions,
  graph: Graph,
): { importers: Node[]; selected: boolean } => {
  if (
    options.workspace === undefined &&
    options['workspace-group'] === undefined
  ) {
    return { importers: [...graph.importers], selected: false }
  }
  // each value must select something: a mistyped one would quietly
  // leave its workspace out of the audit, and with no workspaces at all
  // the root would be audited in their place
  const { monorepo } = options
  const { workspace = [], 'workspace-group': groups = [] } = options
  for (const found of [
    ...workspace.map(w => ({ workspace: [w] })),
    ...groups.map(g => ({ 'workspace-group': [g] })),
  ]) {
    if (!monorepo || monorepo.filter(found).next().done) {
      throw error('No matching workspaces found', {
        code: 'EUSAGE',
        found: Object.values(found)[0],
      })
    }
  }
  const importers: Node[] = []
  for (const workspace of monorepo?.filter(options) ?? []) {
    const node = graph.nodes.get(workspace.id)
    /* c8 ignore next - every loaded workspace has a node */
    if (node) importers.push(node)
  }
  if (importers.length === 0) {
    throw error('No matching workspaces found', {
      code: 'EUSAGE',
      found: options.workspace ?? options['workspace-group'],
    })
  }
  return { importers, selected: true }
}

/**
 * The message of something thrown, scrubbed like feed text: it can
 * quote what a remote answered.
 */
const errorText = (err: unknown): string =>
  safeText(err instanceof Error ? err.message : err, 256)

/** How long the fix lookups may take in all, in milliseconds. */
export const fixLookupBudget = 30_000

/**
 * Looks fix candidates up: their versions in the registry the package
 * was installed from, what an install resolves a range to there, and
 * their security data in the feed, as fresh as the audit's own. All of
 * it within {@link fixLookupBudget}; a lookup that fails or runs out of
 * time means no fix for that package, and `failed` hears why.
 */
const fixLookup = (
  options: PackageInfoClientOptions & { signal: AbortSignal },
  failed: (reason: string) => void,
): FixLookup => {
  const end = Date.now() + fixLookupBudget
  const signal = AbortSignal.any([
    options.signal,
    AbortSignal.timeout(fixLookupBudget),
  ])
  // a client of its own, whose registry requests the signal aborts: a
  // packument request does not take one
  const packageInfo = new PackageInfoClient({
    ...options,
    signal,
  })
  const late = `no answer within ${fixLookupBudget / 1000} seconds`
  const fail = (reason: string) => {
    failed(reason)
    return undefined
  }
  const failWith = (err: unknown) =>
    fail(signal.aborted ? late : errorText(err))
  // one packument per package, whatever is asked about it
  const packuments = new Map<Node, Promise<Packument | undefined>>()
  const packumentOf = (node: Node) => {
    let packument = packuments.get(node)
    if (!packument) {
      const edge = [...node.edgesIn].find(
        e => e.spec.final.type === 'registry',
      )
      packument =
        edge ?
          packageInfo.packument(edge.spec).catch(failWith)
        : Promise.resolve(undefined)
      packuments.set(node, packument)
    }
    return packument
  }
  return {
    versions: async node => {
      const packument = await packumentOf(node)
      if (!packument) return undefined
      return new Map(
        Object.entries(packument.versions).map(
          ([version, manifest]) => [version, !!manifest.deprecated],
        ),
      )
    },
    resolve: async (node, range) => {
      const packument = await packumentOf(node)
      // as an install picks: no config options reach pickManifest there
      return packument && pickManifest(packument, range)?.version
    },
    reports: async wanted => {
      const timeout = end - Date.now()
      if (timeout <= 0) {
        fail(late)
        return []
      }
      const stubs = wanted.map(({ node, version }) =>
        createStubVersion(node, version),
      )
      const archive = await SecurityArchive.start({
        nodes: stubs,
        revalidate: 'blocking',
        timeout,
        quiet: true,
      }).catch(failWith)
      if (!archive) return []
      if (archive.timedOut)
        fail('the security data request timed out')
      return stubs.map(({ id }) => archive.get(id))
    },
  }
}

/**
 * What a path leads to, as a file identity (device and inode), or
 * undefined when it leads nowhere. Compared instead of real paths,
 * which keep the spelling a path was given in (drive letter case, a
 * `subst` drive, short names) for its parts that are not links.
 */
const identity = (path: string): string | undefined => {
  try {
    const { dev, ino } = statSync(path, { bigint: true })
    return `${dev}:${ino}`
  } catch {
    return undefined
  }
}

/** Whether anything, a dangling link included, is at `path`. */
const exists = (path: string): boolean =>
  !!lstatSync(path, { throwIfNoEntry: false })

/**
 * The names of the packages in a `node_modules` directory: its
 * directories and links, and those of its `@scope` directories. Dot
 * entries (`.bin`, `.vlt`, caches) and plain files that tools write
 * there are left out.
 */
const installedNames = (dir: string): string[] => {
  const names: string[] = []
  const list = (path: string) => {
    try {
      return readdirSync(path, { withFileTypes: true }).filter(
        e =>
          !e.name.startsWith('.') &&
          (e.isDirectory() || e.isSymbolicLink()),
      )
    } catch {
      return []
    }
  }
  for (const entry of list(dir)) {
    if (!entry.name.startsWith('@')) {
      names.push(entry.name)
      continue
    }
    for (const { name } of list(resolve(dir, entry.name))) {
      names.push(`${entry.name}/${name}`)
    }
  }
  return names
}

/**
 * The error for an install vlt cannot audit as it is: what is wrong,
 * then what to do about it.
 */
const refusal = (
  projectRoot: string,
  what: string,
  advice = 'run `vlt install` before running `vlt audit`',
) =>
  error(`${what}\n\n  ${advice}`, {
    code: 'EQUERY',
    path: projectRoot,
  })

/** The advice for what only an install from scratch puts right. */
const reinstallFresh =
  'remove node_modules and run `vlt install` before running `vlt audit`'

/** How a refusal names each dependency type. */
const typeNames: Record<Edge['type'], string> = {
  prod: 'a production dependency',
  dev: 'a dev dependency',
  optional: 'an optional dependency',
  peer: 'a peer dependency',
  peerOptional: 'an optional peer dependency',
}

/**
 * Where the `node_modules` link an edge stands for is, relative to the
 * project root: a package in the store has its dependencies next to
 * it, anything else in a `node_modules` directory of its own.
 */
const linkPath = ({ from, name }: Edge): string =>
  posix.join(
    from.inVltStore() ?
      from.location.slice(0, -from.name.length - 1)
    : posix.join(from.location, 'node_modules'),
    name,
  )

/**
 * The importers whose `node_modules` the audited packages load from:
 * the audited ones, the root, and every workspace whose directory
 * holds, or is, the directory of an audited workspace or `file:`
 * dependency. Node looks for a name in each `node_modules` from a
 * package's directory up, so those packages also load what is there,
 * and packages in vlt's store fall through to the root's.
 */
const loadedThrough = (
  graph: Graph,
  nodes: ReadonlySet<Node>,
): Node[] => {
  const dirs = [...nodes]
    .filter(node => !node.inVltStore())
    .map(node => posix.normalize(node.location))
  return [...graph.importers].filter(importer => {
    const at = posix.normalize(importer.location)
    return (
      importer.mainImporter ||
      dirs.some(dir => dir === at || dir.startsWith(`${at}/`))
    )
  })
}

/**
 * Throws when the install another client changed since vlt made it:
 * the hidden lockfile still describes what vlt installed, and auditing
 * that would report on packages that are no longer there.
 *
 * Every audited importer's package.json must declare its dependencies
 * as the graph has them, spec and type, each one installed (an
 * optional or peer dependency may be left out, if nothing else is in
 * its place). Each `node_modules/<name>` entry of every importer the
 * audited packages load from (`loadedThrough`, so also the root's in
 * an audit narrowed to some workspaces) must be one the graph has an
 * edge to, still leading to the package the graph placed, the same
 * file (peer dependencies aside). That catches an `npm install` from a
 * lockfile that leaves package.json as it was, and packages another
 * client added next to vlt's. Every audited package but `file:` and
 * workspace ones must be in vlt's store.
 *
 * Declarations are read with the options the graph was loaded with,
 * which hold the registries the install was given on its command line.
 */
const assertInstalledAsDeclared = (
  projectRoot: string,
  graph: Graph,
  nodes: ReadonlySet<Node>,
  modifiers: GraphModifier | undefined,
): void => {
  const refuse = (what: string, advice?: string) =>
    refusal(projectRoot, what, advice)
  for (const importer of loadedThrough(graph, nodes)) {
    const manifest = posix.join(importer.location, 'package.json')
    const modules = resolve(
      projectRoot,
      importer.location,
      'node_modules',
    )
    const where = (name: string) =>
      posix.join(
        importer.location,
        'node_modules',
        safeText(name, 214),
      )
    // what an importer the audit only loads from declares does not
    // change what is in its node_modules, checked below
    let declared: ReturnType<typeof getDependencies> = new Map()
    try {
      if (nodes.has(importer)) {
        declared = getDependencies(importer, importer.options)
      }
    } catch (err) {
      throw refuse(
        `${manifest} declares a dependency vlt cannot read: ${errorText(err)}`,
      )
    }
    for (const [name, { spec, type }] of declared) {
      // a modifier sets the spec of an edge it governs, and a `-` one
      // removes the edge
      const modifier = modifiers?.importerEdgeModifier(importer, spec)
      if (modifier?.value === '-') continue
      const edge = importer.edgesOut.get(name)
      const mismatch = () =>
        refuse(
          `${manifest} does not match the installed dependencies: ${safeText(String(spec), 128)} is not installed`,
        )
      if (
        edge &&
        !modifier &&
        edge.spec.toString() !== spec.toString() &&
        // `""` installs as any version, saved as the range it found
        !(
          spec.bareSpec.trim() === '' &&
          edge.spec.final.type === 'registry'
        )
      ) {
        throw mismatch()
      }
      // the edge keeps the type it was installed as, which `:prod` and
      // the other type selectors read. `vlt install` does not always
      // change it (`-P` on a dev dependency, at the same spec), a fresh
      // install does
      if (edge && edge.type !== type) {
        // a declaration has one of the types an edge has, never the
        // `implicit` of a save
        const declaredAs = typeNames[type as Edge['type']]
        throw refuse(
          `${manifest} does not match the installed dependencies: ${safeText(name, 214)} is declared as ${declaredAs}, installed as ${typeNames[edge.type]}`,
          reinstallFresh,
        )
      }
      if (edge?.to) continue
      // without a hidden lockfile, a dependency missing from
      // node_modules loads as an edge that leads nowhere
      if (type === 'prod' || type === 'dev') throw mismatch()
      // an optional or peer dependency vlt left out: anything in its
      // place came from another client
      if (exists(resolve(modules, name))) {
        throw refuse(`${where(name)} is not a package vlt installed`)
      }
    }
    for (const { name, to, type } of importer.edgesOut.values()) {
      if (!to) continue
      const path = resolve(modules, name)
      // a peer dependency may be left unlinked, but what is in its
      // place must still be the package vlt placed
      if (
        (type === 'peer' || type === 'peerOptional') &&
        !exists(path)
      ) {
        continue
      }
      const linked = identity(path)
      if (
        linked &&
        linked === identity(resolve(projectRoot, to.location))
      ) {
        continue
      }
      // `vlt install` puts a directory back, but keeps a link that
      // leads elsewhere (e.g. `npm link`), taking it for its own
      throw refuse(
        `${where(name)} is not the package vlt installed`,
        reinstallFresh,
      )
    }
    // `vlt install` leaves entries it does not know where they are
    for (const name of installedNames(modules)) {
      if (!importer.edgesOut.get(name)?.to) {
        throw refuse(
          `${where(name)} is not a package vlt installed`,
          'remove it, or remove node_modules and run `vlt install`, before running `vlt audit`',
        )
      }
    }
  }
  // vlt puts every package but `file:` and workspace ones in its store.
  // One elsewhere is a link another tool made, e.g. `npm link`: loaded
  // with no hidden lockfile, it gets the id its own package.json gives
  // it, and would be audited as that release
  for (const node of nodes) {
    if (node.importer || node.inVltStore()) continue
    const [type] = splitDepID(node.id)
    if (type === 'file' || type === 'workspace') continue
    // named by a link in the audited part of the graph
    const edge = [...node.edgesIn].find(e => nodes.has(e.from))
    throw refuse(
      `${safeText(edge ? linkPath(edge) : node.location, 512)} is not a package vlt installed`,
      reinstallFresh,
    )
  }
}

/** The importers and everything they depend on, at any depth. */
const reachableFrom = (importers: Node[]): Set<Node> => {
  const reached = new Set<Node>(importers)
  const queue = [...importers]
  for (const node of queue) {
    for (const edge of node.edgesOut.values()) {
      if (edge.to && !reached.has(edge.to)) {
        reached.add(edge.to)
        queue.push(edge.to)
      }
    }
  }
  return reached
}

export type AuditGraphOptions = PackageInfoClientOptions & {
  /** the lowest severity that fails the audit */
  auditLevel: AuditLevel
  /** the graph the audited packages are in */
  graph: Graph
  /** the audited importers: the project, or the selected workspaces */
  importers: Node[]
  /** the audited packages; importers among them are skipped */
  nodes: ReadonlySet<Node>
  /**
   * What a selection of workspaces reaches: the discovery query, the
   * routes and the dependents stay inside it. Defaults to the whole
   * graph.
   */
  within?: ReadonlySet<Node>
  signal: AbortSignal
  /**
   * Look fixes up in the registry and the security feed, for the
   * remediation lines.
   */
  remediation?: boolean
  /** a fix saves its version with no `save-prefix` */
  'save-exact'?: boolean
  /** what a fix saves before its version. Defaults to `^`. */
  'save-prefix'?: string
  /**
   * Called for warnings: security data that could not be read or came
   * late, fixes that could not be looked up.
   */
  warn: (message: string) => void
  /** called for diagnostics, e.g. an alert severity nobody knows */
  verbose?: (message: string) => void
}

/**
 * Audits packages of a loaded graph: reads their security data, runs
 * the discovery query, looks fixes up when `remediation` is set, and
 * builds the result.
 */
export const auditGraph = async (
  options: AuditGraphOptions,
): Promise<AuditResult> => {
  const {
    auditLevel,
    graph,
    importers,
    nodes: audited,
    within,
    signal,
    warn,
  } = options
  const nodes = within ?? new Set(graph.nodes.values())
  const edges = new Set(
    [...graph.edges].filter(edge => nodes.has(edge.from)),
  )

  // a gate reports on current data: expired cache entries are fetched
  // again before the report, not refreshed in the background after it
  let securityArchive: SecurityArchiveLike
  try {
    const archive = await SecurityArchive.start({
      nodes: [...audited],
      revalidate: 'blocking',
      quiet: true,
    })
    if (archive.timedOut) {
      warn(
        'Warning: the security data request timed out, set VLT_SECURITY_ARCHIVE_TIMEOUT=<ms> to wait longer',
      )
    }
    securityArchive = archive
  } catch (err) {
    // without security data every package is reported as having none,
    // which makes the audit incomplete and fails it
    warn(`Warning: could not get security data: ${errorText(err)}`)
    securityArchive = new Map<DepID, PackageReportData>()
  }

  const query = new Query({
    nodes: new Set(nodes),
    edges,
    importers: new Set(importers),
    securityArchive,
  })
  const { nodes: matched } = await query.search(auditQuery, {
    signal,
  })
  const flagged = new Set(matched.map(node => baseDepID(node.id)))

  // routes and dependents of a selection stay inside it
  const subgraph =
    within ? { within, importers: new Set(importers) } : undefined
  // why the fix lookups failed, for one warning
  const lookupFailures: string[] = []
  const result = buildAuditResult({
    auditLevel,
    importers,
    nodes: audited,
    subgraph,
    flagged,
    archive: securityArchive,
    // remediation is looked up only when asked for
    targets:
      options.remediation ?
        await findFixTargets({
          importers,
          nodes: audited,
          subgraph,
          flagged,
          archive: securityArchive,
          lookup: fixLookup(options, reason => {
            lookupFailures.push(reason)
          }),
          savePrefix:
            options['save-exact'] ? '' : options['save-prefix'],
        })
      : undefined,
    warn: options.verbose,
  })
  const [lookupFailure] = lookupFailures
  if (lookupFailure !== undefined) {
    warn(
      `Warning: could not look up every fix (${lookupFailure}), a package may show no fix where there is one`,
    )
  }
  return result
}

export type AuditProjectOptions = ActualLoadOptions &
  Omit<
    AuditGraphOptions,
    'graph' | 'importers' | 'nodes' | 'within'
  > & {
    /**
     * Audit only the packages this DSS query selects; routes and
     * remediation still go through the rest of the audited graph. It
     * cannot use security selectors, and must select a package.
     */
    target?: string
    /**
     * Audit only these workspaces and what they depend on, chosen as
     * `vlt query --workspace` chooses them.
     */
    workspace?: string[]
    /** as `workspace`, for the workspaces in these groups */
    'workspace-group'?: string[]
  }

/**
 * Audits the install in `projectRoot` as `vlt audit` does: refuses an
 * install vlt did not make or another client changed since, loads it
 * with every workspace, selects the importers and the `target`, then
 * runs {@link auditGraph}.
 */
export const auditProject = async (
  options: AuditProjectOptions,
): Promise<AuditResult> => {
  const { target } = options
  if (target && Query.hasSecuritySelectors(target)) {
    throw error(
      '--target cannot use security selectors: what is audited must not depend on the security data',
      { code: 'EUSAGE', found: target },
    )
  }
  const { projectRoot, packageJson, monorepo } = options
  const mainManifest = packageJson.maybeRead(projectRoot)
  if (!mainManifest) {
    throw error(`No package.json found in ${projectRoot}`, {
      code: 'EUSAGE',
      path: projectRoot,
    })
  }
  assertVltInstalled(projectRoot, 'audit')

  // the configured monorepo only loads the selected workspaces, so a
  // graph loaded with it ends at the workspaces they depend on: load
  // every workspace, and use the selection to pick the importers
  const selecting =
    options.workspace !== undefined ||
    options['workspace-group'] !== undefined
  const modifiers = GraphModifier.maybeLoad(options)
  let graph: Graph
  try {
    graph = actual.load({
      ...options,
      mainManifest,
      modifiers,
      monorepo:
        selecting && monorepo ?
          Monorepo.maybeLoad(projectRoot, {
            scurry: options.scurry,
            packageJson,
          })
        : monorepo,
      loadManifests: true,
    })
  } catch (err) {
    // e.g. a dependency spec the config cannot read, with no hidden
    // lockfile to read it as the install did
    throw refusal(
      projectRoot,
      `could not load the installed dependencies: ${errorText(err)}`,
    )
  }
  const { importers, selected } = selectImporters(options, graph)
  const nodes =
    selected ?
      reachableFrom(importers)
    : new Set(graph.nodes.values())
  assertInstalledAsDeclared(projectRoot, graph, nodes, modifiers)

  const { signal } = options
  // with --target only the packages it selects are audited; routes and
  // dependents still go through everything the importers reach. The
  // selection is made before the security data is read.
  let audited = nodes
  if (target) {
    const edges = new Set(
      [...graph.edges].filter(edge => nodes.has(edge.from)),
    )
    const selection = new Query({
      nodes: new Set(nodes),
      edges,
      importers: new Set(importers),
      securityArchive: undefined,
    })
    const targeted = new Set(
      (await selection.search(target, { signal })).nodes.map(
        n => n.id,
      ),
    )
    audited = new Set(
      [...nodes].filter(node => targeted.has(node.id)),
    )
    // most likely a mistyped query, which must not pass as clean
    if (![...audited].some(node => !node.importer)) {
      throw error('--target selects no installed package', {
        code: 'EUSAGE',
        found: target,
      })
    }
  }

  const result = await auditGraph({
    ...options,
    graph,
    importers,
    nodes: audited,
    within: selected ? nodes : undefined,
  })
  if (target) result.target = safeText(target, 256)
  if (selected) {
    result.workspaces = importers
      .map(node => safeText(node.location.replace(/^\.\//, ''), 256))
      .sort()
  }
  return result
}
