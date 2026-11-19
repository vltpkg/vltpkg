import { longDependencyTypes } from '@vltpkg/types'
import type { DependencyTypeLong } from '@vltpkg/types'
import {
  shorten,
  asDependency,
  asDependencySpecError,
  shouldInstallDepType,
} from '../dependencies.ts'
import type {
  AddImportersDependenciesMap,
  Dependency,
  RemoveImportersDependenciesMap,
} from '../dependencies.ts'
import { removeSatisfiedSpecs } from './remove-satisfied-specs.ts'
import type {
  BuildIdealAddOptions,
  BuildIdealFromGraphOptions,
  BuildIdealRemoveOptions,
  TransientAddMap,
  TransientRemoveMap,
} from './types.ts'
import type { Edge } from '../edge.ts'
import type { Node } from '../node.ts'
import type { Graph } from '../graph.ts'
import type { DepID } from '@vltpkg/dep-id'
import { Spec } from '@vltpkg/spec'
import type { SpecOptions } from '@vltpkg/spec'
import type { PackageJson } from '@vltpkg/package-json'
import type { PathScurry } from 'path-scurry'
import type { GraphModifier } from '../modifiers.ts'

export type GetImporterSpecsOptions = BuildIdealAddOptions &
  BuildIdealFromGraphOptions &
  BuildIdealRemoveOptions &
  SpecOptions & {
    scurry: PathScurry
    packageJson: PackageJson
    modifiers?: GraphModifier
  }

const hasDepName = (importer: Node, edge: Edge): boolean => {
  for (const depType of longDependencyTypes) {
    const listedDeps = importer.manifest?.[depType]
    if (listedDeps && Object.hasOwn(listedDeps, edge.name))
      return true
  }
  return false
}

class AddImportersDependenciesMapImpl
  extends Map
  implements AddImportersDependenciesMap
{
  modifiedDependencies = false
}

class RemoveImportersDependenciesMapImpl
  extends Map
  implements RemoveImportersDependenciesMap
{
  modifiedDependencies = false
}

/**
 * Given a {@link Graph} and a list of {@link Dependency}, merges the
 * dependencies info found in the graph importers and returns the add & remove
 * results as a Map in which keys are {@link DepID} of each importer node.
 */
export const getImporterSpecs = (
  options: GetImporterSpecsOptions,
) => {
  const { add, graph, remove } = options
  const addResult: AddImportersDependenciesMap =
    new AddImportersDependenciesMapImpl()
  const removeResult: RemoveImportersDependenciesMap =
    new RemoveImportersDependenciesMapImpl()
  // importer edges a `-` modifier now removes, package.json keeps them
  const removedEdges = new Set<Edge>()

  // traverse the list of importers in the starting graph
  for (const importer of graph.importers) {
    // uses a Map keying to the spec.name in order to easily make sure there's
    // only a single dependency entry for a given dependency for each importer
    const addDeps = new Map<string, Dependency>()
    const removeDeps = new Set<string>()
    // if an edge from the graph is not listed in the manifest,
    // add that edge to the list of dependencies to be removed
    for (const edge of importer.edgesOut.values()) {
      if (
        !hasDepName(importer, edge) &&
        !add.get(importer.id)?.has(edge.name)
      ) {
        removeDeps.add(edge.name)
        removeResult.modifiedDependencies = true
      }
    }
    // which declaration each name is placed with, same rule as
    // getRawDependencies: the last type listing it wins, except that a
    // peer entry for a name already listed elsewhere only constrains
    // the dependency, it is not its own dependency to place
    const declared = new Map<string, [DependencyTypeLong, string]>()
    for (const depType of longDependencyTypes) {
      const deps = Object.entries(importer.manifest?.[depType] ?? {})
      for (const [depName, depSpec] of deps) {
        if (depType === 'peerDependencies' && declared.has(depName)) {
          continue
        }
        declared.set(depName, [depType, depSpec])
      }
    }

    // if a dependency is listed in the manifest but not in the graph,
    // add that dependency to the list of dependencies to be added
    for (const [depName, [depType, depSpec]] of declared) {
      const edge = importer.edgesOut.get(depName)

      // skip if the edge exists and already uses the same spec and
      // type. dangling (MISSING) targets still need to be queued so
      // the ideal rebuild runs resetEdges() and places in traversal
      // order. checked before parsing: the text parsed fine when the
      // edge was loaded
      const type = shorten(depType, depName, importer.manifest)
      if (
        edge?.to &&
        edge.spec.bareSpec === depSpec &&
        edge.type === type
      ) {
        continue
      }

      let spec: Spec
      try {
        spec = Spec.parse(depName, depSpec, options)
      } catch (er) {
        throw asDependencySpecError(er, importer, type)
      }

      // a `-` modifier removes this dependency, nothing to place; an
      // edge from before (e.g. a qualifier now matching) has to go
      if (options.modifiers?.removesImporterEdge(importer, spec)) {
        if (edge) removedEdges.add(edge)
        continue
      }

      addDeps.set(depName, asDependency({ spec, type }))
    }
    addResult.set(importer.id, addDeps)
    removeResult.set(importer.id, removeDeps)
  }

  // Maps to store dependencies targeting non-importer nodes (e.g., nested folders)
  // These will be injected when the target node is placed in the graph
  const transientAdd = new Map() as TransientAddMap
  const transientRemove = new Map() as TransientRemoveMap

  // Traverse all nodes in the graph to find file type dependencies that are directories
  // and populate transientAdd/transientRemove with their manifest dependencies
  // Only process when scurry and packageJson are available
  for (const node of graph.nodes.values()) {
    // Skip importers as they're already handled above and also skip
    // any non-file type dependencies
    if (graph.importers.has(node) || !node.id.startsWith('file'))
      continue
    // link: targets are not managed, their manifest is not followed
    if (node.isLinkTarget()) continue
    // a tarball is extracted into the store, its manifest is not followed
    if (node.inVltStore()) continue

    // check if this is a file type dependency that is a directory
    const nodePath = options.scurry.cwd.resolve(node.location)
    const stat = nodePath.lstatSync()

    if (stat?.isDirectory()) {
      // load the manifest for this directory (throw if it does not exist)
      const manifest = options.packageJson.read(nodePath.fullpath())

      // should always set the manifest to the read manifest
      node.manifest = manifest

      // create a map of dependencies from the manifest
      const addDeps = new Map<string, Dependency>()

      // check for edges not in manifest (should be removed)
      const removeDeps = new Set<string>()
      for (const edge of node.edgesOut.values()) {
        if (
          !hasDepName(node, edge) &&
          !add.get(node.id)?.has(edge.name)
        ) {
          removeDeps.add(edge.name)
        }
      }

      // the deps placement installs for this node: no devDependencies
      // or bundled names, and a peer entry for a name declared elsewhere
      // only constrains that dependency
      const bundled = new Set(
        Array.isArray(manifest.bundleDependencies) ?
          manifest.bundleDependencies
        : [],
      )
      const declared = new Map<string, [DependencyTypeLong, string]>()
      for (const depType of longDependencyTypes) {
        if (!shouldInstallDepType(node, depType)) continue
        const deps = Object.entries(manifest[depType] ?? {})
        for (const [depName, depSpec] of deps) {
          if (
            bundled.has(depName) ||
            (depType === 'peerDependencies' && declared.has(depName))
          ) {
            continue
          }
          declared.set(depName, [depType, depSpec])
        }
      }

      // add the dependencies that are missing from the graph
      for (const [depName, [depType, depSpec]] of declared) {
        const edge = node.edgesOut.get(depName)
        const type = shorten(depType, depName, manifest)
        let spec: Spec
        try {
          spec = Spec.parse(depName, depSpec, options)
        } catch (er) {
          throw asDependencySpecError(er, node, type)
        }

        // skip if the edge exists and already uses the same parsed spec
        // (the lockfile saves an empty one as `*`), or a spec a modifier
        // set. dangling targets still need to be queued for the ideal
        // rebuild, except an optional peer nothing provides
        if (
          edge &&
          (edge.to?.modifier ||
            ((edge.spec.bareSpec || '*') === (spec.bareSpec || '*') &&
              (edge.to || edge.type === 'peerOptional')))
        ) {
          continue
        }

        // a lone `#name` modifier of `-` keeps it out of the graph
        if (
          !edge &&
          options.modifiers?.removesImporterEdge(node, spec)
        ) {
          continue
        }
        addDeps.set(depName, asDependency({ spec, type }))
      }

      // store in transientAdd if there are any dependencies
      if (addDeps.size > 0) {
        transientAdd.set(node.id, addDeps)
      }

      // store in transientRemove if there are any to remove
      if (removeDeps.size > 0) {
        transientRemove.set(node.id, removeDeps)
      }
    }
  }

  // merges any provided specs to add to the current found results
  for (const [id, addDeps] of add.entries()) {
    const deps = addResult.get(id)
    if (!deps) {
      // Not an importer - only store file-type deps for later injection
      if (id.startsWith('file')) {
        transientAdd.set(id, addDeps)
      }
      continue
    }
    for (const [name, dep] of addDeps.entries()) {
      deps.set(name, dep)
    }
  }

  // Merges results from user-provided `remove` option with any remove
  // results found from comparing the manifest with the loaded graph
  for (const [key, removeSet] of remove) {
    const importerRemoveItem = removeResult.get(key)
    if (importerRemoveItem) {
      for (const depName of removeSet) {
        importerRemoveItem.add(depName)
      }
    } else if (key.startsWith('file')) {
      // Not an importer - only store file-type deps in transientRemove
      const existing = transientRemove.get(key)
      if (existing) {
        for (const depName of removeSet) {
          existing.add(depName)
        }
      } else {
        transientRemove.set(key, new Set(removeSet))
      }
    }
  }

  // Removes any references to an importer that no longer has specs
  for (const [key, removeItem] of removeResult) {
    if (removeItem.size === 0) {
      removeResult.delete(key)
    }
  }

  // removes already satisfied dependencies from the dependencies list
  const staleSpecs = removeSatisfiedSpecs({
    add: addResult,
    graph,
    modifiers: options.modifiers,
  })

  // a name the caller asked for is left to appendNodes and reify's
  // package.json update: healing it here would put the request text in
  // the lockfile without ever touching package.json
  for (const edge of staleSpecs.keys()) {
    if (add.get(edge.from.id)?.has(edge.name)) {
      staleSpecs.delete(edge)
    }
  }

  // set the modifiedDependencies flag if any
  // of the importers have modified dependencies
  for (const addDeps of addResult.values()) {
    if (addDeps.size > 0) {
      addResult.modifiedDependencies = true
      break
    }
  }

  return {
    add: addResult,
    remove: removeResult,
    removedEdges,
    staleSpecs,
    transientAdd,
    transientRemove,
  }
}
