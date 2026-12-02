import {
  joinDepIDTuple,
  resetCaches,
  splitDepID,
} from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { error } from '@vltpkg/error-cause'
import { Spec } from '@vltpkg/spec'
import type { SpecOptions } from '@vltpkg/spec'
import type { NormalizedManifest } from '@vltpkg/types'
import { Edge } from '../edge.ts'
import { Graph } from '../graph.ts'
import { loadEdges } from './load-edges.ts'
import { loadNodes } from './load-nodes.ts'
import { LOCKFILE_VERSION } from './types.ts'
import type { LockfileData } from './types.ts'

export type LoadStandaloneOptions = {
  /**
   * The project root the lockfile belongs to. Only used to build
   * paths: nothing is read from it.
   */
  projectRoot: string
  /**
   * What this lockfile is (e.g. a git ref or a path), named in every
   * error. Printed as given.
   */
  side?: string
  /**
   * Returns the manifest of the importer at `path`, relative to the
   * project root (`.` for the root), or undefined. The only way
   * anything outside the lockfile reaches the graph.
   */
  importerManifest?: (path: string) => NormalizedManifest | undefined
}

/**
 * Loads a {@link Graph} from lockfile data alone, e.g. the lockfile of
 * another revision of the project. Importers are the `file~` and
 * `workspace~` ids the lockfile names, spec options come from its own
 * `options` block, and no workspace is read from the working tree.
 */
export const loadStandalone = (
  data: LockfileData,
  { projectRoot, side, importerManifest }: LoadStandaloneOptions,
): Graph => {
  checkShape(data, side === undefined ? '' : ` in ${side}`)

  // hydrated specs are memoized without their options: a lockfile
  // loaded before this one would lend it its registry urls
  resetCaches()

  const specOptions = storedSpecOptions(data.options)
  const graph = new Graph({
    ...specOptions,
    projectRoot,
    mainManifest: importerManifest?.('.') ?? {},
  })

  const names = importerNames(data.edges)
  for (const id of lockfileImporterIDs(data)) {
    if (graph.nodes.has(id)) continue
    const path = importerPath(id)
    const manifest = importerManifest?.(path)
    const node = graph.addNode(
      id,
      manifest,
      undefined,
      manifest?.name ??
        names.get(id) ??
        path.slice(path.lastIndexOf('/') + 1),
      manifest?.version,
    )
    node.setImporterLocation(`./${path}`)
    graph.importers.add(node)
    // the virtual edge the Graph constructor adds for each workspace
    graph.mainImporter.workspaces?.set(
      node.name,
      new Edge(
        'prod',
        Spec.parse(node.name, 'workspace:*', specOptions),
        graph.mainImporter,
        node,
      ),
    )
  }

  loadNodes(graph, data.nodes, specOptions)
  loadEdges(graph, data.edges, specOptions, {
    specCache: new Map(),
    prefix: '',
  })

  for (const node of graph.nodes.values()) {
    node.manifest ??= { name: node.name, version: node.version }
  }
  graph.sortNodes()
  return graph
}

/**
 * The ids of the importers a lockfile names, sorted: the project root,
 * plus every `file~` or `workspace~` id used by an edge that has no
 * entry in `nodes`.
 */
export const lockfileImporterIDs = (
  data: Pick<LockfileData, 'edges' | 'nodes'>,
): DepID[] => {
  const ids = new Set<DepID>([rootID])
  for (const [key, value] of Object.entries(data.edges)) {
    for (const id of [edgeFrom(key), edgeTo(value)]) {
      if (isImporterID(id) && !Object.hasOwn(data.nodes, id)) {
        ids.add(id as DepID)
      }
    }
  }
  return [...ids].sort()
}

/** The path of an importer relative to the project root. */
export const importerPath = (id: DepID) => splitDepID(id)[1]

const rootID = joinDepIDTuple(['file', '.'])

const edgeFrom = (key: string) => key.replace(/ .*/s, '')

const edgeTo = (value: string) =>
  value.slice(value.lastIndexOf(' ') + 1)

const isImporterID = (id: string) =>
  id.startsWith('file~') || id.startsWith('workspace~')

/**
 * The lockfile stores no importer names: a plain `workspace:` edge
 * uses the name of the workspace it points at.
 */
const importerNames = (edges: LockfileData['edges']) => {
  const names = new Map<string, string>()
  for (const [key, value] of Object.entries(edges)) {
    const at = value.lastIndexOf(' ')
    const spec = value.slice(value.indexOf(' ') + 1, at)
    // `workspace:name@*` is an alias: its edge name is not the target's
    if (spec.startsWith('workspace:') && !spec.includes('@')) {
      names.set(value.slice(at + 1), key.slice(key.indexOf(' ') + 1))
    }
  }
  return names
}

/** Spec options as the lockfile stored them, nothing from the config. */
const storedSpecOptions = (
  o: LockfileData['options'] & {
    'scope-registries'?: Record<string, string>
  },
): SpecOptions => ({
  registry: o.registry,
  registries: o.registries,
  'default-registry-alias': o['default-registry-alias'],
  // older lockfiles wrote this field as `scope-registries`
  'scoped-registries':
    o['scoped-registries'] ?? o['scope-registries'],
  'jsr-registries': o['jsr-registries'],
  'git-hosts': o['git-hosts'],
  'git-host-archives': o['git-host-archives'],
  catalog: o.catalog ?? {},
  catalogs: o.catalogs ?? {},
})

const isRecord = (o: unknown): o is Record<string, unknown> =>
  !!o && typeof o === 'object' && !Array.isArray(o)

/** A `__proto__` key in `o`, or in the records it holds `depth` deep */
const hasProtoKey = (o: unknown, depth = 0): boolean =>
  isRecord(o) &&
  (Object.hasOwn(o, '__proto__') ||
    (depth > 0 &&
      Object.values(o).some(v => hasProtoKey(v, depth - 1))))

const checkShape = (data: unknown, where: string) => {
  const invalid = (what: string) =>
    error(`Invalid lockfile${where}: ${what}`, { code: 'EINVAL' })
  if (!isRecord(data)) throw invalid('not an object')
  if (data.lockfileVersion !== LOCKFILE_VERSION) {
    throw error(`Unsupported lockfile version${where}`, {
      code: 'ELOCKFILEVERSION',
      wanted: LOCKFILE_VERSION,
    })
  }
  if (hasProtoKey(data)) {
    throw invalid('a `__proto__` key at the top level')
  }
  for (const section of ['options', 'nodes', 'edges']) {
    const value = data[section]
    if (!isRecord(value)) {
      throw invalid(`\`${section}\` is not an object`)
    }
    // `options` holds records, and `catalogs` records of records
    if (hasProtoKey(value, section === 'options' ? 2 : 0)) {
      throw invalid(`a \`__proto__\` key in \`${section}\``)
    }
  }
  const nodes = data.nodes as Record<string, unknown>
  for (const node of Object.values(nodes)) {
    if (!Array.isArray(node)) throw invalid('a node is not a list')
  }
  for (const [key, value] of Object.entries(
    data.edges as Record<string, unknown>,
  )) {
    if (typeof value !== 'string') {
      throw invalid('an edge is not a string')
    }
    const from = edgeFrom(key)
    if (!isImporterID(from) && !Object.hasOwn(nodes, from)) {
      throw invalid(
        'an edge starts at a package that is not in `nodes`',
      )
    }
  }
}
