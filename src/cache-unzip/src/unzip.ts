import { Cache } from '@vltpkg/cache'
import { error } from '@vltpkg/error-cause'
import { createReadStream, rmSync } from 'node:fs'
import { setPriority } from 'node:os'
import { pathToFileURL } from 'node:url'
import { debuglog } from 'node:util'
import { gunzipSync } from 'node:zlib'
import type { Integrity } from '@vltpkg/types'
import type EventEmitter from 'node:events'
import { explode, laneCount } from './explode.ts'

export const __CODE_SPLIT_SCRIPT_NAME = import.meta.filename

const debug = debuglog('vlt')

// same bound as @vltpkg/tar unpack: don't inflate decompression
// bombs, just leave them gzipped in the cache.
const MAX_DECOMPRESSION_RATIO = 1000
const defaultMaxUnpackedBytes = 2 * 1024 * 1024 * 1024
const parseMaxUnpackedBytes = (raw: string | undefined): number => {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1 ?
      Math.floor(n)
    : defaultMaxUnpackedBytes
}
const maxUnpackedBytes = parseMaxUnpackedBytes(
  process.env.VLT_TAR_MAX_UNPACKED_BYTES,
)
// same chunk sizing as @vltpkg/tar unpack: one output chunk, sized from
// the gzip trailer, within `max` and a cap (zlib reserves it up front)
const minChunk = 64 * 1024
const maxChunk = 256 * 1024 * 1024
const gzipChunkSize = (body: Uint8Array, max: number) => {
  const n = body.byteLength
  const isize =
    n < 4 ? 0 : (
      new DataView(body.buffer, body.byteOffset, n).getUint32(
        n - 4,
        true,
      )
    )
  return Math.min(
    maxChunk,
    Math.max(minChunk, Math.min(isize + 1, max + 1)),
  )
}

const isMain = (path?: string) =>
  path === __CODE_SPLIT_SCRIPT_NAME ||
  path === pathToFileURL(__CODE_SPLIT_SCRIPT_NAME).toString()

/**
 * Explode the tarball cache entries at the keys read from `input` into
 * the global store root `store`, if given, then rewrite the rest
 * un-gzipped: entries this run exploded stay gzipped.
 * `VLT_CACHE_UNZIP=0` never un-gzips, `=1` un-gzips every entry,
 * before exploding. Keys are `\0`-separated, each optionally followed
 * by `\t` and the integrity it is cached under. False on no `path` or
 * `input`, or a failed explode; throws on a corrupt gzip.
 */
const main = async (
  path: undefined | string,
  input?: EventEmitter,
  store?: string,
) => {
  if (!path || !input) {
    return false
  }

  const items = await new Promise<string[]>(res => {
    const chunks: Buffer[] = []
    let chunkLen = 0
    input.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
      chunkLen += chunk.length
    })
    input.on('end', () => {
      res(
        Buffer.concat(chunks, chunkLen)
          .toString()
          .split('\0')
          .filter(i => !!i),
      )
    })
  })
  const integrities = new Map<string, Integrity>()
  const keys = items.map(item => {
    const [key, integrity] = item.split('\t') as [string, Integrity?]
    if (integrity) integrities.set(key, integrity)
    return key
  })

  if (!keys.length) {
    return true
  }

  const cache = new Cache({ path })
  const mode = process.env.VLT_CACHE_UNZIP
  const unzip = async (ks: string[]) => {
    const results: PromiseSettledResult<boolean>[] = []
    if (mode === '0') return results
    let next = 0
    const lane = async () => {
      for (;;) {
        const i = next++
        const k = ks[i]
        if (k === undefined) return
        ;[results[i]] = await Promise.allSettled([
          unzipEntry(cache, k, integrities.get(k)),
        ])
        // done with it; a pending disk write keeps its own reference
        cache.delete(k)
      }
    }
    await Promise.all(
      Array.from({ length: laneCount(ks.length) }, lane),
    )
    return results
  }
  const all = mode === '1' ? await unzip(keys) : undefined
  // explode then reads the rewritten entries back from disk
  if (all) await cache.promise()
  const s =
    store ? await explode(cache, store, keys, integrities) : undefined
  const results =
    all ?? (await unzip(keys.filter(k => !s?.exploded.has(k))))
  await cache.promise()
  let unzipped = 0
  let rejected: PromiseRejectedResult | undefined
  for (const r of results) {
    if (r.status === 'rejected') rejected ??= r
    else if (r.value) unzipped++
  }
  debug(
    'cache-unzip: keys=%d exploded=%d unzipped=%d',
    keys.length,
    s?.written ?? 0,
    unzipped,
  )
  if (rejected) throw rejected.reason
  return !s?.failed
}

const readSize = (buf: Buffer, offset: number) => {
  const a = buf[offset]
  const b = buf[offset + 1]
  const c = buf[offset + 2]
  const d = buf[offset + 3]

  // not possible, we check the length
  /* c8 ignore start */
  if (
    a === undefined ||
    b === undefined ||
    c === undefined ||
    d === undefined
  ) {
    throw error('Invalid buffer, not long enough to readSize', {
      found: buf,
      offset,
    })
  }
  /* c8 ignore stop */

  return (a << 24) | (b << 16) | (c << 8) | d
}

/**
 * Rewrite the cache entry at `key`, or at the integrity it is cached
 * `under`, un-gzipped. True if it was. Throws on a corrupt gzip.
 */
const unzipEntry = async (
  cache: Cache,
  key: string,
  under?: Integrity,
): Promise<boolean> => {
  const buffer = await cache.fetch(key, {
    context: { integrity: under },
  })
  if (!buffer || buffer.length < 4) return false
  const headSizeOriginal = readSize(buffer, 0)
  const body = buffer.subarray(headSizeOriginal)
  if (body[0] !== 0x1f || body[1] !== 0x8b) return false
  const max = Math.min(
    maxUnpackedBytes,
    body.length * MAX_DECOMPRESSION_RATIO,
  )
  let unz: Buffer
  try {
    unz = gunzipSync(body, {
      maxOutputLength: max,
      chunkSize: gzipChunkSize(body, max),
    })
  } catch (er) {
    if (
      (er as NodeJS.ErrnoException).code !== 'ERR_BUFFER_TOO_LARGE'
    ) {
      throw er
    }
    return false
  }
  const headersBuffer = buffer.subarray(7, headSizeOriginal)
  const headers: Buffer[] = []
  let i = 0
  let sawEncoding = false
  let isEncoding = false
  let isContentLength = false
  let isIntegrity = false
  let integrity: undefined | Integrity = undefined
  while (i < headersBuffer.length - 4) {
    const size = readSize(headersBuffer, i)
    const h = headersBuffer.subarray(i + 4, i + size)
    if (isEncoding) {
      isEncoding = false
      headers.push(Buffer.from('identity'))
    } else if (isContentLength) {
      isContentLength = false
      i += size
      continue
    } else if (isIntegrity) {
      isIntegrity = false
      integrity = h.toString() as Integrity
      headers.push(h)
    } else {
      if (headers.length % 2 === 0) {
        // it's a key
        if (h.toString().toLowerCase() === 'content-length') {
          isContentLength = true
          i += size
          continue
        }
        if (
          !sawEncoding &&
          h.toString().toLowerCase() === 'content-encoding'
        ) {
          sawEncoding = true
          isEncoding = true
        } else if (
          !integrity &&
          h.toString().toLowerCase() === 'integrity'
        ) {
          isIntegrity = true
        }
      }
      headers.push(h)
    }
    i += size
  }
  if (!sawEncoding) {
    headers.push(
      Buffer.from('content-encoding'),
      Buffer.from('identity'),
    )
  }
  headers.push(
    Buffer.from('content-length'),
    Buffer.from(String(unz.byteLength)),
  )
  const sb = buffer.subarray(4, 7)
  const chunks: Buffer[] = [sb]
  let headLength = sb.byteLength + 4
  for (const h of headers) {
    const hlBuf = Buffer.allocUnsafe(4)
    const hl = h.byteLength + 4
    headLength += hl
    hlBuf.set(
      [
        (hl >> 24) & 0xff,
        (hl >> 16) & 0xff,
        (hl >> 8) & 0xff,
        hl & 0xff,
      ],
      0,
    )
    chunks.push(hlBuf, h)
  }
  const hlBuf = Buffer.allocUnsafe(4)
  hlBuf.set(
    [
      (headLength >> 24) & 0xff,
      (headLength >> 16) & 0xff,
      (headLength >> 8) & 0xff,
      headLength & 0xff,
    ],
    0,
  )
  chunks.unshift(hlBuf)
  chunks.push(unz)
  cache.set(key, Buffer.concat(chunks, headLength + unz.length), {
    integrity,
  })
  return true
}

if (isMain(process.argv[1])) {
  process.title = 'vlt-cache-unzip'
  const [, , path, keys, store] = process.argv
  try {
    setPriority(19)
    /* c8 ignore next */
  } catch {}
  const res = await main(
    path,
    keys ?
      createReadStream(keys).once('end', () =>
        rmSync(keys, { force: true }),
      )
    : undefined,
    store,
  )
  if (!res) {
    process.exit(1)
  }
}

export default main
