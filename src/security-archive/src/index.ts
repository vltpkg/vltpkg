import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { LRUCache } from 'lru-cache'
import pRetry, { AbortError } from 'p-retry'
import { asDepID, baseDepID } from '@vltpkg/dep-id'
import { error } from '@vltpkg/error-cause'
import { userAgent } from '@vltpkg/user-agent'
import { XDG } from '@vltpkg/xdg'
import { asPackageReportData, getItemScore } from './types.ts'
import { __CODE_SPLIT_SCRIPT_NAME } from './update-expired.ts'
import type { UpdateExpiredPayload } from './update-expired.ts'
import type { DepID } from '@vltpkg/dep-id'
import type { NodeLike } from '@vltpkg/types'
import type {
  JSONItemResponse,
  PackageReportData,
  SecurityArchiveLike,
  SecurityArchiveRefreshOptions,
} from './types.ts'
import { usesNpmRegistry } from './browser.ts'

export * from './types.ts'
export { npmRegistryURL, usesNpmRegistry } from './browser.ts'

const SOCKET_API_V0_URL = 'https://api.socket.dev/v0/purl?alerts=true'

/**
 * How long a connection waits for another process to release the
 * database, in milliseconds, before it gives up with "database is
 * locked": two commands started together on a cold cache both create
 * it and write to it. update-expired.ts keeps its own copy.
 */
const busyTimeout = 10_000
const SOCKET_PUBLIC_API_TOKEN =
  'sktsec_t_--RAN5U4ivauy4w37-6aoKyYPDt5ZbaT5JBVMqiwKo_api'

// AbortSignal.timeout throws on <0/NaN and overflows to 1ms above 2^31-1
const asTimeout = (raw: unknown): number | undefined => {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 && n <= 2_147_483_647 ?
      n
    : undefined
}

export type DBReadEntry = {
  depID: string
  now: number
  report: string
  start: number
  ttl: number
}

export type DBWriteEntry = [string, string, number, number]

export type SecurityArchiveOptions = LRUCache.OptionsBase<
  DepID,
  PackageReportData,
  unknown
> & {
  /**
   * Security archive does not supports a fetch-on-demand model.
   */
  fetchMethod?: undefined
  /**
   * An optional value for the path in which to store the sqlite db.
   */
  path?: string
  /**
   * Number of retries attempts to reach the remote security API.
   */
  retries?: number
  /**
   * Max ms to wait for the remote security API, incl. retries.
   * Defaults to `VLT_SECURITY_ARCHIVE_TIMEOUT` env or
   * {@link SecurityArchive.defaultTimeout}. Positive integers only,
   * other values are ignored. On timeout, missing packages are left
   * unscanned and a warning is printed unless `quiet`.
   */
  timeout?: number
  /**
   * Print no warnings, for a caller that reports what went wrong
   * itself, e.g. from {@link SecurityArchive.timedOut}. Also skips
   * the background refresh of expired entries, which are still served.
   */
  quiet?: boolean
}

/**
 * A database of security information for given packages from a list of nodes.
 *
 * Using the SecurityArchive.refresh() method will update the local cache
 * with information from the socket.dev APIs or load from the local storage
 * if available. Information about package security is then available
 * using the SecurityArchive.get() method. Remote requests are bounded
 * by the `timeout` option.
 */
export class SecurityArchive
  extends LRUCache<DepID, PackageReportData>
  implements SecurityArchiveLike
{
  #expired = new Set<DepID>()
  #path: string
  #retries: number
  #timeout: number
  #quiet: boolean
  #nodesByName = new Map<string, Set<NodeLike>>()
  #nodesByID = new Map<DepID, NodeLike>()

  /**
   * True if the refresh process was successful and report data is available
   * for all public registry packages from the initial list of nodes.
   */
  ok = false

  /**
   * True if the last refresh() timed out waiting for the remote API.
   */
  timedOut = false

  /**
   * Creates a new security archive instance and starts the refresh process.
   */
  static async start(
    options: SecurityArchiveOptions & SecurityArchiveRefreshOptions,
  ) {
    const archive = new SecurityArchive(options)
    await archive.refresh(options)
    return archive
  }

  /**
   * By default, limits to 100K entries in the in-memory archive.
   */
  static get defaultMax() {
    return 100_000
  }

  /**
   * By default, entries are cached for 3 hours.
   */
  static get defaultTtl() {
    return 1000 * 60 * 60 * 3
  }

  /**
   * By default, remote requests time out after 30 seconds.
   */
  static get defaultTimeout() {
    return 30_000
  }

  constructor(options: SecurityArchiveOptions = {}) {
    super({
      max: SecurityArchive.defaultMax,
      ttl: SecurityArchive.defaultTtl,
      ...options,
      allowStale: true,
    })

    this.#path =
      options.path ?? new XDG('vlt').cache('security-archive.db')
    this.#retries = options.retries ?? 3
    this.#quiet = options.quiet ?? false
    this.#timeout =
      asTimeout(options.timeout) ??
      asTimeout(process.env.VLT_SECURITY_ARCHIVE_TIMEOUT) ??
      SecurityArchive.defaultTimeout
  }

  /**
   * Get the report data for a node, keyed by its base {@link DepID}.
   */
  override get(
    k: DepID,
    options?: Parameters<
      LRUCache<DepID, PackageReportData>['get']
    >[1],
  ) {
    return super.get(baseDepID(k), options)
  }

  /**
   * Check for report data, keyed by the base {@link DepID}.
   */
  override has(k: DepID) {
    return super.has(baseDepID(k))
  }

  /**
   * Store report data for a node, keyed by its base {@link DepID} so
   * peer-suffixed copies of the same package share one entry.
   */
  override set(
    k: DepID,
    v: PackageReportData,
    setOptions?: Parameters<
      LRUCache<DepID, PackageReportData>['set']
    >[2],
  ) {
    return super.set(baseDepID(k), v, setOptions)
  }

  /**
   * Delete the report data stored under the base {@link DepID}.
   */
  override delete(k: DepID) {
    return super.delete(baseDepID(k))
  }

  /**
   * Retrieves a node using its name and version.
   */
  #retrieveNodeByNameVersion(
    name: string,
    version: string,
  ): NodeLike | undefined {
    for (const node of this.#nodesByName.get(name) ?? []) {
      if (node.version === version) {
        return node
      }
    }
  }

  #warn(message: string) {
    // eslint-disable-next-line no-console
    if (!this.#quiet) console.warn(message)
  }

  /**
   * Runs a database step, naming the database file in what it throws:
   * a locked, unreadable or corrupt cache is not a failed fetch.
   */
  #useDatabase<T>(step: () => T): T {
    try {
      return step()
    } catch (err) {
      // node:sqlite throws errors
      const { message } = err as Error
      throw error(
        `Could not use the security data cache at ${this.#path}: ${message}`,
        { path: this.#path, cause: err },
      )
    }
  }

  /**
   * Opens a connection to the database at the given path.
   */
  #openDatabase(): DatabaseSync {
    mkdirSync(dirname(this.#path), { recursive: true })
    const db = new DatabaseSync(this.#path)
    db.exec(`PRAGMA busy_timeout = ${busyTimeout}`)
    db.exec(
      'CREATE TABLE IF NOT EXISTS cache ' +
        '(depID TEXT PRIMARY KEY, report TEXT, ttl INTEGER, start INTEGER) ' +
        // WITHOUT ROWID models a key=value storage,
        // enforcing depID must be unique and not null
        // while using less space and more efficient lookups
        // https://www.sqlite.org/withoutrowid.html
        'WITHOUT ROWID',
    )
    // a busy database can fail this at once; the mode is kept in the file
    try {
      db.exec('PRAGMA journal_mode = WAL')
    } catch {}
    db.exec('PRAGMA synchronous = NORMAL')
    return db
  }

  /**
   * Loads all valid items found in the database into the in-memory cache.
   */
  #loadItemsFromDatabase(
    db: DatabaseSync,
    nodes: NodeLike[],
    blocking: boolean,
  ): void {
    const depIDs: string[] = []
    for (const node of nodes) {
      depIDs.push(`'${baseDepID(node.id)}'`)
    }
    // retrieves from the db packages using their dep-id reference
    // and only include entries that have a valid TTL value
    const dbRead = db.prepare(
      'SELECT depID, report, start, ttl, ' +
        `(SELECT UNIXEPOCH('subsecond') * 1000) as now ` +
        'FROM cache ' +
        `WHERE depID IN (${depIDs.join(',')})`,
    )
    // reset the list of expired entries
    this.#expired.clear()
    for (const entry of dbRead.all() as DBReadEntry[]) {
      const { depID, now, report, start, ttl } = entry
      const id = baseDepID(asDepID(depID))
      try {
        this.set(id, asPackageReportData(JSON.parse(report)), {
          ttl,
          start,
        })
        // stale values are queued up as expired for revalidation
        if (start + ttl < now) {
          this.#expired.add(id)
        }
      } catch {
        // prune any invalid entries from the database
        db.prepare('DELETE FROM cache WHERE depID = ?').run(depID)
      }
    }
    // Spawn a detached process to revalidate expired entries in the
    // background so that cli commands (vlt ls, vlt query) don't hang
    // waiting for stale-while-revalidate requests to complete.
    // A blocking refresh fetches them itself instead.
    if (!blocking) this.#spawnUpdateExpired()
  }

  /**
   * Spawns a detached child process to revalidate expired entries.
   * The process runs independently — the main process does not wait for it.
   */
  #spawnUpdateExpired(): void {
    if (this.#quiet) return
    const expired: UpdateExpiredPayload['expired'] = []
    for (const depID of this.#expired) {
      const node = this.#nodesByID.get(baseDepID(depID))

      /* c8 ignore start */
      if (!node?.version || !node.name) {
        // skip any missing node or nodes without a version/name, this
        // should not happen, but some optional dependencies might
        // end up in this state when reading from the lockfile
        continue
      }
      /* c8 ignore stop */

      expired.push({
        depID: baseDepID(depID),
        name: node.name,
        version: node.version,
      })
    }

    if (!expired.length) {
      return
    }

    const isDeno =
      (globalThis as typeof globalThis & { Deno?: any }).Deno !=
      undefined

    const payload: UpdateExpiredPayload = {
      dbPath: this.#path,
      retries: this.#retries,
      timeout: this.#timeout,
      ttl: SecurityArchive.defaultTtl,
      expired,
    }

    const args = []
    // Deno on Windows does not support detached processes
    /* c8 ignore next */
    const detached = !(isDeno && process.platform === 'win32')

    /* c8 ignore start */
    if (isDeno) {
      args.push(
        '--unstable-node-globals',
        '--unstable-bare-node-builtins',
      )
    }
    /* c8 ignore stop */

    args.push(__CODE_SPLIT_SCRIPT_NAME)

    const proc = spawn(process.execPath, args, {
      detached,
      stdio: ['pipe', 'ignore', 'ignore'],
      env: { ...process.env },
    })

    proc.stdin.write(JSON.stringify(payload))
    proc.stdin.end()

    /* c8 ignore start */
    if (detached) {
      proc.unref()
    }
    /* c8 ignore stop */
  }

  /**
   * Queues up all required packages that are missing from the archive.
   */
  #queueUpRequiredPackages(
    blocking: boolean,
  ): Set<Record<'purl', string>> {
    const queue = new Set<Record<'purl', string>>()
    for (const node of this.#nodesByID.values()) {
      const normalizedId = baseDepID(node.id)
      const missing = !this.has(normalizedId)
      const expired = this.#expired.has(normalizedId)
      // only queue npm-ecosystem registry refs missing from the archive,
      // expired ones are left to the background revalidation unless
      // the refresh is a blocking one
      if (
        usesNpmRegistry(node) &&
        (blocking ? missing || expired : missing && !expired)
      ) {
        const purl = `pkg:npm/${node.name}@${node.version}`
        queue.add({ purl })
      }
    }
    return queue
  }

  /**
   * Fetches security information from the socket.dev API.
   * Returns a string of NDJSON data.
   */
  async #retrieveRemoteData(
    queue: Set<Record<'purl', string>>,
    signal: AbortSignal,
  ): Promise<string> {
    // fetch information from the socket.dev API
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
    // on missing valid auth or API, it should abort the retry logic
    if (req.status === 404) {
      throw new AbortError('Missing API')
    }
    // on any other error throws an error that will trigger retry
    if (!req.ok || !(req.status >= 200 && req.status <= 299)) {
      throw error('Failed to fetch security data', { response: req })
    }

    const str = await req.text()
    return str.trim() + '\n'
  }

  /**
   * Fetches remote data within the configured timeout, retries included.
   * Returns `undefined` on timeout so that queued packages stay unscanned.
   */
  async #fetchRemoteData(
    queue: Set<Record<'purl', string>>,
  ): Promise<string | undefined> {
    const signal = AbortSignal.timeout(this.#timeout)
    try {
      return await pRetry(
        () => this.#retrieveRemoteData(queue, signal),
        { retries: this.#retries, signal },
      )
    } catch (err) {
      if (!signal.aborted) throw err
      this.timedOut = true
      this.#warn(
        `security-archive: timed out after ${this.#timeout}ms fetching security data; ${queue.size} package(s) left unscanned (use :scanned to exclude them). Set VLT_SECURITY_ARCHIVE_TIMEOUT=<ms> to wait longer.`,
      )
    }
  }

  /**
   * Parses and load NDJSON data into the in-memory cache.
   * Returns a set of dep ids that were successfully loaded.
   */
  #loadFromNDJSON(str: string): Set<DepID> {
    // builds a set of dep ids that were successfully fetched and loaded
    const fetchedDepIDs = new Set<DepID>()
    const json = str.split('}\n')
    for (const line of json) {
      if (!line.trim()) continue
      const data = JSON.parse(line + '}') as JSONItemResponse
      // skip the purlError and summary wrapper items the API may
      // include in the stream, they do not describe a package
      if (data._type) continue
      const scope = data.namespace ? `${data.namespace}/` : ''
      const name = `${scope}${data.name}`
      const node = this.#retrieveNodeByNameVersion(
        name,
        String(data.version),
      )
      if (node) {
        const score = getItemScore(data)
        // a package that socket.dev has not finished analyzing yet
        // comes back without a score, leave it out of the archive so
        // that it gets requested again on the next run
        if (!score) continue
        const normalizedId = baseDepID(node.id)
        fetchedDepIDs.add(normalizedId)
        this.set(
          normalizedId,
          asPackageReportData({
            ...data,
            score,
          }),
        )
      } else {
        this.#warn(
          `security-archive: failed to find node for ${scope}${data.name}@${data.version} found in the response.`,
        )
      }
    }
    return fetchedDepIDs
  }

  /**
   * Store new in-memory items to the database.
   */
  #storeNewItemsToDatabase(
    db: DatabaseSync,
    depIDs: Set<DepID>,
  ): void {
    const insertData: DBWriteEntry[] = []
    for (const depID of depIDs) {
      const entry = this.info(depID)
      if (entry?.start && entry.ttl) {
        insertData.push([
          depID,
          JSON.stringify(entry.value),
          entry.start,
          entry.ttl,
        ])
      }
    }
    const dbWrite = db.prepare(
      'INSERT OR REPLACE INTO cache (depID, report, start, ttl) ' +
        'VALUES (?, ?, ?, ?)',
    )
    for (const data of insertData) {
      dbWrite.run(...data)
    }
  }

  /**
   * Validates that all npm-ecosystem packages in the nodes
   * have a valid report data in the current in-memory cache.
   */
  #validateReportData() {
    for (const node of this.#nodesByID.values()) {
      if (usesNpmRegistry(node)) {
        if (!this.has(baseDepID(node.id))) {
          this.ok = false
          return
        }
      }
    }
    this.ok = true
  }

  /**
   * Starts the security archive by providing an array of {@link NodeLike} instances,
   * its registry-based nodes are going to be used as valid potential entries.
   *
   * Any entry that is missing from the persisted cached values are going
   * to be requested in a batch-request to the remote socket.dev API.
   */
  async refresh({
    nodes,
    revalidate = 'background',
  }: SecurityArchiveRefreshOptions) {
    const blocking = revalidate === 'blocking'
    // should start by clearing the current in-memory cache
    this.clear()
    this.timedOut = false

    const db = this.#useDatabase(() => this.#openDatabase())

    // indexes nodes by name and id for quick lookup
    this.#nodesByName.clear()
    this.#nodesByID.clear()
    for (const node of nodes) {
      /* c8 ignore start */
      const setByName =
        this.#nodesByName.get(node.name ?? '') ?? new Set()
      setByName.add(node)
      this.#nodesByName.set(node.name ?? '', setByName)
      /* c8 ignore stop */
      this.#nodesByID.set(baseDepID(node.id), node)
    }

    try {
      this.#useDatabase(() =>
        this.#loadItemsFromDatabase(db, nodes, blocking),
      )

      const queue = this.#queueUpRequiredPackages(blocking)
      const refreshed = new Set<DepID>()
      // only reach for the remote API if there are packages queued up
      if (queue.size > 0) {
        const res = await this.#fetchRemoteData(queue)
        // on timeout nothing is loaded nor cached
        if (res !== undefined) {
          const ids = this.#loadFromNDJSON(res)
          for (const id of ids) refreshed.add(id)
          // what the feed answered is used either way: a cache that
          // cannot be written to only costs the next run a request
          try {
            this.#storeNewItemsToDatabase(db, ids)
          } catch (err) {
            this.#warn(
              `security-archive: could not save to the cache at ${this.#path}: ${(err as Error).message}`,
            )
          }
        }
      }

      // a blocking refresh only keeps expired entries it could refresh
      if (blocking) {
        for (const id of this.#expired) {
          if (!refreshed.has(id)) this.delete(id)
        }
      }

      // validates the refresh process was successful
      this.#validateReportData()
    } finally {
      this.#close(db)
    }
  }

  /**
   * Closes the database connection and cleans up the internal state.
   */
  #close(db: DatabaseSync) {
    // a busy database can fail this at once; the next run optimizes
    try {
      db.exec('PRAGMA optimize')
    } catch {}
    db.close()
    // clean up internal state
    this.#expired.clear()
  }

  /**
   * Outputs the current in-memory cache as a JSON object.
   */
  toJSON() {
    const obj: Record<DepID, PackageReportData> = {}
    for (const [key, value] of this.dump()) {
      obj[key] = value.value
    }
    return obj
  }
}
