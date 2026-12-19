import { cmdShimIfExists } from '@vltpkg/cmd-shim'
import type { RollbackRemove } from '@vltpkg/rollback-remove'
import { symlinkSync } from 'node:fs'
import type { symlink } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import type { PathBase, PathScurry } from 'path-scurry'
import type { Edge } from '../edge.ts'
import type { Node } from '../node.ts'
import { symlinkSyncMkdirp } from './symlink-sync.ts'

const clobberSymlink = async (
  target: string,
  link: string,
  remover: RollbackRemove,
  type: symlink.Type = 'file',
) => {
  // On Windows, directory symlinks require elevated privileges.
  // Use junctions instead, which work without special permissions.
  // Junctions require absolute target paths, so resolve relative targets.
  const symlinkType: symlink.Type =
    type === 'dir' && process.platform === 'win32' ? 'junction' : type
  const symlinkTarget =
    symlinkType === 'junction' ?
      resolve(dirname(link), target)
    : target
  try {
    symlinkSyncMkdirp(symlinkTarget, link, symlinkType)
  } catch (er) {
    /* c8 ignore start */
    if ((er as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw er
    }
    /* c8 ignore stop */

    // if the symlink exists, remove it
    await remover.rm(link)

    try {
      // then try to create it again
      symlinkSync(symlinkTarget, link, symlinkType)
      /* c8 ignore start */
    } catch (er) {
      // if the symlink still exists, then multiple paths could be writing to it
      // so now just ignore that error. See https://github.com/vltpkg/vltpkg/issues/797
      if ((er as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw er
      }
    }
    /* c8 ignore stop */
  }
}

/**
 * `relative(dirname(nm + sep + name), toLoc)` built as a string, for a link
 * from the root's or a store package's node_modules to a store package.
 * Only on a case-sensitive scurry, like Node#storePath: both paths are then
 * normalized and ids are single path segments, so these are the bytes
 * path.relative would return. Anything else returns undefined.
 */
const storeTarget = (
  from: Node,
  to: Node,
  name: string,
  nm: string,
  toLoc: string,
  cwd: PathBase,
): string | undefined => {
  if (cwd.nocase) return
  const { sep } = cwd
  const tail =
    to.id + sep + 'node_modules' + sep + to.name.replace('/', sep)
  if (!toLoc.endsWith(sep + tail)) return
  const dir = toLoc.slice(0, -tail.length)
  const up = name.includes('/') ? '..' + sep : ''
  if (dir === nm + sep + '.vlt' + sep) return up + '.vlt' + sep + tail
  if (
    from.id !== to.id &&
    nm === dir + from.id + sep + 'node_modules'
  ) {
    return '..' + sep + '..' + sep + up + tail
  }
}

/**
 * reify an edge into a node_modules folder, with bins linked
 * this does NOT chmod the bins to 0o777, because they might not exist
 * until scripts are run, in the case of non-store deps like workspaces
 */
export const addEdge = async (
  edge: Edge,
  scurry: PathScurry,
  remover: RollbackRemove,
  bins?: Record<string, string>,
) => {
  if (!edge.to) return
  const { sep } = scurry.cwd
  const nm = edge.from.nodeModules(scurry)
  const binRoot = nm + sep + '.bin'
  const path = nm + sep + edge.spec.name.replace('/', sep)
  const promises: Promise<unknown>[] = []
  const toLoc = edge.to.resolvedLocation(scurry)
  const target =
    storeTarget(
      edge.from,
      edge.to,
      edge.spec.name,
      nm,
      toLoc,
      scurry.cwd,
    ) ?? relative(dirname(path), toLoc)

  // can only parallelize this on posix, because the win32 shims
  // need to know that they will exist before being created.
  const p = clobberSymlink(target, path, remover, 'dir')
  if (process.platform === 'win32') await p
  else promises.push(p)

  if (bins) {
    for (const [key, val] of Object.entries(bins)) {
      promises.push(linkBin(path, binRoot, key, val, remover))
    }
  }
  if (promises.length) await Promise.all(promises)
}

/**
 * link the `key` bin of the package at `path` into `binRoot`
 */
export const linkBin = (
  path: string,
  binRoot: string,
  key: string,
  val: string,
  remover: RollbackRemove,
) => {
  const link = resolve(binRoot, key)
  const absTarget = resolve(path, val)
  const target = relative(binRoot, absTarget)
  // TODO: bash/cmd/ps1 shims on Windows
  return process.platform === 'win32' ?
      cmdShimIfExists(absTarget, link, remover)
    : clobberSymlink(target, link, remover)
}
