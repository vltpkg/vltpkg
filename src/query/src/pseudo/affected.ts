import { error } from '@vltpkg/error-cause'
import type { NodeLike } from '@vltpkg/types'
import { packageHasChanges, parseCommitish } from './diff.ts'
import { removeDanglingEdges, removeNode } from './helpers.ts'
import type { ParserState } from '../types.ts'

/**
 * :affected(<commitish>) Pseudo-Selector, matches the packages that
 * changed since the specified commitish reference, and every package
 * that depends on one of them, at any depth.
 *
 * A package changed when one of these is true:
 * - Its files changed, as `:diff(<commitish>)` reports.
 * - The lockfile at the commitish does not have it.
 * - The lockfile at the commitish resolves one of its dependencies
 *   differently.
 *
 * Requires a `diffFiles` and a `diffLockfile` provider to be set on
 * the {@link ParserState}. When `diffLockfile` returns `undefined`
 * there is no lockfile to compare with, and only file changes count.
 *
 * When called with no argument, defaults to HEAD (uncommitted changes).
 *
 * Examples:
 * - :affected() — affected by uncommitted changes
 * - :affected(main...HEAD) — affected by the changes of this branch
 * - :workspace:affected(HEAD~1) — workspaces affected by the last commit
 */
export const affected = async (state: ParserState) => {
  const commitish = parseCommitish(state, 'affected')

  if (!state.diffFiles || !state.diffLockfile) {
    throw error(
      'The :affected() selector requires diffFiles and diffLockfile providers',
    )
  }

  const changedFiles = state.diffFiles(commitish)
  const changedIDs = await state.diffLockfile(commitish)

  // This reads the whole graph and not only the current selection.
  // A changed package that the selection left out still affects the
  // packages in the selection that depend on it.
  const affectedNodes = new Set<NodeLike>()
  for (const node of state.initial.nodes) {
    if (
      changedIDs?.has(node.id) ||
      (node.location !== undefined &&
        packageHasChanges(changedFiles, node.location))
    ) {
      affectedNodes.add(node)
    }
  }

  // A Set also visits the entries that are added while it is being
  // iterated, so this loop walks up to every dependent.
  for (const node of affectedNodes) {
    for (const edge of node.edgesIn) {
      affectedNodes.add(edge.from)
    }
  }

  for (const node of state.partial.nodes) {
    if (!affectedNodes.has(node)) {
      removeNode(state, node)
    }
  }

  removeDanglingEdges(state)

  return state
}
