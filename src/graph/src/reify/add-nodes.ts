import type { PackageInfoClient } from '@vltpkg/package-info'
import type { RollbackRemove } from '@vltpkg/rollback-remove'
import type { SpecOptions } from '@vltpkg/spec'
import { existsSync } from 'node:fs'
import type { PathScurry } from 'path-scurry'
import type { Diff } from '../diff.ts'
import { extractNode } from './extract-node.ts'

export const addNodes = (
  diff: Diff,
  scurry: PathScurry,
  remover: RollbackRemove,
  options: SpecOptions,
  packageInfo: PackageInfoClient,
): (() => Promise<unknown>)[] => {
  const actions: (() => Promise<unknown>)[] = []
  // no store dir yet: no target can be in the way. Not scurry's
  // lstat, which may answer from a stale cache.
  const fresh = !existsSync(scurry.resolve('node_modules/.vlt'))
  // fetch and extract all the nodes, removing any in the way
  for (const node of diff.nodes.add) {
    // if it's not in the store, we don't have to extract it, because
    // we're just linking to a location that already exists.
    if (!node.inVltStore()) continue

    // skip nodes that have already been extracted
    if (node.extracted) continue

    actions.push(() =>
      extractNode(
        node,
        scurry,
        remover,
        options,
        packageInfo,
        diff,
        fresh,
      ),
    )
  }
  return actions
}
