import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import pRetry, { AbortError } from 'p-retry'
import { asDepID, baseDepID } from '@vltpkg/dep-id'
import { error } from '@vltpkg/error-cause'
import { userAgent } from '@vltpkg/user-agent'
import { asPackageReportData, getItemScore } from './types.ts'
import type { DepID } from '@vltpkg/dep-id'
import type { JSONItemResponse } from './types.ts'
import type EventEmitter from 'node:events'

/**
 * How long a connection waits for another process to release the
 * security archive database, in milliseconds: the same as index.ts's,
 * which cannot import it from here, since the bundle swaps this script
 * for a stub that only exports its name.
 */
const busyTimeout = 10_000

export const __CODE_SPLIT_SCRIPT_NAME = import.meta.filename

const SOCKET_API_V0_URL = 'https://api.socket.dev/v0/purl?alerts=true'
const SOCKET_PUBLIC_API_TOKEN =
  'sktsec_t_--RAN5U4ivauy4w37-6aoKyYPDt5ZbaT5JBVMqiwKo_api'

/**
 * Serialized payload sent to the detached process via stdin.
 */
export type UpdateExpiredPayload = {
  /** Path to the sqlite database */
  dbPath: string
  /** Number of retries for fetching remote data */
  retries: number
  /** Max ms for the remote request, incl. retries */
  timeout: number
  /** TTL in ms to use for new entries */
  ttl: number
  /** Expired entries to revalidate */
  expired: ExpiredEntry[]
}

/**
 * Minimal serialized information for each expired entry.
 * Only carries what's needed for the API call + DB write.
 */
export type ExpiredEntry = {
  depID: DepID
  name: string
  version: string
}

/* c8 ignore start */
const isMain = (path?: string) =>
  path === __CODE_SPLIT_SCRIPT_NAME ||
  path === pathToFileURL(__CODE_SPLIT_SCRIPT_NAME).toString()
/* c8 ignore stop */

/**
 * Fetches security information from the socket.dev API.
 */
const retrieveRemoteData = async (
  queue: Set<Record<'purl', string>>,
  retries: number,
  timeout: number,
): Promise<string> => {
  const signal = AbortSignal.timeout(timeout)
  return pRetry(
    async () => {
      const req = await fetch(SOCKET_API_V0_URL, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${SOCKET_PUBLIC_API_TOKEN}:`).toString('base64url')}`,
          'User-Agent': userAgent,
        },
        body: JSON.stringify({
          components: Array.from(queue),
        }),
        signal,
      })
      if (req.status === 404) {
        throw new AbortError('Missing API')
      }
      if (!req.ok || !(req.status >= 200 && req.status <= 299)) {
        throw error('Failed to fetch security data', {
          response: req,
        })
      }
      const str = await req.text()
      return str.trim() + '\n'
    },
    { retries, signal },
  )
}

/**
 * Main entrypoint for the detached process.
 * Reads a JSON payload from stdin, fetches updated security data,
 * and writes it back to the SQLite database.
 */
export const main = async (
  input: EventEmitter = process.stdin,
): Promise<boolean> => {
  const payload = await new Promise<UpdateExpiredPayload>(
    (resolve, reject) => {
      const chunks: Buffer[] = []
      let chunkLen = 0
      input.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
        chunkLen += chunk.length
      })
      input.on('end', () => {
        try {
          const raw = Buffer.concat(chunks, chunkLen).toString()
          resolve(JSON.parse(raw) as UpdateExpiredPayload)
          /* c8 ignore start */
        } catch (err) {
          reject(err)
        }
        /* c8 ignore stop */
      })
      /* c8 ignore next */
      input.on('error', reject)
    },
  )

  const { dbPath, retries, timeout, ttl, expired } = payload
  if (!expired.length) {
    return false
  }

  // Build purl queue from expired entries
  const expiredQueue = new Set<Record<'purl', string>>()
  // Build a lookup map: name@version -> depID
  const entryByNameVersion = new Map<string, ExpiredEntry>()
  for (const entry of expired) {
    const purl = `pkg:npm/${entry.name}@${entry.version}`
    expiredQueue.add({ purl })
    entryByNameVersion.set(`${entry.name}@${entry.version}`, entry)
  }

  // Fetch updated data
  const res = await retrieveRemoteData(expiredQueue, retries, timeout)

  // Parse NDJSON response and collect results
  const now = Date.now()
  const results: {
    depID: string
    report: string
    start: number
    ttl: number
  }[] = []

  const json = res.split('}\n')
  for (const line of json) {
    if (!line.trim()) continue
    const data = JSON.parse(line + '}') as JSONItemResponse
    // skip the purlError and summary wrapper items the API may
    // include in the stream, they do not describe a package
    if (data._type) continue
    const scope = data.namespace ? `${data.namespace}/` : ''
    const name = `${scope}${data.name}`
    const key = `${name}@${data.version}`
    const entry = entryByNameVersion.get(key)

    if (!entry) {
      // eslint-disable-next-line no-console
      console.warn(
        `security-archive: failed to find entry for ${key} found in the response.`,
      )
      continue
    }

    const score = getItemScore(data)
    // a package that socket.dev has not finished analyzing yet comes
    // back without a score, keep the stale entry rather than replacing
    // it with an invalid one
    if (!score) continue

    const reportData = asPackageReportData({
      ...data,
      score,
    })

    results.push({
      depID: baseDepID(asDepID(entry.depID)),
      report: JSON.stringify(reportData),
      start: now,
      ttl,
    })
  }

  if (!results.length) {
    return false
  }

  // Write to database
  mkdirSync(dirname(dbPath), { recursive: true })
  const db = new DatabaseSync(dbPath)
  db.exec(`PRAGMA busy_timeout = ${busyTimeout}`)
  db.exec(
    'CREATE TABLE IF NOT EXISTS cache ' +
      '(depID TEXT PRIMARY KEY, report TEXT, ttl INTEGER, start INTEGER) ' +
      'WITHOUT ROWID',
  )
  // a busy database can fail this at once; the mode is kept in the file
  try {
    db.exec('PRAGMA journal_mode = WAL')
  } catch {}
  db.exec('PRAGMA synchronous = NORMAL')

  const dbWrite = db.prepare(
    'INSERT OR REPLACE INTO cache (depID, report, start, ttl) ' +
      'VALUES (?, ?, ?, ?)',
  )
  for (const { depID, report, start, ttl: entryTtl } of results) {
    dbWrite.run(depID, report, start, entryTtl)
  }

  // a busy database can fail this at once; the next run optimizes
  try {
    db.exec('PRAGMA optimize')
  } catch {}
  db.close()
  return true
}

/* c8 ignore start */
if (isMain(process.argv[1])) {
  process.title = 'vlt-security-archive-update'
  const res = await main(process.stdin)
  if (!res) {
    process.exit(1)
  }
}
/* c8 ignore stop */
