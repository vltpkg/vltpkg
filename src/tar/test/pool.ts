import t from 'tap'
import { cloneAvailable } from '../src/clonefile.ts'
import { Pool } from '../src/pool.ts'

import {
  lstatSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import { storeIndexPath } from '../src/store-index.ts'
import { makeTar } from './fixtures/make-tar.ts'

// Everything here but the last tests is about placement in JavaScript.
// The native pool is read when a Pool first places, so this is early
// enough.
process.env.VLT_NATIVE_PLACEMENT = '0'

const p = new Pool()
// the global store test may place through the worker pool; free the
// threads when the file is done
t.teardown(() => p.close())

const makePkg = (name: string, version: string): Buffer => {
  const pj = { name, version }
  const json = JSON.stringify(pj)
  return makeTar([
    {
      path: 'package/package.json',
      size: json.length,
      type: 'File',
    },
    json,
  ])
}

const makePkgFlat = (name: string, version: string): Buffer => {
  const p = makePkg(name, version)
  const b = Buffer.allocUnsafeSlow(p.length)
  for (let i = 0; i < p.length; i++) b[i] = p[i]!
  if (b.byteOffset !== 0)
    throw new Error('got an offset of not zero??')
  return b
}

const makeJob = (
  name: string,
  version: string,
  flat = false,
): [string, Buffer] => {
  return [
    `node_modules/.vlt/registry.npmjs.org/${name}/${version}/node_modules/${name}`,
    (flat ? makePkgFlat : makePkg)(name, version),
  ]
}

const names = ['asdf', 'foo', 'bar']
const versions = [
  '1.0.0',
  '1.0.1',
  '1.0.2',
  '1.1.0',
  '1.1.1',
  '1.1.2',
  '1.2.0',
  '1.2.1',
  '1.2.2',
]

const reqs: [string, Buffer][] = []
const flatReqs: [string, Buffer][] = []
for (const name of names) {
  for (const version of versions) {
    reqs.push(makeJob(name, version))
    flatReqs.push(makeJob(name, version, true))
  }
}

t.same(reqs, flatReqs, 'reqs and flatreqs the same', { bail: true })

t.test('unpack all the things!', async t => {
  const d = t.testdir()
  const results = await Promise.all(
    reqs.map(async ([target, tarData]) =>
      p.unpack(tarData, resolve(d, target)),
    ),
  )
  t.strictSame(
    results,
    reqs.map(() => undefined),
    'no return values',
  )
  for (const [target] of reqs) {
    t.equal(
      lstatSync(resolve(d, target, 'package.json')).isFile(),
      true,
    )
  }
})

t.test('unpack all the things, but flattened', async t => {
  const d = t.testdir()
  const results = await Promise.all(
    flatReqs.map(async ([target, tarData]) =>
      p.unpack(tarData, resolve(d, target)),
    ),
  )
  t.strictSame(
    results,
    flatReqs.map(() => undefined),
    'no return values',
  )
  for (const [target] of flatReqs) {
    t.equal(
      lstatSync(resolve(d, target, 'package.json')).isFile(),
      true,
    )
  }
  t.end()
})

t.test('unpackFile', async t => {
  const head = Buffer.from('cache head bytes')
  const tarData = makePkg('file-pkg', '1.0.0')
  const d = t.testdir()
  const file = resolve(d, 'pkg.tgz')
  writeFileSync(file, Buffer.concat([head, tarData]))
  await p.unpackFile(file, resolve(d, 'out'), head.length)
  t.match(
    JSON.parse(readFileSync(resolve(d, 'out/package.json'), 'utf8')),
    { name: 'file-pkg' },
  )
})

t.test('brotli reaches every writer', async t => {
  const d = t.testdir()
  const tarData = makePkg('br-pkg', '1.0.0')
  const br = brotliCompressSync(tarData)
  const file = resolve(d, 'pkg.tar.br')
  writeFileSync(file, br)

  await p.unpack(br, resolve(d, 'buf'), 'brotli')
  await p.unpackFile(file, resolve(d, 'file'), 0, 'brotli')
  const { index } = await p.unpackToStore(
    br,
    resolve(d, 'store'),
    'brotli',
  )
  t.match(index, { v: 1, name: 'br-pkg' })
  for (const out of ['buf', 'file', 'store']) {
    t.match(
      JSON.parse(
        readFileSync(resolve(d, out, 'package.json'), 'utf8'),
      ),
      { name: 'br-pkg' },
    )
  }
})

// every VLT_TAR_SYNC setting has to place the same bytes, gzip or
// brotli, from a buffer or from a file -- only where the work runs
// differs.
for (const sync of ['0', '1', undefined] as const) {
  const what =
    sync === undefined ? 'unset: parallel inflate, sync write'
    : sync === '1' ? 'VLT_TAR_SYNC=1: all on the main thread'
    : 'VLT_TAR_SYNC=0: the async writers'
  t.test(what, async t => {
    const prev = process.env.VLT_TAR_SYNC
    if (sync === undefined) delete process.env.VLT_TAR_SYNC
    else process.env.VLT_TAR_SYNC = sync
    t.teardown(() => {
      if (prev === undefined) delete process.env.VLT_TAR_SYNC
      else process.env.VLT_TAR_SYNC = prev
    })
    const { Pool } =
      await t.mockImport<typeof import('../src/pool.ts')>(
        '../src/pool.ts',
      )
    const p = new Pool()
    const tarData = makePkg('async-pkg', '1.0.0')
    const d = t.testdir()
    const file = resolve(d, 'pkg.tgz')
    writeFileSync(file, tarData)
    const br = brotliCompressSync(tarData)
    const brFile = resolve(d, 'pkg.tar.br')
    writeFileSync(brFile, br)

    await p.unpack(tarData, resolve(d, 'buf'))
    await p.unpackFile(file, resolve(d, 'file'))
    await p.unpack(br, resolve(d, 'buf-br'), 'brotli')
    await p.unpackFile(brFile, resolve(d, 'file-br'), 0, 'brotli')
    // a vlt cache entry: a 4-byte head length, the head, then the body
    const head = Buffer.alloc(12)
    head.writeUInt32BE(head.length, 0)
    const entry = resolve(d, 'entry')
    writeFileSync(entry, Buffer.concat([head, tarData]))
    await p.unpackCacheEntry(entry, resolve(d, 'entry-out'))
    for (const out of [
      'buf',
      'file',
      'buf-br',
      'file-br',
      'entry-out',
    ]) {
      t.match(
        JSON.parse(
          readFileSync(resolve(d, out, 'package.json'), 'utf8'),
        ),
        { name: 'async-pkg' },
      )
    }

    const sub = makeTar([
      { path: 'r/sub/package.json', size: 2 },
      '{}',
    ])
    await p.unpack(sub, resolve(d, 'sub'), undefined, 'sub')
    t.equal(
      readFileSync(resolve(d, 'sub/package.json'), 'utf8'),
      '{}',
    )

    // where the work runs is observable: only the all-sync mode has
    // finished writing by the time unpack() hands back its promise.
    const out = resolve(d, 'timing')
    const pending = p.unpack(tarData, out)
    t.equal(
      lstatSync(out, { throwIfNoEntry: false }) !== undefined,
      sync === '1',
      'wrote before yielding',
    )
    await pending
    t.ok(lstatSync(out), 'and always after')
  })
}

t.test('close is a no-op before any placement', async t => {
  await t.resolves(new Pool().close())
})

t.test('warm below the minimum starts nothing', async t => {
  const p = new Pool()
  await t.resolves(p.warm(0))
  await p.close()
})

t.test(
  'warm is a no-op under a VLT_TAR_SYNC kill switch',
  async t => {
    const prev = process.env.VLT_TAR_SYNC
    process.env.VLT_TAR_SYNC = '1'
    t.teardown(() => {
      if (prev === undefined) delete process.env.VLT_TAR_SYNC
      else process.env.VLT_TAR_SYNC = prev
    })
    const { Pool } = await t.mockImport<
      typeof import('../src/pool.ts')
    >('../src/pool.ts', {
      '../src/placement-pool.ts': {
        PlacementPool: class {
          warm() {
            throw new Error('should not be reached')
          }
          async close() {}
        },
      },
    })
    await t.resolves(new Pool().warm(1000))
  },
)

t.test('global store', async t => {
  const d = t.testdir()
  const { index } = await p.unpackToStore(
    makePkg('store-pkg', '1.0.0'),
    resolve(d, 'tmp'),
  )
  t.match(index, { v: 1, name: 'store-pkg', scripts: false })
  const entry = resolve(d, 'entry')
  writeFileSync(storeIndexPath(entry), JSON.stringify(index))
  renameSync(resolve(d, 'tmp'), entry)
  t.strictSame(await p.linkFromStore(entry, resolve(d, 'nm/a')), {
    how: 'link',
    index,
  })
  t.equal(statSync(resolve(d, 'nm/a/package.json')).nlink, 2)
  t.match(
    await p.linkFromStore(entry, resolve(d, 'nm/b'), { copy: true }),
    { how: 'copy' },
  )
  t.equal(statSync(resolve(d, 'nm/b/package.json')).nlink, 1)
  t.equal(
    await p.linkFromStore(resolve(d, 'missing'), resolve(d, 'nm/c')),
    false,
  )
  // a clone needs macOS and node:ffi: a miss where it cannot work
  const cloned = await p.linkFromStore(entry, resolve(d, 'nm/d'), {
    clone: true,
  })
  if (cloneAvailable()) {
    t.strictSame(cloned, { how: 'clone', index })
    t.equal(statSync(resolve(d, 'nm/d/package.json')).nlink, 1)
  } else {
    t.equal(cloned, false)
    t.equal(
      lstatSync(resolve(d, 'nm/d'), { throwIfNoEntry: false }),
      undefined,
    )
  }
})

t.test('the native pool takes the work where it loads', async t => {
  const calls: unknown[][] = []
  let created = 0
  let linked: 'link' | 'copy' | false = 'link'
  class FakeNative {
    static create() {
      created++
      return new FakeNative()
    }
    async unpack(...args: unknown[]) {
      calls.push(['unpack', ...args])
    }
    async unpackCacheEntry(...args: unknown[]) {
      calls.push(['unpackCacheEntry', ...args])
    }
    async unpackFile(...args: unknown[]) {
      calls.push(['unpackFile', ...args])
    }
    async link(...args: unknown[]) {
      calls.push(['link', ...args])
      return linked
    }
    close() {
      calls.push(['close'])
    }
  }
  const { Pool } = await t.mockImport<
    typeof import('../src/pool.ts')
  >('../src/pool.ts', {
    '../src/native-pool.ts': { NativePool: FakeNative },
    '../src/placement-pool.ts': {
      // the worker pool is never asked to start, or to place
      PlacementPool: class {
        warm() {
          throw new Error('should not be reached')
        }
        unpack() {
          throw new Error('should not be reached')
        }
      },
    },
  })
  const pool = new Pool()
  const d = t.testdir()
  const tarData = makePkg('native-pkg', '1.0.0')

  await pool.warm(1000)
  t.equal(created, 1, 'looked for once')
  await pool.unpack(tarData, 'a', 'brotli', 'sub')
  await pool.unpackCacheEntry('/cache/entry', 'b', 'brotli', 'sub')
  await pool.unpackFile('/file.tgz', 'c', 4, 'brotli')
  t.strictSame(calls, [
    ['unpack', tarData, 'a', 'brotli', 'sub'],
    ['unpackCacheEntry', '/cache/entry', 'b', 'brotli', 'sub'],
    ['unpackFile', '/file.tgz', 'c', 4, 'brotli'],
  ])
  calls.length = 0

  // a store link: the index comes from here, how from the library
  const { index } = await pool.unpackToStore(
    tarData,
    resolve(d, 'tmp'),
  )
  const entry = resolve(d, 'entry')
  writeFileSync(storeIndexPath(entry), JSON.stringify(index))
  renameSync(resolve(d, 'tmp'), entry)
  t.strictSame(await pool.linkFromStore(entry, resolve(d, 'nm/a')), {
    how: 'link',
    index,
  })
  linked = 'copy'
  t.strictSame(
    await pool.linkFromStore(entry, resolve(d, 'nm/b'), {
      copy: true,
    }),
    { how: 'copy', index },
  )
  linked = false
  t.equal(await pool.linkFromStore(entry, resolve(d, 'nm/c')), false)
  t.strictSame(calls, [
    ['link', entry, resolve(d, 'nm/a'), undefined],
    ['link', entry, resolve(d, 'nm/b'), true],
    ['link', entry, resolve(d, 'nm/c'), undefined],
  ])
  calls.length = 0

  // no index: a miss that never reaches the library
  t.equal(
    await pool.linkFromStore(
      resolve(d, 'missing'),
      resolve(d, 'nm/d'),
    ),
    false,
  )
  // a clone stays in JavaScript
  await pool.linkFromStore(entry, resolve(d, 'nm/e'), { clone: true })
  t.strictSame(calls, [])

  await pool.close()
  t.strictSame(calls, [['close']])
  await pool.unpack(tarData, 'f')
  t.equal(created, 2, 'a pool closed is replaced on the next use')
})

t.test('VLT_TAR_SYNC turns the native pool off too', async t => {
  const prev = process.env.VLT_TAR_SYNC
  process.env.VLT_TAR_SYNC = '1'
  t.teardown(() => {
    if (prev === undefined) delete process.env.VLT_TAR_SYNC
    else process.env.VLT_TAR_SYNC = prev
  })
  const { Pool } = await t.mockImport<
    typeof import('../src/pool.ts')
  >('../src/pool.ts', {
    '../src/native-pool.ts': {
      NativePool: {
        create: () => {
          throw new Error('must not be asked for')
        },
      },
    },
  })
  const pool = new Pool()
  const d = t.testdir()
  t.equal(
    await pool.linkFromStore(resolve(d, 'missing'), resolve(d, 'a')),
    false,
  )
  await pool.close()
})
