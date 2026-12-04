import { lstatSync, readdirSync, statSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { baseDepID, splitDepID } from '@vltpkg/dep-id'
import { error } from '@vltpkg/error-cause'
import { actual, getDependencies, GraphModifier } from '@vltpkg/graph'
import { PackageInfoClient } from '@vltpkg/package-info'
import { pickManifest } from '@vltpkg/pick-manifest'
import { Query } from '@vltpkg/query'
import { SecurityArchive } from '@vltpkg/security-archive'
import { Monorepo } from '@vltpkg/workspaces'
import {
  asAuditLevel,
  auditFails,
  auditJSON,
  incompleteReason,
  auditQuery,
  buildAuditResult,
  findFixTargets,
  formatAuditSummary,
} from '../audit-helpers.ts'
import { commandUsage } from '../config/usage.ts'
import { auditMarkdown } from '../audit-markdown.ts'
import { assertVltInstalled } from '../is-vlt-installed.ts'
import { stderr } from '../output.ts'
import { safeText } from '../safe-text.ts'
import { createStubVersion } from '../stub-node.ts'
import { isVerbose } from '../verbose-log.ts'
import type { DepID } from '@vltpkg/dep-id'
import type { Edge, Graph, Node } from '@vltpkg/graph'
import type { Packument } from '@vltpkg/types'
import type {
  PackageReportData,
  SecurityArchiveLike,
} from '@vltpkg/security-archive'
import type { AuditResult, FixLookup } from '../audit-helpers.ts'
import type { LoadedConfig } from '../config/index.ts'
import type { CommandFn, CommandUsage } from '../index.ts'
import type { Views } from '../view.ts'

export const needsRegistry = 'read'

export const usage: CommandUsage = () =>
  commandUsage({
    command: 'audit',
    usage: [
      '',
      '[--audit-level=<level>] [--target=<query>] [--view=<view>]',
    ],
    description: `Check installed dependencies for malware, known
      vulnerabilities, possible vulnerabilities and typosquats.

      Security data comes from Socket for every package installed from
      the npm registry. Other packages (git, tarball, \`file:\` and
      other registries) are listed as not audited.

      The human and json views print every finding; the markdown view
      lists up to five per package and says how many more there are.
      The command exits with 1 when a finding is at or above
      \`--audit-level\`, when a package that should have security data
      has none, or when packages come from a registry that bare names
      resolve through and that is not audited.`,
    examples: {
      '': {
        description: 'Audit all installed dependencies',
      },
      '--audit-level=high': {
        description:
          'Fail on high and critical findings, or an incomplete audit',
      },
      '--view=json': {
        description: 'Print the report as JSON',
      },
      '-w packages/app': {
        description: 'Audit one workspace and what it depends on',
      },
      [`--target=':prod'`]: {
        description:
          'Audit only what something depends on as a production dependency',
      },
    },
    options: {
      'audit-level': {
        value:
          '[info | low | moderate | medium | high | critical | none]',
        description: `The lowest severity that makes the command exit
                      with 1. Defaults to \`low\`. It does not filter
                      the report, and an incomplete audit fails at
                      every level but \`none\`. \`medium\` is the same
                      as \`moderate\`, \`info\` the same as \`low\`, and
                      \`none\` fails on neither findings nor an
                      incomplete audit (an error, such as a usage error
                      or an install it refuses, still exits with 1).`,
      },
      target: {
        value: '<query>',
        description: `Audit only the packages this DSS query selects.
                      Routes and remediation still go through the rest
                      of the audited graph. The query cannot use
                      security selectors, and must select a package.`,
      },
      view: {
        value: '[human | json | count | markdown]',
        description: `Output format. Defaults to human-readable or json if
                      no tty. Count prints the number of packages with
                      findings, and warns on stderr when the audit is
                      incomplete; it is the one view that does not name
                      the target or the selected workspaces.`,
      },
    },
  })

/**
 * The importers to audit: every importer, or only the selected
 * workspaces, the way `vlt query` applies `--workspace` and
 * `--workspace-group`.
 */
const selectImporters = (
  conf: LoadedConfig,
  graph: Graph,
): { importers: Node[]; selected: boolean } => {
  if (!(
    'workspace' in conf.values || 'workspace-group' in conf.values
  )) {
    return { importers: [...graph.importers], selected: false }
  }
  // each value must select something: a mistyped one would quietly
  // leave its workspace out of the audit, and with no workspaces at all
  // the root would be audited in their place
  const { monorepo } = conf.options
  const { workspace = [], 'workspace-group': groups = [] } =
    conf.values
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
  for (const workspace of monorepo?.filter(conf.values) ?? []) {
    const node = graph.nodes.get(workspace.id)
    /* c8 ignore next - every loaded workspace has a node */
    if (node) importers.push(node)
  }
  if (importers.length === 0) {
    throw error('No matching workspaces found', {
      code: 'EUSAGE',
      found: conf.values.workspace ?? conf.values['workspace-group'],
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
  conf: LoadedConfig,
  failed: (reason: string) => void,
): FixLookup => {
  const end = Date.now() + fixLookupBudget
  const signal = AbortSignal.any([
    conf.options.signal,
    AbortSignal.timeout(fixLookupBudget),
  ])
  // a client of its own, whose registry requests the signal aborts: a
  // packument request does not take one
  const packageInfo = new PackageInfoClient({
    ...conf.options,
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
  conf: LoadedConfig,
  graph: Graph,
  nodes: ReadonlySet<Node>,
  modifiers: GraphModifier | undefined,
): void => {
  const { projectRoot } = conf.options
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

/** The views that print remediation lines. */
const remediationViews = new Set<unknown>([
  'human',
  'markdown',
  'inspect',
])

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

export const command: CommandFn<AuditResult> = async conf => {
  // warnings are diagnostics: `--loglevel=silent` or `error` drops them
  const { loglevel } = conf.values
  const warn = (message: string) => {
    if (loglevel !== 'silent' && loglevel !== 'error') stderr(message)
  }
  if (conf.positionals.length > 0) {
    throw error('Unexpected argument', {
      code: 'EUSAGE',
      found: conf.positionals[0],
    })
  }
  // cli and env only, as `vlt update` reads them: a `target` or
  // `scope` in vlt.json config is not meant for the audit. A parent vlt
  // process passes its own on, so --scope is ignored, not refused.
  const { scope, target } = conf.explicit
  if (scope) {
    warn(
      'Warning: vlt audit ignores --scope, use --target to choose the audited packages',
    )
  }
  if (target && Query.hasSecuritySelectors(target)) {
    throw error(
      '--target cannot use security selectors: what is audited must not depend on the security data',
      { code: 'EUSAGE', found: target },
    )
  }
  const auditLevel = asAuditLevel(conf.values['audit-level'])
  const { projectRoot, packageJson, monorepo } = conf.options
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
    'workspace' in conf.values || 'workspace-group' in conf.values
  const modifiers = GraphModifier.maybeLoad(conf.options)
  let graph: Graph
  try {
    graph = actual.load({
      ...conf.options,
      mainManifest,
      modifiers,
      monorepo:
        selecting && monorepo ?
          Monorepo.maybeLoad(projectRoot, {
            scurry: conf.options.scurry,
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
  const { importers, selected } = selectImporters(conf, graph)
  const nodes =
    selected ?
      reachableFrom(importers)
    : new Set(graph.nodes.values())
  assertInstalledAsDeclared(conf, graph, nodes, modifiers)

  const edges = new Set(
    [...graph.edges].filter(edge => nodes.has(edge.from)),
  )
  const { signal } = conf.options
  // with --target only the packages it selects are audited; routes and
  // dependents still go through everything the importers reach. The
  // selection is made before the security data is read.
  let audited = nodes
  if (target) {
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
    selected ?
      { within: nodes, importers: new Set(importers) }
    : undefined
  // why the fix lookups failed, for one warning
  const lookupFailures: string[] = []
  const result = buildAuditResult({
    auditLevel,
    importers,
    nodes: audited,
    subgraph,
    flagged,
    archive: securityArchive,
    // remediation is looked up for the views that print it
    targets:
      remediationViews.has(conf.values.view) ?
        await findFixTargets({
          importers,
          nodes: audited,
          subgraph,
          flagged,
          archive: securityArchive,
          lookup: fixLookup(conf, reason => {
            lookupFailures.push(reason)
          }),
          savePrefix:
            conf.options['save-exact'] ?
              ''
            : conf.options['save-prefix'],
        })
      : undefined,
    warn: message => {
      if (isVerbose(conf.values.loglevel)) stderr(message)
    },
  })
  const [lookupFailure] = lookupFailures
  if (lookupFailure !== undefined) {
    warn(
      `Warning: could not look up every fix (${lookupFailure}), a package may show no fix where there is one`,
    )
  }
  if (target) result.target = safeText(target, 256)
  if (selected) {
    result.workspaces = importers
      .map(node => safeText(node.location.replace(/^\.\//, ''), 256))
      .sort()
  }
  if (auditFails(result)) process.exitCode = 1
  // a count says nothing about what could not be audited
  const incomplete = incompleteReason(result)
  if (incomplete && conf.values.view === 'count') {
    warn(`Warning: audit incomplete: ${incomplete}`)
  }
  return result
}

export const views = {
  human: (result, { colors } = {}) =>
    formatAuditSummary(result, { colors }),
  json: auditJSON,
  markdown: auditMarkdown,
  count: result => result.total,
} as const satisfies Views<AuditResult>
