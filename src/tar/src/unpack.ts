import { error } from '@vltpkg/error-cause'
import { randomBytes } from 'node:crypto'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import {
  lstat,
  mkdir,
  readFile,
  rename,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { rimraf, rimrafSync } from 'rimraf'
import {
  expandNormalizedManifestSymbols,
  isManifest,
  normalizeBinPaths,
  normalizeManifest,
} from '@vltpkg/types'
import type { Manifest, TarballFormat } from '@vltpkg/types'
import { span } from '@vltpkg/output/trace'
import {
  decompress,
  decompressSync,
  driveOf,
  entryKey,
  parseEntries,
} from './read-entries.ts'
import type { TarEntry } from './read-entries.ts'
import type { StoreIndex, StoreIndexFile } from './store-index.ts'

export type { TarballFormat }

const exists = async (path: string): Promise<boolean> => {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

let id = 1
const tmp = randomBytes(6).toString('hex') + '.'
const tmpSuffix = () => tmp + String(id++)

/** A file parsed out of a tarball, at its destination path. */
export type FileEntry = {
  path: string
  body: Buffer
  /** written with the exec bit: world-executable in the tar header */
  executable: boolean
}

// Shared across concurrent unpacks. Reify runs many extractions at
// once; a per-tarball pool would multiply in-flight writeFile fds.
const parseWriteLanes = (raw: string | undefined): number => {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 64
}
const writeLaneLimit = parseWriteLanes(
  process.env.VLT_TAR_WRITE_LANES,
)
let writeLanesUsed = 0
const writeLaneWaiters: ((() => void) | undefined)[] = []
let writeLaneHead = 0

const acquireWriteLane = async () => {
  if (writeLanesUsed < writeLaneLimit) {
    writeLanesUsed++
    return
  }
  await new Promise<void>(res => writeLaneWaiters.push(res))
}

const releaseWriteLane = () => {
  // consume from a head index instead of shift(): shift is O(n) per
  // release, quadratic when many writes queue behind the lane limit.
  const next = writeLaneWaiters[writeLaneHead]
  if (next) {
    writeLaneWaiters[writeLaneHead] = undefined
    writeLaneHead++
    if (writeLaneHead === writeLaneWaiters.length) {
      writeLaneWaiters.length = 0
      writeLaneHead = 0
    }
    next()
  } else {
    writeLanesUsed--
  }
}

const withWriteLane = async <T>(fn: () => Promise<T>): Promise<T> => {
  await acquireWriteLane()
  try {
    return await fn()
  } finally {
    releaseWriteLane()
  }
}

const rethrowFirst = (
  results: PromiseSettledResult<unknown>[],
): void => {
  for (const result of results) {
    if (result.status === 'rejected') throw result.reason
  }
}

const write = async (
  path: string,
  body: Buffer,
  executable = false,
) => {
  // if the mode is world-executable, then make it executable
  // this is needed for some packages that have a file that is
  // not a declared bin, but still used as a cli executable.
  await writeFile(path, body, {
    mode: executable ? 0o777 : 0o666,
  })
}

/**
 * `path`: only what is under that dir of the tarball's root dir, as
 * the root (eg a package in a git archive of its monorepo).
 */
export const unpack = async (
  tarData: Buffer,
  target: string,
  format?: TarballFormat,
  path?: string,
): Promise<void> => {
  await unpackUnzipped(
    await decompress(tarData, format),
    target,
    path,
  )
}

/**
 * Same as {@link unpack}, but blocking. Faster: the async writers pay a
 * libuv round trip per file, which costs more than the IO itself.
 */
export const unpackSync = (
  tarData: Buffer,
  target: string,
  format?: TarballFormat,
  path?: string,
): void => {
  const inflated = span('inflate', {
    bytes: tarData.length,
    sync: true,
  })
  const buffer = decompressSync(tarData, format)
  inflated({ out: buffer.length })
  const written = span('write', { bytes: buffer.length })
  unpackUnzippedSync(buffer, target, path)
  written()
}

/**
 * Inflate off the main thread, then write the files on it.
 *
 * zlib's async API hands the decompress to libuv's threadpool, so
 * concurrent extractions inflate in parallel -- on `UV_THREADPOOL_SIZE`
 * threads, 4 by default -- while the main thread stays free. The writes
 * then take the sync path, which is faster than the async writers (a
 * libuv round trip per file costs more than the IO itself).
 *
 * Splitting the two is the whole point: parallel decompression without
 * giving up the fast writer. It matters most for brotli, whose inflate
 * costs more CPU than gzip's, but it speeds up `.tgz` installs too.
 */
export const unpackParallel = async (
  tarData: Buffer,
  target: string,
  format?: TarballFormat,
  path?: string,
): Promise<void> => {
  const inflated = span('inflate', { bytes: tarData.length })
  const buffer = await decompress(tarData, format)
  inflated({ out: buffer.length })
  const written = span('write', { bytes: buffer.length })
  unpackUnzippedSync(buffer, target, path)
  written()
}

/**
 * {@link unpackParallel} reading the tarball from a file, so the read
 * comes off the main thread as well. See {@link unpackFileSync} for
 * what `offset` is for.
 */
export const unpackFileParallel = async (
  file: string,
  target: string,
  offset = 0,
  format?: TarballFormat,
): Promise<void> =>
  unpackParallel(
    (await readFile(file)).subarray(offset),
    target,
    format,
  )

/**
 * Unpack a tarball straight from a file on disk, skipping `offset`
 * leading bytes. Used to extract from a cache entry in place, so the
 * tarball never lands in the registry client's in-memory cache.
 */
export const unpackFileSync = (
  file: string,
  target: string,
  offset = 0,
  format?: TarballFormat,
): void =>
  unpackSync(readFileSync(file).subarray(offset), target, format)

/**
 * The tarball inside a vlt cache entry file: the file starts with a
 * 4-byte big-endian length of the head, and the body follows the head.
 * The length is read from the same bytes as the body, so an entry that
 * `cache-unzip` rewrote with a different head is still read correctly.
 */
export const cacheEntryBody = (entry: Buffer): Buffer => {
  const headSize = entry.length >= 4 ? entry.readUInt32BE(0) : 0
  if (headSize < 7 || headSize > entry.length) {
    throw error('not a cache entry', { found: headSize })
  }
  return entry.subarray(headSize)
}

/**
 * Unpack the tarball in the vlt cache entry `file`. See
 * {@link cacheEntryBody}, and {@link unpack} for `path`.
 */
export const unpackCacheEntrySync = (
  file: string,
  target: string,
  format?: TarballFormat,
  path?: string,
): void =>
  unpackSync(cacheEntryBody(readFileSync(file)), target, format, path)

/**
 * Same, inflating on libuv's threadpool. See {@link unpackParallel}.
 */
export const unpackCacheEntryParallel = async (
  file: string,
  target: string,
  format?: TarballFormat,
  path?: string,
): Promise<void> =>
  unpackParallel(
    cacheEntryBody(await readFile(file)),
    target,
    format,
    path,
  )

/** Sibling temp path used to build `target` before renaming it in. */
export const tmpName = (target: string) =>
  dirname(target) + sep + '.' + basename(target) + '.' + tmpSuffix()

/**
 * What a tarball unpacks to under a root: every directory that holds an
 * entry (ancestors excluded) and every file.
 */
type TarEntries = { dirs: Set<string>; files: FileEntry[] }

/* c8 ignore start - drive letters only mean something on Windows */
const windows = process.platform === 'win32'
const nativeSep = (p: string) =>
  windows ? p.replace(/\//g, '\\') : p
/* c8 ignore stop */

/** Entries of an inflated tarball, with path rules for `root`. */
const entriesFor = (
  buffer: Buffer,
  root: string,
  path?: string,
): TarEntry[] =>
  parseEntries(
    buffer,
    { path },
    /* c8 ignore next */
    windows ? driveOf(root) : undefined,
  )

/** Absolute path of an entry under `root`, which must be absolute. */
const placer = (root: string) => {
  // entry paths are normalized, so joining them needs no resolve()
  const base = root.endsWith(sep) ? root : root + sep
  return (p: string) => (p ? base + nativeSep(p) : root)
}

/**
 * Walk the tarball and place its entries under `target`, in the order
 * `parseEntries` found them.
 */
const parseTarball = (
  buffer: Buffer,
  target: string,
  path?: string,
): TarEntries => {
  const root = resolve(target)
  const place = placer(root)
  // Per-unpack memo: paths are target-scoped and never reused across
  // unpacks.
  const dirs = new Set<string>()
  const files: FileEntry[] = []
  for (const e of entriesFor(buffer, root, path)) {
    const dest = place(e.path)
    if (e.type === 'directory') {
      dirs.add(dest)
    } else {
      dirs.add(dirname(dest))
      files.push({
        path: dest,
        body: e.body,
        executable: e.executable,
      })
    }
  }
  return { dirs, files }
}

const unpackUnzipped = async (
  buffer: Buffer,
  target: string,
  path?: string,
): Promise<void> => {
  const tmp = tmpName(target)
  const og = tmp + '.ORIGINAL'

  let succeeded = false
  try {
    const { dirs, files } = parseTarball(buffer, tmp, path)

    rethrowFirst(
      await Promise.allSettled(
        [...dirs].map(d =>
          mkdir(d, { recursive: true, mode: 0o777 }),
        ),
      ),
    )
    rethrowFirst(
      await Promise.allSettled(
        files.map(f =>
          withWriteLane(() => write(f.path, f.body, f.executable)),
        ),
      ),
    )

    const targetExists = await exists(target)
    if (targetExists) await rename(target, og)
    await rename(tmp, target)
    if (targetExists) await rimraf(og)
    succeeded = true
  } finally {
    // do not handle error or obscure throw site, just do the cleanup
    // if it didn't complete successfully.
    if (!succeeded) {
      /* c8 ignore start */
      if (await exists(og)) {
        await rimraf(target)
        await rename(og, target)
      }
      /* c8 ignore stop */
      await rimraf(tmp)
    }
  }
}

const unpackUnzippedSync = (
  buffer: Buffer,
  target: string,
  path?: string,
): void => {
  const tmp = tmpName(target)
  const og = tmp + '.ORIGINAL'

  let succeeded = false
  try {
    const { dirs, files } = parseTarball(buffer, tmp, path)

    for (const d of dirs) {
      mkdirSync(d, { recursive: true, mode: 0o777 })
    }
    for (const f of files) {
      // if the mode is world-executable, then make it executable
      // this is needed for some packages that have a file that is
      // not a declared bin, but still used as a cli executable.
      writeFileSync(f.path, f.body, {
        mode: f.executable ? 0o777 : 0o666,
      })
    }

    const targetExists = !!lstatSync(target, {
      throwIfNoEntry: false,
    })
    if (targetExists) renameSync(target, og)
    renameSync(tmp, target)
    if (targetExists) rimrafSync(og)
    succeeded = true
  } finally {
    if (!succeeded) {
      /* c8 ignore start */
      if (lstatSync(og, { throwIfNoEntry: false })) {
        rimrafSync(target)
        renameSync(og, target)
      }
      /* c8 ignore stop */
      rimrafSync(tmp)
    }
  }
}

/** Index fields read from the tarball's own package.json. */
export type StoreIndexManifest = Pick<
  StoreIndex,
  | 'scripts'
  | 'bins'
  | 'name'
  | 'version'
  | 'manifest'
  | 'normalizedManifest'
>

const isRecord = (x: unknown): x is Record<string, unknown> =>
  !!x && typeof x === 'object' && !Array.isArray(x)

/**
 * Index fields from a tarball's package.json. `scripts` uses the same
 * predicate as reify's build check: an install lifecycle script, or a
 * root binding.gyp (implicit `node-gyp rebuild`). Throws on anything
 * but a JSON object, so such tarballs never become store entries.
 */
export const storeIndexManifest = (
  packageJson: Buffer,
  bindingGyp: boolean,
): StoreIndexManifest => {
  let pkg: unknown
  try {
    pkg = JSON.parse(
      packageJson.toString('utf8').replace(/^\uFEFF/, ''),
    )
  } catch (cause) {
    throw error('invalid package.json in tarball', { cause })
  }
  if (!isRecord(pkg)) {
    throw error('invalid package.json in tarball', { found: pkg })
  }
  const { name, version, scripts, bin } = pkg
  const s = isRecord(scripts) ? scripts : {}
  const result: StoreIndexManifest = {
    scripts:
      !!(s.install || s.preinstall || s.postinstall) || bindingGyp,
  }
  const bins = normalizeBinPaths({
    name: typeof name === 'string' ? name : undefined,
    bin: bin as Manifest['bin'],
  })
  if (bins && Object.keys(bins).length) result.bins = bins
  if (typeof name === 'string') result.name = name
  if (typeof version === 'string') result.version = version
  if (isManifest(pkg)) {
    result.manifest = JSON.stringify(pkg)
    // mutates pkg; on a throw reify reads package.json instead
    try {
      result.normalizedManifest = JSON.stringify(
        expandNormalizedManifestSymbols(normalizeManifest(pkg)),
      )
    } catch {}
  }
  return result
}

/**
 * What a tarball explodes to in the global store at `dir`: its sidecar
 * index, package.json text (if a valid manifest), files and
 * package.json `bin` target paths. Same parsing and
 * path safety as {@link unpackSync}, and the same `format` rule -- only
 * brotli has to be declared. No IO. Throws if the tarball has no valid
 * package.json.
 */
export const storeLayout = (
  tarData: Buffer,
  dir: string,
  format?: TarballFormat,
): {
  index: StoreIndex
  manifest?: string
  files: FileEntry[]
  binFiles: string[]
} => {
  const root = resolve(dir)
  const place = placer(root)
  const entries = entriesFor(decompressSync(tarData, format), root)

  const list: [string, FileEntry][] = []
  const allDirs = new Set<string>()
  const addDirs = (d: string) => {
    for (let p = d; p && !allDirs.has(p);) {
      allDirs.add(p)
      p = p.slice(0, Math.max(0, p.lastIndexOf('/')))
    }
  }
  for (const e of entries) {
    if (e.type === 'directory') {
      addDirs(e.path)
    } else {
      addDirs(e.path.slice(0, Math.max(0, e.path.lastIndexOf('/'))))
      list.push([
        e.path,
        {
          path: place(e.path),
          body: e.body,
          executable: e.executable,
        },
      ])
    }
  }
  const pj = list.find(([p]) => p === 'package.json')?.[1]
  if (!pj) throw error('no package.json in tarball', { path: dir })
  // the index holds only the normalized text; older versions, which
  // read `manifest`, read package.json instead. raw text for verify.
  const { manifest, ...fields } = storeIndexManifest(
    pj.body,
    list.some(([p]) => p === 'binding.gyp'),
  )
  const bins = new Set(Object.values(fields.bins ?? {}).map(entryKey))
  const indexFiles: StoreIndexFile[] = []
  const binFiles: string[] = []
  for (const [p, f] of list) {
    if (bins.has(entryKey(p))) {
      f.executable = true
      binFiles.push(f.path)
    }
    indexFiles.push([p, f.body.length, f.executable ? 1 : 0])
  }
  // stable sort: lexical within each length
  const indexDirs = [...allDirs]
    .sort()
    .sort((a, b) => a.length - b.length)

  return {
    index: {
      v: 1,
      files: indexFiles.sort((a, b) => (a[0] < b[0] ? -1 : 1)),
      dirs: indexDirs,
      ...fields,
    },
    manifest,
    files: list.map(([, f]) => f),
    binFiles,
  }
}

/**
 * Explode a tarball into `dir` for the global store and
 * return its sidecar index (see {@link storeLayout}), written straight
 * into `dir` (which must not exist; the caller renames it into place).
 * Same modes as {@link unpackSync} followed by reify's bin chmod.
 * Throws, writing nothing, without a valid package.json. Removes `dir`
 * on failure.
 */
export const unpackToStoreSync = (
  tarData: Buffer,
  dir: string,
  format?: TarballFormat,
): { index: StoreIndex } => {
  const { index, files, binFiles } = storeLayout(tarData, dir, format)
  mkdirSync(dirname(dir), { recursive: true })
  mkdirSync(dir, { mode: 0o777 })
  let succeeded = false
  try {
    // recursive: tolerates dirs that differ only by case, like unpackSync
    for (const d of index.dirs) {
      mkdirSync(join(dir, d), { recursive: true, mode: 0o777 })
    }
    for (const f of files) {
      writeFileSync(f.path, f.body, {
        mode: f.executable ? 0o777 : 0o666,
      })
    }
    // reify's bin chmod result (umask'd mode plus all exec bits), so it
    // never has to chmod a store inode through a link
    let binMode = 0
    for (const p of binFiles) {
      binMode ||= (statSync(p).mode & 0o777) | 0o111
      chmodSync(p, binMode)
    }
    succeeded = true
  } finally {
    if (!succeeded) rimrafSync(dir)
  }
  return { index }
}
