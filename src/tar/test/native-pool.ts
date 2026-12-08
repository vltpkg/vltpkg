import { EventEmitter } from 'node:events'
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import t from 'tap'
import type { Test } from 'tap'
import { NativePool, nativeAvailable } from '../src/native-pool.ts'
import { storeIndexPath } from '../src/store-index.ts'
import { unpackToStoreSync } from '../src/unpack.ts'
import { makeTar } from './fixtures/make-tar.ts'

type NativePoolModule = typeof import('../src/native-pool.ts')

// the real library, before any test fakes `node:ffi`: only where it
// was built (`vlr build:native`) and this Node has `node:ffi`
const real = nativeAvailable() || 'needs the native library'

const UNPACKED = 0
const FAILED = 1
const LINKED = 2
const COPIED = 3
const MISSED = 4

type Done = { id: number; status: number; payload?: string }

class FakeSocket extends EventEmitter {
  options: unknown
  refd = true
  destroyed = false
  constructor(options: unknown) {
    super()
    this.options = options
  }
  ref() {
    this.refd = true
    return this
  }
  unref() {
    this.refd = false
    return this
  }
  destroy() {
    this.destroyed = true
    return this
  }
}

type FakeOptions = {
  /** what `vlt_abi_version` returns */
  abi?: number
  /** what `vlt_pool_new` returns */
  handle?: bigint
  /** the library paths that load; every path by default */
  loadable?: (path: string) => boolean
  /** a symbol the library lacks */
  missing?: string
  throwAt?: 'new' | 'unpack' | 'close'
  /** what a submit returns: 0 means the pool is closed */
  queued?: number
}

// what `node:ffi` is asked for, recording every call, and a library
// whose finished jobs the test queues by hand
const fakeFfi = ({
  abi = 1,
  handle = 7n,
  loadable = () => true,
  missing,
  throwAt,
  queued = 1,
}: FakeOptions) => {
  const calls: unknown[][] = []
  const opened: string[] = []
  const done: Done[] = []
  const submit =
    (name: string) =>
    (_pool: bigint, ...args: unknown[]) => {
      if (throwAt === name) throw new TypeError('bad argument')
      calls.push([
        name,
        // a tarball is recorded by its length
        ...args.map(a => (Buffer.isBuffer(a) ? a.length : a)),
      ])
      return queued
    }
  const fns: Record<string, (...args: never[]) => unknown> = {
    vlt_abi_version: () => abi,
    vlt_pool_new: (threads: number) => {
      calls.push(['new', threads])
      if (throwAt === 'new') throw new TypeError('bad argument')
      return handle
    },
    vlt_pool_fd: () => 99,
    vlt_pool_unpack: submit('unpack'),
    vlt_pool_unpack_file: submit('unpackFile'),
    vlt_pool_link: submit('link'),
    // as many records as fit, like the library
    vlt_pool_drain: (_pool: bigint, out: Buffer, cap: number) => {
      let o = 0
      while (done.length) {
        const { id, status, payload = '' } = done[0]!
        const bytes = Buffer.from(payload)
        if (o + 12 + bytes.length > cap) break
        out.writeUInt32LE(id, o)
        out.writeUInt32LE(status, o + 4)
        out.writeUInt32LE(bytes.length, o + 8)
        bytes.copy(out, o + 12)
        o += 12 + bytes.length
        done.shift()
      }
      return o
    },
    vlt_pool_close: () => {
      calls.push(['close'])
      if (throwAt === 'close') throw new Error('close failed')
    },
  }
  class DynamicLibrary {
    constructor(path: string) {
      opened.push(path)
      if (!loadable(path)) throw new Error('dlopen failed')
    }
    getFunction(name: string) {
      if (name === missing) throw new Error('dlsym failed')
      return fns[name]
    }
  }
  return { ffi: { DynamicLibrary }, calls, opened, done }
}

const load = async (
  t: Test,
  {
    platform = 'linux',
    builtin = true,
    cores = 4,
    denied = false,
    ...fake
  }: FakeOptions & {
    platform?: string
    builtin?: boolean
    cores?: number
    /** `node:ffi` refused by the permission model */
    denied?: boolean
  } = {},
) => {
  const { ffi, ...rest } = fakeFfi(fake)
  const sockets: FakeSocket[] = []
  t.intercept(process, 'platform', { value: platform })
  const loads = t.capture(
    process,
    'getBuiltinModule',
    (id: string) => {
      t.equal(id, 'node:ffi')
      if (denied) throw new Error('ERR_ACCESS_DENIED')
      // what loading it does, as experimental
      process.emitWarning(
        'FFI is an experimental feature and might change at any time',
        'ExperimentalWarning',
      )
      return ffi
    },
  )
  const mod = await t.mockImport<NativePoolModule>(
    '../src/native-pool.ts',
    {
      'node:module': {
        isBuiltin: (id: string) => builtin && id === 'node:ffi',
      },
      'node:os': { availableParallelism: () => cores },
      'node:net': {
        Socket: class extends FakeSocket {
          constructor(options: unknown) {
            super(options)
            sockets.push(this)
          }
        },
      },
    },
  )
  return {
    ...mod,
    ...rest,
    loads,
    sockets,
    /** the pool, which must exist, and its socket */
    pool: () => {
      const pool = mod.NativePool.create()
      if (!pool) throw new Error('no native pool')
      const socket = sockets.at(-1)
      if (!socket) throw new Error('no socket')
      return { pool, socket }
    },
  }
}

// no setting from the environment the tests run in
t.beforeEach(t => {
  for (const name of ['VLT_NATIVE_PLACEMENT', 'VLT_NATIVE_THREADS']) {
    const prev = process.env[name]
    delete process.env[name]
    t.teardown(() => {
      if (prev === undefined) delete process.env[name]
      else process.env[name] = prev
    })
  }
})

t.test('library paths', async t => {
  const { nativeLibraryPaths } = await load(t)
  const triple = `linux-${process.arch}`
  const file = 'libvlt_placement.so'
  const dir = resolve('/x/src')
  t.strictSame(nativeLibraryPaths(undefined, dir), [
    join(dir, 'native', triple, file),
    join(dir, '..', 'native', 'prebuilds', triple, file),
    join(dir, 'native', `${triple}-musl`, file),
    join(dir, '..', 'native', 'prebuilds', `${triple}-musl`, file),
  ])
  t.strictSame(
    nativeLibraryPaths('1', dir),
    nativeLibraryPaths(undefined, dir),
    '1 means the default lookup',
  )
  t.strictSame(nativeLibraryPaths('/opt/lib.so', dir), [
    resolve('/opt/lib.so'),
  ])
  t.strictSame(nativeLibraryPaths('lib.so'), [resolve('lib.so')])
  t.match(
    nativeLibraryPaths()[0],
    /native[\\/][^\\/]+[\\/]libvlt_placement\.so$/,
    'next to the module by default',
  )

  const darwin = await load(t, { platform: 'darwin' })
  t.match(
    darwin.nativeLibraryPaths(undefined, dir)[0],
    /[\\/]darwin-[^\\/]+[\\/]libvlt_placement\.dylib$/,
  )
})

t.test(
  'unavailable: no pool, and node:ffi is left alone',
  async t => {
    for (const [name, options, env] of [
      ['windows', { platform: 'win32' }, undefined],
      ['no node:ffi', { builtin: false }, undefined],
      ['turned off', {}, '0'],
    ] as const) {
      if (env) process.env.VLT_NATIVE_PLACEMENT = env
      const { NativePool, nativeAvailable, loads, opened } =
        await load(t, options)
      t.equal(nativeAvailable(), false, name)
      t.equal(NativePool.create(), undefined, name)
      t.strictSame(loads(), [], `${name}: ffi never loaded`)
      t.strictSame(opened, [], `${name}: no library opened`)
      delete process.env.VLT_NATIVE_PLACEMENT
    }
  },
)

t.test(
  'unavailable: nothing loads, and it is not retried',
  async t => {
    for (const [name, options] of [
      ['no library file', { loadable: () => false }],
      ['a missing symbol', { missing: 'vlt_pool_link' }],
      ['another ABI', { abi: 2 }],
      ['denied by the permission model', { denied: true }],
    ] as const) {
      const { NativePool, nativeAvailable, loads, opened } =
        await load(t, options)
      t.equal(nativeAvailable(), false, name)
      t.equal(NativePool.create(), undefined, name)
      t.equal(loads().length, 1, `${name}: ffi loaded once`)
      if (name !== 'denied by the permission model') {
        t.equal(opened.length, 4, `${name}: every path tried`)
      }
    }
  },
)

t.test('the first path that loads wins', async t => {
  process.env.VLT_NATIVE_PLACEMENT = '1'
  const { nativeAvailable, opened } = await load(t, {
    loadable: path => path.includes('-musl'),
  })
  t.equal(nativeAvailable(), true)
  t.equal(opened.length, 3, 'stopped at the first musl path')
  t.match(opened.at(-1), /-musl/)
})

t.test('a named library is the only one tried', async t => {
  process.env.VLT_NATIVE_PLACEMENT = '/opt/libvlt_placement.so'
  const { nativeAvailable, opened } = await load(t)
  t.equal(nativeAvailable(), true)
  t.strictSame(opened, [resolve('/opt/libvlt_placement.so')])
})

t.test('only the FFI experimental warning is swallowed', async t => {
  const warnings = t.capture(process, 'emitWarning')
  const { nativeAvailable } = await load(t)
  t.equal(nativeAvailable(), true)
  t.strictSame(warnings(), [], 'the ffi warning is not shown')
  process.emitWarning('still shown', 'DeprecationWarning')
  t.equal(warnings().length, 1, 'emitWarning is restored')

  // other warnings raised while loading pass through
  const others = t.capture(process, 'emitWarning')
  const getBuiltin = process.getBuiltinModule
  const mod = await load(t)
  t.capture(process, 'getBuiltinModule', (id: string) => {
    process.emitWarning('something else', 'ExperimentalWarning')
    process.emitWarning('deprecated', { type: 'DeprecationWarning' })
    process.emitWarning(new Error('an error'))
    return getBuiltin(id)
  })
  t.equal(mod.nativeAvailable(), true)
  t.strictSame(
    others().map(w => String(w.args[0])),
    ['something else', 'deprecated', 'Error: an error'],
  )
})

t.test('threads', async t => {
  const four = await load(t, { cores: 4 })
  t.equal(four.nativeThreads(), 4, 'one per core')
  const many = await load(t, { cores: 64 })
  t.equal(many.nativeThreads(), 8, 'capped')
  process.env.VLT_NATIVE_THREADS = '2'
  t.equal(many.nativeThreads(), 2, 'overridden')
  for (const bad of ['0', '-1', '1.5', 'many', '']) {
    process.env.VLT_NATIVE_THREADS = bad
    t.equal(many.nativeThreads(), 8, `ignores ${JSON.stringify(bad)}`)
  }
  delete process.env.VLT_NATIVE_THREADS
  const { pool, calls } = await load(t, { cores: 6 })
  pool()
  t.strictSame(calls, [['new', 6]])
  const explicit = await load(t)
  t.ok(explicit.NativePool.create(3))
  t.strictSame(
    explicit.calls,
    [['new', 3]],
    'or what create is given',
  )
})

t.test('a pool that cannot start is no pool', async t => {
  const none = await load(t, { handle: 0n })
  t.equal(none.NativePool.create(), undefined, 'null handle')
  t.equal(none.nativeAvailable(), true, 'the library is still fine')

  // a call that throws: an ffi that changed under us
  const thrown = await load(t, { throwAt: 'new' })
  t.equal(thrown.NativePool.create(), undefined)
  t.equal(
    thrown.nativeAvailable(),
    false,
    'and it is not tried again',
  )
})

t.test(
  'jobs are queued in the library and settled by records',
  async t => {
    const { pool: make, calls, done } = await load(t)
    const { pool, socket } = make()
    t.strictSame(socket.options, {
      fd: 99,
      readable: true,
      writable: false,
    })
    t.equal(
      socket.refd,
      false,
      'an idle pool does not hold the process',
    )

    const tar = Buffer.from('tarball')
    const jobs = [
      pool.unpack(tar, 'a/b', 'brotli', 'sub\\dir'),
      pool.unpack(tar, '/abs/c'),
      pool.unpackCacheEntry('/cache/entry', 'd', 'brotli', 'x'),
      pool.unpackCacheEntry('/cache/entry', 'e'),
      pool.unpackFile('/file.tgz', 'f', 11, 'brotli'),
      pool.unpackFile('/file.tgz', 'g'),
      pool.link('/store/1', 'h'),
      pool.link('/store/2', 'i', true),
      pool.link('/store/3', 'j'),
    ]
    // the unpacks reserve their bytes first, a tick later
    await new Promise<void>(res => setImmediate(res))
    const submitted = calls.slice(1)
    // The unpacks went last, so the ids are not in the order above.
    // Compare what was submitted without them.
    const withoutId = (c: unknown[]) =>
      JSON.stringify([c[0], ...c.slice(2)])
    t.strictSame(
      submitted.map(withoutId).sort(),
      [
        // the tarball, recorded by its length, and then its length
        ['unpack', 7, 7, resolve('a/b'), 1, 'sub/dir/'],
        ['unpack', 7, 7, resolve('/abs/c'), 0, ''],
        ['unpackFile', '/cache/entry', -1, resolve('d'), 1, 'x/'],
        ['unpackFile', '/cache/entry', -1, resolve('e'), 0, ''],
        ['unpackFile', '/file.tgz', 11, resolve('f'), 1, ''],
        ['unpackFile', '/file.tgz', 0, resolve('g'), 0, ''],
        ['link', resolve('/store/1'), resolve('h'), 0],
        ['link', resolve('/store/2'), resolve('i'), 1],
        ['link', resolve('/store/3'), resolve('j'), 0],
      ]
        .map(c => JSON.stringify(c))
        .sort(),
    )
    t.strictSame(
      submitted.map(c => c[1]).sort((a, b) => Number(a) - Number(b)),
      [0, 1, 2, 3, 4, 5, 6, 7, 8],
      'every job has its own id',
    )
    t.equal(pool.pending, 9)
    t.equal(pool.heldBytes, 14, 'only bytes handed over are held')
    t.equal(socket.refd, true, 'held while jobs are in flight')

    // ids as the library was given them, whatever order they went in
    const id = (name: string, target: string) => {
      const call = submitted.find(
        c => c[0] === name && c.includes(target),
      )
      return call?.[1] as number
    }
    done.push(
      { id: id('unpack', resolve('a/b')), status: UNPACKED },
      { id: id('unpack', resolve('/abs/c')), status: UNPACKED },
      { id: id('unpackFile', resolve('d')), status: UNPACKED },
      { id: id('unpackFile', resolve('e')), status: UNPACKED },
      { id: id('unpackFile', resolve('f')), status: UNPACKED },
      { id: id('unpackFile', resolve('g')), status: UNPACKED },
      { id: id('link', resolve('h')), status: LINKED },
      { id: id('link', resolve('i')), status: COPIED },
      { id: id('link', resolve('j')), status: MISSED },
    )
    socket.emit('data', Buffer.from([1]))
    t.strictSame(await Promise.all(jobs), [
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      'link',
      'copy',
      false,
    ])
    t.equal(pool.pending, 0)
    t.equal(pool.heldBytes, 0)
    t.equal(socket.refd, false, 'let go once nothing is pending')

    // a wakeup with nothing ready is harmless
    socket.emit('data', Buffer.from([1]))
    pool.close()
  },
)

t.test('a failed job rejects with its code and message', async t => {
  const { pool: make, done } = await load(t)
  const { pool, socket } = make()
  const coded = pool.link('/store/1', '/t/a')
  const plain = pool.unpackCacheEntry('/cache/x', '/t/b')
  // a message with a newline of its own keeps it
  const lines = pool.unpackCacheEntry('/cache/y', '/t/c')
  done.push(
    {
      id: 0,
      status: FAILED,
      payload: "ENOSPC\nENOSPC: no space left on device, open '/t/a'",
    },
    { id: 1, status: FAILED, payload: '\nInvalid tarball: no code' },
    { id: 2, status: FAILED, payload: 'EIO\nfirst\nsecond' },
  )
  socket.emit('data', Buffer.from([1]))
  await t.rejects(coded, {
    message: "ENOSPC: no space left on device, open '/t/a'",
    code: 'ENOSPC',
  })
  const er = await plain.then(
    () => undefined,
    (er: unknown) => er as NodeJS.ErrnoException,
  )
  t.equal(er?.message, 'Invalid tarball: no code')
  t.notOk(er && 'code' in er, 'no code when the library sent none')
  await t.rejects(lines, { message: 'first\nsecond', code: 'EIO' })
  pool.close()
})

t.test(
  'records that do not fit one drain come in the next',
  async t => {
    const { pool: make, done } = await load(t)
    const { pool, socket } = make()
    const count = 40
    const jobs: Promise<unknown>[] = []
    for (let i = 0; i < count; i++) {
      jobs.push(pool.link(`/store/${i}`, `/t/${i}`))
      // 40 records of 4 KiB do not fit the 64 KiB buffer at once
      done.push({
        id: i,
        status: FAILED,
        payload: `E\n${'x'.repeat(4000)}`,
      })
    }
    socket.emit('data', Buffer.from([1]))
    const results = await Promise.allSettled(jobs)
    t.equal(
      results.filter(r => r.status === 'rejected').length,
      count,
    )
    t.equal(pool.pending, 0)
    pool.close()
  },
)

t.test('held bytes are capped', async t => {
  const { pool: make, calls, done } = await load(t)
  const { pool, socket } = make()
  const tick = () => new Promise<void>(res => setImmediate(res))
  const big = Buffer.alloc(40 * 1024 * 1024)
  const first = pool.unpack(big, '/t/a')
  const second = pool.unpack(big, '/t/b')
  const third = pool.unpack(big, '/t/c')
  await tick()
  t.equal(
    calls.filter(c => c[0] === 'unpack').length,
    1,
    'the second waits for room',
  )
  t.equal(pool.heldBytes, big.length)
  done.push({ id: 0, status: UNPACKED })
  socket.emit('data', Buffer.from([1]))
  await first
  await tick()
  t.equal(
    calls.filter(c => c[0] === 'unpack').length,
    2,
    'one more went once the first was done',
  )
  done.push({ id: 1, status: UNPACKED })
  socket.emit('data', Buffer.from([1]))
  await second
  await tick()
  done.push({ id: 2, status: UNPACKED })
  socket.emit('data', Buffer.from([1]))
  await third
  t.equal(pool.heldBytes, 0)

  // one tarball larger than the whole cap goes when nothing is held
  const huge = pool.unpack(Buffer.alloc(65 * 1024 * 1024), '/t/d')
  await tick()
  t.equal(calls.filter(c => c[0] === 'unpack').length, 4)
  done.push({ id: 3, status: UNPACKED })
  socket.emit('data', Buffer.from([1]))
  await huge
  pool.close()
})

t.test('a submit the library refuses or throws on', async t => {
  const refused = await load(t, { queued: 0 })
  const a = refused.pool()
  await t.rejects(a.pool.unpack(Buffer.from('x'), '/t/a'), {
    message: 'placement pool closed',
  })
  t.equal(a.pool.heldBytes, 0, 'the bytes are let go')
  t.equal(a.pool.pending, 0)
  t.equal(a.socket.refd, false)

  const thrown = await load(t, { throwAt: 'unpack' })
  const b = thrown.pool()
  await t.rejects(b.pool.unpack(Buffer.from('x'), '/t/a'), {
    message: 'bad argument',
  })
  t.equal(b.pool.heldBytes, 0)
})

t.test('close', async t => {
  const { pool: make, calls, done } = await load(t)
  const { pool, socket } = make()
  const big = Buffer.alloc(40 * 1024 * 1024)
  const running = pool.unpack(big, '/t/a')
  const waiting = pool.unpack(big, '/t/b')
  const link = pool.link('/store/1', '/t/c')
  await new Promise<void>(res => setImmediate(res))
  pool.close()
  const closed = { message: 'placement pool closed' }
  await t.rejects(running, closed, 'a job in flight')
  await t.rejects(waiting, closed, 'a job that waited for room')
  await t.rejects(link, closed)
  t.equal(pool.pending, 0)
  t.equal(pool.heldBytes, 0)
  t.equal(socket.destroyed, true)
  t.strictSame(calls.at(-1), ['close'])

  // a result that arrives late is dropped, and nothing more is called
  const before = calls.length
  done.push({ id: 0, status: UNPACKED })
  socket.emit('data', Buffer.from([1]))
  pool.close()
  await t.rejects(pool.link('/store/2', '/t/d'), closed)
  t.equal(calls.length, before, 'the library is not called again')

  // the library going away, or a socket error, closes the pool too
  for (const event of ['end', 'error'] as const) {
    const { pool, socket } = make()
    const job = pool.link('/store/1', '/t/e')
    socket.emit(event, new Error('gone'))
    await t.rejects(job, closed, event)
    t.equal(socket.destroyed, true, event)
  }

  // a library that cannot close still lets go of the socket
  const broken = await load(t, { throwAt: 'close' })
  const c = broken.pool()
  c.pool.close()
  t.equal(c.socket.destroyed, true)
})

t.test(
  'the real library',
  { skip: real === true ? false : real },
  async t => {
    const pool = NativePool.create(2)
    if (!pool) throw new Error('no native pool')
    t.teardown(() => pool.close())
    const dir = t.testdir()
    const pj = JSON.stringify({ name: 'pkg', version: '1.0.0' })
    const tar = makeTar([
      { path: 'package/package.json', size: pj.length, type: 'File' },
      pj,
      { path: 'package/bin/', type: 'Directory' },
      {
        path: 'package/bin/cli.js',
        size: 2,
        type: 'File',
        mode: 0o755,
      },
      'hi',
      { path: 'package/lib/a/b.js', size: 1, type: 'File' },
      'b',
    ])
    const check = (target: string) => {
      t.equal(
        readFileSync(resolve(target, 'package.json'), 'utf8'),
        pj,
      )
      t.equal(
        readFileSync(resolve(target, 'lib/a/b.js'), 'utf8'),
        'b',
      )
      t.equal(
        statSync(resolve(target, 'bin/cli.js')).mode & 0o111,
        0o111,
      )
      t.equal(
        statSync(resolve(target, 'package.json')).mode & 0o111,
        0,
      )
    }

    t.test('unpacks plain, gzip and brotli bytes', async t => {
      await pool.unpack(tar, resolve(dir, 'plain'))
      check(resolve(dir, 'plain'))
      await pool.unpack(gzipSync(tar), resolve(dir, 'gzip'))
      check(resolve(dir, 'gzip'))
      await pool.unpack(
        brotliCompressSync(tar),
        resolve(dir, 'brotli'),
        'brotli',
      )
      check(resolve(dir, 'brotli'))
      // a sub path becomes the root
      await pool.unpack(tar, resolve(dir, 'sub'), undefined, 'lib')
      t.equal(readFileSync(resolve(dir, 'sub/a/b.js'), 'utf8'), 'b')
    })

    t.test('unpacks from a file and from a cache entry', async t => {
      const file = resolve(dir, 'x.tgz')
      writeFileSync(
        file,
        Buffer.concat([Buffer.from('skip'), gzipSync(tar)]),
      )
      await pool.unpackFile(file, resolve(dir, 'file'), 4)
      check(resolve(dir, 'file'))
      // a cache entry: a 4-byte length of the head, the head, the body
      const head = Buffer.alloc(16)
      head.writeUInt32BE(16, 0)
      const entry = resolve(dir, 'entry')
      writeFileSync(entry, Buffer.concat([head, gzipSync(tar)]))
      await pool.unpackCacheEntry(entry, resolve(dir, 'cached'))
      check(resolve(dir, 'cached'))
      await t.rejects(
        pool.unpackCacheEntry(file, resolve(dir, 'no')),
        {
          message: 'not a cache entry',
        },
      )
      await t.rejects(
        pool.unpackFile(resolve(dir, 'missing'), resolve(dir, 'no')),
        { code: 'ENOENT' },
      )
    })

    t.test('replaces what is at the target', async t => {
      const target = resolve(dir, 'replaced')
      mkdirSync(resolve(target, 'old'), { recursive: true })
      writeFileSync(resolve(target, 'old/file'), 'old')
      await pool.unpack(tar, target)
      check(target)
      t.equal(
        lstatSync(resolve(target, 'old'), { throwIfNoEntry: false }),
        undefined,
      )
    })

    t.test('a bad tarball fails and leaves nothing', async t => {
      const target = resolve(dir, 'bad')
      await t.rejects(pool.unpack(Buffer.alloc(513), target), {
        message: 'Invalid tarball: length not divisible by 512',
      })
      await t.rejects(
        pool.unpack(Buffer.from('nope'), target, 'brotli'),
      )
      t.equal(lstatSync(target, { throwIfNoEntry: false }), undefined)
    })

    t.test('links and copies a store entry', async t => {
      const { index } = unpackToStoreSync(tar, resolve(dir, 'tmp'))
      const entry = resolve(dir, 'store-entry')
      writeFileSync(storeIndexPath(entry), JSON.stringify(index))
      renameSync(resolve(dir, 'tmp'), entry)
      t.equal(
        await pool.link(entry, resolve(dir, 'nm/a/pkg')),
        'link',
      )
      check(resolve(dir, 'nm/a/pkg'))
      t.equal(
        statSync(resolve(dir, 'nm/a/pkg/package.json')).nlink,
        2,
      )
      t.equal(
        await pool.link(entry, resolve(dir, 'nm/b/pkg'), true),
        'copy',
      )
      check(resolve(dir, 'nm/b/pkg'))
      t.equal(
        statSync(resolve(dir, 'nm/b/pkg/package.json')).nlink,
        1,
      )
      t.equal(
        await pool.link(
          resolve(dir, 'no-entry'),
          resolve(dir, 'nm/c'),
        ),
        false,
      )
      t.equal(
        lstatSync(resolve(dir, 'nm/c'), { throwIfNoEntry: false }),
        undefined,
        'a miss creates nothing',
      )
    })
  },
)
