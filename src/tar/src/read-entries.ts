import { error } from '@vltpkg/error-cause'
import { posix } from 'node:path'
import { Header, Pax } from 'tar'
import type { HeaderData } from 'tar'
import {
  brotliDecompress as brotliCB,
  brotliDecompressSync as brotliSyncCB,
  unzip as unzipCB,
  unzipSync as unzipSyncCB,
} from 'node:zlib'
import type { TarballFormat } from '@vltpkg/types'
import { findTarDir } from './find-tar-dir.ts'

// Matches node-tar's MAX_DECOMPRESSION_RATIO, which npm uses via pacote.
const MAX_DECOMPRESSION_RATIO = 1000

// node-tar streams, so its ratio alone bounds peak memory. We inflate into
// a single Buffer, so without a ceiling a large tarball still commits
// ratio * compressed bytes.
const defaultMaxUnpackedBytes = 2 * 1024 * 1024 * 1024

const parseMaxUnpackedBytes = (raw: string | undefined): number => {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1 ?
      Math.floor(n)
    : defaultMaxUnpackedBytes
}
const envMaxUnpackedBytes = parseMaxUnpackedBytes(
  process.env.VLT_TAR_MAX_UNPACKED_BYTES,
)

const unzipMax = (len: number, ceiling = envMaxUnpackedBytes) =>
  Math.min(ceiling, len * MAX_DECOMPRESSION_RATIO)

// Inflate in one output chunk: zlib's default 16 KiB chunks each cost a
// threadpool round trip (async) or a loop pass (sync), plus a concat.
// The size is a guess, so a wrong one only costs extra chunks. zlib
// reserves the whole chunk up front, so it stays within `max` and a cap.
const minChunk = 64 * 1024
const maxChunk = 256 * 1024 * 1024
const chunkSize = (want: number, max: number) =>
  Math.min(maxChunk, Math.max(minChunk, Math.min(want, max + 1)))

// the gzip trailer holds the inflated size (of the last member, mod
// 2^32); + 1 because zlib takes another pass when the chunk fills up
const gzipChunkSize = (input: Buffer, max: number) =>
  chunkSize(
    (input.length < 4 ? 0 : input.readUInt32LE(input.length - 4)) + 1,
    max,
  )

const brotliChunkSize = (input: Buffer, max: number) =>
  chunkSize(input.length * 8, max)

/**
 * The error every limit throws: `code` is `ETARLIMIT`, `name` the
 * option that was exceeded.
 */
const limitError = (
  message: string,
  name: keyof ReadEntriesLimits,
  found: number,
  max: number,
) => error(message, { code: 'ETARLIMIT', name, found, max })

// `found` only for a raw tar: zlib stops at `max` without saying how
// much more there was, and the input length is no measure of it.
const unpackedSizeError = (
  max: number,
  found?: number,
  cause?: unknown,
) =>
  error('tarball exceeds maximum unpacked size', {
    code: 'ETARLIMIT',
    name: 'maxUnpackedBytes',
    max,
    ...(found === undefined ? {} : { found }),
    cause,
  })

const unzipError = (er: unknown, max: number) =>
  (er as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ?
    unpackedSizeError(max, undefined, er)
  : er

const unzip = async (input: Buffer, ceiling?: number) => {
  const max = unzipMax(input.length, ceiling)
  return new Promise<Buffer>((res, rej) =>
    unzipCB(
      input,
      {
        maxOutputLength: max,
        chunkSize: gzipChunkSize(input, max),
      },
      (er, result) => (er ? rej(unzipError(er, max)) : res(result)),
    ),
  )
}

const unzipSync = (input: Buffer, ceiling?: number): Buffer => {
  const max = unzipMax(input.length, ceiling)
  try {
    return unzipSyncCB(input, {
      maxOutputLength: max,
      chunkSize: gzipChunkSize(input, max),
    })
  } catch (er) {
    throw unzipError(er, max)
  }
}

const isGzip = (b: Buffer) => b[0] === 0x1f && b[1] === 0x8b

const brotli = async (input: Buffer, ceiling?: number) => {
  const max = unzipMax(input.length, ceiling)
  return new Promise<Buffer>((res, rej) =>
    brotliCB(
      input,
      {
        maxOutputLength: max,
        chunkSize: brotliChunkSize(input, max),
      },
      (er, result) => (er ? rej(unzipError(er, max)) : res(result)),
    ),
  )
}

const brotliSync = (input: Buffer, ceiling?: number): Buffer => {
  const max = unzipMax(input.length, ceiling)
  try {
    return brotliSyncCB(input, {
      maxOutputLength: max,
      chunkSize: brotliChunkSize(input, max),
    })
  } catch (er) {
    throw unzipError(er, max)
  }
}

// a raw tar is only held to a ceiling the caller passed in
const checkRaw = (input: Buffer, ceiling?: number): Buffer => {
  if (ceiling !== undefined && input.length > ceiling) {
    throw unpackedSizeError(ceiling, input.length)
  }
  return input
}

/**
 * Inflate a tarball body. `gzip` is sniffed from the magic bytes and
 * anything unrecognized is taken for a raw tar, so only `brotli` has to
 * be declared -- its bytes carry no signature of their own. Both paths
 * share the decompression-ratio cap. `ceiling` replaces the
 * `VLT_TAR_MAX_UNPACKED_BYTES` cap, and also bounds a raw tar.
 */
export const decompress = async (
  input: Buffer,
  format?: TarballFormat,
  ceiling?: number,
): Promise<Buffer> =>
  format === 'brotli' ? brotli(input, ceiling)
  : isGzip(input) ? unzip(input, ceiling)
  : checkRaw(input, ceiling)

/** Same as {@link decompress}, but blocking. */
export const decompressSync = (
  input: Buffer,
  format?: TarballFormat,
  ceiling?: number,
): Buffer =>
  format === 'brotli' ? brotliSync(input, ceiling)
  : isGzip(input) ? unzipSync(input, ceiling)
  : checkRaw(input, ceiling)

/** A regular file, as `unpack` writes it. */
export type TarFile = {
  type: 'file'
  /** relative to the package root, `/`-separated */
  path: string
  /** bytes in `body` */
  size: number
  /** world-executable in the tar header: written with mode 0o777 */
  executable: boolean
  /** a view into the inflated tarball, not a copy */
  body: Buffer
}

/** A directory, as `unpack` creates it. */
export type TarDirectory = {
  type: 'directory'
  /** relative to the package root, `/`-separated; '' for the root */
  path: string
}

export type TarEntry = TarFile | TarDirectory

/**
 * Limits for reading an untrusted tarball. All are off unless set;
 * exceeding one throws an error with `code: 'ETARLIMIT'` and the
 * option's name as `name`.
 */
export type ReadEntriesLimits = {
  /** tar headers of any type, extended headers and skipped ones too */
  maxEntries?: number
  /** UTF-8 bytes of a single file or directory header path */
  maxPathBytes?: number
  /** UTF-8 bytes of all file and directory header paths together */
  maxTotalPathBytes?: number
  /** bytes of a pax extended header or GNU long name body */
  maxExtendedHeaderBytes?: number
  /**
   * bytes of the inflated tarball. Replaces the default cap (2 GiB or
   * `VLT_TAR_MAX_UNPACKED_BYTES`) and also bounds a raw tar.
   */
  maxUnpackedBytes?: number
}

export type ReadEntriesOptions = ReadEntriesLimits & {
  /** `brotli` must be declared; gzip is sniffed, anything else is raw */
  format?: TarballFormat
  /** only that dir of the tarball's root dir, as the root */
  path?: string
}

/* c8 ignore start - case-folding is platform-specific */
const foldKeys =
  process.platform === 'darwin' || process.platform === 'win32'
/** The key two paths collide on in the target's file system. */
export const entryKey = (p: string) =>
  foldKeys ? p.toLowerCase() : p
/* c8 ignore stop */

// Fast path: accept only paths that cannot escape. Anything else
// falls through to the full resolution in entryPath().
const isClearlySafeRelPath = (sub: string): boolean => {
  const len = sub.length
  if (len === 0) return true
  // leading /
  if (sub.charCodeAt(0) === 47) return false
  // <letter>: prefix (drive-relative)
  if (hasDriveLetter(sub)) return false
  let i = 0
  while (i < len) {
    let j = i
    while (j < len && sub.charCodeAt(j) !== 47) j++
    const slen = j - i
    if (slen === 1 && sub.charCodeAt(i) === 46) return false
    if (
      slen === 2 &&
      sub.charCodeAt(i) === 46 &&
      sub.charCodeAt(i + 1) === 46
    ) {
      return false
    }
    i = j + 1
  }
  return true
}

const hasDriveLetter = (sub: string): boolean => {
  if (sub.length < 2 || sub.charCodeAt(1) !== 58) return false
  const c = sub.charCodeAt(0)
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
}

/**
 * The drive letter of an absolute Windows path, lowercased: what
 * {@link entryPath} takes as `drive`. '' for a UNC path.
 */
export const driveOf = (absolute: string): string =>
  hasDriveLetter(absolute) ? absolute.charAt(0).toLowerCase() : ''

/**
 * Where an entry lands under the package root: a `/`-separated
 * relative path ('' for the root itself), or `undefined` if it would
 * land outside it. `sub` is the entry's path below the tarball's root
 * dir, with every run of separators already collapsed to one `/`.
 *
 * `.` and `..` segments are resolved; a path that steps above the root
 * at any point, or starts with `/`, is outside.
 *
 * `drive` gives Windows semantics, those of `path.win32.resolve`: a
 * leading drive letter (`c:foo`) is drive-relative, so on the target's
 * own drive (`drive`, lowercased, '' when the target has none) it is
 * relative to the root, and on any other drive it is outside. Without
 * `drive`, `c:foo` is just a name.
 */
export const entryPath = (
  sub: string,
  drive?: string,
): string | undefined => {
  if (isClearlySafeRelPath(sub)) {
    return sub.endsWith('/') ? sub.slice(0, -1) : sub
  }
  let rest = sub
  if (drive !== undefined && hasDriveLetter(sub)) {
    if (sub.charAt(0).toLowerCase() !== drive) return undefined
    rest = sub.slice(2)
  }
  if (rest.startsWith('/')) return undefined
  const parts: string[] = []
  for (const part of rest.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (parts.length === 0) return undefined
      parts.pop()
    } else {
      parts.push(part)
    }
  }
  return parts.join('/')
}

/** `path` as a suffix of the tarball's root dir: `a/b/`, '' for the root. */
export const subdir = (path?: string): string => {
  const p = path && posix.normalize(`${path.replace(/\\/g, '/')}/`)
  return !p || p === './' ? '' : p
}

const limitNames: (keyof ReadEntriesLimits)[] = [
  'maxEntries',
  'maxPathBytes',
  'maxTotalPathBytes',
  'maxExtendedHeaderBytes',
  'maxUnpackedBytes',
]

const checkLimits = (options: ReadEntriesLimits) => {
  for (const name of limitNames) {
    const value = options[name]
    if (
      value !== undefined &&
      !(Number.isSafeInteger(value) && value >= 1)
    ) {
      throw error('invalid tarball limit', {
        code: 'EINVAL',
        name,
        found: value,
        wanted: 'a positive integer',
      })
    }
  }
}

// the pax records of an extended header, which tar refuses when one is
// malformed or sets a size that is not a safe integer
const readPax = (
  body: Buffer,
  ex: HeaderData | undefined,
  global: boolean,
  offset: number,
): HeaderData => {
  try {
    return Pax.parseBytes(body, ex, global)
  } catch (er) {
    throw error('Invalid tarball: unreadable header', {
      offset,
      cause: er,
    })
  }
}

/**
 * Walk the headers of an inflated tarball and collect what `unpack`
 * writes. No IO, so every writer and {@link readEntries} share it and
 * cannot drift on path sanitization. `drive` as in {@link entryPath}.
 */
export const parseEntries = (
  buffer: Buffer,
  options: ReadEntriesOptions = {},
  drive?: string,
): TarEntry[] => {
  const {
    path,
    maxEntries,
    maxPathBytes,
    maxTotalPathBytes,
    maxExtendedHeaderBytes,
  } = options

  /* c8 ignore start */
  if (isGzip(buffer)) {
    throw error('still gzipped after unzipping', {
      found: true,
      wanted: false,
    })
  }
  /* c8 ignore stop */

  // another real quick gutcheck before we get started
  if (buffer.length % 512 !== 0) {
    throw error('Invalid tarball: length not divisible by 512', {
      found: buffer.length,
    })
  }
  if (buffer.length < 1024) {
    throw error(
      'Invalid tarball: not terminated by 1024 null bytes',
      {
        found: buffer.length,
      },
    )
  }
  // make sure the last kb is all zeros
  for (let i = buffer.length - 1024; i < buffer.length; i++) {
    if (buffer[i] !== 0) {
      throw error(
        'Invalid tarball: not terminated by 1024 null bytes',
        { found: buffer.subarray(i, i + 10) },
      )
    }
  }

  const entries = new Map<string, TarEntry>()
  const sub = subdir(path)
  const root = (p?: string) => {
    const d = findTarDir(p)
    return d && d + sub
  }
  let tarDir: string | undefined = undefined
  let offset = 0
  let ex: HeaderData | undefined = undefined
  let gex: HeaderData | undefined = undefined
  let headers = 0
  let totalPathBytes = 0
  while (offset < buffer.length) {
    const at = offset
    const h = new Header(buffer, at, ex, gex)
    if (h.nullBlock) break
    headers++
    if (maxEntries !== undefined && headers > maxEntries) {
      throw limitError(
        'tarball exceeds maximum entries',
        'maxEntries',
        headers,
        maxEntries,
      )
    }
    offset += 512
    ex = undefined
    gex = undefined
    // skip invalid headers
    if (!h.cksumValid) continue
    // a size field tar can't read, such as a base-256 number that is
    // malformed or beyond 2^53, has no value
    const size = h.size
    if (size === undefined) {
      throw error('Invalid tarball: unreadable header', {
        offset: at,
      })
    }
    const end = offset + 512 * Math.ceil(size / 512)
    // the body may not run into the two zero blocks that end the tarball
    if (end > buffer.length - 1024) {
      throw error('Invalid tarball: entry runs past the end', {
        found: size,
        offset: offset - 512,
      })
    }
    const body = buffer.subarray(offset, offset + size)
    offset = end

    switch (h.type) {
      case 'File':
      case 'Directory': {
        // a file with a name that ends in `/` is a directory, and tar
        // keeps its size: tar programs read such a body in different
        // ways, so like tar, refuse it
        if (h.type === 'Directory' && size) {
          throw error(
            'Invalid tarball: entry with a body and a directory name',
            { offset: at },
          )
        }
        if (!h.path) continue
        if (
          maxPathBytes !== undefined ||
          maxTotalPathBytes !== undefined
        ) {
          const bytes = Buffer.byteLength(h.path)
          totalPathBytes += bytes
          if (maxPathBytes !== undefined && bytes > maxPathBytes) {
            throw limitError(
              'tarball entry path exceeds maximum bytes',
              'maxPathBytes',
              bytes,
              maxPathBytes,
            )
          }
          if (
            maxTotalPathBytes !== undefined &&
            totalPathBytes > maxTotalPathBytes
          ) {
            throw limitError(
              'tarball exceeds maximum total path bytes',
              'maxTotalPathBytes',
              totalPathBytes,
              maxTotalPathBytes,
            )
          }
        }
        // the root dir is the first dir of the first entry that has one
        if (!tarDir) tarDir = root(h.path)
        if (!tarDir) continue
        const p = h.path.replace(/[\\/]+/g, '/')
        if (!p.startsWith(tarDir)) continue
        const rel = entryPath(p.slice(tarDir.length), drive)
        if (rel === undefined) continue
        const key = entryKey(rel)
        // a repeated path is fine (last wins), but flipping between
        // file and directory would silently discard data.
        const prev = entries.get(key)
        if (h.type === 'Directory') {
          if (prev?.type === 'file') {
            throw error('file/directory collision in tarball', {
              path: rel,
            })
          }
          entries.set(key, { type: 'directory', path: rel })
          continue
        }
        // a file cannot replace the root dir
        if (rel === '') continue
        if (prev?.type === 'directory') {
          throw error('file/directory collision in tarball', {
            path: rel,
          })
        }
        entries.set(key, {
          type: 'file',
          path: rel,
          size: body.length,
          executable: 1 === ((h.mode ?? 0) & 1),
          body,
        })
        break
      }

      case 'GlobalExtendedHeader':
      case 'ExtendedHeader':
      case 'OldExtendedHeader':
      case 'NextFileHasLongPath':
      case 'OldGnuLongPath':
        if (
          maxExtendedHeaderBytes !== undefined &&
          size > maxExtendedHeaderBytes
        ) {
          throw limitError(
            'tarball extended header exceeds maximum bytes',
            'maxExtendedHeaderBytes',
            size,
            maxExtendedHeaderBytes,
          )
        }
        if (h.type === 'GlobalExtendedHeader') {
          gex = readPax(body, gex, true, at)
          // tar programs differ on whether these apply to the entries
          // after a global header, so like tar, refuse them
          if (
            gex.size !== undefined ||
            gex.path !== undefined ||
            gex.linkpath !== undefined
          ) {
            throw error(
              'Invalid tarball: size or path in a global pax header',
              { offset: at },
            )
          }
        } else if (
          h.type === 'ExtendedHeader' ||
          h.type === 'OldExtendedHeader'
        ) {
          ex = readPax(body, ex, false, at)
        } else {
          ex ??= Object.create(null) as HeaderData
          ex.path = body.toString().replace(/\0.*/, '')
        }
        break
    }
  }

  if (sub && !entries.size) {
    throw error('path not found in tarball', { path })
  }

  return [...entries.values()]
}

/* c8 ignore start - drive letters only mean something on Windows */
const cwdDrive = () =>
  process.platform === 'win32' ? driveOf(process.cwd()) : undefined
/* c8 ignore stop */

/**
 * The files and directories in a tarball, as `unpack` would write them,
 * without writing anything: inflates it (gzip is sniffed, `brotli` must
 * be declared, anything else is a raw tar), walks the headers and
 * applies the same path rules. Throws `ETARLIMIT` when a limit in
 * `options` is exceeded.
 *
 * On Windows a path with a drive letter is resolved against the current
 * directory's drive, as `unpack` does against its target's.
 */
export const readEntries = (
  tarData: Buffer,
  options: ReadEntriesOptions = {},
): TarEntry[] => {
  checkLimits(options)
  return parseEntries(
    decompressSync(tarData, options.format, options.maxUnpackedBytes),
    options,
    cwdDrive(),
  )
}
