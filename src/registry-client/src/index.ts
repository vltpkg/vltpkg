import { Cache } from '@vltpkg/cache'
import { register as cacheUnzipRegister } from '@vltpkg/cache-unzip'
import { error } from '@vltpkg/error-cause'
import { asError } from '@vltpkg/types'
import { logRequest } from '@vltpkg/output'
import type { Integrity } from '@vltpkg/types'
import { urlOpen } from '@vltpkg/url-open'
import { XDG } from '@vltpkg/xdg'
import { randomUUID } from 'node:crypto'
import {
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, resolve } from 'node:path'
import { setMaxListeners } from 'node:events'
import { pipeline } from 'node:stream'
import type { Readable } from 'node:stream'
import { setTimeout } from 'node:timers/promises'
import { createGunzip } from 'node:zlib'
import type { Dispatcher, RetryHandler } from 'undici'
import { RetryAgent } from 'undici'
import { userAgent } from '@vltpkg/user-agent'
import { addHeader } from './add-header.ts'
import type { RegistryURLs, Token } from './auth.ts'
import {
  clearRuntimeTokens,
  defaultRegistryKey,
  deleteToken,
  getKC,
  getToken,
  getTokenByURL,
  isToken,
  keychains,
  normalizeRegistryKey,
  registryBase,
  registryKeys,
  runtimeTokens,
  setRuntimeToken,
  setToken,
} from './auth.ts'
import type { JSONObj } from './cache-entry.ts'
import { CacheEntry } from './cache-entry.ts'
import { register } from './cache-revalidate.ts'
import { getHeader } from './get-header.ts'
import { handleCacheHitResponse } from './handle-304-response.ts'
import { otplease } from './otplease.ts'
import { getDispatcher } from './proxy.ts'
import type { DispatcherOptions } from './proxy.ts'
import { isRedirect, redirect } from './redirect.ts'
import {
  assertOk,
  registryErrorMessage,
  requestError,
  statusText,
} from './registry-error.ts'
import type { ErrorResponse } from './registry-error.ts'
import { setCacheHeaders } from './set-cache-headers.ts'
import type { TokenResponse } from './token-response.ts'
import { getTokenResponse } from './token-response.ts'
import type { WebAuthChallenge } from './web-auth-challenge.ts'
import { getWebAuthChallenge } from './web-auth-challenge.ts'
import { collectHeaders, readBody } from './response.ts'
import { retry } from './retry.ts'
import { storeRoot } from './store-root.ts'
import { oidc } from './oidc.ts'
import type { OidcOptions } from './oidc.ts'

// eslint-disable-next-line no-console
const log = (msg: string) => console.error(msg)

export {
  assertOk,
  CacheEntry,
  clearRuntimeTokens,
  defaultRegistryKey,
  deleteToken,
  getKC,
  getToken,
  getTokenByURL,
  isToken,
  keychains,
  normalizeRegistryKey,
  oidc,
  registryBase,
  registryErrorMessage,
  registryKeys,
  requestError,
  runtimeTokens,
  setRuntimeToken,
  setToken,
  storeRoot,
  type ErrorResponse,
  type JSONObj,
  type OidcOptions,
  type RegistryURLs,
  type Token,
  type TokenResponse,
  type WebAuthChallenge,
}

/** A response body read straight out of the cache file. */
export type CachedBody = {
  /** the cache file it came from */
  path: string
  /** the cache key of the request */
  key: string
  /** the body, a view into the file's bytes */
  body: Buffer
  /** the hash the entry was stored under, if it has one */
  integrity?: Integrity
  /** the body on disk is gzipped (`body` may be un-gzipped) */
  gzip: boolean
}

/**
 * A valid cached tarball found by {@link RegistryClient.cachedTarball}.
 * Only the head was read: the body is still on disk.
 */
export type CachedTarball = {
  /** the cache file it is in */
  path: string
  /** the cache key of the request */
  key: string
  /** the size of the body on disk, in bytes */
  bytes: number
  /** the hash the entry was stored under, if it has one */
  integrity?: Integrity
  /** the body on disk is gzipped */
  gzip: boolean
}

export type CacheableMethod = 'GET' | 'HEAD'
export const isCacheableMethod = (m: unknown): m is CacheableMethod =>
  m === 'GET' || m === 'HEAD'

// A head is about a kilobyte. This limit exists only so that a corrupt
// length cannot make us allocate something enormous.
const maxHeadSize = 1024 * 1024

export const cacheKey = (method: string, url: URL | string): string =>
  `${method !== 'GET' ? method + ' ' : ''}${url}`

export type RegistryClientOptions = RegistryURLs & {
  /**
   * Path on disk where the cache should be stored
   *
   * Defaults to the XDG cache folder for `vlt/registry-client`
   */
  cache?: string
  /** Global store root. Defaults to {@link storeRoot} of `cache`. */
  storeRoot?: string
  /**
   * Number of retries to perform when encountering network errors or
   * likely-transient errors from git hosts.
   */
  'fetch-retries'?: number
  /** The exponential backoff factor to use when retrying git hosts */
  'fetch-retry-factor'?: number
  /** Number of milliseconds before starting first retry */
  'fetch-retry-mintimeout'?: number
  /** Maximum number of milliseconds between two retries */
  'fetch-retry-maxtimeout'?: number

  /** the identity to use for storing auth tokens */
  identity?: string

  /**
   * If the server does not serve a `stale-while-revalidate` value in the
   * `cache-control` header, then this multiplier is applied to the `max-age`
   * or `s-maxage` values.
   *
   * By default, this is `60`, so for example a response that is cacheable for
   * 5 minutes will allow a stale response while revalidating for up to 5
   * hours.
   *
   * If the server *does* provide a `stale-while-revalidate` value, then that
   * is always used.
   *
   * Set to 0 to prevent any `stale-while-revalidate` behavior unless
   * explicitly allowed by the server's `cache-control` header.
   */
  'stale-while-revalidate-factor'?: number

  /** aborts every request this client makes */
  signal?: AbortSignal
}

export type RegistryClientRequestOptions = Omit<
  Dispatcher.RequestOptions,
  'method' | 'path'
> & {
  /**
   * `path` should not be set when using the RegistryClient.
   * It will be overwritten with the path on the URL being requested.
   * This only here for compliance with the DispatchOptions base type.
   * @deprecated
   */
  path?: string

  /**
   * Method is optional, defaults to 'GET'
   */
  method?: Dispatcher.DispatchOptions['method']
  /**
   * Provide an SRI string to verify integrity of the item being fetched.
   *
   * This is only relevant when it must make a request to the registry. Once in
   * the local disk cache, items are assumed to be trustworthy.
   */
  integrity?: Integrity

  /**
   * Set to true only when this exact url and `integrity` pair was already
   * verified earlier in this process (see `PackageInfoClient`'s trusted
   * integrities), so the body is not hashed again. The server-sent
   * `integrity` header is dropped unless this is set. Trust is never
   * inferred from the registry that serves the item.
   */
  trustIntegrity?: boolean

  /**
   * With no `integrity` to expect, check the body against the RFC 9530
   * `Repr-Digest` the server sent with it. `'required'` also rejects a
   * response that carries no digest. Runs before the response is cached,
   * so a body that fails is never served from the cache later.
   */
  verifyDigest?: boolean | 'required'

  /**
   * Follow up to 10 redirections by default. Set this to 0 to just return
   * the 3xx response. If the max redirections are expired, and we still get
   * a redirection response, then fail the request. Redirection cycles are
   * always treated as an error.
   */
  maxRedirections?: number

  /**
   * the number of redirections that have already been seen. This is used
   * internally, and should always start at 0.
   * @internal
   */
  redirections?: Set<string>

  /**
   * Set to `false` to suppress ANY lookups from cache. This will also
   * prevent storing the result to the cache.
   */
  useCache?: false

  /**
   * Set to `false` to fetch from the network without looking in the
   * cache first, on this url and on every url it redirects to, while
   * still storing the result. No cached entry is served, stale or
   * not, or revalidated, so nothing is sent conditionally either.
   *
   * Meant for an entry that cannot be trusted any more:
   * `forceRevalidate` would still hand it back on a 304, and evicting
   * it does not stop a redirect from reading the entry under the final
   * url back instead.
   */
  readCache?: false

  /**
   * Set to pass an `npm-otp` header on the request.
   *
   * This should not be set except by the RegistryClient itself, when
   * we receive a 401 response with an OTP challenge.
   * @internal
   */
  otp?: string

  /**
   * Set to false to explicitly prevent `stale-while-revalidate` behavior,
   * for use in revalidating while stale.
   * @internal
   */
  staleWhileRevalidate?: false

  /**
   * Revalidate a cached response even when it is still within max-age.
   * Conditional request headers are still sent when available.
   * `'background'`: serve an entry still within max-age and revalidate
   * it after exit; older entries revalidate first.
   * @internal
   */
  forceRevalidate?: boolean | 'background'

  /**
   * Milliseconds the host gets to accept the connection. Unset: as long
   * as the OS waits (minutes, for a host that drops packets). An abort
   * can't end that wait, so a caller that would give up on such a host
   * sets this. Such requests use a connection pool of their own.
   */
  connectTimeout?: number
}

/**
 * The `User-Agent` header sent with every request. Re-exported from
 * `@vltpkg/user-agent`, which is where the value is defined, so that
 * existing importers of this package keep working.
 */
export { userAgent }

// Agent-level knobs only. Do not spread these onto per-request options —
// connections/pipelining/keepAlive/connect are ignored at dispatch time,
// and bodyTimeout/headersTimeout would clobber caller overrides.
//
// Keep undici (not globalThis.fetch): fetch measured +56% user CPU and
// +90–140MB RSS on the same 753-body install workload.
// pipelining:1 is intentional — pipelining:10 had no measured CPU benefit
// and HOL-blocks packuments behind large tarballs; some CDNs drop pipelined
// requests.
// connections scales with reify's in-flight cap ((cores-1)*8, see
// src/graph/src/reify/index.ts) so tarball fetches don't queue behind
// the pool on many-core machines. The floor of 64 bounds cold-start TLS
// on small machines; the ceiling of 128 avoids connection storms and
// CDN throttling beyond what reify can consume.
// HTTP/2 (allowH2) is untested and unjustified while transport CPU is ~1/4
// of body handling.
// keepAliveTimeoutThreshold: undici default. Values >= the server's
// Keep-Alive hint (Node http: timeout=5) reset the socket every response.
const connectOptions = {
  timeout: 600_000,
  keepAlive: true,
  keepAliveInitialDelay: 30_000,
  sessionTimeout: 600,
}
const agentOptions: DispatcherOptions = {
  bodyTimeout: 600_000,
  headersTimeout: 600_000,
  keepAliveMaxTimeout: 1_200_000,
  keepAliveTimeout: 600_000,
  connect: connectOptions,
  connections: Math.min(
    128,
    Math.max(64, (availableParallelism() - 1) * 8),
  ),
  pipelining: 1,
}

// a url's path without trailing slashes, and its query: `/` at the
// root of a host, as a request needs one
const requestPath = (u: URL) =>
  (u.pathname.replace(/\/+$/, '') || '/') + u.search

const xdg = new XDG('vlt')

const defaultCacheMaxSize = 256 * 1024 * 1024

const parseCacheMaxSize = (raw: string | undefined): number => {
  const n = Number(raw)
  return Number.isFinite(n) && n >= 1 ?
      Math.floor(n)
    : defaultCacheMaxSize
}

export class RegistryClient {
  agent: RetryAgent
  cache: Cache
  identity: string
  /** configured registry keys; `VLT_TOKEN_<key>` applies under each */
  readonly registryKeys: readonly string[]
  /** default registry key: gets `VLT_TOKEN` if no `VLT_REGISTRY` */
  readonly defaultRegistryKey: string | undefined
  staleWhileRevalidateFactor: number
  #session = randomUUID()
  #decoded = new WeakMap<Uint8Array, CacheEntry>()
  // request() calls not settled yet, awaited by drain()
  #inFlight = new Set<Promise<void>>()
  #signal?: AbortSignal
  #retryOptions: RetryHandler.RetryOptions
  // connectTimeout -> the agent whose connections get it
  #agents = new Map<number, RetryAgent>()

  /** what a request is sent with: its own `connectTimeout`, if any */
  #agent(connectTimeout?: number) {
    if (connectTimeout === undefined) return this.agent
    let agent = this.#agents.get(connectTimeout)
    if (!agent) {
      agent = new RetryAgent(
        getDispatcher({
          ...agentOptions,
          connect: { ...connectOptions, timeout: connectTimeout },
        }),
        this.#retryOptions,
      )
      this.#agents.set(connectTimeout, agent)
    }
    return agent
  }

  /** the request's own signal joined with the client's */
  #withSignal<S>(
    own: S | null | undefined,
  ): S | AbortSignal | undefined {
    const c = this.#signal
    return !c || own === c || !(own instanceof AbortSignal) ?
        (own ?? c)
      : AbortSignal.any([own, c])
  }

  constructor(options: RegistryClientOptions) {
    this.#signal = options.signal
    // undici adds a listener per request in flight
    if (options.signal) setMaxListeners(0, options.signal)
    const {
      cache = xdg.cache(),
      'fetch-retry-factor': timeoutFactor = 2,
      'fetch-retry-mintimeout': minTimeout = 0,
      'fetch-retry-maxtimeout': maxTimeout = 30_000,
      'fetch-retries': maxRetries = 3,
      identity = '',
      'stale-while-revalidate-factor':
        staleWhileRevalidateFactor = 576, // 48h for a 5min cache
    } = options
    this.identity = identity
    this.registryKeys = registryKeys(options)
    this.defaultRegistryKey = defaultRegistryKey(options)
    this.staleWhileRevalidateFactor = staleWhileRevalidateFactor
    const path = resolve(cache, 'registry-client')
    const store = options.storeRoot ?? storeRoot(cache)
    this.cache = new Cache({
      path,
      store,
      maxSize: parseCacheMaxSize(process.env.VLT_CACHE_MAX_SIZE),
      onDiskWrite(_path, key, data) {
        if (
          CacheEntry.isGzipEntry(data) ||
          CacheEntry.isTarballEntry(data)
        ) {
          cacheUnzipRegister(path, key, store)
        }
      },
    })
    const dispatch = getDispatcher(agentOptions)
    this.#retryOptions = {
      maxRetries,
      timeoutFactor,
      minTimeout,
      maxTimeout,
      retryAfter: true,
      retry,
      errorCodes: [
        'ECONNREFUSED',
        'ECONNRESET',
        'EHOSTDOWN',
        'ENETDOWN',
        'ENETUNREACH',
        'ENOTFOUND',
        'EPIPE',
        'UND_ERR_SOCKET',
      ],
    }
    this.agent = new RetryAgent(dispatch, this.#retryOptions)
  }

  /**
   * Fetch the entire set of a paginated list of objects
   */
  async scroll<T>(
    url: URL | string,
    options: RegistryClientRequestOptions = {},
    seek?: (obj: T) => boolean,
  ): Promise<T[]> {
    const resp = await this.request(url, options)
    const { statusCode } = resp
    if (statusCode < 200 || statusCode >= 300) {
      let detail: unknown
      try {
        const body: unknown = resp.json()
        if (body && typeof body === 'object' && 'error' in body) {
          detail = body.error
        }
      } catch {
        // Registries and proxies can return plain text or HTML errors.
      }
      const status = statusText(statusCode)
      throw error(
        `Failed to fetch paginated results: ${statusCode}${
          status ? ` ${status}` : ''
        }${typeof detail === 'string' && detail ? `: ${detail}` : ''}`,
        { code: 'EREQUEST', status: statusCode, url: String(url) },
      )
    }
    let body: unknown
    try {
      body = resp.json()
    } catch (cause) {
      throw error('Invalid JSON in paginated registry response', {
        code: 'EREQUEST',
        url: String(url),
        cause,
      })
    }
    if (
      !body ||
      typeof body !== 'object' ||
      !('objects' in body) ||
      !Array.isArray(body.objects) ||
      !('urls' in body) ||
      !body.urls ||
      typeof body.urls !== 'object' ||
      Array.isArray(body.urls) ||
      ('next' in body.urls &&
        body.urls.next !== null &&
        body.urls.next !== undefined &&
        typeof body.urls.next !== 'string')
    ) {
      throw error('Invalid pagination in registry response', {
        code: 'EREQUEST',
        url: String(url),
      })
    }
    const objects = body.objects as T[]
    const urls = body.urls as { next?: string | null }
    // if we have more, and haven't found our target, fetch more
    return urls.next && !(seek && objects.some(seek)) ?
        objects.concat(await this.scroll<T>(urls.next, options, seek))
      : objects
  }

  /**
   * find a given item in a paginated set
   */
  async seek<T>(
    url: URL | string,
    seek: (obj: T) => boolean,
    options: RegistryClientRequestOptions = {},
  ): Promise<T | undefined> {
    return (await this.scroll(url, options, seek)).find(seek)
  }

  /**
   * Log out from the registry specified, attempting to destroy the
   * token if the registry supports that endpoint.
   */
  async logout(registry: string) {
    // if we have no token for that registry, nothing to do
    const tok = await getToken(registry, this.identity)
    if (!tok) return

    const s = tok.replace(/^(Bearer|Basic) /i, '')

    const base = registryBase(registry)
    const tokensUrl = new URL('-/npm/v1/tokens', base)
    // Logging out must always drop the local credential -- a registry
    // that will not talk to us cannot be allowed to strand a token on
    // disk. But a token that outlives `vlt logout` server-side is
    // security-relevant, so a failure is said out loud rather than
    // swallowed.
    const stillLive =
      `Removing the local credential anyway; revoke the token in the ` +
      `registry UI if it is still live.`

    // the `finally` is the guarantee: `request()` rethrows a transport
    // failure as EREQUEST, so without it a registry we cannot reach at
    // all would take the local credential down with it.
    try {
      let record: { key: string; token: string } | undefined
      try {
        record = await this.seek<{
          key: string
          token: string
        }>(tokensUrl, ({ token }) => s.startsWith(token), {
          useCache: false,
        })
      } catch (er) {
        log(
          `Could not list tokens at ${tokensUrl}: ${asError(er).message}\n` +
            stillLive,
        )
      }

      if (record) {
        const deleteUrl = new URL(
          `-/npm/v1/tokens/token/${record.key}`,
          base,
        )
        const failed = (detail: string) =>
          log(
            `Failed to revoke the token on the registry: ${detail}\n` +
              stillLive,
          )
        try {
          const response = await this.request(deleteUrl, {
            useCache: false,
            method: 'DELETE',
          })
          if (!response.ok) failed(registryErrorMessage(response))
        } catch (er) {
          failed(asError(er).message)
        }
      }
    } finally {
      await deleteToken(registry, this.identity, tok)
    }
  }

  /**
   * Log into the registry specified.
   *
   * When a list of registries is provided, the web login flow runs once
   * against the first of them, and the token it returns is saved for all
   * of them. This is for registries that share credentials -- like the
   * ones under a single vlt.io account -- where opening the browser once
   * per registry would just be asking for the same token again.
   *
   * Does not return the token or expose it, just saves to the auth keychain
   * and returns void if it worked. Otherwise, error is raised.
   */
  async login(registry: string | string[]) {
    const registries = Array.isArray(registry) ? registry : [registry]
    const [first] = registries
    if (!first) {
      throw error('No registry provided to log in against')
    }

    // - make POST to '/-/v1/login'
    // - include a body of {} and npm-auth-type:web
    // - get a {doneUrl, authUrl}
    // - open the authUrl
    // - hang on the doneUrl until done
    //
    // if that fails: fall back to couchdb login
    const webLoginURL = new URL('-/v1/login', registryBase(first))
    const response = await this.request(webLoginURL, {
      method: 'POST',
      useCache: false,
      headers: {
        'content-type': 'application/json',
        'npm-auth-type': 'web',
      },
      body: '{}',
    })

    if (response.statusCode === 200) {
      const challenge = getWebAuthChallenge(response.json())
      if (challenge) {
        const result = await this.webAuthOpener(challenge)
        // sequential, because they all write to the same keychain file
        for (const reg of registries) {
          await setToken(reg, `Bearer ${result.token}`, this.identity)
        }
        return
      }
    }
    // TODO: fall back to username/password login, and/or couchdb PUT login
    const { statusCode } = response
    const status = statusText(statusCode)
    throw error(
      `Failed to perform web login: ${statusCode}${
        status ? ` ${status}` : ''
      }`,
      {
        code: 'EREQUEST',
        url: webLoginURL,
        status: statusCode,
        response,
      },
    )
  }

  /**
   * Given a {@link WebAuthChallenge}, open the `authUrl` in a browser and
   * hang on the `doneUrl` until it returns a {@link TokenResponse} object.
   */
  async webAuthOpener({ doneUrl, authUrl }: WebAuthChallenge) {
    const ac = new AbortController()
    const { signal } = ac
    /* c8 ignore start - race condition */
    const [result] = await Promise.all([
      this.#checkLogin(doneUrl, { signal }).then(result => {
        ac.abort()
        return result
      }),
      urlOpen(authUrl, { signal }).catch((er: unknown) => {
        // an aborted spawn is not a failure, e.g: login completed
        // before the browser process exited
        if (asError(er).name === 'AbortError') return
        // the opener may exist but still fail to launch a browser,
        // e.g: xdg-open on a headless server. Keep polling doneUrl so
        // the user can complete the login by opening the url manually.
        log(
          `Could not open a browser. Please open ${authUrl} manually.`,
        )
      }),
    ])
    /* c8 ignore stop */
    return result
  }

  #decodeCached(buffer: Uint8Array): CacheEntry | undefined {
    const hit = this.#decoded.get(buffer)
    if (hit) return hit
    const entry = CacheEntry.decode(buffer, {
      'stale-while-revalidate-factor':
        this.staleWhileRevalidateFactor,
    })
    // statusCode 0 == undecodable, and a cached JSON body that fails
    // to parse is corrupt. Treat both as a total miss: the caller
    // refetches without conditional headers, so a fresh response
    // overwrites the bad entry rather than a 304 re-blessing it.
    if (!entry.statusCode) return undefined
    if (entry.isJSON) {
      try {
        entry.json()
      } catch {
        return undefined
      }
      this.#decoded.set(buffer, entry)
    }
    return entry
  }

  async #checkLogin(
    url: URL | string,
    options: RegistryClientRequestOptions = {},
  ): Promise<TokenResponse> {
    const response = await this.request(url, {
      ...options,
      useCache: false,
    })
    const { signal } = options as { signal?: AbortSignal }
    if (response.statusCode === 202) {
      const rt = response.getHeaderString('retry-after')
      const retryAfter = rt ? Number(rt) : -1
      if (retryAfter > 0) {
        await setTimeout(retryAfter * 1000, null, { signal })
      }
      return await this.#checkLogin(url, options)
    }
    assertOk(response, {
      message: 'Web login failed',
      url,
      advice: statusCode =>
        statusCode === 404 ?
          'This registry does not implement the web login endpoint.'
        : undefined,
    })
    if (response.statusCode === 200) {
      const token = getTokenResponse(response.json())
      if (token) return token
    }
    throw error('Invalid response from web login endpoint', {
      code: 'EREQUEST',
      url,
      status: response.statusCode,
      response,
    })
  }

  /**
   * The hash the cache recorded for `url`. This reads only the entry's
   * head, which is about a kilobyte, rather than the body, which can be a
   * megabyte. A caller that is about to look the package up in the global
   * store needs nothing else, and if the store misses it can still read
   * the body afterwards.
   *
   * Returns undefined if there is no entry, or if the entry is not a
   * tarball. This never reads the body, so if `cache-unzip` rewrote the
   * entry underneath us the worst case is a stale hash. That misses in the
   * store; it cannot return the wrong bytes.
   */
  cachedIntegrity(
    url: URL | string,
    options: { method?: CacheableMethod } = {},
  ): Integrity | undefined {
    const { method = 'GET' } = options
    try {
      const key = cacheKey(
        method,
        typeof url === 'string' ? new URL(url) : url,
      )
      // The in-memory copy can be newer than the file on disk, so let
      // request() serve those. Same rule as cachedBody.
      if (this.cache.peek(key)) return undefined
      const fd = openSync(this.cache.path(key), 'r')
      try {
        const size = Buffer.allocUnsafe(4)
        if (readSync(fd, size, 0, 4, 0) < 4) return undefined
        const headSize = size.readUInt32BE(0)
        // Reject a length we do not believe, so a corrupt file cannot
        // make us allocate a huge buffer.
        if (headSize < 7 || headSize > maxHeadSize) return undefined
        const head = Buffer.allocUnsafe(headSize)
        if (readSync(fd, head, 0, headSize, 0) < headSize) {
          return undefined
        }
        return CacheEntry.tarballIntegrity(head)
      } finally {
        closeSync(fd)
      }
      /* c8 ignore next */
    } catch {}
    return undefined
  }

  /**
   * Read a valid cached non-JSON body straight off disk, bypassing the
   * in-memory cache LRU so that a tarball is never held in it.
   *
   * One read: the head is decoded from the same bytes the body comes
   * from, so `cache-unzip` rewriting the head cannot land between the
   * two and hand back a body at a stale offset.
   *
   * Does not log a cache hit -- the caller may still reject the body
   * and fall back to {@link request}, which logs its own.
   *
   * Returns undefined on anything unexpected; callers fall back to
   * {@link request}.
   */
  cachedBody(
    url: URL | string,
    options: {
      integrity?: Integrity
      method?: CacheableMethod
    } = {},
  ): CachedBody | undefined {
    const { integrity, method = 'GET' } = options
    try {
      const found = this.#cachedPaths(url, method, integrity)
      if (!found) return undefined
      const { key, paths } = found
      for (const path of paths) {
        let buf: Buffer
        try {
          buf = readFileSync(path)
        } catch {
          continue
        }
        const entry = CacheEntry.decode(buf)
        // statusCode must stay first: an unparseable buffer decodes to
        // the module-level emptyCacheEntry singleton, and valid/isJSON
        // memoize onto `this`, so reading them off it would poison the
        // singleton process-wide.
        if (
          entry.statusCode !== 200 ||
          !entry.valid ||
          entry.isJSON
        ) {
          continue
        }
        return {
          path,
          key,
          body: entry.buffer(),
          integrity: entry.integrity,
          gzip: CacheEntry.isGzipEntry(buf),
        }
      }
      /* c8 ignore next */
    } catch {}
    return undefined
  }

  /**
   * Find a valid cached non-JSON body on disk without reading it: only
   * the head is read, to check the entry. Bypasses the in-memory cache
   * LRU like {@link cachedBody}.
   *
   * The body's offset is not returned. `cache-unzip` can rewrite the
   * entry, and its head, before the body is read, so whoever reads the
   * body takes the head length from the same bytes (see `@vltpkg/tar`'s
   * `unpackCacheEntry`). A rewrite keeps the same tarball, un-gzipped.
   *
   * Does not log a cache hit. Returns undefined on anything unexpected;
   * callers fall back to {@link request}.
   */
  cachedTarball(
    url: URL | string,
    options: {
      integrity?: Integrity
      method?: CacheableMethod
    } = {},
  ): CachedTarball | undefined {
    const { integrity, method = 'GET' } = options
    try {
      const found = this.#cachedPaths(url, method, integrity)
      if (!found) return undefined
      const { key, paths } = found
      for (const path of paths) {
        let fd: number
        try {
          fd = openSync(path, 'r')
        } catch {
          continue
        }
        try {
          const size = Buffer.allocUnsafe(4)
          if (readSync(fd, size, 0, 4, 0) < 4) continue
          const headSize = size.readUInt32BE(0)
          // Reject a length we do not believe, so a corrupt file cannot
          // make us allocate a huge buffer.
          if (headSize < 7 || headSize > maxHeadSize) continue
          // two more bytes than the head, to see whether the body is
          // gzipped
          const head = Buffer.allocUnsafe(headSize + 2)
          const read = readSync(fd, head, 0, headSize + 2, 0)
          if (read < headSize) continue
          const entry = CacheEntry.decodeHead(head.subarray(0, read))
          // statusCode must stay first: see cachedBody
          if (
            entry.statusCode !== 200 ||
            !entry.valid ||
            entry.isJSON
          ) {
            continue
          }
          return {
            path,
            key,
            bytes: fstatSync(fd).size - headSize,
            integrity: entry.integrity,
            gzip: CacheEntry.isGzipEntry(head.subarray(0, read)),
          }
        } finally {
          closeSync(fd)
        }
      }
      /* c8 ignore next */
    } catch {}
    return undefined
  }

  // The cache files that may hold a body for `url`, or undefined when
  // the in-memory cache should answer instead. Shared by cachedBody and
  // cachedTarball.
  #cachedPaths(
    url: URL | string,
    method: CacheableMethod,
    integrity: Integrity | undefined,
  ): { key: string; paths: Set<string> } | undefined {
    // normalize like request() does, or a url that is not already in
    // canonical form (an explicit :443, say) keys a different file
    // and the fast path silently never hits.
    const key = cacheKey(
      method,
      typeof url === 'string' ? new URL(url) : url,
    )

    // an in-memory value can be newer than disk, since cache.set
    // writes to disk asynchronously. let request() serve those.
    // (an in-flight fetch() peeks as undefined, so the probe reads
    // disk underneath it -- benign, tarball urls are immutable.)
    if (this.cache.peek(key)) return undefined

    // a pin reads only the integrity path: cache.set hardlinks every
    // artifact under its hash, while the key holds whatever was last
    // fetched from that url. nothing here hashes the body, so a miss
    // -- which sends the caller to request(), which verifies -- is
    // the safe answer.
    const paths = new Set<string>()
    try {
      const i = this.cache.integrityPath(integrity)
      if (i) paths.add(i)
    } catch {}
    if (!integrity) paths.add(this.cache.path(key))
    return { key, paths }
  }

  /**
   * Queue the cached tarball at `key` (a {@link CachedBody} key) for the
   * background child: exploded into the global store when that is on,
   * else un-gzipped. `integrity` finds it when only the integrity path
   * holds it.
   */
  queueForStore(key: string, integrity?: Integrity) {
    cacheUnzipRegister(
      this.cache.path(),
      key,
      this.cache.store,
      integrity,
    )
  }

  /**
   * Make a request and hand back the response body as it arrives, instead of
   * buffering it into a {@link CacheEntry}. For a body a caller acts on line
   * by line — the NDJSON the batch endpoints stream — waiting for the last
   * byte is the difference between using the first record now and using it
   * once the server has finished computing the last one.
   *
   * The body is gunzipped here when the registry compressed it, so a caller
   * always reads what the server serialized. Nothing is cached and nothing is
   * retried: a caller that loses the stream falls back to the requests it was
   * avoiding.
   */
  async requestStream(
    url: URL | string,
    options: RegistryClientRequestOptions = {},
  ): Promise<{ statusCode: number; body: Readable }> {
    const u = typeof url === 'string' ? new URL(url) : url
    const o = {
      ...options,
      signal: this.#withSignal(options.signal),
      method: options.method ?? 'GET',
      path: requestPath(u),
      origin: u.origin,
      headers: addHeader(
        addHeader(
          addHeader(
            options.headers,
            'accept-encoding',
            'gzip;q=1.0, identity;q=0.5',
          ),
          'user-agent',
          userAgent,
        ),
        'npm-session',
        this.#session,
      ),
    }
    o.headers = addHeader(
      o.headers,
      'authorization',
      await getTokenByURL(
        String(u),
        this.identity,
        this.registryKeys,
        this.defaultRegistryKey,
      ),
    )

    logRequest(url, 'start', { method: o.method })
    const requestStart = Date.now()
    const response = await this.#agent(
      options.connectTimeout,
    ).request(o as Dispatcher.RequestOptions)
    logRequest(url, 'complete', {
      method: o.method,
      statusCode: response.statusCode,
      durationMs: Date.now() - requestStart,
    })
    const encoding = response.headers['content-encoding']
    const gzipped =
      typeof encoding === 'string' && /\bgzip\b/.test(encoding)
    let body: Readable = response.body
    if (gzipped) {
      // a pipeline, so an error on the connection reaches whoever is
      // reading the gunzipped body
      const gunzip = createGunzip()
      pipeline(response.body, gunzip, () => {})
      body = gunzip
    }
    return { statusCode: response.statusCode, body }
  }

  /**
   * Settle in-flight requests and their cache writes. Await before
   * removing the cache dir.
   */
  async drain(): Promise<void> {
    do {
      await Promise.all(this.#inFlight)
      await this.cache.promise()
    } while (this.#inFlight.size)
  }

  async request(
    url: URL | string,
    options: RegistryClientRequestOptions = {},
  ): Promise<CacheEntry> {
    options.signal = this.#withSignal(options.signal)
    // tracked apart from the #request() promise: a second reaction on
    // that one would make V8 drop the caller's async frames from the
    // stack of any error #request() throws. redirect and otp hops call
    // #request() directly, this call already tracks them
    let settle!: () => void
    const tracked = new Promise<void>(res => (settle = res))
    this.#inFlight.add(tracked)
    try {
      return await this.#request(url, options)
    } finally {
      this.#inFlight.delete(tracked)
      settle()
    }
  }

  async #request(
    url: URL | string,
    options: RegistryClientRequestOptions,
  ): Promise<CacheEntry> {
    const u = typeof url === 'string' ? new URL(url) : url
    const {
      method = 'GET',
      integrity,
      redirections = new Set(),
      signal,
      otp = (process.env.VLT_OTP ?? '').trim(),
      staleWhileRevalidate = true,
      forceRevalidate = false,
    } = options
    const { trustIntegrity, verifyDigest } = options

    const m = isCacheableMethod(method) ? method : undefined
    const { useCache = !!m, readCache = true } = options

    ;(signal as AbortSignal | null)?.throwIfAborted()

    // Method + URL only. Headers (including accept) are not part of the
    // key and there is no Vary handling — callers must not vary the
    // response representation for the same URL.
    const key = cacheKey(method, u)
    const buffer =
      useCache && readCache ?
        await this.cache.fetch(key, { context: { integrity } })
      : undefined

    const entry = buffer ? this.#decodeCached(buffer) : undefined
    if (entry?.valid && forceRevalidate !== true) {
      // 'background': serve it, revalidate after exit
      if (forceRevalidate === 'background' && m) {
        register(
          dirname(this.cache.path()),
          m,
          url,
          getHeader(options.headers, 'accept'),
        )
      }
      logRequest(url, 'cache', { method })
      return entry
    }

    // what the two early returns below would have served had
    // forceRevalidate not skipped them. read once: staleWhileRevalidate
    // memoizes a deadline, not an answer, so an entry can expire during
    // a slow failure and the fallback would silently miss.
    const forcedFallback =
      forceRevalidate && entry?.staleWhileRevalidate ?
        entry
      : undefined

    if (
      !forceRevalidate &&
      staleWhileRevalidate &&
      entry?.staleWhileRevalidate &&
      m
    ) {
      // revalidate while returning the stale entry, re-requesting the
      // same representation since the cache key does not include accept
      register(
        dirname(this.cache.path()),
        m,
        url,
        getHeader(options.headers, 'accept'),
      )
      logRequest(url, 'stale', { method })
      return entry
    }

    logRequest(url, 'start', { method })
    const requestStart = Date.now()

    // either no cache entry, or need to revalidate before use.
    setCacheHeaders(options, entry)

    const redirected = redirections.size > 0
    redirections.add(String(url))

    // eslint-disable-next-line @typescript-eslint/no-deprecated -- deprecated for callers; this is the one place that sets it
    options.path = requestPath(u)
    options.origin = u.origin
    options.headers = addHeader(
      addHeader(
        addHeader(
          options.headers,
          'accept-encoding',
          'gzip;q=1.0, identity;q=0.5',
        ),
        'user-agent',
        userAgent,
      ),
      'npm-session',
      this.#session,
    )
    if (otp) {
      options.headers = addHeader(options.headers, 'npm-otp', otp)
    }
    if (integrity) {
      options.headers = addHeader(
        options.headers,
        'accept-integrity',
        integrity,
      )
    }
    options.method = options.method ?? 'GET'

    // a same-origin redirect keeps the credential of the hop that led
    // here, since path-scoped keys may not match the new path.
    // redirect() strips it when the origin changes.
    if (!redirected || !getHeader(options.headers, 'authorization')) {
      // will remove if we don't have a token.
      options.headers = addHeader(
        options.headers,
        'authorization',
        await getTokenByURL(
          String(u),
          this.identity,
          this.registryKeys,
          this.defaultRegistryKey,
        ),
      )
    }

    let response: Dispatcher.ResponseData | null
    try {
      response = await this.#agent(options.connectTimeout).request(
        options as Dispatcher.RequestOptions,
      )
      /* c8 ignore start */
    } catch (er) {
      // a forced revalidation that can't reach the registry must be no
      // worse than the entry it skipped past. also covers 5xx/429, which
      // land here once RetryAgent gives up. an abort is the caller's own
      // doing, so it still rejects.
      if (
        forcedFallback &&
        !(signal as AbortSignal | null)?.aborted
      ) {
        // 'stale', not 'cache': a 'start' was already logged, and unlike
        // the swr path above nothing revalidates in the background.
        logRequest(url, 'stale', { method })
        return forcedFallback
      }
      // Rethrow so we get a better stack trace
      throw error('Request failed', {
        code: 'EREQUEST',
        cause: er,
        url,
        method,
      })
    }
    /* c8 ignore stop */

    const result = await this.#handleResponse(
      u,
      options,
      response,
      entry,
    )

    logRequest(
      url,
      response.statusCode === 304 ? '304' : 'complete',
      {
        method,
        statusCode: response.statusCode,
        durationMs: Date.now() - requestStart,
      },
    )

    // hash off the main thread whatever the checks below are about to
    // hash; they read the memo and stay synchronous.
    if (
      !result.fromCache &&
      result.statusCode === 200 &&
      (integrity ? !trustIntegrity : verifyDigest)
    ) {
      await result.digestBody()
    }

    // the check has to happen here, before the cache write below, or a
    // body that fails it is still stored under the hash it was supposed
    // to have -- and served from there, unverified, on the next run.
    // `!fromCache` is the whole precondition: only a cached entry can
    // have been rewritten (cache-unzip un-gzips in place), so anything
    // else is the bytes as they came off the wire and hashes as such.
    // this used to also require `isGzip`, which was a proxy for that
    // and silently exempted every artifact that is not gzip -- a
    // `.tar.br` among them. 200 only: an error body is not the artifact
    // and was never supposed to hash to it; it is the caller's to report
    // by status. the server-sent integrity header is already gone, see
    // #handleResponse.
    if (
      !trustIntegrity &&
      !result.fromCache &&
      result.statusCode === 200
    ) {
      result.checkIntegrity({ url })
    }
    // same for the digest the server labels an unlabelled artifact with.
    // before the cache write below, or a rejected body would be served
    // from the cache on the next run, unverified.
    if (
      verifyDigest &&
      !integrity &&
      !result.fromCache &&
      result.statusCode === 200
    ) {
      result.checkDigest(verifyDigest === 'required', { url })
    }
    // a forced revalidation must never replace a cached entry with an
    // error response -- the flat 200-only rule revalidate-entry.ts has.
    // keyed on entry existing at all, not on validity: staleWhileRevalidate
    // is true forever for an entry with no date header, which would make
    // one permanently unreplaceable.
    // safe on the 304 path: handleCacheHitResponse returns the cached
    // entry, whose statusCode is the original 200, so the date refresh
    // still gets written back.
    const clobbersCachedEntry =
      forceRevalidate && !!entry && result.statusCode !== 200
    if (useCache && !clobbersCachedEntry) {
      // content-address an artifact the caller had no expected hash for,
      // so a later lookup by hash still finds it; packuments are not
      // worth hashing. never a body read back from the cache -- a 304,
      // or the entry a redirect's nested request() served -- which
      // cache-unzip may have rewritten un-gzipped: its hash is of bytes
      // only this cache holds, and recorded here it would be trusted
      // as the entry's from then on. integrityActual also records the
      // hash in the entry's headers, so it runs before encode().
      const artifact =
        !result.fromCache &&
        result.statusCode === 200 &&
        !result.isJSON
      const integrity =
        result.integrity ??
        (artifact ? result.integrityActual : undefined)
      // the hash an artifact is stored under was checked or recorded
      // just now, as the hash of its bytes as served. label one that
      // came with no content-type to say so, see
      // CacheEntry#labelArtifact.
      if (artifact) result.labelArtifact()
      const encoded = result.encode()
      const stored = Buffer.from(
        encoded.buffer,
        encoded.byteOffset,
        encoded.byteLength,
      )
      this.cache.set(key, stored, { integrity })
      // a 304 keeps the parsed entry
      if (result === entry && entry.isJSON)
        this.#decoded.set(stored, entry)
    }
    return result
  }

  async #handleResponse(
    url: URL,
    options: RegistryClientRequestOptions,
    response: Dispatcher.ResponseData,
    entry?: CacheEntry,
  ): Promise<CacheEntry> {
    if (handleCacheHitResponse(response, entry)) return entry

    let consumedBody: string | undefined
    if (response.statusCode === 401) {
      const otpResult = await otplease(this, options, response)
      if (otpResult && 'retry' in otpResult) {
        return await this.#request(url, otpResult.retry)
      }
      if (otpResult && 'bodyConsumed' in otpResult) {
        consumedBody = otpResult.bodyConsumed
      }
    }

    const h = collectHeaders(response)

    const { integrity, trustIntegrity } = options

    // When otplease already consumed the body, use its length
    // instead of the Content-Length header to size the CacheEntry
    // buffer correctly.
    const contentLength =
      consumedBody !== undefined ? consumedBody.length
      : response.headers['content-length'] ?
        Number(response.headers['content-length'])
      : /* c8 ignore next */ undefined

    const result = new CacheEntry(
      /* c8 ignore next - should always have a status code */
      response.statusCode || 200,
      h,
      {
        integrity,
        trustIntegrity,
        'stale-while-revalidate-factor':
          this.staleWhileRevalidateFactor,
        contentLength,
      },
    )

    // a server-sent integrity header is not evidence: only the caller's
    // expectation, or a body read back from the cache, is trusted. the
    // header is dropped before the body is read so it can never be
    // stored as the entry's hash, and so a nested request() for a
    // redirect hands back an entry whose recorded hash survives.
    if (!trustIntegrity) result.deleteHeader('integrity')

    if (isRedirect(result)) {
      response.body.resume()
      const [nextURL, nextOptions] = redirect(options, result, url)
      if (nextOptions && nextURL) {
        return await this.#request(nextURL, nextOptions)
      }
      return result
    }

    // If otplease already consumed the body (e.g. checking for OTP
    // prompt on a plain 401), use the text it read rather than trying
    // to re-read from the already-drained stream.
    if (consumedBody !== undefined) {
      if (consumedBody.length > 0) {
        result.addBody(new TextEncoder().encode(consumedBody))
      }
      return result
    }

    return await readBody(response, result)
  }
}
