import { constants, gunzipSync } from 'node:zlib'
import { entriesSync, Header, Pax } from 'tar'

// compressed bytes to inflate: git archive needs ~200 for its first 1024
const gzipHead = 4096

const sha = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/

/**
 * The commit a `git archive` tarball was made from: the `comment` of
 * its leading pax global header. Takes a gzipped or raw tarball and
 * inflates only its head. `undefined` when there is none (eg an npm
 * tarball) or the data is not a tarball.
 */
export const gitArchiveCommit = (
  tarData: Buffer,
): string | undefined => {
  try {
    const buf =
      tarData[0] === 0x1f && tarData[1] === 0x8b ?
        gunzipSync(tarData.subarray(0, gzipHead), {
          finishFlush: constants.Z_SYNC_FLUSH,
        })
      : tarData
    const { cksumValid, type, size } = new Header(buf)
    if (!cksumValid || type !== 'GlobalExtendedHeader' || !size) {
      return
    }
    const { comment } = Pax.parseBytes(
      buf.subarray(512, 512 + size),
      undefined,
      true,
    )
    return comment && sha.test(comment) ? comment : undefined
  } catch {
    return undefined
  }
}

// a file in the tarball's root dir
const rootGitmodules = /^[^/]+\/\.gitmodules$/

/**
 * Whether a tarball's root dir has a `.gitmodules` file: a `git
 * archive` of a repo with submodules, which it leaves out. Takes a
 * gzipped or raw tarball; `false` if it is not one.
 */
export const gitArchiveSubmodules = (tarData: Buffer): boolean => {
  try {
    for (const e of entriesSync(tarData)) {
      if (e.type === 'File' && rootGitmodules.test(e.path))
        return true
    }
  } catch {}
  return false
}
