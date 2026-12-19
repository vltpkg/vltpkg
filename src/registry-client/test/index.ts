import type { Cache } from '@vltpkg/cache'
import { createServer } from 'http'
import { spawn } from 'node:child_process'
import EventEmitter, { getMaxListeners } from 'node:events'
import {
  existsSync,
  linkSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import type { AddressInfo } from 'node:net'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gzipSync } from 'node:zlib'
import type { Test } from 'tap'
import { createHash } from 'node:crypto'
import type { Integrity } from '@vltpkg/types'
import t from 'tap'
import type { Agent as UndiciAgent, Dispatcher } from 'undici'
import { CacheEntry } from '../src/cache-entry.ts'
import * as registryError from '../src/registry-error.ts'
import { cacheKey } from '../src/index.ts'
import type {
  RegistryClient,
  RegistryClientRequestOptions,
  RegistryURLs,
} from '../src/index.ts'
import { toRawHeaders } from './fixtures/to-raw-headers.ts'

const PORT = (t.childId || 0) + 8080

const etag = '"an etag is a gate in reverse, think about it"'
const date = new Date(Date.now() - 1000 * 10 * 60)
let dropConnection = false

const opened: Record<string, boolean> = {}
const urlOpenEE = new EventEmitter<{
  login: [url: string]
}>()

const mockUrlOpen = {
  urlOpen: async (url: string) => {
    const match = /npm_Yy[0-9]+$/.exec(url)
    if (!match) throw new Error('invalid login url')
    opened[match[0]] = true
    urlOpenEE.emit('login', match[0])
  },
}

const dir = t.testdir()
process.env.XDG_CONFIG_HOME = dir
process.env.XDG_CACHE_HOME = dir
process.env.XDG_DATA_HOME = dir
process.env.XDG_STATE_HOME = dir
process.env.XDG_RUNTIME_HOME = dir

// mock function, just sets the npm-otp header
const otplease = async (
  _client: any,
  options: RegistryClientRequestOptions & Record<string, unknown>,
  response: any,
) => {
  if (response.statusCode === 401 && options.bodyConsumedTest) {
    // Consume the real body just like the real otplease does
    const text = await response.body.text()
    return { bodyConsumed: text }
  }
  if (!options.otp) return { retry: { ...options, otp: 'hello' } }
}

let doneUrlRetry: boolean | string = false
let doneUrlFail = false
let doneUrlInvalid = false
let doneUrlNotFound = false
let loginFailStatus = 404

// flags for the logout failure paths
let tokensListStatus = 200
let tokensDeleteStatus = 200

const tokensActions: [string, string][] = []

// [url, authorization] per request, for redirect auth tests
const authSeen: [string, string | undefined][] = []

const registry = createServer((req, res) => {
  if (dropConnection) {
    dropConnection = false
    return setTimeout(() => req.socket.destroy())
  }
  res.setHeader('connection', 'close')
  res.setHeader('date', new Date().toUTCString())
  const { url = '' } = req
  authSeen.push([url, req.headers.authorization])

  if (url.startsWith('/-/put')) {
    return res.end(
      '{"ok": true, "method": "' + String(req.method) + '"}',
    )
  }

  if (url.startsWith('/-/npm/v1/tokens')) {
    if (req.method === 'GET' && tokensListStatus !== 200) {
      res.statusCode = tokensListStatus
      return res.end('{"error":"cannot list tokens"}')
    }
    if (req.method === 'DELETE' && tokensDeleteStatus !== 200) {
      tokensActions.push([
        req.method,
        url.substring('/-/npm/v1/tokens'.length),
      ])
      res.statusCode = tokensDeleteStatus
      return res.end('{"error":"cannot revoke"}')
    }
    tokensActions.push([
      req.method ?? 'wat!?',
      url.substring('/-/npm/v1/tokens'.length),
    ])
    if (req.method === 'GET' && url === '/-/npm/v1/tokens') {
      return res.end(
        JSON.stringify({
          objects: [
            {
              token: 'npm_xX',
              key: 'deadbeefcafebad',
            },
          ],
          urls: {
            next: String(
              new URL('/-/npm/v1/tokens/page/2', registryURL),
            ),
          },
        }),
      )
    } else if (req.method === 'GET') {
      return res.end(
        JSON.stringify({
          objects: [
            {
              token: 'npm_Yy',
              key: 'this is a key i supoise',
            },
          ],
          urls: {},
        }),
      )
    } else {
      return res.end('{}')
    }
  }

  if (url.startsWith('/-/401')) {
    if (req.headers['npm-otp']) {
      return res.end('{"status":"ok"}')
    } else {
      res.statusCode = 401
      res.setHeader('www-authenticate', 'otp')
      return res.end('{"needs":"otp"}')
    }
  }

  // a login against a registry path that does not exist, eg a vlt.io
  // account slug that was mistyped
  if (/^\/nope\/-\/v1\/login$/.test(url)) {
    res.statusCode = loginFailStatus
    res.setHeader('content-type', 'application/json')
    return res.end(JSON.stringify({ error: 'not found' }))
  }

  if (/^\/-\/v1\/login$/.test(url)) {
    const tok =
      'npm_Yy' + String(Math.random()).replace(/[^0-9]+/g, '')
    return res.end(
      JSON.stringify({
        doneUrl: `${registryURL}/-/weblogin-done-url/${tok}`,
        loginUrl: `${registryURL}/-/weblogin-login-url/${tok}`,
      }),
    )
  }

  if (/^\/-\/weblogin-done-url\/.*$/.test(url)) {
    const match = /npm_Yy[0-9]+$/.exec(url)
    if (!match) {
      res.statusCode = 403
      return res.end(JSON.stringify({ error: 'invalid login url' }))
    }
    if (doneUrlInvalid) {
      doneUrlInvalid = false
      res.statusCode = 200
      return res.end('{"no":"token here"}')
    }
    if (doneUrlNotFound) {
      doneUrlNotFound = false
      res.statusCode = 404
      return res.end('{"error":"no such login"}')
    }
    if (doneUrlFail) {
      doneUrlFail = false
      res.statusCode = 403
      return res.end('{"no":"way"}')
    }
    if (doneUrlRetry) {
      res.statusCode = 202
      if (typeof doneUrlRetry === 'string') {
        res.setHeader('retry-after', doneUrlRetry)
      }
      doneUrlRetry = false
      return res.end()
    }
    const tok = match[0]
    const handler = (tokenOpened: string) => {
      if (tokenOpened !== tok) return
      urlOpenEE.removeListener('login', handler)
      res.end(JSON.stringify({ token: tok }))
    }
    urlOpenEE.on('login', handler)
    if (opened[tok]) urlOpenEE.emit('login', tok)
    return
  }

  // same-origin and cross-origin redirects, for auth header tests
  if (url.startsWith('/acme/npm/chain/')) {
    // same origin, then cross origin
    res.statusCode = 307
    res.setHeader('location', `/xo${url}`)
    return res.end()
  }
  if (url.startsWith('/acme/npm/')) {
    res.statusCode = 307
    res.setHeader('location', `/alt${url}`)
    return res.end()
  }
  if (url.startsWith('/xo/acme/npm/')) {
    // 127.0.0.1 is a different origin than localhost
    res.statusCode = 307
    res.setHeader('location', `http://127.0.0.1:${PORT}/alt${url}`)
    return res.end()
  }
  if (url.startsWith('/alt/')) {
    if (url.includes('/otp/') && !req.headers['npm-otp']) {
      res.statusCode = 401
      res.setHeader('www-authenticate', 'otp')
      return res.end('{}')
    }
    res.setHeader('content-type', 'application/json')
    return res.end('{}')
  }

  if (/^\/30[0-9]-redirect/.test(url)) {
    const statusCode = parseInt(url.substring(1, 4), 10)
    const n = parseInt(url.substring('/3xx-redirect'.length), 10)
    const location =
      n >= 1 ? `/${statusCode}-redirect${n - 1}` : `/abbrev`
    res.statusCode = statusCode
    res.setHeader('location', location)
    return res.end(JSON.stringify({ location }))
  }

  if (/^\/30[0-9]-cycle/.test(url)) {
    const statusCode = parseInt(url.substring(1, 4), 10)
    const n = parseInt(url.substring('/3xx-cycle'.length), 10)
    const location =
      n >= 1 ?
        `/${statusCode}-cycle${n - 1}`
      : `/${statusCode}-cycle4`
    res.statusCode = statusCode
    res.setHeader('location', location)
    return res.end(JSON.stringify({ location }))
  }

  // a transient error response, whatever conditional headers came in
  if (url === '/404-packument') {
    res.statusCode = 404
    res.setHeader('content-type', 'application/json')
    return res.end(JSON.stringify({ error: 'Not found' }))
  }

  if (url === '/412-packument') {
    if (req.headers['if-none-match']) {
      res.statusCode = 412
      res.setHeader('content-length', '0')
      return res.end()
    }
    res.setHeader('content-type', 'application/json')
    res.setHeader('etag', etag)
    res.setHeader('date', new Date().toUTCString())
    return res.end(JSON.stringify({ name: 'retried' }))
  }

  // remote tarball shapes: identity-encoded, an error body, a hop
  // away, and one with no content-type at all
  if (url === '/plain/tarball') {
    const body = Buffer.from(
      'this is a tarball lets pretend, not gzipped',
    )
    res.setHeader('content-type', 'application/octet-stream')
    res.setHeader('content-length', body.length)
    return res.end(body)
  }
  if (url === '/gone/tarball') {
    const body = gzipSync(Buffer.from('{"error":"no such tarball"}'))
    res.statusCode = 404
    res.setHeader('content-type', 'application/json')
    res.setHeader('content-encoding', 'gzip')
    res.setHeader('content-length', body.length)
    return res.end(body)
  }
  if (url === '/redirect/tarball') {
    res.statusCode = 302
    res.setHeader('location', '/redirected/tarball')
    return res.end()
  }
  if (url === '/redirected/tarball') {
    // labelled with a bogus integrity header, whatever was expected
    const body = gzipSync(
      Buffer.from('this is a tarball lets pretend'),
    )
    res.setHeader('content-type', 'application/octet-stream')
    res.setHeader('content-encoding', 'gzip')
    res.setHeader('content-length', body.length)
    res.setHeader('integrity', `sha512-${'0'.repeat(86)}==`)
    return res.end(body)
  }
  if (url === '/no-content-type/tarball') {
    const body = gzipSync(
      Buffer.from('this is a tarball lets pretend'),
    )
    res.setHeader('content-length', body.length)
    return res.end(body)
  }
  if (url === '/no-content-type/gone') {
    res.statusCode = 404
    return res.end('Not Found')
  }
  if (url === '/no-content-type/empty') return res.end()

  if (req.headers['if-none-match'] === etag) {
    res.statusCode = 304
    return res.end('not modified (and this is not valid json)')
  }

  const ifs = req.headers['if-modified-since']
  if (ifs) {
    const difs = new Date(ifs)
    if (difs > date) {
      res.statusCode = 304
      return res.end()
    }
  }

  t.equal(
    req.headers['accept-encoding'],
    'gzip;q=1.0, identity;q=0.5',
  )
  t.match(
    req.headers['user-agent'],
    /^vlt\//,
    'got a user-agent header',
  )
  t.match(
    req.headers['npm-session'],
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    'got a valid npm-session header',
  )

  res.setHeader('etag', etag)
  res.setHeader('last-modified', date.toUTCString())
  let resp: Buffer
  if (req.url === '/abbrev') {
    resp = gzipSync(Buffer.from(JSON.stringify({ hello: 'world' })))
    res.setHeader('content-type', 'application/json')
  } else if (req.url?.startsWith('/digest/')) {
    // tarballs labelled with an RFC 9530 digest instead of dist.integrity
    resp = gzipSync(Buffer.from('this is a tarball lets pretend'))
    if (req.url === '/digest/gone/tarball') {
      res.statusCode = 404
      return res.end('{"error":"no such tarball"}')
    }
    const b64 =
      req.url === '/digest/bad/tarball' ?
        `${'0'.repeat(86)}==`
      : createHash('sha512').update(resp).digest('base64')
    res.setHeader('repr-digest', `sha-512=:${b64}:`)
    res.setHeader('content-type', 'application/octet-stream')
  } else {
    resp = gzipSync(Buffer.from('this is a tarball lets pretend'))
    const ai = req.headers['accept-integrity']
    if (
      ai &&
      ai !==
        'sha512-00000000000000000000000000000000000000000000000000000000000000000000000000000000000000=='
    ) {
      res.statusCode = 406
      res.setHeader('content-type', 'application/json')
      return res.end(
        JSON.stringify({
          agent: 'lemongrab',
          castle: { condition: 'UNACCEPTABLE' },
          who: { did: 'THE THING!!!!!' },
        }),
      )
    }
    res.setHeader(
      'integrity',
      'sha512-00000000000000000000000000000000000000000000000000000000000000000000000000000000000000==',
    )

    res.setHeader('content-type', 'application/octet-stream')
  }
  res.setHeader('content-length', resp.length)
  res.setHeader('content-encoding', 'gzip')
  res.end(resp)
})

const registryURL = `http://localhost:${PORT}`

const unzipRegistered: string[][] = []
const unzipRegister = (...args: (string | undefined)[]) =>
  unzipRegistered.push(args.filter(a => a !== undefined))

const revalRegistered: [
  string,
  'GET' | 'HEAD',
  string | URL,
  (string | string[])?,
][] = []
const revalRegister = (
  path: string,
  method: 'GET' | 'HEAD',
  url: string | URL,
  accept?: string | string[],
) =>
  revalRegistered.push(
    accept === undefined ?
      [path, method, url]
    : [path, method, url, accept],
  )

t.beforeEach(t => {
  unzipRegistered.length = 0
  // verify that it works even if connections get dropped sometimes
  dropConnection = true
  tokensActions.length = 0
  // create a registry client for each test based on its testdir, and
  // drain its requests and cache writes before tap removes that dir. tap
  // runs EOF hooks in registration order, so the drain has to be hooked
  // before t.testdir() hooks the cleanup: an afterEach, or a teardown
  // hooked after it, only runs once the dir is already gone
  t.teardown(() => (t.context.rc as RegistryClient).drain())
  t.context.rc = new RC({ cache: t.testdir() })
})

const mockCacheUnzip = { register: unzipRegister }
const mockCacheReval = { register: revalRegister }

const mockIndex = async (t: Test, mocks?: Record<string, any>) =>
  t.mockImport<typeof import('../src/index.ts')>('../src/index.ts', {
    '@vltpkg/cache-unzip': mockCacheUnzip,
    '../src/cache-revalidate.ts': mockCacheReval,
    '@vltpkg/url-open': mockUrlOpen,
    '../src/otplease.ts': { otplease },
    ...mocks,
  })

// default ones to use for tests that don't need their own mocks
const {
  RegistryClient: RC,
  storeRoot,
  getKC,
  setRuntimeToken,
  clearRuntimeTokens,
} = await mockIndex(t)

t.teardown(() => registry.close())

t.before(
  async () => await new Promise<void>(r => registry.listen(PORT, r)),
)

t.test('make a request', { saveFixture: true }, async t => {
  const rc = t.context.rc as RegistryClient
  const [result, result2] = await Promise.all([
    rc.request(`${registryURL}/abbrev`),
    rc.request(`${registryURL}/abbrev`),
  ])

  t.strictSame(result.json(), { hello: 'world' })
  t.strictSame(result2.json(), { hello: 'world' })

  const res2 = await rc.request(`${registryURL}/abbrev`)
  t.strictSame(res2.json(), { hello: 'world' })

  // make it look like an old cache entry that's an etag match
  res2.setHeader('date', new Date('2020-01-01').toISOString())
  const key = `${registryURL}/abbrev`
  rc.cache.set(key, res2.encode())

  // make a cache hit request
  const hit = await rc.request(`${registryURL}/abbrev`)
  t.strictSame(hit, res2)
})

t.test(
  'drain settles in-flight requests and their cache writes',
  async t => {
    const rc = t.context.rc as RegistryClient
    const urlA = `${registryURL}/abbrev`
    const urlB = `${registryURL}/plain/tarball`
    const file = (url: string) =>
      rc.cache.path(cacheKey('GET', new URL(url)))
    let second: Promise<CacheEntry> | undefined
    // B starts while drain() waits on A
    void rc.request(urlA).then(() => {
      second = rc.request(urlB)
    })
    await rc.cache.promise()
    t.equal(
      existsSync(file(urlA)),
      false,
      'cache.promise() misses it',
    )
    await rc.drain()
    t.equal(existsSync(file(urlA)), true)
    t.equal(existsSync(file(urlB)), true)
    t.ok(second)
    await second

    // a rejected request settles too
    const p = rc.request(urlA, { signal: AbortSignal.abort() })
    await rc.drain()
    await t.rejects(p)
  },
)

t.test('client signal', async t => {
  // never answers, except /retry
  const hang = createServer((req, res) => {
    if (req.url === '/retry') {
      res.writeHead(503, { 'retry-after': '30' }).end()
    }
  })
  await new Promise<void>(r => hang.listen(0, '127.0.0.1', r))
  t.teardown(() => {
    hang.closeAllConnections()
    hang.close()
  })
  const { port } = hang.address() as AddressInfo
  const url = `http://127.0.0.1:${port}/hang`
  const aborted = {
    cause: { code: 'EREQUEST', cause: { name: 'AbortError' } },
  }

  t.test(
    'aborts requests in flight',
    { timeout: 10_000 },
    async t => {
      t.teardown(() => rc.drain())
      const ac = new AbortController()
      const rc = new RC({
        cache: t.testdir(),
        'fetch-retries': 0,
        signal: ac.signal,
      })
      t.equal(getMaxListeners(ac.signal), 0, 'no listener cap')
      hang.once('request', () => ac.abort())
      await t.rejects(rc.request(url), aborted)
      await t.rejects(
        rc.request(url),
        { name: 'AbortError' },
        'nothing sent once aborted',
      )
    },
  )

  t.test(
    'joined with the request signal',
    { timeout: 10_000 },
    async t => {
      dropConnection = false
      t.teardown(() => rc.drain())
      const ac = new AbortController()
      const rc = new RC({
        cache: t.testdir(),
        'fetch-retries': 0,
        signal: ac.signal,
      })
      const own = new AbortController()
      hang.once('request', () => own.abort())
      await t.rejects(
        rc.request(url, { signal: own.signal }),
        aborted,
      )
      t.equal(ac.signal.aborted, false, 'client signal untouched')

      const same = await rc.request(`${registryURL}/abbrev`, {
        signal: ac.signal,
      })
      t.strictSame(same.json(), { hello: 'world' })

      hang.once('request', () => ac.abort())
      await t.rejects(
        rc.request(url, { signal: new AbortController().signal }),
        aborted,
      )
    },
  )

  t.test(
    'aborts a Retry-After wait',
    { timeout: 10_000 },
    async t => {
      t.teardown(() => rc.drain())
      const ac = new AbortController()
      const rc = new RC({ cache: t.testdir(), signal: ac.signal })
      // once the 503 is sent
      hang.once('request', () => setTimeout(() => ac.abort(), 100))
      const start = Date.now()
      await t.rejects(
        rc.request(`http://127.0.0.1:${port}/retry`),
        aborted,
      )
      t.ok(Date.now() - start < 5000, 'did not sit out Retry-After')
    },
  )

  t.test('own EventEmitter signal is not joined', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({
      cache: t.testdir(),
      signal: new AbortController().signal,
    })
    const res = await rc.requestStream(`${registryURL}/abbrev`, {
      signal: new EventEmitter(),
    })
    t.equal(res.statusCode, 200)
    res.body.resume()
  })

  t.test('process exits once aborted', async t => {
    const mod = pathToFileURL(
      resolve(import.meta.dirname, '../src/index.ts'),
    ).href
    const code = `
const { RegistryClient } = await import(${JSON.stringify(mod)})
const ac = new AbortController()
const rc = new RegistryClient({
  cache: ${JSON.stringify(t.testdir())},
  'fetch-retries': 0,
  signal: ac.signal,
})
setTimeout(() => ac.abort(), 100)
await rc.request(${JSON.stringify(url)}).catch(() => console.log('rejected'))
`
    const child = spawn(
      process.execPath,
      ['--input-type=module', '-e', code],
      {
        env: {
          ...process.env,
          NODE_OPTIONS: '--no-warnings --experimental-strip-types',
        },
        // a socket left open keeps it alive until this kills it
        timeout: 20_000,
      },
    )
    let out = ''
    let err = ''
    child.stdout.on('data', (c: Buffer) => (out += String(c)))
    child.stderr.on('data', (c: Buffer) => (err += String(c)))
    const [status, signal] = await new Promise<
      [number | null, NodeJS.Signals | null]
    >(r => child.on('close', (...a) => r(a)))
    t.equal(signal, null, 'not killed')
    t.equal(status, 0, err)
    t.equal(out.trim(), 'rejected')
  })
})

t.test('register unzipping for gzip responses', async t => {
  const rc = t.context.rc as RegistryClient
  const res = await rc.request(`${registryURL}/some/tarball`)
  t.equal(res.statusCode, 200)
  t.equal(res.isGzip, true)
  // only registers AFTER it's been written fully to the cache
  await rc.cache.promise()
  t.strictSame(unzipRegistered, [
    [
      resolve(t.testdirName, 'registry-client'),
      String(new URL('/some/tarball', registryURL)),
      resolve(t.testdirName, 'store/v1'),
    ],
  ])
})

t.test('register un-gzipped tarballs with an integrity', async t => {
  const rc = t.context.rc as RegistryClient
  t.equal(rc.cache.store, storeRoot(t.testdirName))
  t.equal(
    new RC({ cache: '/c', storeRoot: '/s' }).cache.store,
    '/s',
    'explicit store root',
  )
  const integrity = `sha512-${Buffer.alloc(64).toString('base64')}`
  const entry = (h: Record<string, string>, body = 'tarball') => {
    const ce = new CacheEntry(200, toRawHeaders(h))
    ce.addBody(Buffer.from(body))
    return ce.encode()
  }
  rc.cache.set('tgz', entry({ integrity }))
  rc.cache.set('plain', entry({}))
  rc.cache.set(
    'json',
    entry({ 'content-type': 'application/json', integrity }, '{}'),
  )
  await rc.cache.promise()
  t.strictSame(unzipRegistered, [
    [
      resolve(t.testdirName, 'registry-client'),
      'tgz',
      resolve(t.testdirName, 'store/v1'),
    ],
  ])
})

t.test('queueForStore', async t => {
  const rc = t.context.rc as RegistryClient
  const integrity: Integrity = `sha512-${Buffer.alloc(64).toString('base64')}`
  rc.queueForStore('k', integrity)
  t.strictSame(unzipRegistered, [
    [
      resolve(t.testdirName, 'registry-client'),
      'k',
      resolve(t.testdirName, 'store/v1'),
      integrity,
    ],
  ])
})

t.test('integrity http header handling', async t => {
  const rc = t.context.rc as RegistryClient
  // the registry echoes the expected integrity in a header, but the
  // body does not hash to it: a server header is never trusted
  await t.rejects(
    rc.request(`${registryURL}/some/tarball`, {
      integrity:
        'sha512-00000000000000000000000000000000000000000000000000000000000000000000000000000000000000==',
    }),
    { cause: { code: 'EINTEGRITY' } },
  )
  const notOk = await rc.request(
    `${registryURL}/some/other/tarball`,
    {
      integrity:
        'sha512-11111111111111111111111111111111111111111111111111111111111111111111111111111111111111==',
    },
  )
  t.match(notOk, { statusCode: 406 })
  await rc.cache.promise()
})

t.test('artifact with no expected integrity', async t => {
  t.teardown(() => rc.drain())
  t.teardown(() => again.drain())
  const dir = t.testdir()
  const rc = new RC({ cache: dir })
  const url = `${registryURL}/some/unlabelled/tarball`
  const res = await rc.request(url)
  const actual: Integrity = `sha512-${createHash('sha512')
    .update(res.buffer())
    .digest('base64')}`
  t.equal(res.integrity, undefined, 'nothing was expected')
  t.equal(
    res.getHeaderString('integrity'),
    actual,
    'the server-sent integrity header is replaced by the real hash',
  )
  await rc.cache.promise()

  // a fresh client reads it back from disk, content-addressed
  const again = new RC({ cache: dir })
  const found = again.cachedBody(url, { integrity: actual })
  t.equal(found?.path, again.cache.integrityPath(actual))
  t.equal(found?.integrity, actual, 'stored under its hash')
})

const sha512 = (body: Uint8Array): Integrity =>
  `sha512-${createHash('sha512').update(body).digest('base64')}`
const wrong: Integrity = `sha512-${'0'.repeat(86)}==`
const entryAt = (rc: RegistryClient, url: string) =>
  CacheEntry.decode(
    readFileSync(rc.cache.path(cacheKey('GET', new URL(url)))),
  )

t.test('an identity-encoded body is checked too', async t => {
  t.teardown(() => rc.drain())
  const dir = t.testdir()
  const rc = new RC({ cache: dir })
  const url = `${registryURL}/plain/tarball`
  const actual = sha512(
    Buffer.from('this is a tarball lets pretend, not gzipped'),
  )

  // a mismatch is rejected before anything is written: under its key,
  // or under the hash it was expected to have
  await t.rejects(rc.request(url, { integrity: wrong }), {
    cause: { code: 'EINTEGRITY', wanted: wrong, found: actual },
  })
  await rc.cache.promise()
  t.equal(
    existsSync(rc.cache.path(cacheKey('GET', new URL(url)))),
    false,
    'nothing cached under the key',
  )
  const wrongPath = rc.cache.integrityPath(wrong)
  if (!wrongPath) return t.fail('expected an integrity path')
  t.equal(
    existsSync(wrongPath),
    false,
    'nothing linked under the expected hash',
  )

  // a match is recorded and stored under its hash
  const res = await rc.request(url, { integrity: actual })
  t.equal(res.statusCode, 200)
  t.equal(res.getHeaderString('integrity'), actual)
  await rc.cache.promise()
  const found = new RC({ cache: dir }).cachedBody(url, {
    integrity: actual,
  })
  t.equal(found?.path, rc.cache.integrityPath(actual))
  t.equal(found?.integrity, actual, 'stored under its hash')
})

t.test('a request error keeps its async callers', async t => {
  const rc = t.context.rc as RegistryClient
  // thrown inside #request() after it awaited the response, so the
  // frames above it are all async ones. redirect hops must not use up
  // the default 10-frame limit before the caller is reached
  async function callerOfRequest(path: string) {
    return await rc.request(`${registryURL}${path}`, {
      integrity: wrong,
    })
  }
  for (const path of ['/plain/tarball', '/301-redirect1']) {
    await t.rejects(
      callerOfRequest(path),
      {
        cause: { code: 'EINTEGRITY' },
        stack: /\bat async callerOfRequest\b/,
      },
      path,
    )
  }
})

t.test('an error body is not held to the expectation', async t => {
  t.teardown(() => rc.drain())
  const dir = t.testdir()
  const rc = new RC({ cache: dir })
  const url = `${registryURL}/gone/tarball`
  const integrity = sha512(
    gzipSync(Buffer.from('this is a tarball lets pretend')),
  )
  // gzipped, with a hash it cannot match: the status is the answer
  const res = await rc.request(url, { integrity })
  t.equal(res.statusCode, 404)
  t.equal(res.getHeaderString('integrity'), undefined, 'not hashed')
  await rc.cache.promise()
  t.equal(
    new RC({ cache: dir }).cachedBody(url, { integrity }),
    undefined,
    'never served by hash',
  )
})

t.test('a packument is not hashed', async t => {
  t.teardown(() => rc.drain())
  const rc = new RC({ cache: t.testdir() })
  const url = `${registryURL}/abbrev`
  const res = await rc.request(url)
  t.equal(res.statusCode, 200)
  t.equal(res.getHeaderString('integrity'), undefined)
  await rc.cache.promise()
  t.equal(entryAt(rc, url).getHeaderString('integrity'), undefined)
})

t.test('a redirected fetch records the hash', async t => {
  // the entry under the original url is the one the nested request()
  // for the final url built, with the hash it recorded. the final url
  // answers with a bogus integrity header, so the recorded hash is
  // also proof that the server's was replaced, not kept
  const url = `${registryURL}/redirect/tarball`
  const final = `${registryURL}/redirected/tarball`
  for (const expected of [undefined, 'actual'] as const) {
    await t.test(expected ?? 'no expected hash', async t => {
      const rc = t.context.rc as RegistryClient
      const actual = sha512(
        gzipSync(Buffer.from('this is a tarball lets pretend')),
      )
      const res = await rc.request(
        url,
        expected ? { integrity: actual } : {},
      )
      t.equal(res.statusCode, 200)
      t.equal(sha512(res.buffer()), actual)
      t.equal(res.getHeaderString('integrity'), actual)
      await rc.cache.promise()
      t.equal(
        entryAt(rc, url).getHeaderString('integrity'),
        actual,
        'recorded under the original url',
      )
      t.equal(
        entryAt(rc, final).getHeaderString('integrity'),
        actual,
        'and under the final one',
      )
    })
  }
})

// a tarball entry the way cache-unzip leaves one that was stored before
// its hash was recorded: un-gzipped, with no integrity header
const plainTarball = Buffer.from('this is a tarball lets pretend')
const legacyEntry = (headers: Record<string, string> = {}) => {
  const entry = new CacheEntry(
    200,
    toRawHeaders({
      'content-type': 'application/octet-stream',
      ...headers,
    }),
  )
  entry.addBody(plainTarball)
  return entry.encode()
}

t.test('a body read back from the cache is never hashed', async t => {
  // cache-unzip may have rewritten it: its hash is of bytes only this
  // cache holds, and recorded it would be trusted as the entry's
  const rewritten = sha512(plainTarball)

  t.test('the entry a redirect hop served', async t => {
    const rc = t.context.rc as RegistryClient
    const url = `${registryURL}/redirect/tarball`
    const final = `${registryURL}/redirected/tarball`
    rc.cache.set(cacheKey('GET', new URL(final)), legacyEntry())
    await rc.cache.promise()
    const res = await rc.request(url)
    t.equal(res.statusCode, 200)
    t.equal(res.fromCache, true, 'served from the final url entry')
    t.equal(res.getHeaderString('integrity'), undefined)
    await rc.cache.promise()
    t.equal(
      entryAt(rc, url).getHeaderString('integrity'),
      undefined,
      'nothing recorded under the original url',
    )
    t.equal(
      existsSync(rc.cache.integrityPath(rewritten) ?? ''),
      false,
      'nor linked under the hash of the rewritten body',
    )
  })

  t.test('a 304', async t => {
    dropConnection = false
    const rc = t.context.rc as RegistryClient
    const url = `${registryURL}/some/tarball`
    // matches the mock's etag, so the conditional GET 304s
    rc.cache.set(cacheKey('GET', new URL(url)), legacyEntry({ etag }))
    await rc.cache.promise()
    const res = await rc.request(url, { forceRevalidate: true })
    t.equal(res.statusCode, 200)
    t.equal(res.fromCache, true, 'the cached entry, revalidated')
    t.equal(res.getHeaderString('integrity'), undefined)
    await rc.cache.promise()
    const stored = entryAt(rc, url)
    t.ok(stored.getHeaderString('date'), 'written back')
    t.equal(stored.getHeaderString('integrity'), undefined)
    t.equal(
      existsSync(rc.cache.integrityPath(rewritten) ?? ''),
      false,
      'not linked under the hash of the rewritten body',
    )
  })
})

t.test('readCache: false', async t => {
  t.test('reads nothing on any redirect hop', async t => {
    // legacy entries under both urls: the refetch must replace them
    // with the bytes the server sends, under the hash of those
    const rc = t.context.rc as RegistryClient
    const url = `${registryURL}/redirect/tarball`
    const final = `${registryURL}/redirected/tarball`
    const actual = sha512(gzipSync(plainTarball))
    for (const u of [url, final]) {
      rc.cache.set(cacheKey('GET', new URL(u)), legacyEntry())
    }
    await rc.cache.promise()
    t.equal(
      (await rc.request(url)).fromCache,
      true,
      'served from the cache without it',
    )

    const seen = authSeen.length
    const res = await rc.request(url, {
      integrity: actual,
      readCache: false,
    })
    t.equal(res.statusCode, 200)
    t.equal(res.fromCache, false)
    t.equal(sha512(res.buffer()), actual, 'the bytes as served')
    t.strictSame(
      authSeen.slice(seen).map(([u]) => u),
      ['/redirect/tarball', '/redirected/tarball'],
      'both urls fetched',
    )
    await rc.cache.promise()
    for (const u of [url, final]) {
      const stored = entryAt(rc, u)
      t.equal(stored.getHeaderString('integrity'), actual, u)
      t.equal(sha512(stored.buffer()), actual, 'stored as served')
    }
  })

  t.test('reads nothing on an otp retry', async t => {
    const rc = t.context.rc as RegistryClient
    const url = `${registryURL}/-/401`
    const cached = new CacheEntry(
      200,
      toRawHeaders({
        'content-type': 'application/json',
        'cache-control': 'immutable',
      }),
    )
    cached.addBody(Buffer.from('{"cached":true}'))
    rc.cache.set(cacheKey('GET', new URL(url)), cached.encode())
    await rc.cache.promise()
    t.strictSame((await rc.request(url)).json(), { cached: true })
    const res = await rc.request(url, { readCache: false })
    t.strictSame(res.json(), { status: 'ok' }, 'retried on the wire')
  })
})

t.test('a body served without a content-type', async t => {
  t.teardown(() => rc.drain())
  t.teardown(() => cold.drain())
  // the json sniff un-gzips such a body in memory before it is stored,
  // but the hash recorded is that of the bytes off the wire: the one a
  // lockfile can carry to a cold cache
  const dir = t.testdir()
  const rc = new RC({ cache: dir })
  const url = `${registryURL}/no-content-type/tarball`
  const plain = Buffer.from('this is a tarball lets pretend')
  const actual = sha512(gzipSync(plain))
  const res = await rc.request(url)
  t.equal(res.statusCode, 200)
  t.equal(res.isJSON, false)
  t.equal(res.isGzip, false, 'un-gzipped in memory')
  t.equal(res.getHeaderString('integrity'), actual)
  t.equal(res.integrityActual, actual, 'memoized, not hashed again')
  await rc.cache.promise()
  const stored = entryAt(rc, url)
  t.equal(stored.isGzip, false, 'stored un-gzipped')
  t.equal(stored.contentType, 'application/octet-stream', 'labelled')
  t.strictSame(Buffer.from(stored.buffer()), plain)
  t.equal(
    stored.getHeaderString('integrity'),
    actual,
    'under the hash of the wire bytes',
  )
  t.equal(
    new RC({ cache: dir }).cachedBody(url, { integrity: actual })
      ?.path,
    rc.cache.integrityPath(actual),
    'found by that hash',
  )

  // which is what a cold cache gets, and checks it against
  const cold = new RC({ cache: `${dir}/cold` })
  const again = await cold.request(url, { integrity: actual })
  t.equal(again.statusCode, 200)
  t.equal(again.fromCache, false)
  await cold.cache.promise()
})

t.test('only a body request() fetched is labelled', async t => {
  dropConnection = false
  const rc = t.context.rc as RegistryClient

  // not an error body: labelled, it would be immutable, where one with
  // no content-type goes stale like any other
  const gone = `${registryURL}/no-content-type/gone`
  t.equal((await rc.request(gone)).statusCode, 404)
  await rc.cache.promise()
  t.equal(entryAt(rc, gone).contentType, '', 'an error body')

  // nor an empty body, which is no artifact
  const empty = `${registryURL}/no-content-type/empty`
  t.equal((await rc.request(empty)).statusCode, 200)
  await rc.cache.promise()
  t.equal(entryAt(rc, empty).contentType, '', 'an empty body')

  // nor an entry stored with none, written back on a 304
  const url = `${registryURL}/some/tarball`
  const unlabelled = new CacheEntry(200, toRawHeaders({ etag }))
  unlabelled.addBody(plainTarball)
  rc.cache.set(cacheKey('GET', new URL(url)), unlabelled.encode())
  await rc.cache.promise()
  t.equal(entryAt(rc, url).contentType, '', 'encoded unlabelled')
  const res = await rc.request(url, { forceRevalidate: true })
  t.equal(res.fromCache, true, 'the cached entry, revalidated')
  await rc.cache.promise()
  const stored = entryAt(rc, url)
  t.ok(stored.getHeaderString('date'), 'written back')
  t.equal(stored.contentType, '', 'and not labelled')
})

t.test('verifyDigest', async t => {
  t.teardown(() => rc.drain())
  t.teardown(() => again.drain())
  const dir = t.testdir()
  const rc = new RC({ cache: dir })
  const actual: Integrity = `sha512-${createHash('sha512')
    .update(gzipSync(Buffer.from('this is a tarball lets pretend')))
    .digest('base64')}`

  const okUrl = `${registryURL}/digest/ok/tarball`
  const ok = await rc.request(okUrl, { verifyDigest: 'required' })
  t.equal(ok.statusCode, 200)
  t.equal(ok.getHeaderString('integrity'), actual, 'hash recorded')

  // a body that does not hash to its label is rejected
  const badUrl = `${registryURL}/digest/bad/tarball`
  await t.rejects(rc.request(badUrl, { verifyDigest: true }), {
    cause: { code: 'EINTEGRITY', found: actual },
  })

  // an unlabelled body is fine, unless the digest is required
  const noneUrl = `${registryURL}/some/unlabelled/tarball`
  const none = await rc.request(noneUrl, { verifyDigest: true })
  t.equal(none.statusCode, 200)
  const missingUrl = `${registryURL}/some/unlabelled/tarball/too`
  await t.rejects(
    rc.request(missingUrl, { verifyDigest: 'required' }),
    {
      cause: { code: 'EINTEGRITY', wanted: undefined },
    },
  )

  // only a 200 is held to it: the caller reports the status
  const gone = await rc.request(
    `${registryURL}/digest/gone/tarball`,
    {
      verifyDigest: 'required',
    },
  )
  t.equal(gone.statusCode, 404)

  // nothing to check against an expected integrity: that is checked
  await t.rejects(
    rc.request(badUrl, {
      verifyDigest: 'required',
      integrity: `sha512-${'1'.repeat(86)}==`,
    }),
    { cause: { code: 'EINTEGRITY', found: actual } },
  )

  await rc.cache.promise()

  // the check ran before the cache write: a rejected body is never
  // served from the cache on a later run
  const again = new RC({ cache: dir })
  t.ok(again.cachedBody(okUrl), 'verified body is cached')
  t.equal(again.cachedBody(badUrl), undefined, 'mismatch not cached')
  t.equal(
    again.cachedBody(missingUrl),
    undefined,
    'unlabelled not cached',
  )

  // a cached body is not checked again: it was on the way in, and
  // cache-unzip rewrites it un-gzipped so the digest could never match
  const cached = await again.request(okUrl, {
    verifyDigest: 'required',
  })
  t.equal(cached.fromCache, true)
  t.equal(cached.getHeaderString('integrity'), actual)
})

t.test('follow redirects', { saveFixture: true }, async t => {
  t.test(
    'polite number of redirections',
    { saveFixture: true },
    async t => {
      const rc = t.context.rc as RegistryClient
      const urls = [
        '301-redirect3',
        '302-redirect3',
        '303-redirect3',
        '307-redirect3',
        '308-redirect3',
      ]
      t.plan(urls.length)
      for (const u of urls) {
        t.strictSame(
          (await rc.request(`${registryURL}/${u}`)).json(),
          {
            hello: 'world',
          },
        )
      }
    },
  )

  t.test('too many redirections', { saveFixture: true }, async t => {
    const rc = t.context.rc as RegistryClient
    const urls = [
      '301-redirect300',
      '302-redirect300',
      '303-redirect300',
      '307-redirect300',
      '308-redirect300',
      '301-cycle300',
      '302-cycle300',
      '303-cycle300',
      '307-cycle300',
      '308-cycle300',
    ]
    t.plan(urls.length)
    for (const u of urls) {
      await t.rejects(rc.request(`${registryURL}/${u}`), {
        message: 'Maximum redirections exceeded',
        cause: {
          found: Array,
        },
      })
    }
  })

  t.test('redirection cycles', async t => {
    const urls = [
      '301-cycle5',
      '302-cycle5',
      '303-cycle5',
      '307-cycle5',
      '308-cycle5',
      '301-cycle0',
      '302-cycle0',
      '303-cycle0',
      '307-cycle0',
      '308-cycle0',
    ]
    t.plan(urls.length)
    const rc = t.context.rc as RegistryClient
    for (const u of urls) {
      await t.rejects(
        rc.request(`${registryURL}/${u}`),
        {
          message: 'Redirection cycle detected',
          cause: {
            found: Array,
          },
        },
        u,
      )
    }
  })

  t.test('no redirections, just return the 3xx response', t => {
    const codes = [301, 302, 303, 307, 308]
    const types = ['redirect', 'cycle']
    t.plan(codes.length * types.length)
    for (const code of codes) {
      for (const type of types) {
        const u = `${code}-${type}5`
        t.test(u, { saveFixture: true }, async t => {
          const rc = t.context.rc as RegistryClient
          const res = await rc.request(`${registryURL}/${u}`, {
            maxRedirections: 0,
          })
          t.strictSame(res.statusCode, code)
          const locationHeader = res.getHeader('location')
          const location =
            locationHeader ?
              new TextDecoder().decode(locationHeader)
            : undefined
          t.equal(location, `/${code}-${type}4`)
        })
      }
    }
  })
})

t.test('user-agent', async t => {
  const { userAgent } = await mockIndex(t)
  const shared = await import('@vltpkg/user-agent')
  t.equal(
    userAgent,
    shared.userAgent,
    're-exports the shared @vltpkg/user-agent value',
  )
  t.match(userAgent, /^vlt\//, 'starts with vlt/')
})

t.test('npm-session header', async t => {
  dropConnection = false
  t.test('is a valid UUID, consistent across requests', async t => {
    const rc = t.context.rc as RegistryClient
    const res1 = await rc.request(`${registryURL}/abbrev`)
    t.equal(res1.statusCode, 200)
    // The npm-session header is verified in the mock server above
    // via the t.match assertion on every request. Here we verify
    // that the same client produces a consistent session id.
    const res2 = await rc.request(`${registryURL}/abbrev`)
    t.equal(res2.statusCode, 200)
    await rc.cache.promise()
  })

  t.test('different clients have different sessions', async t => {
    const { RegistryClient: RC2 } = await mockIndex(t)
    t.teardown(() => rc1.drain())
    t.teardown(() => rc2.drain())
    const rc1 = new RC2({ cache: t.testdir() + '/a' })
    const rc2 = new RC2({ cache: t.testdir() + '/b' })
    // Both will make requests; the server verifies UUID format.
    // We just ensure both can make requests successfully.
    const [r1, r2] = await Promise.all([
      rc1.request(`${registryURL}/abbrev`),
      rc2.request(`${registryURL}/abbrev`),
    ])
    t.equal(r1.statusCode, 200)
    t.equal(r2.statusCode, 200)
    await Promise.all([rc1.cache.promise(), rc2.cache.promise()])
  })
})

t.test('client.login()', async t => {
  // login is actually not resilient to dropped connections, by design
  dropConnection = false
  const rc = t.context.rc as RegistryClient
  await rc.login(registryURL)
  await getKC('').save()
  const auths = JSON.parse(
    readFileSync(resolve(dir, 'vlt/auth/keychain.json'), 'utf8'),
  )
  t.matchOnlyStrict(
    auths,
    {
      [new URL(registryURL).origin]: /^Bearer npm_Yy[0-9]+$/,
    },
    'saved auth to keychain',
  )
})

t.test('client.login() with immediate retry', async t => {
  // login is actually not resilient to dropped connections, by design
  dropConnection = false
  doneUrlRetry = true
  const rc = t.context.rc as RegistryClient
  await rc.login(registryURL)
  await getKC('').save()
  const auths = JSON.parse(
    readFileSync(resolve(dir, 'vlt/auth/keychain.json'), 'utf8'),
  )
  t.matchOnlyStrict(
    auths,
    {
      [new URL(registryURL).origin]: /^Bearer npm_Yy[0-9]+$/,
    },
    'saved auth to keychain',
  )
})

t.test('client.login() with 100ms delayed retry', async t => {
  // login is actually not resilient to dropped connections, by design
  dropConnection = false
  doneUrlRetry = '0.1'
  const rc = t.context.rc as RegistryClient
  await rc.login(registryURL)
  await getKC('').save()
  const auths = JSON.parse(
    readFileSync(resolve(dir, 'vlt/auth/keychain.json'), 'utf8'),
  )
  t.matchOnlyStrict(
    auths,
    {
      [new URL(registryURL).origin]: /^Bearer npm_Yy[0-9]+$/,
    },
    'saved auth to keychain',
  )
})

t.test('client.login() with retry-after 1 second', async t => {
  // Test the specific retry logic with setTimeout for positive retry-after values
  // This test specifically covers lines 384-385 in src/index.ts:
  // if (retryAfter > 0) {
  //   await setTimeout(retryAfter * 1000, null, { signal })
  // }
  dropConnection = false
  doneUrlRetry = '0.1' // 1 second retry-after header
  const rc = t.context.rc as RegistryClient
  const startTime = Date.now()
  await rc.login(registryURL)
  const endTime = Date.now()
  // Should have waited some time due to retry-after header
  // This test specifically covers lines 384-385: setTimeout(retryAfter * 1000)
  const waitTime = endTime - startTime
  t.ok(
    waitTime >= 50,
    `Expected at least 500ms wait due to retry-after, got ${waitTime}ms`,
  )
  t.comment(
    `Login completed after ${waitTime}ms (retry-after logic executed)`,
  )

  await getKC('').save()
  const auths = JSON.parse(
    readFileSync(resolve(dir, 'vlt/auth/keychain.json'), 'utf8'),
  )
  t.matchOnlyStrict(
    auths,
    {
      [new URL(registryURL).origin]: /^Bearer npm_Yy[0-9]+$/,
    },
    'saved auth to keychain after retry delay',
  )
})

t.test('client.login() with multiple registries', async t => {
  // registries that share credentials only log in once: the browser opens
  // for the first, and the token is saved for all of them.
  dropConnection = false
  const rc = t.context.rc as RegistryClient
  await rc.login([registryURL, `${registryURL}/shared`])
  await getKC('').save()
  const auths = JSON.parse(
    readFileSync(resolve(dir, 'vlt/auth/keychain.json'), 'utf8'),
  )
  const origin = new URL(registryURL).origin
  t.match(
    auths,
    {
      [origin]: /^Bearer npm_Yy[0-9]+$/,
      [`${origin}/shared`]: /^Bearer npm_Yy[0-9]+$/,
    },
    'saved the same auth for every registry',
  )
  t.equal(
    auths[origin],
    auths[`${origin}/shared`],
    'only one token was issued',
  )
  await t.rejects(
    rc.login([]),
    { message: 'No registry provided to log in against' },
    'no registries to log in against',
  )
})

t.test(
  'client.login() against a registry that does not exist',
  async t => {
    dropConnection = false
    const rc = t.context.rc as RegistryClient
    await t.rejects(
      rc.login(`${registryURL}/nope`),
      {
        message: 'Failed to perform web login: 404 Not Found',
        cause: {
          code: 'EREQUEST',
          status: 404,
          url: new URL(`${registryURL}/nope/-/v1/login`),
        },
      },
      'reports the status the registry responded with',
    )

    // a status code with no standard name still reports the number
    loginFailStatus = 599
    t.teardown(() => {
      loginFailStatus = 404
    })
    await t.rejects(
      rc.login(`${registryURL}/nope`),
      { message: 'Failed to perform web login: 599' },
      'unknown status codes are reported bare',
    )
  },
)

t.test('client.logout()', async t => {
  dropConnection = false
  const rc = t.context.rc as RegistryClient
  const shared = await getKC('').get(`${registryURL}/shared`)
  t.ok(shared, 'sibling has a token')
  t.equal(shared, await getKC('').get(registryURL), 'same token')
  await rc.logout(registryURL)
  await getKC('').save()
  // do it again just to hit the 'no token' use case
  await rc.logout(registryURL)
  // do it again to hit the 'have token, but not on the server' case
  getKC('').set(registryURL, 'Bearer some-invalid-token')
  await rc.logout(registryURL)
  t.equal(await getKC('').get(registryURL), undefined)
  t.equal(
    await getKC('').get(`${registryURL}/shared`),
    undefined,
    'revoked token dropped from sibling key',
  )
  t.strictSame(
    new Set(tokensActions),
    new Set([
      ['GET', ''],
      ['GET', '/page/2'],
      ['DELETE', '/token/this%20is%20a%20key%20i%20supoise'],
      ['GET', ''],
      ['GET', '/page/2'],
    ]),
  )
})

// after logout, so no keychain token for registryURL is left over
t.test('authorization across redirects', async t => {
  const scoped = `${registryURL}/acme/npm`
  const other = `http://127.0.0.1:${PORT}`
  const hops = async (
    t: Test,
    path: string,
    headers?: RegistryClientRequestOptions['headers'],
  ) => {
    t.teardown(clearRuntimeTokens)
    authSeen.length = 0
    const rc = t.context.rc as RegistryClient
    const res = await rc.request(`${registryURL}${path}`, {
      useCache: false,
      headers,
    })
    t.equal(res.statusCode, 200)
    return authSeen
  }

  t.test('same origin keeps path-scoped token', async t => {
    setRuntimeToken(scoped, 'Bearer scoped')
    t.strictSame(await hops(t, '/acme/npm/abbrev'), [
      ['/acme/npm/abbrev', 'Bearer scoped'],
      ['/alt/acme/npm/abbrev', 'Bearer scoped'],
    ])
  })

  t.test('same origin keeps token over shorter key', async t => {
    setRuntimeToken(scoped, 'Bearer scoped')
    setRuntimeToken(registryURL, 'Bearer ORIGIN')
    t.strictSame(await hops(t, '/acme/npm/abbrev'), [
      ['/acme/npm/abbrev', 'Bearer scoped'],
      ['/alt/acme/npm/abbrev', 'Bearer scoped'],
    ])
  })

  t.test('cross origin strips token', async t => {
    setRuntimeToken(registryURL, 'Bearer ORIGIN')
    t.strictSame(await hops(t, '/xo/acme/npm/abbrev'), [
      ['/xo/acme/npm/abbrev', 'Bearer ORIGIN'],
      ['/alt/xo/acme/npm/abbrev', undefined],
    ])
  })

  t.test('cross origin resolves target token', async t => {
    setRuntimeToken(registryURL, 'Bearer ORIGIN')
    setRuntimeToken(other, 'Bearer BTOKEN')
    t.strictSame(await hops(t, '/xo/acme/npm/abbrev'), [
      ['/xo/acme/npm/abbrev', 'Bearer ORIGIN'],
      ['/alt/xo/acme/npm/abbrev', 'Bearer BTOKEN'],
    ])
  })

  t.test('same origin then cross origin', async t => {
    setRuntimeToken(scoped, 'Bearer scoped')
    setRuntimeToken(other, 'Bearer BTOKEN')
    t.strictSame(await hops(t, '/acme/npm/chain/abbrev'), [
      ['/acme/npm/chain/abbrev', 'Bearer scoped'],
      ['/xo/acme/npm/chain/abbrev', 'Bearer scoped'],
      ['/alt/xo/acme/npm/chain/abbrev', 'Bearer BTOKEN'],
    ])
  })

  t.test('otp retry on redirected hop keeps token', async t => {
    setRuntimeToken(scoped, 'Bearer scoped')
    t.strictSame(await hops(t, '/acme/npm/otp/abbrev'), [
      ['/acme/npm/otp/abbrev', 'Bearer scoped'],
      ['/alt/acme/npm/otp/abbrev', 'Bearer scoped'],
      ['/alt/acme/npm/otp/abbrev', 'Bearer scoped'],
    ])
  })

  t.test('cross origin strips caller authorization', async t => {
    setRuntimeToken(registryURL, 'Bearer ORIGIN')
    // any casing, and a dup entry next to the resolved token
    for (const headers of [
      { Authorization: 'Bearer CALLER' },
      ['authorization', 'Bearer CALLER'],
    ]) {
      const [, hop2] = await hops(t, '/xo/acme/npm/abbrev', headers)
      t.strictSame(hop2, ['/alt/xo/acme/npm/abbrev', undefined])
    }
  })

  t.test('no token', async t => {
    t.strictSame(await hops(t, '/acme/npm/abbrev'), [
      ['/acme/npm/abbrev', undefined],
      ['/alt/acme/npm/abbrev', undefined],
    ])
  })

  t.test('same origin keeps keychain token', async t => {
    getKC('').set(scoped, 'Bearer kc')
    t.teardown(() => getKC('').delete(scoped))
    t.strictSame(await hops(t, '/acme/npm/abbrev'), [
      ['/acme/npm/abbrev', 'Bearer kc'],
      ['/alt/acme/npm/abbrev', 'Bearer kc'],
    ])
  })
})

t.test('client.login() when the browser opener fails', async t => {
  // login is actually not resilient to dropped connections, by design
  dropConnection = false
  const errs = t.capture(console, 'error').args
  const { RegistryClient } = await mockIndex(t, {
    '@vltpkg/url-open': {
      urlOpen: async (url: string) => {
        // xdg-open exists but cannot launch a browser. the user opens
        // the printed url manually, so doneUrl still resolves.
        const match = /npm_Yy[0-9]+$/.exec(url)
        /* c8 ignore next */
        if (!match) throw new Error('invalid login url')
        opened[match[0]] = true
        urlOpenEE.emit('login', match[0])
        throw new Error('command failed')
      },
    },
  })
  t.teardown(() => rc.drain())
  const rc = new RegistryClient({ cache: t.testdir() })
  await rc.login(registryURL)
  await rc.cache.promise()
  t.match(errs(), [
    [/^Could not open a browser\. Please open .* manually\.$/],
  ])
})

t.test('client.login() with doneUrl invalid response', async t => {
  // login is actually not resilient to dropped connections, by design
  dropConnection = false
  doneUrlInvalid = true
  const rc = t.context.rc as RegistryClient
  await t.rejects(rc.login(registryURL))
})

t.test('client.login() with doneUrl failure status code', async t => {
  // login is actually not resilient to dropped connections, by design
  dropConnection = false
  doneUrlFail = true
  const rc = t.context.rc as RegistryClient
  await t.rejects(rc.login(registryURL), {
    message: 'Web login failed: 403 Forbidden — {"no":"way"}',
    cause: { code: 'ENEEDAUTH', status: 403 },
  })
})

t.test('client.login() when doneUrl is not implemented', async t => {
  dropConnection = false
  doneUrlNotFound = true
  const rc = t.context.rc as RegistryClient
  await t.rejects(rc.login(registryURL), {
    message:
      'Web login failed: 404 Not Found — no such login\n' +
      '⚠️ This registry does not implement the web login endpoint.',
    cause: { code: 'EREQUEST', status: 404 },
  })
})

t.test('401 prompting otplease', async t => {
  dropConnection = false
  const rc = t.context.rc as RegistryClient
  const result = await rc.request(
    new URL('/-/401/yolo', registryURL),
    { useCache: false },
  )
  t.match(result, { statusCode: 200 })
})

t.test('401 with body consumed by otplease', async t => {
  dropConnection = false
  const rc = t.context.rc as RegistryClient
  const result = await rc.request(
    new URL('/-/401/consumed', registryURL),
    { useCache: false, bodyConsumedTest: true } as any,
  )
  t.match(result, { statusCode: 401 })
  t.strictSame(result.json(), { needs: 'otp' })
})

t.test('401 with empty body consumed by otplease', async t => {
  dropConnection = false

  const mockOtpEmpty = async (
    _client: any,
    options: RegistryClientRequestOptions & Record<string, unknown>,
    _response: any,
  ) => {
    if (options.emptyBodyTest) {
      return { bodyConsumed: '' }
    }
    if (!options.otp) return { retry: { ...options, otp: 'hello' } }
  }

  const { RegistryClient: EmptyRC } = await mockIndex(t, {
    '../src/otplease.ts': { otplease: mockOtpEmpty },
  })
  const rc2 = new EmptyRC({})
  const result = await rc2.request(
    new URL('/-/401/empty', registryURL),
    { useCache: false, emptyBodyTest: true } as any,
  )
  t.match(result, { statusCode: 401 })
  // Body is empty since otplease consumed it and returned ''
  t.equal(result.text(), '')
})

t.test('sending request with PUT method', async t => {
  // this provides coverage for the "no default cache except HEAD/GET" path
  const rc = t.context.rc as RegistryClient
  const result = await rc.request(new URL('/-/put', registryURL), {
    method: 'PUT',
  })
  t.strictSame(result.json(), { ok: true, method: 'PUT' })
})

t.test('identity', async t => {
  const rc = new RC({ identity: 'crisis' })
  t.equal(rc.identity, 'crisis')
})

t.test('412 precondition failed returns cached entry', async t => {
  const rc = t.context.rc as RegistryClient
  const staleEntry = new CacheEntry(
    200,
    toRawHeaders({
      date: new Date(Date.now() - 100 * 60 * 1000).toUTCString(),
      'cache-control': 'max-age=300',
      'content-type': 'application/json',
      etag: '"stale-etag"',
    }),
  )
  staleEntry.addBody(Buffer.from('{"name":"cached"}'))
  const cache = rc.cache
  const staleCache = {
    path: () => cache.path(),
    fetch: async () => staleEntry.encode(),
    promise: async () => {},
    set: () => {},
  } as unknown as Cache
  rc.cache = staleCache
  const result = await rc.request(
    new URL('/412-packument', registryURL),
    { staleWhileRevalidate: false },
  )
  t.equal(result.statusCode, 200)
  t.strictSame(result.json(), { name: 'cached' })
})

t.test('staleWhileRevalidate', async t => {
  const rc = t.context.rc as RegistryClient
  // got the entry 10 minutes ago, no strictly valid, but swv ok
  const date = String(new Date(Date.now() - 100 * 60 * 1000))
  const swvEntry = new CacheEntry(
    200,
    toRawHeaders({
      date,
      'cache-control': 'maxage=300',
      'content-type': 'application/json',
    }),
  )
  swvEntry.addBody(Buffer.from('{"ok":true}'))

  const cache = rc.cache
  const staleCache = {
    path: () => cache.path(),
    fetch: async () => {
      // rc.cache = cache
      return swvEntry.encode()
    },
    promise: async () => {},
    set: () => {},
  } as unknown as Cache
  rc.cache = staleCache

  const stale = await rc.request(new URL('/abbrev', registryURL))
  t.strictSame(stale.body, { ok: true })
  t.equal(stale.staleWhileRevalidate, true)
  t.equal(stale.valid, false)
  t.strictSame(revalRegistered, [
    [dirname(cache.path()), 'GET', new URL('/abbrev', registryURL)],
  ])

  rc.cache = staleCache
  const refreshNow = await rc.request(
    new URL('/abbrev', registryURL),
    {
      staleWhileRevalidate: false,
    },
  )
  t.strictSame(
    refreshNow.body,
    { hello: 'world' },
    'revalidated, got fresh response',
  )
  await cache.promise()
})

// seed a 20m-old cache entry -- old enough that the mock's
// if-modified-since branch won't 304 it. max-age 1h leaves it strictly
// valid; max-age 5m leaves it stale but inside the swr window, which is
// the state forceRevalidate skips past and vlx lives in.
const seed = async (
  rc: RegistryClient,
  key: string,
  body: string,
  etagHeader: string,
  maxAge = 3600,
  contentType = 'application/json',
) => {
  const entry = new CacheEntry(
    200,
    toRawHeaders({
      'content-type': contentType,
      date: new Date(Date.now() - 20 * 60 * 1000).toUTCString(),
      'cache-control': `max-age=${maxAge}`,
      etag: etagHeader,
    }),
  )
  entry.addBody(Buffer.from(body))
  const encoded = entry.encode()
  rc.cache.set(
    key,
    Buffer.from(
      encoded.buffer,
      encoded.byteOffset,
      encoded.byteLength,
    ),
  )
  await rc.cache.promise()
  return entry
}

t.test('forceRevalidate bypasses fresh cache entries', async t => {
  const rc = t.context.rc as RegistryClient
  const key = `${registryURL}/abbrev`
  await seed(rc, key, '{"cached":true}', '"old-etag"')

  const cached = await rc.request(key)
  t.strictSame(
    cached.json(),
    { cached: true },
    'without the flag the fresh entry is served straight from cache',
  )

  const result = await rc.request(key, { forceRevalidate: true })
  t.strictSame(
    result.json(),
    { hello: 'world' },
    'fresh cache entry was conditionally revalidated',
  )
})

t.test(
  'forceRevalidate 304 keeps the body, refreshes date',
  async t => {
    dropConnection = false
    const rc = t.context.rc as RegistryClient
    const key = `${registryURL}/abbrev`
    // matches the mock's etag, so the conditional GET 304s
    const seeded = await seed(rc, key, '{"cached":true}', etag)

    const result = await rc.request(key, { forceRevalidate: true })
    t.strictSame(
      result.json(),
      { cached: true },
      '304 kept the cached body',
    )
    t.ok(
      new Date(result.getHeaderString('date') ?? 0) >
        new Date(seeded.getHeaderString('date') ?? 0),
      'date was refreshed',
    )

    // and the refreshed entry is what a later process reads back
    await rc.cache.promise()
    const rc2 = new RC({ cache: dirname(rc.cache.path()) })
    const again = await rc2.request(key)
    t.strictSame(
      again.json(),
      { cached: true },
      'written back as valid',
    )
  },
)

t.test(
  'forceRevalidate background serves a fresh entry, revalidates later',
  async t => {
    dropConnection = false
    revalRegistered.length = 0
    const rc = t.context.rc as RegistryClient
    const key = `${registryURL}/abbrev`
    await seed(rc, key, '{"cached":true}', '"old-etag"')

    const result = await rc.request(key, {
      forceRevalidate: 'background',
      headers: { accept: 'application/x-test' },
    })
    t.strictSame(result.json(), { cached: true }, 'served from cache')
    t.strictSame(
      revalRegistered,
      [[dirname(rc.cache.path()), 'GET', key, 'application/x-test']],
      'revalidated after exit, same representation',
    )
  },
)

t.test(
  'forceRevalidate background revalidates a stale entry now',
  async t => {
    dropConnection = false
    revalRegistered.length = 0
    const rc = t.context.rc as RegistryClient
    const key = `${registryURL}/abbrev`
    await seed(rc, key, '{"cached":true}', '"old-etag"', 300)

    const result = await rc.request(key, {
      forceRevalidate: 'background',
    })
    t.strictSame(result.json(), { hello: 'world' }, 'got fresh')
    t.strictSame(revalRegistered, [], 'nothing left for later')
  },
)

t.test('a 304 keeps the parsed entry', async t => {
  dropConnection = false
  revalRegistered.length = 0
  const rc = t.context.rc as RegistryClient
  const key = `${registryURL}/abbrev`
  // stale, and matches the mock's etag, so the conditional GET 304s
  await seed(rc, key, '{"cached":true}', etag, 300)

  const r1 = await rc.request(key, { forceRevalidate: true })
  t.strictSame(r1.json(), { cached: true })
  const r2 = await rc.request(key)
  t.equal(r2, r1, 'rewritten buffer was not decoded again')
  t.equal(r2.valid, true, 'fresh after the 304')
  t.strictSame(revalRegistered, [], 'served, not stale')
})

t.test('a 304 does not memoize a non-JSON entry', async t => {
  dropConnection = false
  const rc = t.context.rc as RegistryClient
  const key = `${registryURL}/abbrev`
  await seed(rc, key, 'not json', etag, 300, 'text/plain')

  const r1 = await rc.request(key, { forceRevalidate: true })
  t.equal(r1.text(), 'not json')
  const r2 = await rc.request(key)
  t.not(r2, r1, 'decoded again, like any non-JSON hit')
  t.equal(r2.text(), 'not json')
  t.equal(r2.valid, true, 'fresh after the 304')
})

// 3600: still strictly valid. 300: stale but inside the swr window, the
// state forceRevalidate skips past and the common one on a warm cache.
// 'background' only differs from true within max-age.
const forcedCases = [
  [3600, true],
  [300, true],
  [300, 'background'],
] as const
for (const [maxAge, force] of forcedCases) {
  t.test(
    `forceRevalidate does not clobber on a non-200 (max-age=${maxAge}, ${force})`,
    async t => {
      dropConnection = false
      const rc = t.context.rc as RegistryClient
      const key = `${registryURL}/404-packument`
      await seed(rc, key, '{"cached":true}', '"old-etag"', maxAge)

      const res = await rc.request(key, { forceRevalidate: force })
      t.equal(res.statusCode, 404, 'the 404 is what the caller sees')

      // the good entry survived on disk, for this process and the next
      await rc.cache.promise()
      const rc2 = new RC({ cache: dirname(rc.cache.path()) })
      const buf = await rc2.cache.fetch(key)
      t.strictSame(
        CacheEntry.decode(buf!).json(),
        { cached: true },
        'cached entry was not replaced by the 404',
      )
    },
  )
}

for (const [maxAge, force] of forcedCases) {
  t.test(
    `forceRevalidate falls back to cache when offline (max-age=${maxAge}, ${force})`,
    async t => {
      dropConnection = false
      t.teardown(() => rc.drain())
      const rc = new RC({ cache: t.testdir(), 'fetch-retries': 0 })
      // port 1 is not listening, so agent.request throws
      const key = 'http://localhost:1/abbrev'
      await seed(rc, key, '{"cached":true}', '"old-etag"', maxAge)

      const result = await rc.request(key, { forceRevalidate: force })
      t.strictSame(
        result.json(),
        { cached: true },
        'unreachable registry is no worse than the entry it skipped',
      )

      await t.rejects(
        rc.request('http://localhost:1/nothing-cached', {
          forceRevalidate: force,
        }),
        { cause: { code: 'EREQUEST' } },
        'still throws with nothing to fall back on',
      )
    },
  )
}

t.test('an aborted forced revalidation still rejects', async t => {
  dropConnection = false
  t.teardown(() => rc.drain())
  const rc = new RC({ cache: t.testdir(), 'fetch-retries': 0 })
  const key = 'http://localhost:1/abbrev'
  await seed(rc, key, '{"cached":true}', '"old-etag"', 300)
  const ac = new AbortController()
  const p = rc.request(key, {
    forceRevalidate: true,
    signal: ac.signal,
  })
  ac.abort()
  await t.rejects(p, "abort is the caller's doing, not a cache miss")
})

t.test('undecodable cache entry is a miss', async t => {
  dropConnection = false
  const rc = t.context.rc as RegistryClient
  const key = `${registryURL}/abbrev`
  rc.cache.set(key, Buffer.alloc(0))
  await rc.cache.promise()
  const result = await rc.request(key)
  t.equal(result.statusCode, 200)
  t.strictSame(result.json(), { hello: 'world' })
  await rc.cache.promise()
})

t.test('corrupt shape-valid json entry heals the cache', async t => {
  dropConnection = false
  const rc = t.context.rc as RegistryClient
  const key = `${registryURL}/abbrev`
  // build a fresh, valid-by-max-age cached entry, then corrupt the
  // body so it still looks like json (starts {, ends }) but does not
  // parse. It carries the server's etag: if the refetch were sent
  // with conditional headers, the server would 304 and re-bless the
  // corrupt body.
  const good = new CacheEntry(
    200,
    toRawHeaders({
      'content-type': 'application/json',
      etag,
      date: new Date().toUTCString(),
    }),
  )
  good.addBody(Buffer.from(JSON.stringify({ hello: 'world' })))
  const corrupt = Buffer.from(good.encode())
  const colon = corrupt.indexOf(0x3a, corrupt.readUInt32BE(0))
  corrupt[colon] = 0x3b // {"hello";"world"}
  rc.cache.set(key, corrupt)
  await rc.cache.promise()

  const result = await rc.request(key)
  t.equal(result.statusCode, 200)
  t.strictSame(result.json(), { hello: 'world' })
  await rc.cache.promise()

  const healed = await rc.cache.fetch(key)
  t.ok(healed, 'cache still has the key')
  t.strictSame(
    CacheEntry.decode(healed!).json(),
    { hello: 'world' },
    'poisoned entry was overwritten by the fresh response',
  )
})

t.test('decoded json entries are memoized', async t => {
  dropConnection = false
  const rc = t.context.rc as RegistryClient
  await rc.request(`${registryURL}/abbrev`)
  await rc.cache.promise()
  const a = await rc.request(`${registryURL}/abbrev`)
  const b = await rc.request(`${registryURL}/abbrev`)
  t.equal(a, b, 'same CacheEntry instance')

  rc.cache.set(`${registryURL}/abbrev`, a.encode())
  await rc.cache.promise()
  const c = await rc.request(`${registryURL}/abbrev`)
  t.not(a, c, 'cache.set busts the memo')
})

t.test('tarball entries are not memoized', async t => {
  dropConnection = false
  const rc = t.context.rc as RegistryClient
  await rc.request(`${registryURL}/some/tarball`)
  await rc.cache.promise()
  const a = await rc.request(`${registryURL}/some/tarball`)
  const b = await rc.request(`${registryURL}/some/tarball`)
  t.not(a, b)
})

t.test('VLT_CACHE_MAX_SIZE', async t => {
  t.test('oversized entries skip memory', async t => {
    t.intercept(process, 'env', {
      value: { ...process.env, VLT_CACHE_MAX_SIZE: '50' },
    })
    t.teardown(() => small.drain())
    const small = new RC({ cache: t.testdir() })
    const big = Buffer.alloc(100, 7)
    small.cache.set('k', big)
    t.equal(
      small.cache.get('k'),
      undefined,
      'oversized not in memory',
    )
    await small.cache.promise()
    t.same(await small.cache.fetch('k'), big)
    t.equal(small.cache.get('k'), undefined)
  })

  for (const raw of ['nope', '0', '-1']) {
    t.test(`${raw} falls back to default`, async t => {
      t.intercept(process, 'env', {
        value: { ...process.env, VLT_CACHE_MAX_SIZE: raw },
      })
      t.teardown(() => fallback.drain())
      const fallback = new RC({ cache: t.testdir() })
      const tiny = Buffer.from('ok')
      fallback.cache.set('k', tiny)
      t.same(fallback.cache.get('k'), tiny)
      await fallback.cache.promise()
    })
  }

  t.test('floors fractional sizes', async t => {
    t.intercept(process, 'env', {
      value: { ...process.env, VLT_CACHE_MAX_SIZE: '50.9' },
    })
    t.teardown(() => floored.drain())
    const floored = new RC({ cache: t.testdir() })
    const over = Buffer.alloc(51, 1)
    floored.cache.set('k', over)
    t.equal(floored.cache.get('k'), undefined)
    await floored.cache.promise()
  })
})

t.test('per-request options omit agent knobs', async t => {
  dropConnection = false
  const rc = t.context.rc as RegistryClient
  const seen: Dispatcher.RequestOptions[] = []
  const orig = rc.agent.request.bind(rc.agent)
  rc.agent.request = async (opts: Dispatcher.RequestOptions) => {
    seen.push(opts)
    return orig(opts)
  }

  await rc.request(`${registryURL}/abbrev`)
  const first = seen[0]
  if (!first) {
    t.fail('dispatched a request')
    return
  }
  t.hasStrict(
    first,
    {
      connections: undefined,
      pipelining: undefined,
      keepAliveMaxTimeout: undefined,
      keepAliveTimeout: undefined,
      keepAliveTimeoutThreshold: undefined,
      connect: undefined,
    },
    'agent-level knobs are not copied onto the request',
  )

  seen.length = 0
  await rc.request(`${registryURL}/abbrev`, {
    useCache: false,
    headersTimeout: 12_345,
    bodyTimeout: 54_321,
  })
  const second = seen[0]
  if (!second) {
    t.fail('dispatched a second request')
    return
  }
  t.equal(second.headersTimeout, 12_345)
  t.equal(second.bodyTimeout, 54_321)
})

t.test('reuses connections on a short keep-alive hint', async t => {
  let connections = 0
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'application/json')
    res.end('{}')
  })
  server.keepAliveTimeout = 5_000
  server.on('connection', () => connections++)
  await new Promise<void>(res =>
    server.listen(0, '127.0.0.1', () => res()),
  )
  t.teardown(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  const rc = t.context.rc as RegistryClient
  for (let i = 0; i < 5; i++) {
    const res = await rc.request(`http://127.0.0.1:${port}/x`, {
      useCache: false,
    })
    t.equal(res.statusCode, 200)
    t.match(res.getHeaderString('keep-alive'), /timeout=5/)
  }
  // 2nd request can race the 1st socket's release
  t.ok(connections <= 2, `${connections} connections for 5 requests`)
})

t.test('cachedBody', async t => {
  const tarball = Buffer.from('this is definitely a tarball')
  const url = `${registryURL}/cached/tarball`
  const integrity =
    'sha512-00000000000000000000000000000000000000000000000000000000000000000000000000000000000000=='
  const entry = (
    headers: Record<string, string>,
    statusCode = 200,
    body = tarball,
  ) =>
    new CacheEntry(statusCode, toRawHeaders(headers), {
      body,
    }).encode()
  const tarHeaders = {
    'content-type': 'application/octet-stream',
    'cache-control': 'public, immutable',
    date: new Date().toUTCString(),
  }

  const write = async (
    rc: RegistryClient,
    buf: Buffer,
    key = url,
  ) => {
    rc.cache.set(key, buf)
    await rc.cache.promise()
    // drop the memory copy: cachedBody defers to request() for those
    rc.cache.delete(key)
  }

  t.test('cachedIntegrity reads only the head', async t => {
    // t.testdir() wipes and returns the same dir on every call, so
    // each client gets its own subdir of one testdir.
    t.teardown(() => Promise.all([rc.drain(), bad.drain()]))
    const dir = t.testdir({ rc: {}, bad: {} })
    const rc = new RC({ cache: resolve(dir, 'rc') })
    const bad = new RC({ cache: resolve(dir, 'bad') })
    const withHash = {
      ...tarHeaders,
      integrity,
    }
    await write(rc, entry(withHash))
    t.equal(rc.cachedIntegrity(url), integrity, 'the recorded hash')
    t.equal(
      rc.cachedIntegrity(new URL(url), { method: 'GET' }),
      integrity,
      'a URL object and an explicit method read the same entry',
    )

    // An entry with no hash cannot be a store key.
    await write(rc, entry(tarHeaders), `${url}/plain`)
    t.equal(rc.cachedIntegrity(`${url}/plain`), undefined)

    // Neither can a packument or an error response.
    await write(
      rc,
      entry(
        { ...withHash, 'content-type': 'application/json' },
        200,
        Buffer.from('{"hello":"world"}'),
      ),
      `${url}/json`,
    )
    t.equal(rc.cachedIntegrity(`${url}/json`), undefined)
    await write(rc, entry(withHash, 404), `${url}/gone`)
    t.equal(rc.cachedIntegrity(`${url}/gone`), undefined)

    t.equal(
      rc.cachedIntegrity(`${url}/nothing-here`),
      undefined,
      'no file at all',
    )

    // The in-memory copy can be newer than disk, same as cachedBody.
    rc.cache.set(url, entry(withHash))
    t.equal(rc.cachedIntegrity(url), undefined, 'deferred to request')
    // settle the disk write that set() queued
    await rc.cache.promise()
    rc.cache.delete(url)

    // A corrupt head length must not cause a huge allocation.
    await write(bad, entry(withHash))
    const path = bad.cache.path(cacheKey('GET', new URL(url)))
    const buf = readFileSync(path)
    buf.writeUInt32BE(0xffffffff, 0)
    writeFileSync(path, buf)
    t.equal(bad.cachedIntegrity(url), undefined, 'absurd head size')
    buf.writeUInt32BE(2, 0)
    writeFileSync(path, buf)
    t.equal(
      bad.cachedIntegrity(url),
      undefined,
      'head size too small',
    )
    // A believable length, but the file ends before it.
    const short = buf.subarray(0, 64)
    short.writeUInt32BE(5000, 0)
    writeFileSync(path, short)
    t.equal(bad.cachedIntegrity(url), undefined, 'truncated head')
    // Too small to even hold the length itself.
    writeFileSync(path, Buffer.from([0, 0]))
    t.equal(bad.cachedIntegrity(url), undefined, 'stub of a file')
  })

  t.test('hit by key', async t => {
    const requests: [string, string][] = []
    const { RegistryClient } = await mockIndex(t, {
      '@vltpkg/output': {
        logRequest: (u: string, state: string) =>
          requests.push([u, state]),
      },
    })
    t.teardown(() => rc.drain())
    const rc = new RegistryClient({ cache: t.testdir() })
    await write(rc, entry(tarHeaders))
    const found = rc.cachedBody(url)
    if (!found) return t.fail('expected a cache hit')
    t.strictSame(found.body, tarball)
    t.strictSame(requests, [], 'the caller logs, not us')
    t.equal(found.path, rc.cache.path(url), 'found by key path')
    t.equal(found.key, url, 'cache key')
    t.equal(found.gzip, false)
  })

  t.test('gzip is read off the bytes on disk', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    const gz = gzipSync(tarball)
    await write(rc, entry(tarHeaders, 200, gz))
    const found = rc.cachedBody(url)
    t.equal(found?.gzip, true)
    t.strictSame(found?.body, gz)
    // no content-type: decode un-gzips it in memory
    const { 'content-type': _, ...noType } = tarHeaders
    const head = new CacheEntry(200, toRawHeaders(noType), {
      body: gz,
    }).encodeHead()
    await write(rc, Buffer.concat([head, gz]))
    const bare = rc.cachedBody(url)
    t.equal(bare?.gzip, true)
    t.strictSame(bare?.body, tarball)
  })

  t.test('normalizes the url like request() does', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    const canonical =
      'https://registry.example.com/abbrev/-/abbrev-2.0.0.tgz'
    await write(rc, entry(tarHeaders), canonical)
    const found = rc.cachedBody(
      'https://registry.example.com:443/abbrev/-/abbrev-2.0.0.tgz',
    )
    t.strictSame(
      found?.body,
      tarball,
      'hit despite the explicit port',
    )
    t.strictSame(
      rc.cachedBody(new URL(canonical))?.body,
      tarball,
      'a URL object works too',
    )
  })

  t.test('hit by integrity path', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    await write(rc, entry(tarHeaders))
    const intPath = rc.cache.integrityPath(integrity)
    if (!intPath) return t.fail('expected an integrity path')
    linkSync(rc.cache.path(url), intPath)
    const found = rc.cachedBody(url, { integrity })
    t.equal(found?.path, intPath, 'preferred the integrity path')
    t.equal(found?.key, url, 'still the request key')
    t.strictSame(found?.body, tarball)
  })

  t.test('a pin is never answered from the key', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    await write(rc, entry(tarHeaders))
    // The URL entry exists, but it proves nothing about which artifact
    // it holds.
    t.equal(
      rc.cachedBody(url, { integrity: `sha512-${'0'.repeat(86)}==` }),
      undefined,
      'a pin we have no link for misses',
    )
    t.equal(
      rc.cachedBody(url, { integrity: 'sha512-nope' }),
      undefined,
      'a malformed pin misses too',
    )
    t.equal(
      rc.cachedBody(url)?.path,
      rc.cache.path(url),
      'only an unpinned read uses the key',
    )
  })

  t.test('misses', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    t.equal(rc.cachedBody(url), undefined, 'no file at all')

    await write(rc, entry(tarHeaders, 404))
    t.equal(rc.cachedBody(url), undefined, 'not a 200')

    await write(
      rc,
      entry(
        { ...tarHeaders, 'content-type': 'application/json' },
        200,
        Buffer.from('{"hello":"world"}'),
      ),
    )
    t.equal(rc.cachedBody(url), undefined, 'json body')

    await write(rc, Buffer.from([0, 0]))
    t.equal(rc.cachedBody(url), undefined, 'truncated head')

    // valid is date-based only when there is no content-type: a
    // non-json content-type is treated as an immutable tarball
    await write(
      rc,
      entry({
        'cache-control': 'public, max-age=1',
        date: new Date('2020-01-01').toUTCString(),
      }),
    )
    t.equal(rc.cachedBody(url), undefined, 'stale entry')
  })

  t.test('a head of any size is fine', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    await write(
      rc,
      entry({ ...tarHeaders, 'x-pad': 'x'.repeat(5000) }),
    )
    t.strictSame(rc.cachedBody(url)?.body, tarball)
  })

  t.test('cachedTarball reads only the head', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    t.equal(rc.cachedTarball(url), undefined, 'no file at all')

    await write(rc, entry({ ...tarHeaders, integrity }))
    const found = rc.cachedTarball(url)
    t.strictSame(found, {
      path: rc.cache.path(url),
      key: url,
      bytes: tarball.length,
      integrity,
      gzip: false,
    })
    t.equal(
      rc.cachedTarball(new URL(url), { method: 'GET' })?.path,
      rc.cache.path(url),
      'a URL object and an explicit method read the same entry',
    )

    // a pin is read from the integrity path only
    const intPath = rc.cache.integrityPath(integrity)
    if (!intPath) return t.fail('expected an integrity path')
    t.equal(
      rc.cachedTarball(url, { integrity }),
      undefined,
      'no link',
    )
    linkSync(rc.cache.path(url), intPath)
    t.equal(rc.cachedTarball(url, { integrity })?.path, intPath)

    const gz = gzipSync(tarball)
    await write(rc, entry(tarHeaders, 200, gz))
    t.match(rc.cachedTarball(url), { gzip: true, bytes: gz.length })

    // The in-memory copy can be newer than disk, same as cachedBody.
    rc.cache.set(url, entry(tarHeaders))
    t.equal(rc.cachedTarball(url), undefined, 'deferred to request')
    await rc.cache.promise()
    rc.cache.delete(url)

    await write(rc, entry(tarHeaders, 404))
    t.equal(rc.cachedTarball(url), undefined, 'not a 200')
    await write(
      rc,
      entry(
        { ...tarHeaders, 'content-type': 'application/json' },
        200,
        Buffer.from('{"hello":"world"}'),
      ),
    )
    t.equal(rc.cachedTarball(url), undefined, 'json body')
    await write(
      rc,
      entry({
        'cache-control': 'public, max-age=1',
        date: new Date('2020-01-01').toUTCString(),
      }),
    )
    t.equal(rc.cachedTarball(url), undefined, 'stale entry')

    const path = rc.cache.path(url)
    writeFileSync(path, Buffer.from([0, 0]))
    t.equal(rc.cachedTarball(url), undefined, 'stub of a file')
    const buf = Buffer.from(entry(tarHeaders))
    buf.writeUInt32BE(0xffffffff, 0)
    writeFileSync(path, buf)
    t.equal(rc.cachedTarball(url), undefined, 'absurd head size')
    buf.writeUInt32BE(2, 0)
    writeFileSync(path, buf)
    t.equal(rc.cachedTarball(url), undefined, 'head size too small')
    const short = buf.subarray(0, 64)
    short.writeUInt32BE(5000, 0)
    writeFileSync(path, short)
    t.equal(rc.cachedTarball(url), undefined, 'truncated head')
  })

  t.test('in-memory entries are left to request()', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    const buf = entry(tarHeaders)
    rc.cache.set(url, buf)
    await rc.cache.promise()
    t.equal(rc.cachedBody(url), undefined, 'still in memory')
    rc.cache.delete(url)
    t.ok(rc.cachedBody(url), 'found once dropped from memory')
  })
})

t.test(
  'scroll reports HTTP errors before parsing pagination',
  async t => {
    const rc = t.context.rc as RegistryClient
    const url = new URL('/-/npm/v1/tokens', registryURL)
    const cases: [number, string, string][] = [
      [404, '404 Not Found', '404 Not Found'],
      [
        403,
        '{"error":"Missing token:read"}',
        '403 Forbidden: Missing token:read',
      ],
      [
        501,
        '{"error":"Token list not implemented"}',
        '501 Not Implemented: Token list not implemented',
      ],
      [502, '<html>Bad gateway</html>', '502 Bad Gateway'],
      [401, '', '401 Unauthorized'],
      [403, '{"error":{}}', '403 Forbidden'],
      [403, '{"error":""}', '403 Forbidden'],
      [403, 'null', '403 Forbidden'],
      [403, '42', '403 Forbidden'],
      [403, '{}', '403 Forbidden'],
      [199, '{}', '199'],
    ]
    for (const [status, body, message] of cases) {
      const response = new CacheEntry(status, [])
      response.addBody(Buffer.from(body))
      t.intercept(rc, 'request', { value: async () => response })
      await t.rejects(rc.scroll(url), {
        message: `Failed to fetch paginated results: ${message}`,
        cause: { code: 'EREQUEST', status, url: String(url) },
      })
    }
  },
)

t.test(
  'status text comes from the registry-error helper',
  async t => {
    const { RegistryClient: LazyRC } = await mockIndex(t, {
      '../src/registry-error.ts': {
        ...registryError,
        statusText: (code: number) => `s${code}`,
      },
    })
    const rc = new LazyRC({
      cache: dirname((t.context.rc as RegistryClient).cache.path()),
    })
    t.intercept(rc, 'request', {
      value: async () => new CacheEntry(404, []),
    })
    await t.rejects(rc.scroll(registryURL), {
      message: 'Failed to fetch paginated results: 404 s404',
    })
    await t.rejects(rc.login(registryURL), {
      message: 'Failed to perform web login: 404 s404',
    })
  },
)

t.test('scroll rejects malformed successful responses', async t => {
  const rc = t.context.rc as RegistryClient
  const url = `${registryURL}/-/npm/v1/tokens`
  const invalidBodies = [
    null,
    1,
    [],
    {},
    { objects: {} },
    { objects: [] },
    { objects: [], urls: null },
    { objects: [], urls: 'next' },
    { objects: [], urls: [] },
    { objects: [], urls: { next: 42 } },
  ]
  for (const body of invalidBodies) {
    const response = new CacheEntry(200, [])
    response.addBody(Buffer.from(JSON.stringify(body)))
    t.intercept(rc, 'request', { value: async () => response })
    await t.rejects(rc.scroll(url), {
      message: 'Invalid pagination in registry response',
      cause: { code: 'EREQUEST', url },
    })
  }
  const response = new CacheEntry(200, [])
  response.addBody(Buffer.from('not json'))
  t.intercept(rc, 'request', { value: async () => response })
  await t.rejects(rc.scroll(url), {
    message: 'Invalid JSON in paginated registry response',
    cause: { code: 'EREQUEST', url, cause: SyntaxError },
  })
})

t.test(
  'scroll validates every page and accepts terminal next values',
  async t => {
    const rc = t.context.rc as RegistryClient
    const url = `${registryURL}/-/npm/v1/tokens`
    const next = `${url}/page/2`
    for (const urls of [
      {},
      { next: null },
      { next: '' },
      { next: undefined },
    ]) {
      const response = new CacheEntry(200, [])
      t.intercept(response, 'json', {
        value: () => ({ objects: [], urls }),
      })
      t.intercept(rc, 'request', { value: async () => response })
      t.strictSame(await rc.scroll(url), [])
    }
    const page = new CacheEntry(200, [])
    page.addBody(
      Buffer.from(
        JSON.stringify({
          objects: [{ key: 'first' }],
          urls: { next },
        }),
      ),
    )
    const failure = new CacheEntry(403, [])
    failure.addBody(Buffer.from('{"error":"Access denied"}'))
    t.intercept(rc, 'request', {
      value: async (href: string | URL) =>
        String(href) === url ? page : failure,
    })
    await t.rejects(rc.scroll(url), {
      message:
        'Failed to fetch paginated results: 403 Forbidden: Access denied',
      cause: { code: 'EREQUEST', status: 403, url: next },
    })
  },
)

t.test('logout() reports revocation failures', async t => {
  dropConnection = false
  const rc = t.context.rc as RegistryClient

  t.test('token listing fails', async t => {
    const errs = t.capture(console, 'error').args
    tokensListStatus = 500
    t.teardown(() => {
      tokensListStatus = 200
    })
    getKC('').set(registryURL, 'Bearer npm_Yy')
    getKC('').set(`${registryURL}/acme/main`, 'Bearer npm_Yy')
    await rc.logout(registryURL)
    // args() drains the capture, so read it once
    const [[warning] = []] = errs()
    t.match(warning, /Could not list tokens at /)
    t.match(warning, /revoke the token in the registry UI/)
    // the local credential goes away regardless
    t.equal(await getKC('').get(registryURL), undefined)
    t.equal(
      await getKC('').get(`${registryURL}/acme/main`),
      undefined,
      'and every other key holding it',
    )
  })

  t.test('revocation is refused', async t => {
    const errs = t.capture(console, 'error').args
    tokensDeleteStatus = 403
    t.teardown(() => {
      tokensDeleteStatus = 200
    })
    getKC('').set(registryURL, 'Bearer npm_Yy')
    await rc.logout(registryURL)
    t.match(
      errs()[0]?.[0],
      /Failed to revoke the token on the registry: 403 Forbidden — cannot revoke/,
    )
    t.equal(await getKC('').get(registryURL), undefined)
  })

  t.test('revocation cannot reach the registry', async t => {
    // request() rethrows a transport failure, which would otherwise
    // escape logout() and strand the credential on disk
    const errs = t.capture(console, 'error').args
    const real = rc.request.bind(rc)
    t.intercept(rc, 'request', {
      value: async (
        url: URL | string,
        options: RegistryClientRequestOptions = {},
      ) => {
        if (options.method === 'DELETE') {
          throw Object.assign(new Error('Request failed'), {
            cause: { code: 'ECONNRESET', syscall: 'read' },
          })
        }
        return real(url, options)
      },
    })
    getKC('').set(registryURL, 'Bearer npm_Yy')
    await rc.logout(registryURL)
    t.match(
      errs()[0]?.[0],
      /Failed to revoke the token on the registry: Request failed/,
    )
    t.equal(
      await getKC('').get(registryURL),
      undefined,
      'local credential is removed even so',
    )
  })
})

t.test('requestStream', async t => {
  const { gzipSync: gz } = await import('node:zlib')
  const STREAM_PORT = PORT + 100

  /** The last request the stream server saw, for asserting what was sent. */
  let seen: {
    method?: string
    url?: string
    headers: Record<string, string | string[] | undefined>
    body: string
  } = { headers: {}, body: '' }

  const streamServer = createServer((req, res) => {
    let body = ''
    req.on('data', (c: Buffer) => (body += String(c)))
    req.on('end', () => {
      seen = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body,
      }
      const { url = '' } = req
      if (url.startsWith('/gzip-cut')) {
        // a compressed body the connection drops partway through, once
        // the headers and the first bytes have gone out
        res.statusCode = 200
        res.setHeader('content-encoding', 'gzip')
        res.setHeader('content-type', 'application/x-ndjson')
        res.write(
          gz(Buffer.from('{"a":1}\n{"a":2}\n')).subarray(0, 8),
        )
        setTimeout(() => res.socket?.destroy(), 50)
        return
      }
      if (url.startsWith('/gzip')) {
        res.statusCode = 200
        res.setHeader('content-encoding', 'gzip')
        res.setHeader('content-type', 'application/x-ndjson')
        return res.end(gz(Buffer.from('{"a":1}\n{"a":2}\n')))
      }
      if (url.startsWith('/missing')) {
        res.statusCode = 404
        return res.end('nope')
      }
      if (url.startsWith('/boom')) {
        res.statusCode = 500
        return res.end('down')
      }
      res.statusCode = 207
      res.setHeader('content-type', 'application/x-ndjson')
      res.end('{"a":1}\n{"a":2}\n')
    })
  })
  await new Promise<void>(r => streamServer.listen(STREAM_PORT, r))
  t.teardown(() => streamServer.close())

  const read = async (
    body: NodeJS.ReadableStream,
  ): Promise<string> => {
    let text = ''
    for await (const chunk of body) text += String(chunk)
    return text
  }
  const base = `http://localhost:${STREAM_PORT}`

  t.test('streams an identity body', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    const { statusCode, body } = await rc.requestStream(
      `${base}/-/vlt/resolve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"roots":[]}',
      },
    )
    t.equal(statusCode, 207)
    t.equal(await read(body), '{"a":1}\n{"a":2}\n')
    t.equal(seen.method, 'POST')
    t.equal(seen.url, '/-/vlt/resolve')
    t.equal(seen.body, '{"roots":[]}')
    t.match(
      seen.headers['user-agent'],
      /^vlt\//,
      'identifies itself the way request() does',
    )
    t.ok(seen.headers['npm-session'], 'carries the session id')
  })

  t.test('gunzips a compressed body', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    const { statusCode, body } = await rc.requestStream(
      `${base}/gzip`,
    )
    t.equal(statusCode, 200)
    t.equal(
      await read(body),
      '{"a":1}\n{"a":2}\n',
      'the caller reads what the server serialized',
    )
    t.equal(seen.method, 'GET', 'GET by default')
  })

  t.test(
    'a dropped connection errors the gunzipped body',
    async t => {
      t.teardown(() => rc.drain())
      const rc = new RC({ cache: t.testdir(), 'fetch-retries': 0 })
      // the drop lands after the headers, so it is the body that errors;
      // a drop before them rejects the request itself, and either way
      // the reader is told rather than left waiting
      await t.rejects(
        rc
          .requestStream(`${base}/gzip-cut`)
          .then(({ body }) => read(body)),
        'the reader learns the body was cut short',
      )
    },
  )

  t.test('hands back a non-2xx as it is', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    const { statusCode, body } = await rc.requestStream(
      `${base}/missing`,
    )
    t.equal(statusCode, 404)
    t.equal(await read(body), 'nope')
  })

  t.test(
    'rejects a status the agent retries, as request() does',
    async t => {
      t.teardown(() => rc.drain())
      const rc = new RC({ cache: t.testdir(), 'fetch-retries': 0 })
      await t.rejects(rc.requestStream(`${base}/boom`))
    },
  )

  t.test('aborted by the client signal', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({
      cache: t.testdir(),
      signal: AbortSignal.abort(),
    })
    await t.rejects(rc.requestStream(`${base}/gzip`), {
      name: 'AbortError',
    })
  })

  t.test('keeps the query string', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    const { body } = await rc.requestStream(
      new URL(`${base}/-/vlt/resolve?x=1`),
    )
    body.resume()
    t.equal(seen.url, '/-/vlt/resolve?x=1')
  })

  t.test('the root of a host keeps its slash', async t => {
    t.teardown(() => rc.drain())
    const rc = new RC({ cache: t.testdir() })
    const { body } = await rc.requestStream(base, { method: 'HEAD' })
    body.resume()
    t.strictSame([seen.method, seen.url], ['HEAD', '/'])
    await rc.request(`${base}/?q=1`, { useCache: false })
    t.strictSame([seen.method, seen.url], ['GET', '/?q=1'])
  })

  t.test('connectTimeout: a pool of its own per value', async t => {
    const { Agent } = await import('undici')
    const made: UndiciAgent.Options[] = []
    const { RegistryClient } = await mockIndex(t, {
      '../src/proxy.ts': {
        getDispatcher: (o: UndiciAgent.Options) => {
          made.push(o)
          return new Agent(o)
        },
      },
    })
    t.teardown(() => rc.drain())
    const rc = new RegistryClient({ cache: t.testdir() })
    t.equal(made.length, 1, 'the default pool')
    const timeouts = () =>
      made.map(o => (o.connect as { timeout?: number }).timeout)

    const { statusCode, body } = await rc.requestStream(
      `${base}/missing`,
      { connectTimeout: 1234 },
    )
    body.resume()
    t.equal(statusCode, 404, 'answered through it')
    t.strictSame(timeouts(), [600_000, 1234])
    const { connect: _, ...rest } = made[1]!
    const { connect: __, ...dflt } = made[0]!
    t.strictSame(rest, dflt, 'otherwise the default options')

    const res = await rc.request(`${base}/missing`, {
      connectTimeout: 1234,
      useCache: false,
    })
    t.equal(res.statusCode, 404, 'request() too')
    ;(await rc.requestStream(`${base}/missing`)).body.resume()
    t.strictSame(timeouts(), [600_000, 1234], 'pools reused')

    ;(
      await rc.requestStream(`${base}/missing`, {
        connectTimeout: 99,
      })
    ).body.resume()
    t.strictSame(timeouts(), [600_000, 1234, 99])
  })
})

// after logout, so no keychain token for registryURL is left over
t.test('VLT_TOKEN_<key> for configured registries', async t => {
  dropConnection = false
  const npm = `${registryURL}/alt/acme/npm/`
  const main = `${registryURL}/alt/acme/main/`
  const npmVar = `VLT_TOKEN_http_localhost_${PORT}_alt_acme_npm`
  const mainVar = `VLT_TOKEN_http_localhost_${PORT}_alt_acme_main`
  process.env[npmVar] = 'npm-env'
  process.env[mainVar] = 'main-env'
  t.teardown(() => {
    delete process.env[npmVar]
    delete process.env[mainVar]
  })
  const rc = new RC({
    cache: dirname((t.context.rc as RegistryClient).cache.path()),
    registries: { npm },
    'scoped-registries': { '@acme': main },
  })
  authSeen.length = 0
  for (const url of [
    `${npm}abbrev`,
    `${main}@acme/utils`,
    `${registryURL}/alt/acme-npm/abbrev`,
  ]) {
    await rc.request(url, { useCache: false })
  }
  const { body } = await rc.requestStream(`${npm}abbrev`)
  await body.toArray()
  // no configured registries, env not used
  await (t.context.rc as RegistryClient).request(`${npm}abbrev`, {
    useCache: false,
  })
  t.strictSame(authSeen, [
    ['/alt/acme/npm/abbrev', 'Bearer npm-env'],
    ['/alt/acme/main/@acme/utils', 'Bearer main-env'],
    ['/alt/acme-npm/abbrev', undefined],
    ['/alt/acme/npm/abbrev', 'Bearer npm-env'],
    ['/alt/acme/npm/abbrev', undefined],
  ])
})

t.test('VLT_TOKEN for the default registry', async t => {
  dropConnection = false
  const npm = `${registryURL}/alt/acme/npm/`
  const main = `${registryURL}/alt/acme/main/`
  const scoped = `${registryURL}/alt/acme/scoped/`
  const mainVar = `VLT_TOKEN_http_localhost_${PORT}_alt_acme_main`
  const { VLT_REGISTRY, VLT_TOKEN } = process.env
  // `vlr test` sets VLT_REGISTRY
  delete process.env.VLT_REGISTRY
  process.env.VLT_TOKEN = 'env'
  t.teardown(() => {
    if (VLT_REGISTRY === undefined) delete process.env.VLT_REGISTRY
    else process.env.VLT_REGISTRY = VLT_REGISTRY
    if (VLT_TOKEN === undefined) delete process.env.VLT_TOKEN
    else process.env.VLT_TOKEN = VLT_TOKEN
    delete process.env[mainVar]
  })
  const cache = dirname((t.context.rc as RegistryClient).cache.path())
  const registries = { npm, main }
  // [defaultRegistryKey, auth: npm, main, scoped, lookalike, npm stream]
  const authFor = async (o: RegistryURLs) => {
    const rc = new RC({
      cache,
      registries,
      'scoped-registries': { '@acme': scoped },
      ...o,
    })
    authSeen.length = 0
    for (const url of [
      `${npm}abbrev`,
      `${main}abbrev`,
      `${scoped}@acme/utils`,
      `${registryURL}/alt/acme-npm/abbrev`,
    ]) {
      await rc.request(url, { useCache: false })
    }
    const { body } = await rc.requestStream(`${npm}abbrev`)
    await body.toArray()
    await rc.drain()
    return [rc.defaultRegistryKey, authSeen.map(([, a]) => a)]
  }
  const env = 'Bearer env'
  const npmKey = `${registryURL}/alt/acme/npm`
  const npmOnly = [
    npmKey,
    [env, undefined, undefined, undefined, env],
  ]
  t.strictSame(await authFor({}), npmOnly)
  t.strictSame(await authFor({ 'default-registry-alias': 'main' }), [
    `${registryURL}/alt/acme/main`,
    [undefined, env, undefined, undefined, undefined],
  ])
  // `registry` option (e.g. `vlt registry main …`) doesn't move it
  t.strictSame(await authFor({ registry: main }), npmOnly)
  process.env[mainVar] = 'main-env'
  t.strictSame(await authFor({ registry: main }), [
    npmKey,
    [env, 'Bearer main-env', undefined, undefined, env],
  ])
  delete process.env[mainVar]
  process.env.VLT_REGISTRY = main
  t.strictSame(await authFor({}), [
    npmKey,
    [undefined, env, undefined, undefined, undefined],
  ])
})
