import { graphStep } from '@vltpkg/output'
import { mark } from '@vltpkg/output/trace'
import type { PackageInfoClient } from '@vltpkg/package-info'
import type { RollbackRemove } from '@vltpkg/rollback-remove'
import { availableParallelism } from 'node:os'
import { callLimit } from 'promise-call-limit'
import type { DepID } from '@vltpkg/dep-id'
import type { LoadOptions } from '../actual/load.ts'
import { load as loadActual } from '../actual/load.ts'
import type {
  AddImportersDependenciesMap,
  RemoveImportersDependenciesMap,
} from '../dependencies.ts'
import { Diff } from '../diff.ts'
import type { Graph } from '../graph.ts'
import type { GraphModifier } from '../modifiers.ts'
import {
  lockfileData,
  saveData,
  saveHidden,
} from '../lockfile/save.ts'
import { addEdges } from './add-edges.ts'
import { addNodes } from './add-nodes.ts'
import { build } from './build.ts'
import { deleteEdges } from './delete-edges.ts'
import { relinkBins } from './relink-bins.ts'
import {
  carryBuildState,
  checkNeededBuild,
} from './check-needed-build.ts'
import { deleteNodes } from './delete-nodes.ts'
import { internalHoist } from './internal-hoist.ts'
import { pruneUnsupportedOptional } from './optional-fail.ts'
import { rollback } from './rollback.ts'
import { updatePackageJson } from './update-importers-package-json.ts'
import { copyFileSync } from 'node:fs'
import { binChmodAll } from './bin-chmod.ts'
import { filterNodesByQuery } from '../filter-nodes-by-query.ts'
import { removeInstallState } from '../install-state.ts'
import type { InstallState } from '../install-state.ts'

// How many extractions reify has in flight at once. An extraction is a
// download followed by an unpack, so this also bounds the downloaded
// tarballs held in memory. Raising it to 64 to match the registry
// client's connection floor was measured slower on 4 vCPUs (svelte -9%,
// next -4% from a lockfile with the cap at 24): more downloads in flight
// only lengthen the queue in front of the unpack workers.
const limit = Math.max(availableParallelism() - 1, 1) * 8

// - [ ] depid's with peer resolutions
// - [ ] depid shortening

export type ReifyOptions = LoadOptions & {
  add?: AddImportersDependenciesMap
  allowScripts: string
  remove?: RemoveImportersDependenciesMap
  graph: Graph
  actual?: Graph
  packageInfo: PackageInfoClient
  modifiers?: GraphModifier
  remover: RollbackRemove
  update?: boolean
  saveExact?: boolean
  savePrefix?: string
  /** store dirs of these nodes are never removed, eg the running vlt */
  keepNodes?: ReadonlySet<DepID>
  /** records the tree for the next install's up-to-date check */
  installState?: InstallState
}

export type ReifyResult = {
  /**
   * The diff object that was used to reify the project.
   */
  diff: Diff
  /**
   * Optional queue of DepIDs that requires building (running lifecycle scripts
   * and binary linking) after the reification is complete.
   */
  buildQueue?: DepID[]
}

/**
 * Make the current project match the supplied graph.
 */
export const reify = async (
  options: ReifyOptions,
): Promise<ReifyResult> => {
  const done = graphStep('reify')

  const { graph, scurry, remover } = options

  const actual =
    options.actual ??
    loadActual({
      ...options,
      loadManifests: true,
    })

  const diff = new Diff(actual, graph)
  carryBuildState(diff)

  // normalise importer edge specs and compute the package.json changes
  // before deciding whether anything needs reifying: an add whose target
  // is already in place has no node diff but still has a saved value to
  // persist. `Diff` compares edge targets only, so the rewrite is safe
  // after it was built.
  const saveImportersPackageJson =
    /* c8 ignore next */
    (
      options.add?.modifiedDependencies ||
      options.remove?.modifiedDependencies
    ) ?
      updatePackageJson({
        add: options.add,
        remove: options.remove,
        graph,
        packageJson: options.packageJson,
        saveExact: options.saveExact,
        savePrefix: options.savePrefix,
        modifiers: options.modifiers,
      })
    : undefined

  const noModifiedDependencies =
    !options.add?.modifiedDependencies &&
    !options.remove?.modifiedDependencies
  // Skip optional-only diffs only after a prior reify wrote lockfiles.
  // Otherwise a first install of an optional-only tree would never extract.
  const hasLockfiles =
    !!scurry.lstatSync('vlt-lock.json') &&
    !!scurry.lstatSync('node_modules/.vlt-lock.json')
  // a removal is never optional-only: deleting is what reify is for
  const skipOptionalOnly =
    noModifiedDependencies &&
    diff.optionalOnly &&
    !diff.nodes.delete.size &&
    !diff.edges.delete.size
  const skippable =
    skipOptionalOnly && !options.update && hasLockfiles
  const res: ReifyResult = { diff }
  if (!diff.hasChanges() || skippable) {
    // Even when there are no changes to reify, ensure lockfiles
    // exist on disk. This handles the case where a project has no
    // dependencies (or only workspace importers) but still needs
    // lockfiles written on the first install. A stale flag means
    // lockfile data changed w/o a node diff (edge spec/type, options,
    // dev/optional flags), which the lockfiles have to carry.
    if (!hasLockfiles || graph.lockfileStale) {
      // with no diff at all the ideal graph is the actual graph, so the
      // hidden lockfile can be written from it; an optional-only diff
      // being skipped may only refresh the main lockfile
      if (!hasLockfiles || !diff.hasChanges()) saveHidden(options)
      const lfData = lockfileData(options)
      saveData(lfData, scurry.resolve('vlt-lock.json'), false)
    }
    saveImportersPackageJson?.()
    // Even with no reify changes, report nodes that still need building.
    // Build state is persisted in the hidden lockfile and loaded into the
    // actual graph, so check there for pending builds.
    const pending = [...actual.nodes.values()]
      .filter(n => n.buildState === 'needed')
      .map(n => n.id)
    if (pending.length) {
      res.buildQueue = pending
    }
    options.installState?.saveNoop(diff, pending)

    done()
    return res
  }

  let success = false
  try {
    const { buildQueue } = await reify_(
      options,
      diff,
      remover,
      saveImportersPackageJson,
    )
    remover.confirm()
    success = true
    res.buildQueue = buildQueue
    options.installState?.save(graph)
  } finally {
    // Free the placement worker threads now that placement is done. A
    // failure here must not hide the install's own error or skip the
    // rollback below.
    await options.packageInfo.closeTarPool().catch(() => {})
    /* c8 ignore start */
    if (!success) {
      await rollback(remover, diff, scurry).catch(() => {})
    }
    /* c8 ignore stop */
  }

  done()

  return res
}

const reify_ = async (
  options: ReifyOptions,
  diff: Diff,
  remover: RollbackRemove,
  saveImportersPackageJson?: () => void,
): Promise<Omit<ReifyResult, 'diff'>> => {
  const res: Omit<ReifyResult, 'diff'> = {}
  const { packageInfo, packageJson, scurry, allowScripts } = options

  // the tree is about to change
  removeInstallState(options.projectRoot)

  // start the link workers of an install that links many packages from
  // the global store, so they boot during the lockfile work below
  await packageInfo.warmLinkPool(diff.nodes.add)

  // before anything else happens, grab the ideal tree as it was resolved
  // so that we can store it in the lockfile. We do this here so that
  // any failed/removed optional deps are not reflected in the lockfile
  // data as it is saved.
  const lfData = lockfileData(options)

  // unsupported optional deps are dropped only after that, so the
  // lockfile keeps them for other platforms
  pruneUnsupportedOptional(diff)

  // start the unpack workers now that the set of packages to place is
  // final (the pruned optionals would otherwise inflate it past the
  // pool's minimum), so they boot while the first packages are fetched
  // rather than on the critical path of the first unpack. It never
  // rejects, so there is nothing to await.
  void packageInfo.warmTarPool(diff.nodes.add)

  const actions: (() => Promise<unknown>)[] = addNodes(
    diff,
    scurry,
    remover,
    options,
    packageInfo,
  ).concat(deleteEdges(diff, scurry, remover))

  // need to wait, so that the nodes exist to link to
  mark('reify:extract', { jobs: actions.length, limit })
  if (actions.length) await callLimit(actions, { limit })
  // no tarball work follows: free the placement threads now. reify()
  // closes them again on the way out, for the failure paths.
  void packageInfo.closeTarPool().catch(() => {})

  // create all node_modules symlinks, and link bins to nm/.bin
  const edgeActions = addEdges(diff, scurry, remover)
  mark('reify:edges', { jobs: edgeActions.length })
  if (edgeActions.length) await callLimit(edgeActions, { limit })

  // link bins that deleted edges removed but other deps still declare
  const binActions = relinkBins(diff, scurry, remover)
  if (binActions.length) await callLimit(binActions, { limit })

  mark('reify:hoist')
  await internalHoist(diff.to, options, remover)

  // looks up all nodes setting buildState = 'needed'
  // on nodes that require building
  checkNeededBuild({
    diff,
    scurry,
    packageJson,
    modifiers: options.modifiers,
  })

  // Filter nodes allowed to run scripts if allowScripts query is provided
  const allowScriptsNodes = await filterNodesByQuery(
    diff.to,
    allowScripts,
  )

  // ensure that all added bins are chmod +x
  mark('reify:chmod')
  await binChmodAll(diff.nodes.add, scurry)

  // run install lifecycle scripts and link any binary files
  mark('reify:scripts')
  await build(diff, packageJson, scurry, allowScriptsNodes)

  // set the buildQueue on the result object containing
  // an array with all the ids of nodes that need building
  res.buildQueue = [...diff.to.nodes.values()]
    .filter(node => node.buildState === 'needed')
    .map(node => node.id)

  // if we had to change the actual graph along the way,
  // make sure we do not leave behind any unreachable nodes
  // TODO: add tests to cover this
  /* c8 ignore start */
  if (diff.hadOptionalFailures) {
    for (const node of options.graph.gc().values()) {
      diff.nodes.add.delete(node)
      diff.nodes.delete.add(node)
    }
  }
  /* c8 ignore stop */

  // delete garbage from the store, before the hidden lockfile says the
  // tree is in place
  const rmActions: Promise<unknown>[] = deleteNodes(
    diff,
    remover,
    scurry,
    options.keepNodes,
  )
  mark('reify:delete', { jobs: rmActions.length })
  if (rmActions.length) await Promise.all(rmActions)

  mark('reify:lockfile')
  const hidden = saveHidden(options)

  // updates package.json files if anything was added / removed
  saveImportersPackageJson?.()

  // an integrity first learned while extracting -- a git or remote dep,
  // or a registry tarball verified against the digest the registry sent
  // with it -- was not known when lfData was captured above. pin it, so
  // the next install checks the same bytes.
  for (const node of diff.nodes.add) {
    const lfNode = lfData.nodes[node.id]
    if (lfNode && node.integrity && !lfNode[2]) {
      lfNode[2] = node.integrity
    }
  }

  // write the ideal graph data to the lockfile
  const written = saveData(
    lfData,
    scurry.resolve('vlt-lock.json'),
    false,
  )
  options.installState?.setReplay(
    options.graph,
    lfData,
    hidden,
    written,
  )

  // update the store config reference if a config file was used
  if (scurry.lstatSync('vlt.json')) {
    copyFileSync(
      scurry.resolve('vlt.json'),
      scurry.resolve('node_modules/.vlt/vlt.json'),
    )
  }

  // returns the result object
  return res
}
