import { readFile } from 'node:fs/promises'
import { linkFromStore } from './link-tree.ts'
import type {
  LinkFromStoreOptions,
  StoreLinkResult,
} from './link-tree.ts'
import { NativePool } from './native-pool.ts'
import { PlacementPool } from './placement-pool.ts'
import { readStoreIndex } from './store-index.ts'
import type { StoreIndex } from './store-index.ts'
import type { TarballFormat } from '@vltpkg/types'
import {
  cacheEntryBody,
  unpack,
  unpackCacheEntrySync,
  unpackFileParallel,
  unpackFileSync,
  unpackSync,
  unpackToStoreSync,
} from './unpack.ts'

/**
 * Which decompress/write pair {@link Pool} uses, from `VLT_TAR_SYNC`.
 * Both explicit values are field kill switches: either restores an
 * older behaviour without a release.
 *
 * - unset (default): inflate on libuv's threadpool, write on the main
 *   thread. Each half is the faster of its two options, and nothing
 *   ties them together.
 * - `1`: inflate and write on the main thread -- the pre-parallel
 *   default, for a host where the threadpool hop costs more than the
 *   overlap saves.
 * - `0`: the fully async writers, off the main thread throughout.
 */
const mode = process.env.VLT_TAR_SYNC

/**
 * Unpacks tarballs into place.
 *
 * Unpacking -- inflating, parsing and writing a tarball -- runs on a
 * {@link PlacementPool} of worker threads once an install is large
 * enough to pay for their boot (see `warm`), so several packages are
 * unpacked at once and the main thread stays free for the network and
 * the graph. Linking a global store entry stays on the main thread; see
 * `placement-worker.ts` for the measurement behind that. Until then, and on a
 * machine with no spare core, it runs as it did before the pool
 * existed: decompression on libuv's threadpool, the files written
 * synchronously on the main thread, which is measurably faster than the
 * async writers (the libuv round trip per file costs more than the IO).
 * `VLT_TAR_SYNC` switches that pairing and disables the pool; see the
 * constant above.
 *
 * The pool queues placements for its workers and caps the compressed
 * bytes held between download and unpack. The caller still caps how
 * many extractions it has in flight: reify does, in
 * `@vltpkg/graph` `src/reify/index.ts`.
 *
 * Where the native placement library loads (see `native-pool.ts`), it
 * takes all of this instead: unpacks and store links both run on its
 * threads, and no worker thread is started.
 */
export class Pool {
  #placement?: PlacementPool
  // null: tried, and native placement is not available here
  #nativePool?: NativePool | null

  get #pool(): PlacementPool {
    this.#placement ??= new PlacementPool()
    return this.#placement
  }

  /**
   * The native pool, where its library loads. It takes every unpack
   * and store link when it is there, and the worker threads are then
   * never started. `VLT_TAR_SYNC` turns it off along with the worker
   * pool, and `VLT_NATIVE_PLACEMENT=0` turns off only this.
   */
  get #native(): NativePool | undefined {
    if (this.#nativePool === undefined) {
      this.#nativePool =
        mode === undefined ? (NativePool.create() ?? null) : null
    }
    return this.#nativePool ?? undefined
  }

  /**
   * Provide the tardata to be unpacked, and the location where it's to be
   * placed. Resolves when the tarball has been extracted. `path`: only
   * that dir of the tarball's root dir, see {@link unpack}. See
   * {@link PlacementPool.unpack}.
   */
  async unpack(
    tarData: Buffer,
    target: string,
    format?: TarballFormat,
    path?: string,
  ): Promise<void> {
    if (mode === '0') return unpack(tarData, target, format, path)
    if (mode === '1') return unpackSync(tarData, target, format, path)
    const native = this.#native
    if (native) return native.unpack(tarData, target, format, path)
    return this.#pool.unpack(tarData, target, format, path)
  }

  /**
   * Unpack the tarball in the vlt cache entry `file`, whose first 4
   * bytes are the big-endian length of the head before the body. On a
   * worker the file is read there, so the main thread never holds the
   * body. `path` as in {@link unpack}. See
   * {@link PlacementPool.unpackCacheEntry}.
   */
  async unpackCacheEntry(
    file: string,
    target: string,
    format?: TarballFormat,
    path?: string,
  ): Promise<void> {
    if (mode === '0') {
      return unpack(
        cacheEntryBody(await readFile(file)),
        target,
        format,
        path,
      )
    }
    if (mode === '1')
      return unpackCacheEntrySync(file, target, format, path)
    const native = this.#native
    if (native) {
      return native.unpackCacheEntry(file, target, format, path)
    }
    return this.#pool.unpackCacheEntry(file, target, format, path)
  }

  /**
   * Same, reading the tarball from a file and skipping `offset` leading
   * bytes, so a cache entry is unpacked without loading it into the
   * registry client's in-memory cache.
   */
  async unpackFile(
    file: string,
    target: string,
    offset = 0,
    format?: TarballFormat,
  ): Promise<void> {
    if (mode === '0') {
      return unpack(
        (await readFile(file)).subarray(offset),
        target,
        format,
      )
    }
    if (mode === '1') {
      return unpackFileSync(file, target, offset, format)
    }
    const native = this.#native
    if (native) return native.unpackFile(file, target, offset, format)
    return unpackFileParallel(file, target, offset, format)
  }

  /**
   * Hardlink (or copy) a global store entry into `target`. Resolves
   * how, with the index, or false on a store miss. See
   * {@link linkFromStore}.
   */
  async linkFromStore(
    storeEntry: string,
    target: string,
    opts?: LinkFromStoreOptions,
  ): Promise<StoreLinkResult> {
    // A clone is one syscall for the whole package, and macOS only.
    // It stays in JavaScript.
    const native = opts?.clone ? undefined : this.#native
    if (native) {
      // The index is read here as well as in the library. The caller
      // needs its manifest, and a missing or invalid index is a miss
      // that never has to cross into native code.
      const index = readStoreIndex(storeEntry)
      if (!index) return false
      const how = await native.link(storeEntry, target, opts?.copy)
      return how ? { how, index } : false
    }
    // Without the native pool, links stay on the main thread: see
    // `placement-worker.ts`.
    return linkFromStore(storeEntry, target, opts)
  }

  /**
   * Start the unpack workers for an install about to unpack `jobs`
   * tarballs, so they boot while the first packages are fetched rather
   * than on the first placement. Never rejects. See
   * {@link PlacementPool.warm}.
   */
  async warm(jobs: number): Promise<void> {
    // native threads need no warming
    if (mode !== undefined || this.#native) return
    await this.#pool.warm(jobs)
  }

  /**
   * Terminate the placement worker threads, if any were started. The
   * pool works without this -- idle workers do not keep the process
   * alive -- but reify calls it when an install's placement is done, to
   * free the threads promptly.
   */
  async close(): Promise<void> {
    await this.#placement?.close()
    this.#nativePool?.close()
    // a later call gets a new pool
    this.#nativePool = undefined
  }

  /**
   * Explode a tarball into `dir` for the global store. See
   * {@link unpackToStoreSync}.
   */
  async unpackToStore(
    tarData: Buffer,
    dir: string,
    format?: TarballFormat,
  ): Promise<{ index: StoreIndex }> {
    return unpackToStoreSync(tarData, dir, format)
  }
}
