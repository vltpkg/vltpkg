import type { TarballFormat } from '@vltpkg/types'
import { lane } from '@vltpkg/output/trace'
import { isBuiltin } from 'node:module'
import { Socket } from 'node:net'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { subdir } from './read-entries.ts'

/**
 * Placement on native threads.
 *
 * The Rust library in `native/` unpacks tarballs and links global
 * store entries, the same work `placement-worker.ts` and
 * `link-tree.ts` do in JavaScript. It is loaded through `node:ffi`.
 * Its threads start in microseconds, where a worker thread takes tens
 * of milliseconds to boot, so store links can run off the main thread
 * and several at once.
 *
 * `node:ffi` only exists on recent Node and is experimental, so all of
 * this is feature-detected. {@link NativePool.create} returns
 * undefined wherever the library cannot be loaded, and the caller
 * then places in JavaScript.
 */

/** The ABI this file was written against, `ABI_VERSION` in lib.rs. */
const ABI_VERSION = 1

// Status numbers of a finished job, `Status` in pool.rs.
const UNPACKED = 0
const FAILED = 1
const LINKED = 2
const COPIED = 3
// 4 is a store miss, which is every other status of a link job

/** How a store entry was placed, or false on a store miss. */
export type NativeLinkResult = 'link' | 'copy' | false

// the parts of `node:ffi` used here; it ships no types
type FfiFunction = (...args: unknown[]) => unknown
type Ffi = {
  DynamicLibrary: new (path: string) => {
    getFunction: (
      name: string,
      signature: { return: string; arguments: string[] },
    ) => FfiFunction
  }
}

type Lib = {
  poolNew: (threads: number) => bigint
  poolFd: (pool: bigint) => number
  unpack: (
    pool: bigint,
    id: number,
    data: Uint8Array,
    length: number,
    target: string,
    brotli: number,
    sub: string,
  ) => number
  unpackFile: (
    pool: bigint,
    id: number,
    file: string,
    offset: number,
    target: string,
    brotli: number,
    sub: string,
  ) => number
  link: (
    pool: bigint,
    id: number,
    storeEntry: string,
    target: string,
    copy: number,
  ) => number
  drain: (pool: bigint, out: Uint8Array, cap: number) => number
  close: (pool: bigint) => void
}

const fileName = () =>
  process.platform === 'darwin' ?
    'libvlt_placement.dylib'
  : 'libvlt_placement.so'

/**
 * Where the library may be, most specific first.
 *
 * `VLT_NATIVE_PLACEMENT` set to a path names the one file to load.
 * Otherwise the library is looked up next to this module: in the
 * built CLI under `native/<platform>-<arch>/`, and in this workspace
 * under `native/prebuilds/<platform>-<arch>/`. A musl build has
 * `-musl` appended. Both names are tried, because a library built for
 * the other libc simply fails to load.
 */
export const nativeLibraryPaths = (
  env = process.env.VLT_NATIVE_PLACEMENT,
  dir = import.meta.dirname,
): string[] => {
  if (env && env !== '1') return [resolve(env)]
  const triple = `${process.platform}-${process.arch}`
  const paths: string[] = []
  for (const libc of ['', '-musl']) {
    paths.push(
      join(dir, 'native', triple + libc, fileName()),
      join(
        dir,
        '..',
        'native',
        'prebuilds',
        triple + libc,
        fileName(),
      ),
    )
  }
  return paths
}

// null: tried and unavailable
let lib: Lib | null | undefined

const open = (ffi: Ffi, path: string): Lib | undefined => {
  try {
    const library = new ffi.DynamicLibrary(path)
    const fn = (name: string, ret: string, args: string[]) =>
      library.getFunction(name, { return: ret, arguments: args })
    if (fn('vlt_abi_version', 'uint32', [])() !== ABI_VERSION) return
    return {
      poolNew: fn('vlt_pool_new', 'pointer', ['uint32']),
      poolFd: fn('vlt_pool_fd', 'int32', ['pointer']),
      unpack: fn('vlt_pool_unpack', 'int32', [
        'pointer',
        'uint32',
        'buffer',
        'uint64',
        'string',
        'uint32',
        'string',
      ]),
      unpackFile: fn('vlt_pool_unpack_file', 'int32', [
        'pointer',
        'uint32',
        'string',
        'int64',
        'string',
        'uint32',
        'string',
      ]),
      link: fn('vlt_pool_link', 'int32', [
        'pointer',
        'uint32',
        'string',
        'string',
        'uint32',
      ]),
      drain: fn('vlt_pool_drain', 'uint32', [
        'pointer',
        'buffer',
        'uint32',
      ]),
      close: fn('vlt_pool_close', 'void', ['pointer']),
    } as Lib
  } catch {
    // Not there, built for another libc or architecture, or missing a
    // symbol. The next path may still work.
  }
}

const load = (): Lib | null => {
  if (lib !== undefined) return lib
  lib = null
  if (
    process.env.VLT_NATIVE_PLACEMENT === '0' ||
    process.platform === 'win32' ||
    !isBuiltin('node:ffi')
  ) {
    return lib
  }
  // `node:ffi` warns once when loaded, because it is experimental.
  // The CLI runs with --no-warnings. Anyone else would see the
  // warning on their first install, so that one warning is swallowed
  // here, and nothing else.
  const emitWarning = process.emitWarning as (
    ...args: unknown[]
  ) => void
  process.emitWarning = (warning: unknown, ...rest: unknown[]) => {
    const [type] = rest
    const name =
      typeof type === 'string' ? type : (
        (type as { type?: string } | undefined)?.type
      )
    if (
      name !== 'ExperimentalWarning' ||
      !/\bFFI\b/.test(String(warning))
    ) {
      emitWarning.call(process, warning, ...rest)
    }
  }
  try {
    const ffi = process.getBuiltinModule('node:ffi') as Ffi
    for (const path of nativeLibraryPaths()) {
      const opened = open(ffi, path)
      if (opened) {
        lib = opened
        break
      }
    }
  } catch {
    // The permission model without --allow-ffi denies `node:ffi`.
    // That is the same as not having it.
  } finally {
    process.emitWarning = emitWarning
  }
  return lib
}

/** True where native placement can run. Loads the library, once. */
export const nativeAvailable = (): boolean => !!load()

/**
 * How many native threads to run. `VLT_NATIVE_THREADS` overrides it.
 * The default is one per core, capped at 8: past the inflate,
 * placement is file system calls, and their locks stop rewarding
 * more threads well before the core count.
 */
export const nativeThreads = (): number => {
  const n = Number(process.env.VLT_NATIVE_THREADS)
  return Number.isInteger(n) && n >= 1 ?
      n
    : Math.min(availableParallelism(), 8)
}

/**
 * How many bytes of downloaded tarballs may wait for a native thread.
 * The same cap as `DEFAULT_HELD_BYTES` in placement-pool.ts.
 */
const HELD_BYTES = 64 * 1024 * 1024

type Pending = {
  bytes: number
  link: boolean
  resolve: (value: NativeLinkResult | undefined) => void
  reject: (er: unknown) => void
}

/**
 * A pool of native threads that unpack tarballs and link global store
 * entries.
 *
 * A call queues a job in the library and returns a promise. When a
 * job finishes, the library writes one byte to a socket that the
 * event loop watches. The handler then collects every result that is
 * ready and settles the promises. The socket is `unref`d while
 * nothing is pending, so an idle pool does not keep the process
 * alive.
 */
export class NativePool {
  #lib: Lib
  #handle: bigint
  #socket: Socket
  #pending = new Map<number, Pending>()
  #out = Buffer.allocUnsafe(64 * 1024)
  #seq = 0
  #closed = false
  #held = 0
  #room: (() => void)[] = []

  /**
   * A pool, or undefined where the library cannot be loaded or its
   * pool cannot start. Never throws.
   */
  static create(threads = nativeThreads()): NativePool | undefined {
    const l = load()
    if (!l) return undefined
    try {
      const handle = l.poolNew(threads)
      if (!handle) return undefined
      return new NativePool(l, handle)
    } catch {
      // `node:ffi` is experimental. A call that throws (a changed
      // signature or type) means no native placement, and never a
      // failed install.
      lib = null
      return undefined
    }
  }

  private constructor(l: Lib, handle: bigint) {
    this.#lib = l
    this.#handle = handle
    this.#socket = new Socket({
      fd: l.poolFd(handle),
      readable: true,
      writable: false,
    })
    this.#socket.on('data', () => this.#drain())
    // The library closes its end when the pool goes away. Nothing
    // can be reported after that, so anything still pending fails.
    this.#socket.on('error', () => this.close())
    this.#socket.on('end', () => this.close())
    this.#socket.unref()
  }

  /** Number of jobs submitted and not yet settled (for tests). */
  get pending(): number {
    return this.#pending.size
  }

  /** Compressed bytes copied to the library and not yet unpacked. */
  get heldBytes(): number {
    return this.#held
  }

  #closedError(): Error {
    return new Error('placement pool closed')
  }

  // Wait until `bytes` more may be held. Nothing waits while nothing
  // is held, so one oversized tarball never deadlocks.
  async #reserve(bytes: number): Promise<void> {
    while (this.#held > 0 && this.#held + bytes > HELD_BYTES) {
      await new Promise<void>(res => this.#room.push(res))
    }
    this.#held += bytes
  }

  #release(bytes: number): void {
    if (!bytes) return
    this.#held -= bytes
    const waiters = this.#room
    this.#room = []
    for (const res of waiters) res()
  }

  #submit(
    bytes: number,
    link: boolean,
    queue: (id: number) => number,
  ): Promise<NativeLinkResult | undefined> {
    return new Promise((res, rej) => {
      const id = this.#seq
      this.#seq = (this.#seq + 1) >>> 0
      let queued: number
      try {
        queued = this.#closed ? 0 : queue(id)
      } catch (er) {
        this.#release(bytes)
        rej(er)
        return
      }
      if (!queued) {
        this.#release(bytes)
        rej(this.#closedError())
        return
      }
      // keep the process alive while a job is in flight
      if (!this.#pending.size) this.#socket.ref()
      this.#pending.set(id, {
        bytes,
        link,
        resolve: res,
        reject: rej,
      })
      lane('native', this.#pending.size, 0)
    })
  }

  // Collect every finished job. A record is the job's id, its status
  // and the length of its payload, each a little-endian u32, followed
  // by the payload.
  #drain(): void {
    if (this.#closed) return
    const out = this.#out
    for (;;) {
      const size = this.#lib.drain(this.#handle, out, out.length)
      if (!size) break
      for (let o = 0; o < size;) {
        const id = out.readUInt32LE(o)
        const status = out.readUInt32LE(o + 4)
        const length = out.readUInt32LE(o + 8)
        const payload =
          length ? out.toString('utf8', o + 12, o + 12 + length) : ''
        o += 12 + length
        this.#settle(id, status, payload)
      }
    }
    lane('native', this.#pending.size, 0)
    if (!this.#pending.size) this.#socket.unref()
  }

  #settle(id: number, status: number, payload: string): void {
    const pending = this.#pending.get(id)
    /* c8 ignore next - a record always matches a pending job */
    if (!pending) return
    this.#pending.delete(id)
    this.#release(pending.bytes)
    if (status === FAILED) {
      // the payload is the error's code, a newline, and its message
      const i = payload.indexOf('\n')
      const er: NodeJS.ErrnoException = new Error(
        payload.slice(i + 1),
      )
      const code = payload.slice(0, Math.max(i, 0))
      if (code) er.code = code
      pending.reject(er)
    } else if (!pending.link || status === UNPACKED) {
      pending.resolve(undefined)
    } else {
      pending.resolve(
        status === LINKED ? 'link'
        : status === COPIED ? 'copy'
        : false,
      )
    }
  }

  /**
   * Unpack `tarData` into `target`. Resolves when the files are in
   * place. The bytes are copied before this returns to the event
   * loop, so the caller may reuse them. `path`: only that dir of the
   * tarball's root dir, see `unpack()` in `unpack.ts`.
   */
  async unpack(
    tarData: Buffer,
    target: string,
    format?: TarballFormat,
    path?: string,
  ): Promise<void> {
    const bytes = tarData.byteLength
    await this.#reserve(bytes)
    await this.#submit(bytes, false, id =>
      this.#lib.unpack(
        this.#handle,
        id,
        tarData,
        bytes,
        resolve(target),
        format === 'brotli' ? 1 : 0,
        subdir(path),
      ),
    )
  }

  /**
   * Unpack the tarball in the vlt cache entry `file` into `target`.
   * A native thread reads the file, so the main thread never holds
   * the body. `path` as in {@link unpack}.
   */
  async unpackCacheEntry(
    file: string,
    target: string,
    format?: TarballFormat,
    path?: string,
  ): Promise<void> {
    await this.#submit(0, false, id =>
      this.#lib.unpackFile(
        this.#handle,
        id,
        file,
        -1,
        resolve(target),
        format === 'brotli' ? 1 : 0,
        subdir(path),
      ),
    )
  }

  /**
   * Unpack the tarball that starts `offset` bytes into `file`.
   */
  async unpackFile(
    file: string,
    target: string,
    offset = 0,
    format?: TarballFormat,
  ): Promise<void> {
    await this.#submit(0, false, id =>
      this.#lib.unpackFile(
        this.#handle,
        id,
        file,
        offset,
        resolve(target),
        format === 'brotli' ? 1 : 0,
        '',
      ),
    )
  }

  /**
   * Hardlink the global store entry `storeEntry` into `target`, or
   * copy it when `copy` is set. Resolves how it was placed, or false
   * on a store miss. Same rules as `linkFromStore` in link-tree.ts.
   */
  async link(
    storeEntry: string,
    target: string,
    copy = false,
  ): Promise<NativeLinkResult> {
    const how = await this.#submit(0, true, id =>
      this.#lib.link(
        this.#handle,
        id,
        resolve(storeEntry),
        resolve(target),
        copy ? 1 : 0,
      ),
    )
    /* c8 ignore next - a link job always resolves how */
    return how ?? false
  }

  /**
   * Stop the threads and reject whatever is still pending. A job
   * that is running in the library finishes, but its result is
   * dropped. Safe to call more than once.
   */
  close(): void {
    if (this.#closed) return
    this.#closed = true
    const er = this.#closedError()
    const pending = [...this.#pending.values()]
    this.#pending.clear()
    // Letting go of the bytes wakes whoever waits for room. They go
    // on to submit, and are refused there.
    for (const p of pending) {
      this.#release(p.bytes)
      p.reject(er)
    }
    try {
      this.#lib.close(this.#handle)
    } catch {
      // nothing left to do with a library that cannot close
    }
    this.#socket.destroy()
  }
}
