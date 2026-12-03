import { readFileSync, statSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { baseDepID } from '@vltpkg/dep-id'
import { error } from '@vltpkg/error-cause'
import { actual, getDependencies, GraphModifier } from '@vltpkg/graph'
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
import type { Graph, Node } from '@vltpkg/graph'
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
                      of the audited graph.`,
      },
      view: {
        value: '[human | json | count | markdown]',
        description: `Output format. Defaults to human-readable or json if
                      no tty. Count prints the number of packages with
                      findings, and warns on stderr when the audit is
                      incomplete.`,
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
  const { monorepo } = conf.options
  if (
    monorepo &&
    ('workspace' in conf.values || 'workspace-group' in conf.values)
  ) {
    const importers: Node[] = []
    for (const workspace of monorepo.filter(conf.values)) {
      const node = graph.nodes.get(workspace.id)
      /* c8 ignore next - every loaded workspace has a node */
      if (node) importers.push(node)
    }
    if (importers.length === 0) {
      throw error('No matching workspaces found', {
        code: 'EUSAGE',
        found:
          conf.values.workspace ?? conf.values['workspace-group'],
      })
    }
    return { importers, selected: true }
  }
  return { importers: [...graph.importers], selected: false }
}

/**
 * Looks fix candidates up: their versions in the registry the package
 * was installed from, what an install resolves a range to there, and
 * their security data in the feed, as fresh as the audit's own.
 */
const fixLookup = (conf: LoadedConfig): FixLookup => {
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
          conf.options.packageInfo.packument(edge.spec)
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
      const stubs = wanted.map(({ node, version }) =>
        createStubVersion(node, version),
      )
      const archive = await SecurityArchive.start({
        nodes: stubs,
        revalidate: 'blocking',
      })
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

/**
 * Throws when the install another client changed since vlt made it:
 * the hidden lockfile still describes what vlt installed, and auditing
 * that would report on packages that are no longer there.
 *
 * Every audited importer's package.json must declare its dependencies
 * as the graph has them, each one installed (an optional or peer
 * dependency may be left out), and each of its `node_modules/<name>`
 * entries must still lead to the package the graph placed, the same
 * file (peer dependencies aside), which catches an `npm install` from
 * a lockfile that leaves package.json as it was.
 */
const assertInstalledAsDeclared = (
  conf: LoadedConfig,
  nodes: Iterable<Node>,
  modifiers: GraphModifier | undefined,
): void => {
  const { projectRoot } = conf.options
  const refuse = (what: string) =>
    error(
      `${what}\n\n  run \`vlt install\` before running \`vlt audit\``,
      { code: 'EQUERY', path: projectRoot },
    )
  for (const importer of nodes) {
    if (!importer.importer) continue
    for (const [name, { spec, type }] of getDependencies(
      importer,
      conf.options,
    )) {
      // a modifier sets the spec of an edge it governs, and a `-` one
      // removes the edge
      const modifier = modifiers?.importerEdgeModifier(importer, spec)
      if (modifier?.value === '-') continue
      const edge = importer.edgesOut.get(name)
      // without a hidden lockfile, a dependency missing from
      // node_modules loads as an edge that leads nowhere
      const optional = type !== 'prod' && type !== 'dev'
      if (
        edge ?
          (!!modifier || edge.spec.toString() === spec.toString()) &&
          (!!edge.to || optional)
        : optional
      ) {
        continue
      }
      throw refuse(
        `${posix.join(importer.location, 'package.json')} does not match the installed dependencies: ${safeText(String(spec), 128)} is not installed`,
      )
    }
    for (const { name, to, type } of importer.edgesOut.values()) {
      if (!to || type === 'peer' || type === 'peerOptional') continue
      const linked = identity(
        resolve(projectRoot, importer.location, 'node_modules', name),
      )
      if (
        linked &&
        linked === identity(resolve(projectRoot, to.location))
      ) {
        continue
      }
      throw refuse(
        `${posix.join(importer.location, 'node_modules', safeText(name, 214))} is not the package vlt installed`,
      )
    }
  }
}

/** The views that print remediation lines. */
const remediationViews = new Set<unknown>([
  'human',
  'markdown',
  'inspect',
])

/**
 * The registry a bare package name resolves through, as Spec does: in
 * the config, and as the hidden lockfile recorded it at install time,
 * which is what the installed packages came from.
 */
const defaultRegistries = (conf: LoadedConfig): string[] => {
  const {
    projectRoot,
    registry,
    registries,
    'default-registry-alias': alias,
  } = conf.options
  const found: unknown[] = [registry ?? registries[alias]]
  try {
    const { options } = JSON.parse(
      readFileSync(
        resolve(projectRoot, 'node_modules/.vlt-lock.json'),
        'utf8',
      ),
    ) as { options?: Record<string, unknown> }
    const installed = options?.registry
    const installedAlias = options?.['default-registry-alias']
    const installedRegistries = options?.registries as
      Record<string, unknown> | undefined
    found.push(
      typeof installed === 'string' ? installed
      : typeof installedAlias === 'string' ?
        installedRegistries?.[installedAlias]
      : undefined,
    )
  } catch {
    // no hidden lockfile to read: the config is all there is
  }
  return found.filter((url): url is string => typeof url === 'string')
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
  const graph = actual.load({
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
  const { importers, selected } = selectImporters(conf, graph)
  const nodes =
    selected ?
      reachableFrom(importers)
    : new Set(graph.nodes.values())
  assertInstalledAsDeclared(conf, nodes, modifiers)

  // a gate reports on current data: expired cache entries are fetched
  // again before the report, not refreshed in the background after it
  let securityArchive: SecurityArchiveLike
  try {
    securityArchive = await SecurityArchive.start({
      nodes: [...nodes],
      revalidate: 'blocking',
    })
  } catch (err) {
    // without security data every package is reported as having none,
    // which makes the audit incomplete and fails it. The message can
    // quote what the remote answered, so it is scrubbed like feed text.
    warn(
      `Warning: could not fetch security data: ${safeText(err instanceof Error ? err.message : err, 256)}`,
    )
    securityArchive = new Map<DepID, PackageReportData>()
  }

  const query = new Query({
    nodes: new Set(nodes),
    edges: new Set(
      [...graph.edges].filter(edge => nodes.has(edge.from)),
    ),
    importers: new Set(importers),
    securityArchive,
  })
  const { signal } = conf.options
  // with --target only the packages it selects are audited; routes and
  // dependents still go through everything the importers reach
  const targeted =
    target ?
      new Set(
        (await query.search(target, { signal })).nodes.map(n => n.id),
      )
    : undefined
  const audited =
    targeted ?
      new Set([...nodes].filter(node => targeted.has(node.id)))
    : nodes
  if (targeted && ![...audited].some(node => !node.importer)) {
    // most likely a mistyped query: say so rather than a quiet pass
    warn(
      `Warning: --target ${safeText(target, 256)} selects no installed package`,
    )
  }
  const { nodes: matched } = await query.search(auditQuery, {
    signal,
  })
  const flagged = new Set(matched.map(node => baseDepID(node.id)))

  // routes and dependents of a selection stay inside it
  const subgraph =
    selected ?
      { within: nodes, importers: new Set(importers) }
    : undefined
  const result = buildAuditResult({
    auditLevel,
    importers,
    nodes: audited,
    subgraph,
    flagged,
    archive: securityArchive,
    defaultRegistries: defaultRegistries(conf),
    // remediation is looked up for the views that print it
    targets:
      remediationViews.has(conf.values.view) ?
        await findFixTargets({
          importers,
          nodes: audited,
          subgraph,
          flagged,
          archive: securityArchive,
          lookup: fixLookup(conf),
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
  if (target) result.target = safeText(target, 256)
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
