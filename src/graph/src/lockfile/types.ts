import { splitDepID } from '@vltpkg/dep-id/browser'
import type { DepID } from '@vltpkg/dep-id'
import {
  defaultRegistryName,
  defaultScopeRegistries,
} from '@vltpkg/spec'
import type { Spec, SpecOptions } from '@vltpkg/spec'
import type {
  Integrity,
  NormalizedManifest,
  DependencyTypeShort,
} from '@vltpkg/types'
import type { Graph } from '../graph.ts'

/**
 * Platform requirements for a lockfile node
 */
export type LockfilePlatform = {
  engines?: Record<string, string>
  os?: string[] | string
  cpu?: string[] | string
  libc?: string[] | string
  deprecated?: string
}

/**
 * This is the main type definition for the contents of the
 * `vlt-lock.json` file.
 *
 * The nodes and edges information from the lockfile are used to reconstruct
 * a {@link Graph} representing a previous install.
 */
export type LockfileData = {
  lockfileVersion: number
  options: SpecOptions & {
    modifiers?: Record<string, string> | undefined
  }
  nodes: Record<DepID, LockfileNode>
  edges: LockfileEdges
}

/**
 * A single difference between the config a graph was built with and the
 * `options` block stored in the lockfile it was loaded from.
 */
export type OptionsChange = {
  /** the `options` key the difference was found in, e.g. `catalog` */
  section: string
  /**
   * the entry inside that section, e.g. the catalog name. Absent for
   * scalar sections; `<catalog> <dep>` for `catalogs`.
   */
  key?: string
  /** the value stored in the lockfile, absent when the entry is new */
  from?: string
  /** the current value, absent when the entry is gone */
  to?: string
}

/**
 * Per-install intern cache for parsed lockfile specs. Shared across
 * hidden + main lockfile loads so identical (name, bareSpec) pairs
 * reuse one Spec instance.
 */
export type SpecCache = Map<string, Spec>

/**
 * Current lockfile format version.
 * Only lockfiles with matching version are considered valid.
 * Bump when making breaking format changes.
 */
export const LOCKFILE_VERSION = 1

/**
 * The `scoped-registries` entries that are defaults, not user routing:
 * `@jsr` follows `jsr-registries.jsr`, as `getOptions` maps it.
 */
export const scopeRegistryDefaults = (
  jsrRegistries: Record<string, string> | undefined,
): Record<string, string> => ({
  ...defaultScopeRegistries,
  ...(jsrRegistries?.jsr ? { '@jsr': jsrRegistries.jsr } : {}),
})

/**
 * The `registries` aliases that a graph's nodes and edges use: the
 * registry part of a registry DepID, and the named registry of every
 * spec in the chain of an edge spec. The chain is what `Spec.parse`
 * resolves, so it covers `npm:foo@acme:bar@1`, `catalog:` entries and
 * catalogs nested in a registry spec, and an edge whose target is
 * `MISSING`. Any other alias routes nothing in the graph, so it is
 * config of the machine that ran the install, not state of the project.
 */
export const lockfileRegistryAliases = (
  nodeIds: Iterable<string>,
  edgeSpecs: Iterable<Spec>,
): Set<string> => {
  const aliases = new Set<string>()
  for (const id of nodeIds) {
    const [type, registry] = splitDepID(id)
    if (type === 'registry') aliases.add(registry)
  }
  for (const spec of edgeSpecs) {
    for (let s: Spec | undefined = spec; s; s = s.subspec) {
      if (s.namedRegistry) aliases.add(s.namedRegistry)
    }
  }
  return aliases
}

/**
 * Removes the `registries` entries that the lockfile graph does not use,
 * per {@link lockfileRegistryAliases}. `npm` is kept for the unpinned npm
 * logic of the lockfile save and load, as is the `default-registry-alias`
 * entry, which installs route through when nothing names it yet.
 */
export const usedRegistries = (
  registries: Record<string, string>,
  aliases: Set<string>,
  defaultRegistryAlias?: string,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(registries).filter(
      ([alias]) =>
        alias === defaultRegistryName ||
        alias === defaultRegistryAlias ||
        aliases.has(alias),
    ),
  )

/**
 * The `registry` a lockfile records: the one the user configured, never
 * a default the caller filled in (`registryIsDefault`).
 */
export const lockfileRegistry = ({
  registry,
  registryIsDefault,
}: {
  registry?: string
  registryIsDefault?: boolean
}): string | undefined => (registryIsDefault ? undefined : registry)

export const getFlagNumFromNode = (node: {
  optional?: boolean
  dev?: boolean
  brotli?: boolean
}) =>
  ((node.optional ? LockfileNodeFlagOptional : 0) |
    (node.dev ? LockfileNodeFlagDev : 0) |
    (node.brotli ? LockfileNodeFlagBrotli : 0)) as LockfileNodeFlags

export const getBooleanFlagsFromNum = (flags: LockfileNodeFlags) => ({
  dev: !!(flags & LockfileNodeFlagDev),
  optional: !!(flags & LockfileNodeFlagOptional),
  brotli: !!(flags & LockfileNodeFlagBrotli),
})

export const LockfileNodeFlagNone = 0
export const LockfileNodeFlagOptional = 1
export const LockfileNodeFlagDev = 2
export const LockfileNodeFlagDevOptional = 3
/**
 * This node's artifact is the registry's Brotli (`.tar.br`) tarball, so
 * `integrity` is that artifact's hash. Carried as a flag bit rather than a
 * field because a default-registry node writes no `resolved` at all --
 * `Node.setResolved()` rebuilds the URL, and this is what tells it which
 * extension to rebuild.
 */
export const LockfileNodeFlagBrotli = 4

/**
 * Bit flags indicating whether a node is optional, dev, and/or served as
 * a Brotli tarball.
 */
export type LockfileNodeFlags = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7

/**
 * Build state constants for lockfile nodes
 */
export const BuildStateNone = undefined
export const BuildStateNeeded = 1
export const BuildStateBuilt = 2
export const BuildStateFailed = 3

/**
 * Build state for a node - tracks whether it needs building, has been built, or failed
 */
export type LockfileBuildState = undefined | 1 | 2 | 3

export const getBuildStateFromNode = (node: {
  buildState?: 'none' | 'needed' | 'built' | 'failed'
}): LockfileBuildState => {
  switch (node.buildState) {
    case 'needed':
      return BuildStateNeeded
    case 'built':
      return BuildStateBuilt
    case 'failed':
      return BuildStateFailed
    default:
      return BuildStateNone
  }
}

export const getBuildStateFromNum = (
  state: LockfileBuildState,
): 'none' | 'needed' | 'built' | 'failed' => {
  switch (state) {
    case BuildStateNeeded:
      return 'needed'
    case BuildStateBuilt:
      return 'built'
    case BuildStateFailed:
      return 'failed'
    default:
      return 'none'
  }
}

/**
 * Lockfile representation of a node from the install graph.
 */
export type LockfileNode = [
  flags: LockfileNodeFlags,
  name?: string | null,
  integrity?: Integrity | null,
  resolved?: string | null,
  location?: string | null,
  manifest?: NormalizedManifest | null,
  rawManifest?: NormalizedManifest | null,
  platform?: LockfilePlatform | null,
  bins?: Record<string, string> | null,
  buildState?: LockfileBuildState | null,
  typeTarget?: string | null,
]

/** The names of the slots of a {@link LockfileNode}, in order. */
export const LOCKFILE_NODE_FIELDS = [
  'flags',
  'name',
  'integrity',
  'resolved',
  'location',
  'manifest',
  'rawManifest',
  'platform',
  'bins',
  'buildState',
  'typeTarget',
] as const

/**
 * Lockfile edges are stored as a record object where the key
 * is `${from.id} ${spec.name}` and the value is
 * `${type} ${spec.bareSpec} ${to.id | 'MISSING'}`
 *
 * Storing them in a record like this means that we are guaranteed to
 * never end up with duplicates, and a standard `JSON.stringify()`
 * will nicely print them out one line per edge.
 */
export type LockfileEdges = {
  [key: LockfileEdgeKey]: LockfileEdgeValue
}

/** `${from} ${dep name}` */
export type LockfileEdgeKey = `${DepID} ${string}`

/** `${type} ${spec} ${to}` */
export type LockfileEdgeValue =
  `${DependencyTypeShort} ${Spec['bareSpec']} ${DepID | 'MISSING'}`
