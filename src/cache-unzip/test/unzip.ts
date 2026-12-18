import { Cache } from '@vltpkg/cache'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import * as os from 'node:os'
import * as util from 'node:util'
import t from 'tap'
import type { Test } from 'tap'
import { gzipSync } from 'node:zlib'
import * as zlib from 'node:zlib'
import { __CODE_SPLIT_SCRIPT_NAME } from '../src/unzip.ts'
import { createHash, randomBytes } from 'node:crypto'
import {
  existsSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { Integrity } from '@vltpkg/types'
import {
  encodeEntry,
  hexOf,
  integrityOf,
  pkgTar,
} from './fixtures/entry.ts'

// vlr exports its config as VLT_* env; spawned runs get a clean env
delete process.env.VLT_STORE_LINKER
delete process.env.VLT_CACHE_UNZIP

const ENV = {
  NODE_OPTIONS: '--no-warnings --experimental-strip-types',
}

// is the body of the cache entry at `key` gzipped?
const isGzipped = async (path: string, key: string) => {
  const buf = await new Cache({ path }).fetch(key)
  const body = buf?.subarray(buf.readUInt32BE(0))
  return body?.[0] === 0x1f && body[1] === 0x8b
}

// debug output of the last unzip() call
const logs: string[] = []
const { default: main } = await t.mockImport<
  typeof import('../src/unzip.ts')
>('../src/unzip.ts', {
  'node:util': {
    ...util,
    debuglog:
      () =>
      (f: string, ...a: unknown[]) =>
        logs.push(util.format(f, ...a)),
  },
})

// `input` as main()'s stdin
const stdin = (input: string) => {
  const e = new EventEmitter()
  process.nextTick(() => {
    e.emit('data', Buffer.from(input))
    e.emit('end')
  })
  return e
}

// main() in this process, with `env` added
const unzip = (
  t: Test,
  input: string,
  path: string,
  store?: string,
  env: Record<string, string> = {},
) => {
  logs.length = 0
  t.intercept(process, 'env', { value: { ...process.env, ...env } })
  return main(path, stdin(input), store)
}

t.test('unzip some stuff in the cache', async t => {
  const cache = new Cache({ path: t.testdir() })

  const head10 = Buffer.alloc(10)
  head10.writeUint32BE(10, 0)

  const plain = Buffer.concat([head10, Buffer.from('not gzipped')])
  const gzip = Buffer.concat([
    head10,
    gzipSync(Buffer.from('yes gzipped')),
  ])

  cache.set('gz1', gzip)
  cache.set('gz2', gzip)
  cache.set('plain1', plain)
  cache.set('plain2', plain)

  await cache.promise()

  // gutcheck, make sure it got written to cache
  const g = new Cache({ path: t.testdirName })
  t.strictSame(
    await g.fetch('gz1'),
    Buffer.concat([head10, gzipSync(Buffer.from('yes gzipped'))]),
  )
  t.strictSame(
    await g.fetch('gz2'),
    Buffer.concat([head10, gzipSync(Buffer.from('yes gzipped'))]),
  )
  t.strictSame(
    await g.fetch('plain1'),
    Buffer.concat([head10, Buffer.from('not gzipped')]),
  )
  t.strictSame(
    await g.fetch('plain2'),
    Buffer.concat([head10, Buffer.from('not gzipped')]),
  )

  const keys = resolve(t.testdirName, '.unzip-keys.1.0')
  writeFileSync(keys, 'gz1\0gz2\0plain1\0bogus\0')
  const res = spawnSync(
    process.execPath,
    [__CODE_SPLIT_SCRIPT_NAME, t.testdirName, keys],
    {
      stdio: ['ignore', 'inherit', 'inherit'],
      env: ENV,
    },
  )
  t.matchOnlyStrict(res, {
    status: 0,
    signal: null,
    output: [null, null, null],
    pid: Number,
    stdout: null,
    stderr: null,
  })
  t.equal(existsSync(keys), false, 'key file removed')
  t.equal(
    spawnSync(
      process.execPath,
      [__CODE_SPLIT_SCRIPT_NAME, t.testdirName],
      { env: ENV },
    ).status,
    1,
    'no key file',
  )

  const c = new Cache({ path: t.testdirName })
  const resultHead = Buffer.concat([
    Buffer.from([0, 0, 0, 63]),
    Buffer.from([0, 0, 0]),
    Buffer.from([0, 0, 0, 'content-encoding'.length + 4]),
    Buffer.from('content-encoding'),
    Buffer.from([0, 0, 0, 'identity'.length + 4]),
    Buffer.from('identity'),
    Buffer.from([0, 0, 0, 'content-length'.length + 4]),
    Buffer.from('content-length'),
    Buffer.from([0, 0, 0, String('yes gzipped'.length).length + 4]),
    Buffer.from(String('yes gzipped'.length)),
  ])
  t.same(
    await c.fetch('gz1'),
    Buffer.concat([resultHead, Buffer.from('yes gzipped')]),
  )
  t.same(
    await c.fetch('gz2'),
    Buffer.concat([resultHead, Buffer.from('yes gzipped')]),
  )
  t.same(
    await c.fetch('plain1'),
    Buffer.concat([head10, Buffer.from('not gzipped')]),
  )
  t.same(
    await c.fetch('plain2'),
    Buffer.concat([head10, Buffer.from('not gzipped')]),
  )
})

t.test('unzip an entry that had headers', async t => {
  const unz = '{"hello":"world"}'
  const z = gzipSync(unz)
  const zheaders = Buffer.concat([
    Buffer.from([0, 0, 0, 'even'.length + 4]),
    Buffer.from('even'),
    Buffer.from([0, 0, 0, 'odd'.length + 4]),
    Buffer.from('odd'),
    Buffer.from([0, 0, 0, 'content-encoding'.length + 4]),
    Buffer.from('content-encoding'),
    Buffer.from([0, 0, 0, 'gzip'.length + 4]),
    Buffer.from('gzip'),
    Buffer.from([0, 0, 0, 'content-length'.length + 4]),
    Buffer.from('content-length'),
    Buffer.from([0, 0, 0, String(z.byteLength).length + 4]),
    Buffer.from(String(z.byteLength)),
  ])
  const zlen = zheaders.byteLength + 7
  const zipped = Buffer.concat(
    [Buffer.from([0, 0, 0, zlen]), Buffer.from('200'), zheaders, z],
    zlen + z.byteLength,
  )

  const resultHead = Buffer.concat([
    Buffer.from([0, 0, 0, 'even'.length + 4]),
    Buffer.from('even'),
    Buffer.from([0, 0, 0, 'odd'.length + 4]),
    Buffer.from('odd'),
    Buffer.from([0, 0, 0, 'content-encoding'.length + 4]),
    Buffer.from('content-encoding'),
    Buffer.from([0, 0, 0, 'identity'.length + 4]),
    Buffer.from('identity'),
    Buffer.from([0, 0, 0, 'content-length'.length + 4]),
    Buffer.from('content-length'),
    Buffer.from([0, 0, 0, String(unz.length).length + 4]),
    Buffer.from(String(unz.length)),
  ])
  const rlen = resultHead.byteLength + 7
  const result = Buffer.concat(
    [
      Buffer.from([0, 0, 0, rlen]),
      Buffer.from('200'),
      resultHead,
      Buffer.from(unz),
    ],
    rlen + unz.length,
  )

  const cache = new Cache({ path: t.testdir() })
  cache.set('gz1', zipped)
  await cache.promise()
  t.equal(await unzip(t, 'gz1\0', t.testdirName), true)
  const c = new Cache({ path: t.testdirName })
  t.same(await c.fetch('gz1'), result)
})

t.test('unzip an entry with integrity', async t => {
  const integrity: Integrity = `sha512-${createHash('sha512').update('just a random integrity value').digest('base64')}`
  const unz = '{"hello":"world"}'
  const z = gzipSync(unz)
  const zheaders = Buffer.concat([
    Buffer.from([0, 0, 0, 'integrity'.length + 4]),
    Buffer.from('integrity'),
    Buffer.from([0, 0, 0, integrity.length + 4]),
    Buffer.from(integrity),
    Buffer.from([0, 0, 0, 'content-encoding'.length + 4]),
    Buffer.from('content-encoding'),
    Buffer.from([0, 0, 0, 'identity'.length + 4]),
    Buffer.from('identity'),
    Buffer.from([0, 0, 0, 'content-length'.length + 4]),
    Buffer.from('content-length'),
    Buffer.from([0, 0, 0, String(z.byteLength).length + 4]),
    Buffer.from(String(z.byteLength)),
  ])
  const zlen = zheaders.byteLength + 7
  const zipped = Buffer.concat(
    [Buffer.from([0, 0, 0, zlen]), Buffer.from('200'), zheaders, z],
    zlen + z.byteLength,
  )

  const resultHead = Buffer.concat([
    Buffer.from([0, 0, 0, 'integrity'.length + 4]),
    Buffer.from('integrity'),
    Buffer.from([0, 0, 0, integrity.length + 4]),
    Buffer.from(integrity),
    Buffer.from([0, 0, 0, 'content-encoding'.length + 4]),
    Buffer.from('content-encoding'),
    Buffer.from([0, 0, 0, 'identity'.length + 4]),
    Buffer.from('identity'),
    Buffer.from([0, 0, 0, 'content-length'.length + 4]),
    Buffer.from('content-length'),
    Buffer.from([0, 0, 0, String(unz.length).length + 4]),
    Buffer.from(String(unz.length)),
  ])
  const rlen = resultHead.byteLength + 7
  const result = Buffer.concat(
    [
      Buffer.from([0, 0, 0, rlen]),
      Buffer.from('200'),
      resultHead,
      Buffer.from(unz),
    ],
    rlen + unz.length,
  )

  const cache = new Cache({ path: t.testdir() })
  cache.set('gz1', zipped, { integrity })
  await cache.promise()
  t.equal(await unzip(t, 'gz1\0', t.testdirName), true)
  const c = new Cache({ path: t.testdirName })
  t.same(await c.fetch('gz1'), result)
  const cacheFile = c.path('gz1')
  const integrityFile = c.integrityPath(integrity)!
  t.strictSame(
    await readFile(cacheFile, 'utf-8'),
    await readFile(integrityFile, 'utf-8'),
    'cache file and integrity are the same',
  )
  const cacheStat = await stat(cacheFile)
  const integrityStat = await stat(integrityFile)
  t.equal(
    cacheStat.dev,
    integrityStat.dev,
    'cache and integrity have same dev',
  )
  t.equal(
    cacheStat.ino,
    integrityStat.ino,
    'cache and integrity have same ino',
  )
  t.equal(
    cacheStat.nlink,
    integrityStat.nlink,
    'cache and integrity have same nlink',
  )
  t.equal(cacheStat.nlink, 2, 'nlink is 2')
})

t.test(
  'bomb left gzipped, other entries still processed',
  async t => {
    const cache = new Cache({ path: t.testdir() })
    const head10 = Buffer.alloc(10)
    head10.writeUint32BE(10, 0)
    const bomb = Buffer.concat([
      head10,
      gzipSync(Buffer.alloc(2 * 1024 * 1024)),
    ])
    const ok = Buffer.concat([
      head10,
      gzipSync(Buffer.from('yes gzipped')),
    ])
    cache.set('bomb', bomb)
    cache.set('ok', ok)
    await cache.promise()

    t.equal(await unzip(t, 'bomb\0ok\0', t.testdirName), true)

    const g = new Cache({ path: t.testdirName })
    t.strictSame(await g.fetch('bomb'), bomb, 'bomb untouched')
    const okAfter = await g.fetch('ok')
    t.ok(okAfter, 'ok entry present')
    t.strictSame(
      okAfter?.subarray(-'yes gzipped'.length),
      Buffer.from('yes gzipped'),
      'ok entry rewritten un-gzipped',
    )
  },
)

t.test('VLT_TAR_MAX_UNPACKED_BYTES caps rewrite', async t => {
  const cache = new Cache({ path: t.testdir() })
  const head10 = Buffer.alloc(10)
  head10.writeUint32BE(10, 0)
  const gz = Buffer.concat([
    head10,
    gzipSync(Buffer.from('yes gzipped')),
  ])
  cache.set('gz', gz)
  await cache.promise()

  t.intercept(process, 'env', {
    value: { ...process.env, VLT_TAR_MAX_UNPACKED_BYTES: '4' },
  })
  // read when the module loads
  const { default: capped } =
    await t.mockImport<typeof import('../src/unzip.ts')>(
      '../src/unzip.ts',
    )
  t.equal(
    await capped(t.testdirName, stdin('gz\0')),
    true,
    'not a failure',
  )
  const g = new Cache({ path: t.testdirName })
  t.strictSame(await g.fetch('gz'), gz, 'entry left gzipped')
})

t.test('corrupt gzip still throws', async t => {
  const cache = new Cache({ path: t.testdir() })
  const head10 = Buffer.alloc(10)
  head10.writeUint32BE(10, 0)
  const bad = Buffer.concat([
    head10,
    Buffer.from([0x1f, 0x8b, 0xff, 0xff, 0xff, 0xff]),
  ])
  cache.set('bad', bad)
  await cache.promise()

  await t.rejects(unzip(t, 'bad\0', t.testdirName))
})

t.test(
  'inflates in one chunk sized from the gzip trailer',
  async t => {
    const sizes: (number | undefined)[] = []
    const { default: main } = await t.mockImport<
      typeof import('../src/unzip.ts')
    >('../src/unzip.ts', {
      'node:zlib': {
        ...zlib,
        gunzipSync: (buf: Buffer, opts: zlib.ZlibOptions) => {
          sizes.push(opts.chunkSize)
          return zlib.gunzipSync(buf, opts)
        },
      },
    })
    const head10 = Buffer.alloc(10)
    head10.writeUint32BE(10, 0)
    const cache = new Cache({ path: t.testdir() })
    cache.set(
      'big',
      Buffer.concat([head10, gzipSync(randomBytes(200_000))]),
    )
    cache.set(
      'small',
      Buffer.concat([head10, gzipSync(Buffer.from('yes gzipped'))]),
    )
    cache.set(
      'short',
      Buffer.concat([head10, Buffer.from([0x1f, 0x8b, 8])]),
    )
    await cache.promise()
    t.equal(await main(t.testdirName, stdin('big\0small\0')), true)
    t.strictSame(
      sizes,
      [200_001, 65_536],
      'trailer size + 1, 64k floor',
    )
    await t.rejects(
      main(t.testdirName, stdin('short\0')),
      'still throws',
    )
    t.strictSame(sizes, [200_001, 65_536, 65_536], 'no trailer')
  },
)

t.test('unzips in lanes, one entry in memory per lane', async t => {
  let peak = 0
  let atEnd = -1
  class SizedCache extends Cache {
    set(...args: Parameters<Cache['set']>) {
      super.set(...args)
      peak = Math.max(peak, this.size)
      return this
    }
    async promise() {
      atEnd = this.size
      return super.promise()
    }
  }
  const { default: main } = await t.mockImport<
    typeof import('../src/unzip.ts')
  >('../src/unzip.ts', { '@vltpkg/cache': { Cache: SizedCache } })
  const head10 = Buffer.alloc(10)
  head10.writeUint32BE(10, 0)
  const gz = Buffer.concat([head10, gzipSync(Buffer.from('gz'))])
  const keys = ['a', 'b', 'c', 'd', 'e']
  const run = async (env: Record<string, string>) => {
    const path = t.testdir()
    const c = new Cache({ path })
    for (const k of keys) c.set(k, gz)
    await c.promise()
    t.intercept(process, 'env', { value: { ...process.env, ...env } })
    peak = 0
    atEnd = -1
    t.equal(await main(path, stdin(keys.join('\0'))), true)
    for (const k of keys) {
      t.equal(await isGzipped(path, k), false, `${k} rewritten`)
    }
    return { peak, atEnd }
  }
  t.strictSame(await run({}), { peak: 1, atEnd: 0 }, 'one lane')
  t.strictSame(
    await run({ VLT_CACHE_EXPLODE_CONCURRENCY: '2' }),
    { peak: 2, atEnd: 0 },
    'two lanes',
  )
})

t.test('global store', async t => {
  const tgz = gzipSync(pkgTar())
  const hex = hexOf(tgz)
  const tgzEntry = encodeEntry({ integrity: integrityOf(tgz) }, tgz)
  const run = async (
    t: Test,
    env: Record<string, string>,
    entries: Record<string, Buffer> = { tgz: tgzEntry },
  ) => {
    const dir = t.testdir()
    const path = resolve(dir, 'registry-client')
    const store = resolve(dir, 'store/v1')
    const cache = new Cache({ path })
    for (const [k, v] of Object.entries(entries)) cache.set(k, v)
    await cache.promise()
    const ok = await unzip(
      t,
      Object.keys(entries).join('\0') + '\0',
      path,
      store,
      env,
    )
    return {
      dir,
      store,
      ok,
      log: logs.join('\n'),
      gzipped: await isGzipped(path, 'tgz'),
    }
  }

  t.test(
    'explodes first, leaves exploded entries gzipped',
    async t => {
      const { store, ok, log, gzipped } = await run(t, {
        VLT_STORE_LINKER: 'hardlink',
      })
      t.equal(ok, true)
      t.equal(gzipped, true, 'cache entry left gzipped')
      t.strictSame(
        readdirSync(store).sort(),
        ['.tmp', hex, `${hex}.json`].sort(),
      )
      t.match(
        log,
        /explode written=1 skipped=0 ignored=0 failed=0 bytes=\d+ ms=\d+/,
      )
      t.match(log, /cache-unzip: keys=1 exploded=1 unzipped=0/)
    },
  )

  t.test('unzips what it did not explode', async t => {
    const other = gzipSync(pkgTar(' other'))
    const notTar = gzipSync(Buffer.from('not a tarball'))
    const { dir, ok, log } = await run(
      t,
      { VLT_STORE_LINKER: 'hardlink' },
      {
        tgz: tgzEntry,
        noIntegrity: encodeEntry({ 'x-other': 'y' }, other),
        sha1: encodeEntry(
          { integrity: 'sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk=' },
          other,
        ),
        failed: encodeEntry(
          { integrity: integrityOf(notTar) },
          notTar,
        ),
      },
    )
    t.equal(ok, false, 'failed explode')
    t.match(log, /explode written=1 skipped=0 ignored=2 failed=1 /)
    t.match(log, /cache-unzip: keys=4 exploded=1 unzipped=3/)
    const path = resolve(dir, 'registry-client')
    t.equal(await isGzipped(path, 'tgz'), true, 'exploded')
    for (const k of ['noIntegrity', 'sha1', 'failed']) {
      t.equal(await isGzipped(path, k), false, k)
    }
  })

  t.test('unzips an entry already in the store', async t => {
    const env = { VLT_STORE_LINKER: 'hardlink' }
    const { dir, store, gzipped } = await run(t, env)
    t.equal(gzipped, true)
    // an install that read it instead of linking queues it again
    const path = resolve(dir, 'registry-client')
    t.equal(await unzip(t, 'tgz\0', path, store, env), true)
    t.match(logs.join('\n'), /explode written=0 skipped=1 /)
    t.equal(await isGzipped(path, 'tgz'), false, 'unzipped')
  })

  t.test('store turned off after exploding: unzips', async t => {
    const { dir, store, gzipped } = await run(t, {
      VLT_STORE_LINKER: 'auto',
    })
    t.equal(gzipped, true)
    const path = resolve(dir, 'registry-client')
    t.equal(
      await unzip(t, 'tgz\0', path, store, {
        VLT_STORE_LINKER: 'unpack',
      }),
      true,
    )
    t.equal(await isGzipped(path, 'tgz'), false, 'unpack')
  })

  t.test('VLT_CACHE_UNZIP=1 unzips exploded entries too', async t => {
    const { store, ok, log, gzipped } = await run(t, {
      VLT_STORE_LINKER: 'hardlink',
      VLT_CACHE_UNZIP: '1',
    })
    t.equal(ok, true)
    t.equal(gzipped, false, 'cache entry unzipped')
    t.ok(existsSync(resolve(store, hex)))
    t.match(log, /cache-unzip: keys=1 exploded=1 unzipped=1/)
  })

  t.test('key with the integrity it is cached under', async t => {
    const dir = t.testdir()
    const path = resolve(dir, 'registry-client')
    const store = resolve(dir, 'store/v1')
    const integrity = integrityOf(tgz)
    const cache = new Cache({ path })
    cache.set('tgz', tgzEntry, { integrity })
    await cache.promise()
    rmSync(cache.path('tgz'))
    rmSync(cache.path('tgz') + '.key')
    t.equal(
      await unzip(t, `tgz\t${integrity}\0`, path, store, {
        VLT_STORE_LINKER: 'hardlink',
      }),
      true,
    )
    t.ok(existsSync(resolve(store, hex)))
  })

  t.test('unzips an entry cached only at its integrity', async t => {
    const dir = t.testdir()
    const path = resolve(dir, 'registry-client')
    const store = resolve(dir, 'store/v1')
    const integrity = integrityOf(tgz)
    const cache = new Cache({ path })
    // cached under another url
    cache.set('old', tgzEntry, { integrity })
    await cache.promise()
    const intFile = String(cache.integrityPath(integrity))
    const gzipped = async (file: string) => {
      const buf = await readFile(file)
      return buf[buf.readUInt32BE(0)] === 0x1f
    }
    const run = () =>
      unzip(t, `new\t${integrity}\0`, path, store, {
        VLT_STORE_LINKER: 'unpack',
      })
    t.equal(await run(), true)
    t.equal(await gzipped(cache.path('new')), true, 'linked')
    t.equal(await run(), true)
    t.equal(await gzipped(intFile), false, 'unzipped')
    t.equal(await gzipped(cache.path('new')), false)
  })

  t.test('VLT_CACHE_UNZIP=0 only explodes', async t => {
    const env = { VLT_STORE_LINKER: 'auto', VLT_CACHE_UNZIP: '0' }
    const { dir, store, ok, gzipped } = await run(t, env)
    t.equal(ok, true)
    t.equal(gzipped, true, 'cache entry left gzipped')
    t.ok(existsSync(resolve(store, hex)))

    t.equal(
      await unzip(
        t,
        'tgz\0',
        resolve(dir, 'registry-client'),
        store,
        env,
      ),
      true,
      'store already full',
    )
    t.match(logs.join('\n'), /explode written=0 skipped=1 /)
  })

  t.test(
    'failed explode exits 1, the rest still written',
    async t => {
      const bad = Buffer.from('not a tarball')
      const dir = t.testdir()
      const path = resolve(dir, 'registry-client')
      const store = resolve(dir, 'store/v1')
      const cache = new Cache({ path })
      cache.set(
        'bad',
        encodeEntry({ integrity: integrityOf(bad) }, bad),
      )
      cache.set('tgz', tgzEntry)
      await cache.promise()
      const keys = resolve(path, '.unzip-keys.1.0')
      writeFileSync(keys, 'bad\0tgz\0')
      const res = spawnSync(
        process.execPath,
        [__CODE_SPLIT_SCRIPT_NAME, path, keys, store],
        {
          env: {
            ...ENV,
            VLT_STORE_LINKER: 'hardlink',
            VLT_CACHE_UNZIP: '0',
          },
        },
      )
      t.equal(res.status, 1)
      t.notOk(existsSync(keys), 'key file removed')
      t.ok(existsSync(resolve(store, hex)))
      t.notOk(existsSync(resolve(store, hexOf(bad))))
    },
  )

  t.test('nothing written without a store linker', async t => {
    const { dir, ok, gzipped } = await run(t, {})
    t.equal(ok, true)
    t.equal(gzipped, false, 'cache entry unzipped')
    t.strictSame(readdirSync(dir), ['registry-client'], 'no store')
    const { ok: ok0 } = await run(t, { VLT_CACHE_UNZIP: '0' })
    t.equal(ok0, true, 'nothing done, not a failure')
  })

  t.test('corrupt gzip does not block the store', async t => {
    const head10 = Buffer.alloc(10)
    head10.writeUint32BE(10, 0)
    await t.rejects(
      run(
        t,
        { VLT_STORE_LINKER: 'hardlink' },
        {
          bad: Buffer.concat([
            head10,
            Buffer.from([0x1f, 0x8b, 0xff, 0xff, 0xff, 0xff]),
          ]),
          tgz: tgzEntry,
        },
      ),
      'still throws',
    )
    t.ok(existsSync(resolve(t.testdirName, 'store/v1', hex)))
  })
})

t.test('explode runs first, unzip skips what it wrote', async t => {
  const path = t.testdir()
  const head10 = Buffer.alloc(10)
  head10.writeUint32BE(10, 0)
  const gz = Buffer.concat([head10, gzipSync(Buffer.from('gz'))])
  const run = async (env: Record<string, string>) => {
    const c = new Cache({ path })
    c.set('a', gz)
    c.set('b', gz)
    await c.promise()
    t.intercept(process, 'env', { value: { ...process.env, ...env } })
    const seen: string[] = []
    const { default: main } = await t.mockImport<
      typeof import('../src/unzip.ts')
    >('../src/unzip.ts', {
      '../src/explode.ts': {
        laneCount: (n: number) => n,
        explode: async (cache: Cache, _: string, keys: string[]) => {
          for (const k of keys) {
            const b = await cache.fetch(k)
            seen.push(`${k} ${b?.[10] === 0x1f ? 'gz' : 'unzipped'}`)
          }
          return { exploded: new Set(['a']), written: 1, failed: 0 }
        },
      },
    })
    const input = new EventEmitter()
    process.nextTick(() => {
      input.emit('data', Buffer.from('a\0b\0'))
      input.emit('end')
    })
    t.equal(await main(path, input, '/store'), true)
    return {
      seen,
      a: await isGzipped(path, 'a'),
      b: await isGzipped(path, 'b'),
    }
  }
  t.strictSame(await run({}), {
    seen: ['a gz', 'b gz'],
    a: true,
    b: false,
  })
  t.strictSame(
    await run({ VLT_CACHE_UNZIP: '1' }),
    { seen: ['a unzipped', 'b unzipped'], a: false, b: false },
    'VLT_CACHE_UNZIP=1: unzip first',
  )
})

t.test('always runs at the lowest priority', async t => {
  const cases: [string, string[]][] = [
    ['hardlink', ['/s']],
    ['clone', ['/s']],
    ['unpack', ['/s']],
    ['hardlink', []],
  ]
  const exits: number[] = []
  t.intercept(process, 'exit', {
    value: (c: number) => exits.push(c),
  })
  const calls: number[] = []
  const mocks = {
    'node:os': { ...os, setPriority: (n: number) => calls.push(n) },
  }
  const dir = t.testdir()
  for (const [linker, store] of cases) {
    calls.length = 0
    const keys = resolve(
      dir,
      `.unzip-keys.1.${linker}${store.length}`,
    )
    writeFileSync(keys, '')
    t.intercept(process, 'title', {
      value: process.title,
      writable: true,
    })
    t.intercept(process, 'argv', {
      value: [
        process.execPath,
        __CODE_SPLIT_SCRIPT_NAME,
        dir,
        keys,
        ...store,
      ],
    })
    t.intercept(process, 'env', {
      value: { ...process.env, VLT_STORE_LINKER: linker },
    })
    await t.mockImport<typeof import('../src/unzip.ts')>(
      '../src/unzip.ts',
      mocks,
    )
    t.strictSame(calls, [19], `${linker} ${store.length}`)
    t.notOk(existsSync(keys), 'key file removed')
  }
  t.strictSame(exits, [], 'nothing to do')
  for (const args of [[], [dir]]) {
    t.intercept(process, 'argv', {
      value: [process.execPath, __CODE_SPLIT_SCRIPT_NAME, ...args],
    })
    calls.length = 0
    exits.length = 0
    await t.mockImport<typeof import('../src/unzip.ts')>(
      '../src/unzip.ts',
      mocks,
    )
    t.strictSame(exits, [1], args.length ? 'no keys' : 'no path')
    t.strictSame(calls, [19])
  }
})
