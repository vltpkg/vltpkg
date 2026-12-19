import type { Cache } from '@vltpkg/cache'
import {
  readStoreIndex,
  storeIndexPath,
} from '@vltpkg/tar/store-index'
import { unpackToStoreSync } from '@vltpkg/tar/unpack'
import { integrityHex, tarballFormat } from '@vltpkg/types'
import type { Integrity, TarballFormat } from '@vltpkg/types'
import {
  lstatSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { debuglog } from 'node:util'

const debug = debuglog('vlt')

/** `store-linker` values that read from the global store. */
const linkers = new Set(['auto', 'hardlink', 'clone', 'copy'])

/** True when `VLT_STORE_LINKER` enables the global store. */
export const storeEnabled = () =>
  linkers.has(process.env.VLT_STORE_LINKER ?? '')

// a killed child leaves its tmp behind, and nothing else removes it
const STALE_MS = 60 * 60 * 1000

export type ExplodeSummary = {
  /** keys this run wrote to the store */
  exploded: Set<string>
  written: number
  /** already in the store, or another writer won */
  skipped: number
  /** missing, or not a tarball with a sha512 integrity */
  ignored: number
  failed: number
  bytes: number
  ms: number
}

const parseConcurrency = (raw: string | undefined): number => {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1
}

/** Lanes to read `n` entries: `VLT_CACHE_EXPLODE_CONCURRENCY`, default 1. */
export const laneCount = (n: number) =>
  Math.min(
    parseConcurrency(process.env.VLT_CACHE_EXPLODE_CONCURRENCY),
    n,
  )

const rm = (path: string) =>
  rmSync(path, { recursive: true, force: true })

// the integrity header of an encoded cache entry
const entryIntegrity = (buf: Buffer): string | undefined => {
  const headSize = buf.readUInt32BE(0)
  let key: string | undefined
  for (let i = 7, size: number; i + 4 <= headSize; i += size) {
    size = Math.max(4, buf.readUInt32BE(i))
    const h = buf.toString('utf8', i + 4, i + size)
    if (key === undefined) key = h.toLowerCase()
    else if (key === 'integrity') return h
    else key = undefined
  }
}

const sweep = (tmp: string) => {
  let names: string[]
  try {
    names = readdirSync(tmp)
  } catch {
    return
  }
  const now = Date.now()
  for (const name of names) {
    const p = join(tmp, name)
    try {
      if (now - lstatSync(p).mtimeMs > STALE_MS) rm(p)
      /* c8 ignore next */
    } catch {}
  }
}

let seq = 0

/**
 * Explode one cache entry into `store`. Returns the bytes written,
 * 'skipped' if already present, 'ignored' without a sha512
 * integrity. An entry dir without a valid sidecar is redone. Throws on
 * a bad tarball.
 *
 * `format` comes from the entry's key, which is its URL: brotli bytes
 * carry no signature, so a `.tar.br` would otherwise be mistaken for a
 * raw tar and explode to garbage.
 */
const explodeEntry = (
  store: string,
  buf: Buffer,
  format?: TarballFormat,
): number | 'skipped' | 'ignored' => {
  const hex = integrityHex(entryIntegrity(buf))
  if (!hex) return 'ignored'
  const entry = join(store, hex)
  if (lstatSync(entry, { throwIfNoEntry: false })) {
    // writers publish the sidecar first, so this is damage
    if (readStoreIndex(entry)) return 'skipped'
    rm(entry)
  }
  const n = `${process.pid}.${seq++}`
  const tmp = join(store, '.tmp', `${hex}.${n}`)
  const sideTmp = join(store, '.tmp', `${hex}.json.${n}`)
  const { index } = unpackToStoreSync(
    buf.subarray(buf.readUInt32BE(0)),
    tmp,
    format,
  )
  try {
    // sidecar first: an entry dir without one is a store miss
    writeFileSync(sideTmp, JSON.stringify(index))
    renameSync(sideTmp, storeIndexPath(entry))
    renameSync(tmp, entry)
  } catch (er) {
    rm(tmp)
    rm(sideTmp)
    // another writer won the rename
    if (lstatSync(entry, { throwIfNoEntry: false })) return 'skipped'
    throw er
  }
  let bytes = 0
  for (const [, size] of index.files) bytes += size
  return bytes
}

/**
 * Explode the tarball cache entries at `keys` into the global store
 * root `store`, one `<integrity-hex>` dir plus sidecar index each.
 * `integrities` maps keys to the integrity they may be cached under
 * when their own entry is gone. No-op unless {@link storeEnabled}.
 */
export const explode = async (
  cache: Cache,
  store: string,
  keys: string[],
  integrities?: Map<string, Integrity>,
): Promise<ExplodeSummary | undefined> => {
  if (!storeEnabled()) return
  const start = performance.now()
  const s: ExplodeSummary = {
    exploded: new Set(),
    written: 0,
    skipped: 0,
    ignored: 0,
    failed: 0,
    bytes: 0,
    ms: 0,
  }
  sweep(join(store, '.tmp'))
  let next = 0
  const lane = async () => {
    for (;;) {
      const key = keys[next++]
      if (key === undefined) return
      const buf = await cache.fetch(key, {
        context: { integrity: integrities?.get(key) },
      })
      // done with it; a pending disk write keeps its own reference
      cache.delete(key)
      if (!buf) {
        s.ignored++
        continue
      }
      try {
        const res = explodeEntry(store, buf, tarballFormat(key))
        if (typeof res === 'number') {
          s.exploded.add(key)
          s.written++
          s.bytes += res
        } else s[res]++
      } catch (er) {
        s.failed++
        debug('global store: explode failed', key, er)
      }
    }
  }
  await Promise.all(
    Array.from({ length: laneCount(keys.length) }, lane),
  )
  s.ms = Math.round(performance.now() - start)
  debug(
    'global store: explode written=%d skipped=%d ignored=%d failed=%d bytes=%d ms=%d',
    s.written,
    s.skipped,
    s.ignored,
    s.failed,
    s.bytes,
    s.ms,
  )
  return s
}
