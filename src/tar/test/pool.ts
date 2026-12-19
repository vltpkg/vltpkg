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
import { storeIndexPath, storeLinkInfo } from '../src/store-index.ts'
import { makeTar } from './fixtures/make-tar.ts'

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

t.test('warmLinks is a no-op under VLT_TAR_SYNC', async t => {
  const prev = process.env.VLT_TAR_SYNC
  process.env.VLT_TAR_SYNC = '1'
  t.teardown(() => {
    if (prev === undefined) delete process.env.VLT_TAR_SYNC
    else process.env.VLT_TAR_SYNC = prev
  })
  const { Pool } = await t.mockImport<
    typeof import('../src/pool.ts')
  >('../src/pool.ts', {
    '../src/link-pool.ts': {
      LinkPool: class {
        warm() {
          throw new Error('should not be reached')
        }
      },
    },
  })
  t.doesNotThrow(() => new Pool().warmLinks(450))
})

t.test('linkFromStore uses the link workers once warmed', async t => {
  const calls: unknown[][] = []
  const { Pool } = await t.mockImport<
    typeof import('../src/pool.ts')
  >('../src/pool.ts', {
    '../src/link-pool.ts': {
      LinkPool: class {
        warm(hits: number) {
          calls.push(['warm', hits])
        }
        async link(...args: unknown[]) {
          calls.push(['link', ...args])
          return false
        }
        async close() {
          calls.push(['close'])
        }
      },
    },
  })
  const p = new Pool()
  const d = t.testdir()
  // not warmed: inline, a miss
  t.equal(await p.linkFromStore(d + '/a', d + '/nm/a'), false)
  p.warmLinks(150)
  p.warmLinks(450)
  t.equal(
    await p.linkFromStore(d + '/b', d + '/nm/b', { copy: true }),
    false,
  )
  // a clone is one call for the whole package: inline
  await p.linkFromStore(d + '/c', d + '/nm/c', { clone: true })
  await p.close()
  t.strictSame(calls, [
    ['warm', 150],
    ['warm', 450],
    ['link', d + '/b', d + '/nm/b', true],
    ['close'],
  ])
})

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
  t.strictSame(
    await p.linkFromStore(entry, resolve(d, 'nm/a')),
    storeLinkInfo('link', index),
  )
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
    t.strictSame(cloned, storeLinkInfo('clone', index))
    t.equal(statSync(resolve(d, 'nm/d/package.json')).nlink, 1)
  } else {
    t.equal(cloned, false)
    t.equal(
      lstatSync(resolve(d, 'nm/d'), { throwIfNoEntry: false }),
      undefined,
    )
  }
})
