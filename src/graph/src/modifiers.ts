import {
  parseBreadcrumbs,
  specificitySort,
} from '@vltpkg/dss-breadcrumb'
import { error } from '@vltpkg/error-cause'
import { Spec } from '@vltpkg/spec'
import {
  asNormalizedManifest,
  assertRecordStringString,
  isObject,
  normalizeManifest,
} from '@vltpkg/types'
import { load } from '@vltpkg/vlt-json'
import type {
  ModifierBreadcrumb,
  ModifierBreadcrumbItem,
  ModifierInteractiveBreadcrumb,
} from '@vltpkg/dss-breadcrumb'
import type { SpecOptions } from '@vltpkg/spec'
import type { NormalizedManifest } from '@vltpkg/types'
import type { Edge } from './edge.ts'
import type { Graph } from './graph.ts'
import type { Node } from './node.ts'
import type { Dependency } from './dependencies.ts'

/**
 * Loaded modifiers configuration as described in the `vlt.json` file.
 */
export type GraphModifierLoadedConfig = {
  modifiers: GraphModifierConfigObject
}

/**
 * Type definition for the modifiers configuration object
 */
// TODO: subtype string into a more specific type for Queries
export type GraphModifierConfigObject = Record<string, string>

/**
 * Info needed to define a graph modifier.
 */
export type BaseModifierEntry = {
  type: 'edge' | 'node'
  query: string
  breadcrumb: ModifierBreadcrumb
  value: string | NormalizedManifest
  refs: Set<{
    name: string
    from: Node
  }>
}

/**
 * Extra info to define specifically a graph edge modifier.
 */
export type EdgeModifierEntry = BaseModifierEntry & {
  type: 'edge'
  spec: Spec
  value: string
}

/**
 * Extra info to define the graph node modifier.
 */
export type NodeModifierEntry = BaseModifierEntry & {
  type: 'node'
  manifest: NormalizedManifest
}

/**
 * A graph modifier entry, which can be either an edge or a node modifier.
 */
export type ModifierEntry = EdgeModifierEntry | NodeModifierEntry

/**
 * An object to track modifiers that have matched an initial part of the
 * breadcrumb. It holds pointers to both nodes and edges matched in the
 * current traversed graph on top of the modifier info and the breadcrumb
 * state that is used to track the current state of the parsing.
 */
export type ModifierActiveEntry = {
  /**
   * The modifier this active entry is working with.
   */
  modifier: ModifierEntry
  /**
   * The breadcrumb that is used to track the current state of the parsing.
   */
  interactiveBreadcrumb: ModifierInteractiveBreadcrumb
  /**
   * The first node to be affected by this modifier.
   */
  originalFrom: Node
  /**
   * The original edge that is being replaced with this entry.
   */
  originalEdge?: Edge
  /**
   * The modified edge that is being used to replace the original edge.
   */
  modifiedEdge?: Edge
}

/**
 * Does this breadcrumb item select the given importer? A named item,
 * e.g. `#core:workspace`, selects only the importer of that name.
 */
const matchesImporter = (
  item: ModifierBreadcrumbItem,
  importer: Pick<Node, 'importer' | 'mainImporter'> & {
    name?: string
  },
): boolean =>
  item.importer &&
  importer.importer &&
  (!item.name || item.name === importer.name) &&
  (!item.value.includes(':root') || importer.mainImporter)

/**
 * Is this a trailing `:workspace` item right after a plain importer
 * selector, e.g. `:project > :workspace`? It selects any direct
 * dependency named after a workspace.
 */
const isWorkspaceTarget = (item: ModifierBreadcrumbItem): boolean =>
  item.importer &&
  item.value === ':workspace' &&
  !!item.prev?.importer &&
  !item.prev.name &&
  !item.prev.prev

/**
 * Does this item's qualifier (e.g. `:semver(^1)`, `:v(^1)`) accept the
 * given spec? Shared by traversal matching and by the frozen / healing
 * exemption, so both agree on what a modifier actually governs.
 */
const matchesQualifier = (
  item: ModifierBreadcrumbItem | undefined,
  spec: Spec,
): boolean => !!item?.comparator({ semver: spec.semver })

/**
 * Has this active entry reached the last item of its breadcrumb?
 */
const isComplete = (active: ModifierActiveEntry): boolean =>
  active.interactiveBreadcrumb.current ===
  active.modifier.breadcrumb.last

const KEY_WANTED =
  '#<name>, :root, :project, :workspace, :semver() or :v() selectors joined by >, e.g. "#express > #qs"'
const VALUE_WANTED =
  'a version, range, dist-tag or spec, e.g. "6.10.0" or "npm:qs@6", or "-"'

/**
 * An entry of `modifiers` in vlt.json that cannot be used. `found` is
 * JSON, so that an empty key still shows.
 */
const modifierError = (
  found: string,
  wanted: string,
  cause?: unknown,
) =>
  error('Invalid graph modifier in vlt.json', {
    code: 'ECONFIG',
    found,
    wanted,
    cause,
  })

const orThrow = <T>(
  fn: () => T,
  found: string,
  wanted: string,
): T => {
  try {
    return fn()
  } catch (cause) {
    throw modifierError(found, wanted, cause)
  }
}

/**
 * Validates the `modifiers` field of vlt.json.
 */
export const assertModifiers: (
  x: unknown,
) => asserts x is GraphModifierConfigObject = x => {
  try {
    assertRecordStringString(x)
  } catch (cause) {
    const entry =
      isObject(x) ?
        Object.entries(x).find(([, v]) => typeof v !== 'string')
      : undefined
    throw modifierError(
      JSON.stringify(entry ? { [entry[0]]: entry[1] } : x),
      'an object with string values, e.g. {"#qs":"6.10.0"}',
      cause,
    )
  }
}

/**
 * Class representing loaded modifiers configuration for a project.
 *
 * Instances of this class can be used as a helper to modify the graph
 * during the graph build ideal traversal time.
 *
 * ```
 * const modifier = new GraphModifier(options)
 * modifier.load(options)
 * ```
 *
 * The `tryImporter` method can be used to register the initial importer
 * node along with any modifier that includes an importer selector, e.g:
 * `modifier.tryImporter(graph.mainImporter)`
 *
 * When traversing the graph, use the `tryNewDependency` method to check
 * if a given dependency spec to the current traversed node has matching
 * registered modifiers, e.g:
 * `const entries = modifier.tryNewDependency(fromNode, depSpec)`
 *
 * Use `updateActiveEntry` to update a given active modifier entry state
 * with the current node of the graph being traversed. e.g:
 * ```
 * for (const entry of entries)
 *   modifier.updateActiveEntry(fromNode, entry)
 * ```
 *
 * A trailing `:workspace` right after an importer selector, e.g.
 * `:project > :workspace`, is expanded into one `#<name>` entry per
 * named workspace of the graph, on its first `tryImporter` or
 * `importerEdgeModifier` call.
 */
export class GraphModifier {
  /** The loaded modifiers configuration */
  #config?: GraphModifierConfigObject
  /** A set of all modifiers loaded from vlt.json */
  #modifiers = new Set<ModifierEntry>()
  /** A set of all edge modifiers loaded from vlt.json */
  #edgeModifiers = new Set<EdgeModifierEntry>()
  /** A set of all node modifiers loaded from vlt.json */
  #nodeModifiers = new Set<NodeModifierEntry>()
  /**
   * A map of initial entries, keyed by the name of the first breadcrumb
   * item to its modifier entry. Useful for checking for non-importer
   * starting breadcrumbs, e.g: `#a > #b`
   */
  #initialEntries = new Map<string, Set<ModifierEntry>>()
  /**
   * A multi-level map of active entries, keyed by:
   * - modifiers
   * - edge name
   * - from node
   * that allows for retrieving seen {@link ModifierActiveEntry} instances
   * in constant time.
   */
  #activeEntries = new Map<
    ModifierEntry,
    Map<string, Map<Node, ModifierActiveEntry>>
  >()
  /**
   * A set of currently active modifiers, which are being parsed.
   */
  activeModifiers = new Set<ModifierActiveEntry>()
  /** A set of all modifier string values loaded from vlt.json */
  modifierNames = new Set<string>()
  /**
   * Partial entries that matched the same dependency as the entry
   * {@link GraphModifier.tryNewDependency} returned, advanced along
   * with it by {@link GraphModifier.updateActiveEntry}.
   */
  #companions = new WeakMap<
    ModifierActiveEntry,
    ModifierActiveEntry[]
  >()
  /** Spec options used when expanding `:workspace` targets */
  #options: SpecOptions = {}
  /** `<importer> > :workspace` modifiers, expanded once a graph is known */
  #workspaceTargets: { query: string; value: string }[] = []
  /** Graphs whose workspaces were already expanded */
  #expandedGraphs = new WeakSet<Graph>()
  /** Workspace names already expanded */
  #expandedNames = new Set<string>()

  constructor(options: SpecOptions) {
    this.load(options)
  }

  /**
   * Load the modifiers definitions from vlt.json,
   * converting the result into a GraphModifierConfigObject
   */
  get config(): GraphModifierConfigObject {
    if (this.#config) return this.#config
    return (this.#config = load('modifiers', assertModifiers) ?? {})
  }

  /**
   * Whether a modifier governs the direct `importer -> spec.name` edge,
   * i.e. whether its value comes from config rather than from the
   * manifest that declares it. Only a breadcrumb whose whole scope is
   * that edge counts, and only if its qualifier accepts the spec:
   * `:root > #a > #b` names b but governs an edge under a, and
   * `#b:semver(^1)` leaves a `^2` edge alone, so in both cases the
   * root's own b edge is still the manifest's to validate and heal.
   */
  targetsImporterEdge(importer: Node, spec: Spec) {
    return !!this.importerEdgeModifier(importer, spec)
  }

  /**
   * The modifier governing the direct `importer -> spec.name` edge, see
   * {@link GraphModifier.targetsImporterEdge}. The most specific one
   * wins, same as during the graph build. Without a graph node,
   * `<importer> > :workspace` modifiers only cover the names given to
   * {@link GraphModifier.expandWorkspaceNames}.
   */
  importerEdgeModifier(
    importer: Node | Pick<Node, 'importer' | 'mainImporter'>,
    spec: Spec,
  ): ModifierEntry | undefined {
    if ('graph' in importer) this.#expandWorkspaceTargets(importer)
    const found: ModifierEntry[] = []
    for (const mod of this.#modifiers) {
      const { last } = mod.breadcrumb
      if (last.name !== spec.name) continue
      // a qualifier that rejects the spec means the modifier never
      // applies to this edge, so it stays the manifest's to validate
      if (!matchesQualifier(last, spec)) continue
      const { prev } = last
      // a lone `#b` matches an edge to b anywhere, importers included
      if (!prev || (!prev.prev && matchesImporter(prev, importer))) {
        found.push(mod)
      }
    }
    const [best] = specificitySort(found.map(m => m.breadcrumb))
    return found.find(m => m.breadcrumb === best)
  }

  /**
   * Selector of the modifier that wins the direct `importer -> spec.name`
   * edge, if it removes it (value `-`). Same pick as tryNewDependency:
   * complete entries whose qualifier accepts the spec, highest
   * specificity, importer-anchored before lone on ties.
   */
  removesImporterEdge(
    importer: Pick<Node, 'importer' | 'mainImporter'>,
    spec: Spec,
  ): string | undefined {
    const anchored: ModifierEntry[] = []
    const lone: ModifierEntry[] = []
    for (const mod of this.#modifiers) {
      const { last } = mod.breadcrumb
      if (last.name !== spec.name || !matchesQualifier(last, spec))
        continue
      const { prev } = last
      if (!prev) lone.push(mod)
      else if (!prev.prev && matchesImporter(prev, importer))
        anchored.push(mod)
    }
    const all = [...anchored, ...lone]
    const [winner] = specificitySort(all.map(m => m.breadcrumb))
    const mod = all.find(m => m.breadcrumb === winner)
    return mod?.value === '-' ? mod.query : undefined
  }

  /**
   * Whether any `-` modifier targets an edge named `name`, anywhere in
   * the graph.
   */
  removesEdge(name: string): boolean {
    for (const mod of this.#edgeModifiers) {
      if (mod.value === '-' && mod.breadcrumb.last.name === name)
        return true
    }
    return false
  }

  /**
   * Loads the modifiers defined in `vlt.json` into memory.
   */
  load(options: SpecOptions) {
    this.#options = options
    for (const [key, value] of Object.entries(this.config)) {
      // a blank value would parse as `*` and float every matching edge
      if (!value.trim()) {
        throw modifierError(
          JSON.stringify({ [key]: value }),
          VALUE_WANTED,
        )
      }
      this.modifierNames.add(key)
      let workspaceTarget = false
      const breadcrumbs = orThrow(
        () => parseBreadcrumbs(key),
        JSON.stringify(key),
        KEY_WANTED,
      )
      // each selector of a list, e.g. `#a > #b, #c`, is its own entry
      // under the same key, as each one matches in a query
      for (const breadcrumb of breadcrumbs) {
        const name = breadcrumb.last.name
        if (!name) {
          // `<importer> > :workspace` names no package up front, it is
          // expanded into one entry per workspace once a graph is known
          if (isWorkspaceTarget(breadcrumb.last)) {
            workspaceTarget = true
            continue
          }
          throw modifierError(
            JSON.stringify(key),
            'a selector ending in #<name>, or :root, :project or :workspace followed by > :workspace',
          )
        }
        let mod: ModifierEntry
        if (typeof value === 'string') {
          mod = {
            breadcrumb,
            query: key,
            refs: new Set(),
            spec: orThrow(
              () => Spec.parse(name, value, options),
              JSON.stringify({ [key]: value }),
              VALUE_WANTED,
            ),
            type: 'edge',
            value,
          } satisfies EdgeModifierEntry
          this.#edgeModifiers.add(mod)
          /* c8 ignore start - TODO */
        } else {
          const manifest = asNormalizedManifest(
            normalizeManifest(value),
          )
          mod = {
            breadcrumb,
            query: key,
            manifest,
            refs: new Set(),
            type: 'node',
            value: manifest,
          } satisfies NodeModifierEntry
          this.#nodeModifiers.add(mod)
        }
        /* c8 ignore end */
        this.#register(mod)
      }
      if (workspaceTarget) {
        this.#workspaceTargets.push({ query: key, value })
      }
    }
  }

  /**
   * Adds a modifier entry to the set of known modifiers.
   */
  #register(mod: ModifierEntry) {
    this.#modifiers.add(mod)
    // if the breadcrumb starts with a non-importer id, then add it
    // to the map of initial entries, so that we can use it to match
    const { name, importer } = mod.breadcrumb.first
    if (name && !importer) {
      const initialSet = this.#initialEntries.get(name) ?? new Set()
      initialSet.add(mod)
      this.#initialEntries.set(name, initialSet)
    }
  }

  /**
   * Expands `<importer> > :workspace` modifiers into one
   * `<importer> > #<name>` entry per named workspace of the node's graph.
   */
  #expandWorkspaceTargets(node: Node) {
    if (!this.#workspaceTargets.length) return
    const { graph } = node
    if (this.#expandedGraphs.has(graph)) return
    this.#expandedGraphs.add(graph)
    for (const importer of graph.importers) {
      // nameless workspaces are named after their folder, never link those
      const name = importer.manifest?.name
      if (importer.mainImporter || !name) continue
      this.#expandWorkspaceName(name)
    }
  }

  /**
   * Expands `<importer> > :workspace` modifiers for these workspace
   * names, for callers that read importer edges before there is a
   * graph, see {@link GraphModifier.importerEdgeModifier}.
   */
  expandWorkspaceNames(names: Iterable<string>) {
    for (const name of names) this.#expandWorkspaceName(name)
  }

  #expandWorkspaceName(name: string) {
    if (this.#expandedNames.has(name)) return
    this.#expandedNames.add(name)
    for (const { query, value } of this.#workspaceTargets) {
      // fresh breadcrumbs per name: items are a linked list and the
      // active entry maps key on the last item's name
      for (const breadcrumb of parseBreadcrumbs(query)) {
        // named selectors of the same list were loaded up front
        if (breadcrumb.last.name) continue
        breadcrumb.last.name = name
        const mod: EdgeModifierEntry = {
          breadcrumb,
          query,
          refs: new Set(),
          spec: orThrow(
            () => Spec.parse(name, value, this.#options),
            JSON.stringify({ [query]: value }),
            VALUE_WANTED,
          ),
          type: 'edge',
          value,
        }
        this.#edgeModifiers.add(mod)
        this.#register(mod)
      }
    }
  }

  /**
   * Try matching the provided node against the top-level selectors. In case
   * a match is found it will also register the active entry modifier and
   * update the active entry to the current importer node.
   */
  tryImporter(importer: Node) {
    this.#expandWorkspaceTargets(importer)
    for (const modifier of this.#modifiers) {
      // if the first item in the breadcrumb is an importer and it matches
      // any of the valid top-level selectors, then register the modifier
      if (matchesImporter(modifier.breadcrumb.first, importer)) {
        const active = this.newModifier(importer, modifier)
        const single = active.modifier.breadcrumb.single
        // only the importers will update the active entry right after
        // registering it since tryImporter doesn't try to match from
        // active dependencies
        if (!single) {
          this.updateActiveEntry(importer, active)
        }
      }
    }
  }

  /**
   * Try matching the provided node and spec to the current
   * active parsing modifier entries along with possible starting-level
   * modifiers.
   *
   * Entries whose qualifier rejects the spec are skipped. Of the rest,
   * the complete entry (breadcrumb at its last element) with the highest
   * specificity is returned, or the partial entry with the highest
   * specificity if no complete entry is found. The other partial entries
   * are advanced along with it by {@link GraphModifier.updateActiveEntry},
   * so modifiers sharing a path each reach their own target.
   * Returns `undefined` if no matching entry is found.
   *
   * This method works with the assumption that it's going to be called
   * during a graph traversal, such that any ascendent has been checked
   * and the active modifier entry state has been updated in the previous
   * iteration.
   */
  tryNewDependency(
    from: Node,
    spec: Spec,
  ): ModifierActiveEntry | undefined {
    const { name } = spec
    // here we use a map instead of a set so that we can associate each
    // modifier active entry with its breadcrumb so that it's easier to
    // pick the correct entry when we sort breadcrbumbs by specificity
    const all = new Map<
      ModifierBreadcrumb | undefined,
      ModifierActiveEntry
    >()
    for (const modifier of this.#modifiers) {
      // if an active entry is found then returns that
      const entry = this.#activeEntries
        .get(modifier)
        ?.get(name)
        ?.get(from)
      if (entry) {
        all.set(entry.modifier.breadcrumb, entry)
      }
    }
    // matches the name against the initial entries, this will make it so
    // that modifier queries that start with a name (e.g: #a > #b) can
    // match at any point of the graph traversal
    const initialSet =
      this.#initialEntries.get(name) ?? new Set<ModifierEntry>()
    for (const initial of initialSet) {
      const initialEntry =
        /* c8 ignore next - difficult to test branch */
        this.#activeEntries.get(initial)?.get(name)?.get(from) ??
        this.newModifier(from, initial)
      all.set(initialEntry.modifier.breadcrumb, initialEntry)
    }
    const arr = [...all.values()]
    // deregister completed entries
    for (const entry of arr) {
      if (isComplete(entry)) this.deregisterModifier(entry.modifier)
    }
    // entries whose pseudo selector comparators reject the spec stop here
    const matching = arr.filter(i =>
      matchesQualifier(i.interactiveBreadcrumb.current, spec),
    )
    // complete entries all end on this edge, so the most specific one
    // wins it; partial entries end further down, so all of them go on
    const complete = matching.filter(isComplete)
    const partial = matching.filter(i => !isComplete(i))
    const lead = all.get(
      specificitySort(
        (complete.length ? complete : partial).map(
          i => i.modifier.breadcrumb,
        ),
      )[0],
    )
    if (lead) {
      this.#companions.set(
        lead,
        partial.filter(i => i !== lead),
      )
    }
    return lead
  }

  /**
   * Returns the set of {@link ModifierActiveEntry} instances that matches
   * the provided {@link Dependency} specs for a given node.
   *
   * This method is mostly a helper to {@link GraphModifier.tryNewDependency}
   * that handles the registered modifiers traversal lookup.
   */
  tryDependencies(
    from: Node,
    dependencies: Dependency[] | Edge[],
  ): Map<string, ModifierActiveEntry> {
    const modifierRefs = new Map<string, ModifierActiveEntry>()
    for (const { spec } of dependencies) {
      const active = this.tryNewDependency(from, spec)
      if (active) {
        modifierRefs.set(spec.name, active)
      }
    }
    return modifierRefs
  }

  /**
   * Updates an active entry state keeping track of items in the multi-level
   * active entries map. If the current breadcrumb state shows there's no more
   * items left, then we deregister the modifier. Partial entries that
   * matched the same dependency in {@link GraphModifier.tryNewDependency}
   * are updated along with it.
   */
  updateActiveEntry(from: Node, active: ModifierActiveEntry): void {
    for (const companion of this.#companions.get(active) ?? []) {
      this.#advance(from, companion)
    }
    this.#companions.delete(active)
    this.#advance(from, active)
  }

  #advance(from: Node, active: ModifierActiveEntry): void {
    const { modifier } = active
    const interactiveBreadcrumb = active.interactiveBreadcrumb.next()
    const name = interactiveBreadcrumb.current?.name

    // if there's no name, or we're done parsing then we
    // deregister the modifier instead of updating the entry
    if (interactiveBreadcrumb.done || !name) {
      this.deregisterModifier(modifier)
      return
    }

    // register the active modifier
    this.activeModifiers.add(active)
    active.modifier.refs.add({ from, name })

    // optionally read or create the nested maps
    const nameMap =
      this.#activeEntries.get(modifier) ??
      new Map<string, Map<Node, ModifierActiveEntry>>()
    this.#activeEntries.set(modifier, nameMap)
    const nodeMap =
      nameMap.get(name) ?? new Map<Node, ModifierActiveEntry>()
    nameMap.set(name, nodeMap)

    // sets the active entry in the map
    nodeMap.set(from, active)
  }

  /**
   * Creates a new active modifier.
   */
  newModifier(
    from: Node,
    modifier: ModifierEntry,
  ): ModifierActiveEntry {
    return {
      modifier,
      interactiveBreadcrumb: modifier.breadcrumb.interactive(),
      originalFrom: from,
    }
  }

  /**
   * Removes a previously registered modifier from the active entries.
   */
  deregisterModifier(modifier: ModifierEntry): void {
    for (const { from, name } of modifier.refs) {
      const nodeMap = this.#activeEntries.get(modifier)?.get(name)
      if (nodeMap) {
        // if an entry is found, we remove it from the active set
        const entry = nodeMap.get(from)
        if (entry) {
          this.activeModifiers.delete(entry)
        }
        // then we remove the entry from the map
        nodeMap.delete(from)
        // if the map is empty, we remove it from the active entries map
        if (!nodeMap.size) {
          this.#activeEntries.get(modifier)?.delete(name)
        }
      }
    }
  }

  /**
   * Operates in previously registered nodes and edges in order to put
   * back in place any of the original edges that were referenced to in
   * active (ongoing) breadcrumb parsing entries that were never completed.
   *
   * This method can be used to easily rollback any pending operations
   * once the graph traversal is done.
   */
  rollbackActiveEntries(): void {
    for (const modifier of this.activeModifiers) {
      // if the modifier has an original edge, we can put it back in place
      if (modifier.originalEdge) {
        modifier.originalFrom.edgesOut.set(
          modifier.originalEdge.spec.name,
          modifier.originalEdge,
        )
      }
      // then we deregister the modifier
      this.deregisterModifier(modifier.modifier)
    }
  }

  /**
   * Convenience method to instantiate and load in one call.
   * Returns undefined if the project does not have a vlt.json file,
   * otherwise returns the loaded Modifiers instance.
   */
  static maybeLoad(options: SpecOptions) {
    const config = load('modifiers', assertModifiers)
    if (!config) return
    return new GraphModifier(options)
  }

  /**
   * Convenience method to instantiate and load in one call.
   * Throws if called on a directory that does not have a vlt.json file.
   */
  static load(options: SpecOptions) {
    return new GraphModifier(options)
  }
}
