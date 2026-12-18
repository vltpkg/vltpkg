import { PackageInfoClient } from '@vltpkg/package-info'
import type { RegistryClientRequestOptions } from '@vltpkg/registry-client'
import { CacheEntry } from '@vltpkg/registry-client'
import { Spec } from '@vltpkg/spec'
import {
  storeCopiedPath,
  storeIndexPath,
  unpackToStoreSync,
} from '@vltpkg/tar'
import type { Integrity } from '@vltpkg/types'
import { createHash } from 'node:crypto'
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { Test } from 'tap'
import t from 'tap'
import { Header } from 'tar'
import type { LoadedConfig } from '../../src/config/index.ts'
import { MAX_DOC } from '../../src/markdown.ts'
import { drainer } from '../fixtures/drainer.ts'
import { checkMarkdown } from '../fixtures/markdown-check.ts'

const logged: unknown[][] = []
const stdout = (...a: unknown[]) => logged.push(a)
const erred: unknown[][] = []
const stderr = (...a: unknown[]) => erred.push(a)
t.beforeEach(() => {
  logged.length = 0
})
t.afterEach(test => {
  t.matchSnapshot(
    logged.sort((a, b) => String(a).localeCompare(String(b))),
    `logged by ${test.name}`,
  )
})

// modules `cache.ts` imports: handing the already-loaded copies to
// `t.mockImport` stops tap from reloading (and re-instrumenting) their
// whole import graphs on every call
const shared = {
  '@vltpkg/error-cause': await import('@vltpkg/error-cause'),
  '@vltpkg/registry-client': await import('@vltpkg/registry-client'),
  '@vltpkg/spec': await import('@vltpkg/spec'),
  '@vltpkg/tar/store-entry': await import('@vltpkg/tar/store-entry'),
  '@vltpkg/tar/store-index': await import('@vltpkg/tar/store-index'),
  '@vltpkg/types': await import('@vltpkg/types'),
  'pretty-bytes': await import('pretty-bytes'),
  '../../src/config/usage.ts':
    await import('../../src/config/usage.ts'),
  '../../src/markdown.ts': await import('../../src/markdown.ts'),
  '../../src/view.ts': await import('../../src/view.ts'),
}

const mockCommand = (t: Test, mocks: Record<string, any> = {}) =>
  t.mockImport<typeof import('../../src/commands/cache.ts')>(
    '../../src/commands/cache.ts',
    {
      ...shared,
      '../../src/output.ts': { stdout, stderr },
      ...mocks,
    },
  )

t.test('cache basics', async t => {
  const { command, usage, views, CacheView } = await mockCommand(t)

  t.equal(views.human, CacheView)
  t.strictSame(Object.keys(views), ['human', 'markdown'])
  t.matchSnapshot(usage().usageMarkdown())

  await t.rejects(
    command({
      positionals: ['unknown'],
    } as unknown as LoadedConfig),
    { cause: { code: 'EUSAGE' } },
  )
})

t.test('add', async t => {
  let resolved = false
  let requested = false

  const conf = {
    positionals: ['add', 'pkg'],
    options: {
      packageInfo: {
        resolve: async (s: Spec) => {
          resolved = true
          t.match(s, Spec.parse('pkg@'))
          return {
            resolved:
              'https://registry.npmjs.org/pkg/-/pkg-1.2.3.tgz',
            integrity:
              'sha512-00000000000000000000000000000000000000000000000000000000000000000000000000000000000000==',
          }
        },
        getRegistryClient: async () => ({
          request: async (
            url: string,
            options: RegistryClientRequestOptions,
          ) => {
            requested = true
            t.equal(
              url,
              'https://registry.npmjs.org/pkg/-/pkg-1.2.3.tgz',
            )
            t.matchStrict(options, {
              integrity:
                'sha512-00000000000000000000000000000000000000000000000000000000000000000000000000000000000000==',
              staleWhileRevalidate: false,
            })
            return { statusCode: 200 }
          },
        }),
      },
    },
  } as unknown as LoadedConfig

  const { command, CacheView } = await mockCommand(t)

  new CacheView({}, {} as unknown as LoadedConfig)
  const result = await command(conf)
  t.equal(result, undefined)
  t.equal(requested, true)
  t.equal(resolved, true)
  await t.rejects(
    command({
      positionals: ['add'],
    } as unknown as LoadedConfig),
    {
      message: 'Must provide specs to add to the cache',
      cause: { code: 'EUSAGE' },
    },
  )
})

t.test('delete-all', async t => {
  const dir = t.testdir({
    cache: {
      some: 'stuff',
      inhere: {
        more: 'stuff',
      },
    },
    store: { v1: { x: { 'package.json': '{}' } }, v0: {} },
    custom: { root: { x: {} }, keep: {} },
  })

  const deleteAll = (store?: string) =>
    command({
      positionals: ['delete-all'],
      options: {
        cache: dir,
        packageInfo: {
          getRegistryClient: async () => ({
            cache: { path: () => resolve(dir, 'cache'), store },
          }),
        },
      },
    } as unknown as LoadedConfig)

  const { command, CacheView } = await mockCommand(t)
  new CacheView({}, {} as unknown as LoadedConfig)
  await deleteAll(resolve(dir, 'store/v1'))
  t.equal(statSync(resolve(dir, 'cache')).isDirectory(), true)
  t.throws(() => statSync(resolve(dir, 'cache', 'some')))
  t.throws(() => statSync(resolve(dir, 'cache', 'inhere')))
  t.throws(() => statSync(resolve(dir, 'store')))

  // a store root outside the cache: only the root goes
  await deleteAll(resolve(dir, 'custom/root'))
  t.throws(() => statSync(resolve(dir, 'custom/root')))
  t.equal(statSync(resolve(dir, 'custom/keep')).isDirectory(), true)

  // a cache without a global store
  await deleteAll()
  t.equal(statSync(resolve(dir, 'cache')).isDirectory(), true)
})

const hashBuf = createHash('sha512').update('xyz').digest()
const hash64 = hashBuf.toString('base64')
const hashHex = hashBuf.toString('hex')
const integrity: Integrity = `sha512-${hash64}`

const pakument = {
  name: 'xyz',
  'dist-tags': {
    latest: '1.2.3',
  },
  versions: {
    '1.2.3': {
      name: 'xyz',
      version: '1.2.3',
      dist: {
        tarball: 'https://registry.npmjs.org/xyz/-/xyz-1.2.3.tgz',
        integrity,
      },
    },
  },
}
const pakukey = 'https://registry.npmjs.org/xyz'
const pakukeyHash = createHash('sha512').update(pakukey).digest('hex')
const headPakukey = 'HEAD https://registry.npmjs.org/xyz'
const headPakukeyHash = createHash('sha512')
  .update(headPakukey)
  .digest('hex')
const tgzkey = 'https://registry.npmjs.org/xyz/-/xyz-1.2.3.tgz'
const tgzkeyHash = createHash('sha512').update(tgzkey).digest('hex')
let tgzEntry: CacheEntry | undefined = undefined
let pakuEntry: CacheEntry | undefined = undefined
const createCache = (t: Test) => {
  const headPakuEntry = new CacheEntry(200, [
    Buffer.from('content-type'),
    Buffer.from('application/json'),
    Buffer.from('cache-control'),
    Buffer.from('public, max-age=300'),
    Buffer.from('date'),
    Buffer.from(new Date(Date.now() - 1000 * 1000).toUTCString()),
  ])
  pakuEntry = new CacheEntry(200, [
    Buffer.from('content-type'),
    Buffer.from('application/json'),
    Buffer.from('cache-control'),
    Buffer.from('public, max-age=300'),
    Buffer.from('date'),
    Buffer.from(new Date(Date.now() - 1000 * 1000).toUTCString()),
  ])
  pakuEntry.addBody(Buffer.from(JSON.stringify(pakument)))

  tgzEntry = new CacheEntry(
    200,
    [
      Buffer.from('content-type'),
      Buffer.from('application/octet-stream'),
      Buffer.from('cache-control'),
      Buffer.from('public, immutable, max-age=315557600'),
    ],
    { integrity, trustIntegrity: true },
  )
  tgzEntry.addBody(Buffer.from('xyz'))

  return t.testdir({
    'registry-client': {
      [headPakukeyHash]: headPakuEntry.encode(),
      [`${headPakukeyHash}.key`]: headPakukey,
      [pakukeyHash]: pakuEntry.encode(),
      [`${pakukeyHash}.key`]: pakukey,
      [tgzkeyHash]: tgzEntry.encode(),
      [`${tgzkeyHash}.key`]: tgzkey,
      [hashHex]: t.fixture('link', tgzkeyHash),
    },
  })
}

t.test('delete', async t => {
  const track = drainer(t)
  const dir = createCache(t)
  const { command, CacheView } = await mockCommand(t)
  new CacheView({}, {} as unknown as LoadedConfig)

  const options = {
    cache: dir,
  }
  Object.assign(options, {
    packageInfo: track(new PackageInfoClient(options)),
  })

  await t.rejects(
    command({
      positionals: ['delete'],
      options,
    } as unknown as LoadedConfig),
    { cause: { code: 'EUSAGE' } },
  )

  await command({
    positionals: ['delete', pakukey, 'some-random-key-not-found'],
    options,
  } as unknown as LoadedConfig)

  t.equal(
    statSync(resolve(dir, 'registry-client')).isDirectory(),
    true,
  )
  t.throws(() =>
    statSync(resolve(dir, 'registry-client', pakukeyHash)),
  )
  t.throws(() =>
    statSync(resolve(dir, 'registry-client', pakukeyHash) + '.key'),
  )
})

t.test('delete removes the global store entry', async t => {
  const track = drainer(t)
  const dir = createCache(t)
  const store = resolve(dir, 'store/v1')
  mkdirSync(resolve(store, hashHex), { recursive: true })
  writeFileSync(resolve(store, hashHex, 'package.json'), '{}')
  writeFileSync(resolve(store, `${hashHex}.json`), '{}')
  writeFileSync(resolve(store, `${hashHex}.copied`), '')
  const { command } = await mockCommand(t)
  const options = { cache: dir }
  Object.assign(options, {
    packageInfo: track(new PackageInfoClient(options)),
  })
  await command({
    positionals: ['delete', tgzkey],
    options,
  } as unknown as LoadedConfig)
  t.throws(() =>
    statSync(resolve(dir, 'registry-client', tgzkeyHash)),
  )
  t.throws(() => statSync(resolve(dir, 'registry-client', hashHex)))
  t.strictSame(readdirSync(store), [])
})

t.test('delete-before', async t => {
  const track = drainer(t)
  const dir = createCache(t)
  const { command, CacheView } = await mockCommand(t)
  new CacheView({}, {} as unknown as LoadedConfig)

  const storeRoot = resolve(dir, 'store/v1')
  const [oldHex, newHex] = ['a', 'b'].map(c => c.repeat(128))
  for (const hex of [oldHex, newHex]) {
    mkdirSync(resolve(storeRoot, String(hex)), { recursive: true })
    writeFileSync(resolve(storeRoot, `${hex}.json`), '{}')
    writeFileSync(resolve(storeRoot, `${hex}.copied`), '')
  }
  // sidecar mtime is when the entry was written
  utimesSync(resolve(storeRoot, `${oldHex}.json`), 1000, 1000)
  const options = { cache: dir, storeRoot }
  Object.assign(options, {
    packageInfo: track(new PackageInfoClient(options)),
  })

  await t.rejects(
    command({
      positionals: ['delete-before'],
      options,
    } as unknown as LoadedConfig),
    { cause: { code: 'EUSAGE' } },
  )

  await t.rejects(
    command({
      positionals: [
        'delete-before',
        new Date(Date.now() + 1000 * 60 * 60 * 24),
      ],
      options,
    } as unknown as LoadedConfig),
    { cause: { code: 'EUSAGE', found: Date } },
  )

  await command({
    positionals: [
      'delete-before',
      new Date(Date.now() - 500 * 1000).toUTCString(),
    ],
    options,
  } as unknown as LoadedConfig)

  t.equal(
    statSync(resolve(dir, 'registry-client')).isDirectory(),
    true,
  )
  t.throws(() =>
    statSync(resolve(dir, 'registry-client', pakukeyHash)),
  )
  t.throws(() =>
    statSync(resolve(dir, 'registry-client', pakukeyHash) + '.key'),
  )
  t.strictSame(readdirSync(storeRoot).sort(), [
    String(newHex),
    `${newHex}.copied`,
    `${newHex}.json`,
  ])
  t.strictSame(logged.at(-1), ['Removed 1 global store entry'])
})

t.test('clean', async t => {
  const track = drainer(t)
  const dir = createCache(t)
  const { command } = await mockCommand(t)

  const options = { cache: dir }
  Object.assign(options, {
    packageInfo: track(new PackageInfoClient(options)),
  })

  await command({
    positionals: ['clean'],
    options,
  } as unknown as LoadedConfig)

  await command({
    positionals: ['clean', tgzkey],
    options,
  } as unknown as LoadedConfig)

  t.equal(
    statSync(resolve(dir, 'registry-client')).isDirectory(),
    true,
  )
  t.equal(
    statSync(resolve(dir, 'registry-client', tgzkeyHash)).isFile(),
    true,
    'tgz not expired, so not deleted',
  )
  t.throws(() =>
    statSync(resolve(dir, 'registry-client', pakukeyHash)),
  )
  t.throws(() =>
    statSync(resolve(dir, 'registry-client', pakukeyHash) + '.key'),
  )
})

t.test('ls', async t => {
  const track = drainer(t)
  const dir = createCache(t)
  const { command, CacheView } = await mockCommand(t)
  const options = { cache: dir }
  Object.assign(options, {
    packageInfo: track(new PackageInfoClient(options)),
  })

  const conf = {
    positionals: ['ls'],
    options,
  } as unknown as LoadedConfig

  new CacheView({}, conf)

  const result = await command(conf)
  if (!result) throw new Error('no result??')
  t.matchSnapshot(
    Object.keys(result).sort((a, b) => a.localeCompare(b, 'en')),
    'all results',
  )

  const resultSingle = await command({
    positionals: ['ls', pakukey, headPakukey, 'asdfasdfasdf'],
    options,
  } as unknown as LoadedConfig)
  if (!resultSingle) throw new Error('no result??')
  t.matchSnapshot(Object.keys(resultSingle), 'one result')

  t.equal(
    statSync(resolve(dir, 'registry-client')).isDirectory(),
    true,
  )
  t.equal(
    statSync(resolve(dir, 'registry-client', pakukeyHash)).isFile(),
    true,
  )
  t.equal(
    statSync(
      resolve(dir, 'registry-client', pakukeyHash) + '.key',
    ).isFile(),
    true,
  )
})

t.test('human view coverage bits', async t => {
  const { CacheView } = await mockCommand(t)

  const view = new CacheView({}, {} as unknown as LoadedConfig)

  view.stdout('hello', 'world')
})

t.test('info', async t => {
  const { command } = await mockCommand(t)
  const track = drainer(t)
  const dir = createCache(t)
  const options = {
    cache: dir,
  }
  Object.assign(options, {
    packageInfo: track(new PackageInfoClient(options)),
  })

  await t.rejects(
    command({
      positionals: ['info', 'a', 'b'],
    } as unknown as LoadedConfig),
    {
      message: 'Must provide exactly one cache key',
      cause: { code: 'EUSAGE' },
    },
  )
  await t.rejects(
    command({
      positionals: ['info'],
    } as unknown as LoadedConfig),
    {
      message: 'Must provide exactly one cache key',
      cause: { code: 'EUSAGE' },
    },
  )

  const result = await command({
    positionals: ['info', pakukey],
    options,
    values: {},
  } as unknown as LoadedConfig)
  t.equal(result, undefined)
  t.strictSame(logged, [[JSON.stringify(pakument, null, 2)]])
  t.matchStrict(erred, [[pakukey, pakuEntry]])
})

// a tarball holding `files` under package/
const makeTar = (files: Record<string, string>) => {
  const chunks: Buffer[] = []
  for (const [path, body] of Object.entries(files)) {
    const h = Buffer.alloc(512)
    new Header({
      path: `package/${path}`,
      type: 'File',
      size: body.length,
      mode: 0o644,
    }).encode(h, 0)
    const b = Buffer.alloc(512 * Math.ceil(body.length / 512))
    b.write(body)
    chunks.push(h, b)
  }
  return Buffer.concat([...chunks, Buffer.alloc(1024)])
}

// cache a tarball under its integrity, and explode it into the store
const storeFixture = (t: Test, names: string[], gzip = false) => {
  const dir = t.testdir({ 'registry-client': {}, store: {} })
  const cachePath = resolve(dir, 'registry-client')
  const storeRoot = resolve(dir, 'store')
  const pkgs = Object.fromEntries(
    names.map(name => {
      const tar = makeTar({
        'package.json': JSON.stringify({ name, version: '1.0.0' }),
        'index.js': name,
      })
      const tgz = gzip ? gzipSync(tar) : tar
      const hash = createHash('sha512').update(tgz).digest()
      const integrity: Integrity = `sha512-${hash.toString('base64')}`
      const hex = hash.toString('hex')
      // a content-type, or encode() un-gzips it
      const entry = new CacheEntry(
        200,
        [
          Buffer.from('content-type'),
          Buffer.from('application/octet-stream'),
        ],
        { integrity },
      )
      entry.addBody(tgz)
      writeFileSync(resolve(cachePath, hex), entry.encode())
      const tmp = resolve(storeRoot, `.tmp/${hex}`)
      const { index } = unpackToStoreSync(tgz, tmp)
      writeFileSync(
        storeIndexPath(resolve(storeRoot, hex)),
        JSON.stringify(index),
      )
      renameSync(tmp, resolve(storeRoot, hex))
      return [
        name,
        { integrity, hex, entry: resolve(storeRoot, hex) },
      ]
    }),
  )
  const packageInfo = {
    resolve: async (s: Spec) => ({
      integrity:
        s.name === 'git' ? undefined : pkgs[s.name]?.integrity,
    }),
    getRegistryClient: async () => ({
      cache: { path: () => cachePath },
    }),
  }
  return { cachePath, storeRoot, pkgs, packageInfo }
}

const pkg = (
  pkgs: Record<
    string,
    { integrity: Integrity; hex: string; entry: string }
  >,
  name: string,
) => {
  const p = pkgs[name]
  if (!p) throw new Error('no fixture ' + name)
  return p
}

const verifyCommand = async (t: Test) => {
  const { command, CacheView } = await mockCommand(t)
  new CacheView({}, {} as unknown as LoadedConfig)
  return command
}

t.test('verify without specs', async t => {
  const command = await verifyCommand(t)
  await t.rejects(
    command({
      positionals: ['verify'],
      values: {},
    } as unknown as LoadedConfig),
    {
      message: 'Must provide specs to verify, or --all',
      cause: { code: 'EUSAGE' },
    },
  )
})

t.test('verify --all', async t => {
  const command = await verifyCommand(t)
  const { cachePath, storeRoot, pkgs, packageInfo } = storeFixture(
    t,
    ['ok', 'edited', 'orphan', 'noindex'],
  )
  const ok = pkg(pkgs, 'ok')
  const edited = pkg(pkgs, 'edited')
  const orphan = pkg(pkgs, 'orphan')
  const noindex = pkg(pkgs, 'noindex')
  // written through a hardlink in some node_modules
  writeFileSync(resolve(edited.entry, 'index.js'), 'x')
  for (const p of [ok, edited])
    writeFileSync(storeCopiedPath(p.entry), '')
  rmSync(resolve(cachePath, orphan.hex))
  writeFileSync(storeIndexPath(noindex.entry), '{}')
  const result = await command({
    positionals: ['verify'],
    values: { all: true },
    options: { packageInfo, storeRoot },
  } as unknown as LoadedConfig)
  t.strictSame(result, {
    checked: 4,
    removed: {
      [edited.hex]: 'modified index.js',
      [orphan.hex]: 'no cached tarball',
      [noindex.hex]: 'no index',
    },
  })
  t.equal(existsSync(ok.entry), true, 'intact entry kept')
  t.equal(existsSync(storeCopiedPath(ok.entry)), true, 'marker kept')
  for (const p of [edited, orphan, noindex]) {
    t.equal(existsSync(p.entry), false)
    t.equal(existsSync(storeIndexPath(p.entry)), false)
    t.equal(existsSync(storeCopiedPath(p.entry)), false)
  }
  const byStr = (a: unknown, b: unknown) =>
    String(a).localeCompare(String(b))
  // named from the sidecar, hex without one
  t.strictSame(
    [...logged].sort(byStr),
    [
      ['-', 'edited@1.0.0', 'modified index.js'],
      ['-', 'orphan@1.0.0', 'no cached tarball'],
      ['-', noindex.hex, 'no index'],
      ['Checked 4 global store entries, removed 3'],
    ].sort(byStr),
  )
})

// the child leaves the entries it explodes gzipped
t.test('verify gzipped cached tarballs', async t => {
  const command = await verifyCommand(t)
  const { cachePath, storeRoot, pkgs, packageInfo } = storeFixture(
    t,
    ['ok', 'edited'],
    true,
  )
  const edited = pkg(pkgs, 'edited')
  t.equal(
    CacheEntry.isGzipEntry(
      readFileSync(resolve(cachePath, edited.hex)),
    ),
    true,
  )
  writeFileSync(resolve(edited.entry, 'index.js'), 'x')
  const result = await command({
    positionals: ['verify'],
    values: { all: true },
    options: { packageInfo, storeRoot },
  } as unknown as LoadedConfig)
  t.strictSame(result, {
    checked: 2,
    removed: { [edited.hex]: 'modified index.js' },
  })
  t.equal(existsSync(pkg(pkgs, 'ok').entry), true)
})

t.test('verify specs', async t => {
  const command = await verifyCommand(t)
  const { storeRoot, pkgs, packageInfo } = storeFixture(t, ['a', 'b'])
  const b = pkg(pkgs, 'b')
  writeFileSync(storeIndexPath(b.entry), '{}')
  const result = await command({
    positionals: ['verify', 'a', 'b', 'missing', 'git'],
    values: {},
    options: { packageInfo, storeRoot },
  } as unknown as LoadedConfig)
  t.strictSame(result, {
    checked: 2,
    removed: { b: 'no index' },
    missing: ['missing', 'git'],
  })
  t.equal(existsSync(pkg(pkgs, 'a').entry), true)
  t.equal(existsSync(b.entry), false)
  t.strictSame(logged, [
    ['Not in the global store:', 'missing'],
    ['Not in the global store:', 'git'],
    ['-', 'b', 'no index'],
    ['Checked 2 global store entries, removed 1'],
  ])
})

t.test('prune-store', async t => {
  const { command, CacheView } = await mockCommand(t)
  new CacheView({}, {} as unknown as LoadedConfig)
  const { storeRoot, pkgs } = storeFixture(t, [
    'used',
    'unused',
    'build',
    'copied',
    'gone',
  ])
  const used = pkg(pkgs, 'used')
  const build = pkg(pkgs, 'build')
  const copied = pkg(pkgs, 'copied')
  const gone = pkg(pkgs, 'gone')
  // copied from (store-linker=copy, other drive): kept
  writeFileSync(storeCopiedPath(copied.entry), '')
  // marked, but its dir is gone
  writeFileSync(storeCopiedPath(gone.entry), '')
  rmSync(gone.entry, { recursive: true })
  // install scripts: may be copied, so kept
  const buildIndex = storeIndexPath(build.entry)
  writeFileSync(
    buildIndex,
    JSON.stringify({
      ...JSON.parse(readFileSync(buildIndex, 'utf8')),
      scripts: true,
    }),
  )
  linkSync(
    resolve(used.entry, 'index.js'),
    resolve(storeRoot, '../linked.js'),
  )
  const orphan = 'c'.repeat(128)
  writeFileSync(resolve(storeRoot, `${orphan}.json`), '{}')
  const marker = 'd'.repeat(128)
  writeFileSync(storeCopiedPath(resolve(storeRoot, marker)), '')
  const result = await command({
    positionals: ['prune-store'],
    options: { storeRoot },
  } as unknown as LoadedConfig)
  t.strictSame(result, {
    checked: 7,
    removed: {
      [pkg(pkgs, 'unused').hex]: 'unused',
      [gone.hex]: 'unused',
      [orphan]: 'unused',
      [marker]: 'unused',
    },
  })
  t.strictSame(
    readdirSync(storeRoot).sort(),
    [
      '.tmp',
      used.hex,
      `${used.hex}.json`,
      build.hex,
      `${build.hex}.json`,
      copied.hex,
      `${copied.hex}.copied`,
      `${copied.hex}.json`,
    ].sort(),
  )
  t.strictSame(logged, [['Removed 4 of 7 global store entries']])

  await command({
    positionals: ['prune-store'],
    options: { storeRoot: resolve(storeRoot, 'nope') },
  } as unknown as LoadedConfig)
  t.strictSame(logged[1], ['Removed 0 of 0 global store entries'])
})

t.test('prune-store: copies stay while copied from', async t => {
  const { command, CacheView } = await mockCommand(t)
  new CacheView({}, {} as unknown as LoadedConfig)
  const { storeRoot, pkgs } = storeFixture(t, [
    'recent',
    'stale',
    'build',
    'oldbuild',
  ])
  const day = 24 * 60 * 60
  const ago = (days: number) => Date.now() / 1000 - days * day
  const recent = pkg(pkgs, 'recent')
  const stale = pkg(pkgs, 'stale')
  const build = pkg(pkgs, 'build')
  const oldbuild = pkg(pkgs, 'oldbuild')
  for (const p of [recent, stale]) {
    writeFileSync(storeCopiedPath(p.entry), '')
  }
  utimesSync(storeCopiedPath(recent.entry), ago(29), ago(29))
  utimesSync(storeCopiedPath(stale.entry), ago(31), ago(31))
  for (const p of [build, oldbuild]) {
    const index = storeIndexPath(p.entry)
    writeFileSync(
      index,
      JSON.stringify({
        ...JSON.parse(readFileSync(index, 'utf8')),
        scripts: true,
      }),
    )
  }
  // never marked: copied from when written, at the latest
  utimesSync(storeIndexPath(oldbuild.entry), ago(40), ago(40))
  // marked: the marker says when
  writeFileSync(storeCopiedPath(build.entry), '')
  utimesSync(storeIndexPath(build.entry), ago(40), ago(40))

  const prune = (...args: string[]) =>
    command({
      positionals: ['prune-store', ...args],
      options: { storeRoot },
    } as unknown as LoadedConfig)

  await t.rejects(prune('not', 'a', 'date'), {
    message: 'Invalid date',
    cause: { code: 'EUSAGE', found: 'not a date' },
  })
  t.strictSame(
    await prune(new Date(ago(50) * 1000).toISOString()),
    { checked: 4, removed: {} },
    'all copied from since then',
  )
  t.strictSame(await prune(), {
    checked: 4,
    removed: { [stale.hex]: 'unused', [oldbuild.hex]: 'unused' },
  })
  t.strictSame(
    readdirSync(storeRoot)
      .filter(n => !n.endsWith('.json') && !n.endsWith('.copied'))
      .sort(),
    ['.tmp', recent.hex, build.hex].sort(),
  )
  t.strictSame(
    await prune(new Date().toISOString()),
    {
      checked: 2,
      removed: { [recent.hex]: 'unused', [build.hex]: 'unused' },
    },
    'none copied from since now',
  )
})

const markdownConf = (positionals: string[], options: unknown) =>
  ({
    positionals,
    options,
    values: { view: 'markdown' },
  }) as unknown as LoadedConfig

t.test('markdown: ls and clean list the keys', async t => {
  const track = drainer(t)
  const dir = createCache(t)
  const { command, views } = await mockCommand(t)
  const options = { cache: dir }
  Object.assign(options, {
    packageInfo: track(new PackageInfoClient(options)),
  })
  const md = async (...positionals: string[]) => {
    const conf = markdownConf(positionals, options)
    return views.markdown(await command(conf), {}, conf) ?? ''
  }

  const ls = await md('ls')
  t.equal(
    ls,
    `3 cache entries\n\n\`\`\`text\n${[headPakukey, pakukey, tgzkey].join('\n')}\n\`\`\``,
  )
  checkMarkdown(t, ls)

  const entries = await md('ls', pakukey, '- nope')
  t.match(
    entries,
    `1 cache entry\nnot found: \`- nope\`\n\n${pakukey}:\n  statusCode: 200\n  headers:\n`,
  )
  checkMarkdown(t, entries)

  const removed = await md('clean')
  t.equal(
    removed,
    `removed 2 cache entries\n\n\`\`\`text\n${headPakukey}\n${pakukey}\n\`\`\``,
  )
  checkMarkdown(t, removed)
  t.equal(await md('clean'), 'removed 0 cache entries')
  t.strictSame(logged, [], 'nothing else written')
})

t.test('markdown: info prints the body size only', async t => {
  erred.length = 0
  const track = drainer(t)
  const dir = createCache(t)
  const { command, views } = await mockCommand(t)
  const options = { cache: dir }
  Object.assign(options, {
    packageInfo: track(new PackageInfoClient(options)),
  })
  const conf = markdownConf(['info', pakukey], options)
  const result = await command(conf)
  const body = JSON.stringify(pakument)
  t.match(result, {
    [pakukey]: { statusCode: 200, bodyBytes: body.length },
  })
  const out = views.markdown(result, {}, conf) ?? ''
  t.match(out, /^1 cache entry\n\n/)
  t.match(out, `\n  bodyBytes: ${body.length}`)
  t.notMatch(out, 'dist-tags')
  checkMarkdown(t, out)

  const missing = markdownConf(['info', 'nope'], options)
  t.equal(
    views.markdown(await command(missing), {}, missing),
    '0 cache entries\nnot found: nope',
  )
  t.strictSame(logged, [], 'nothing on stdout')
  t.strictSame(erred, [], 'nothing on stderr')
})

t.test('markdown: store results and no result', async t => {
  const { views } = await mockCommand(t)
  const conf = markdownConf(['verify'], {})
  t.equal(
    views.markdown(
      { checked: 2, removed: { 'a@1.0.0': 'no cached tarball' } },
      {},
      conf,
    ),
    'checked: 2\nremoved:\n  a@1.0.0: no cached tarball',
  )
  t.equal(
    views.markdown(
      { checked: 0, removed: {}, missing: ['b@1'] },
      {},
      conf,
    ),
    'checked: 0\nremoved: {}\nmissing:\n  b@1',
  )
  t.equal(views.markdown(undefined, {}, conf), undefined)
})

t.test('markdown: a listing over the budget', async t => {
  const track = drainer(t)
  const keys = Array.from(
    { length: 300 },
    (_, i) =>
      `https://registry.npmjs.org/package-${i}/-/package-${i}-1.0.0.tgz`,
  )
  const files: Record<string, Buffer | string> = {}
  for (const key of keys) {
    const hash = createHash('sha512').update(key).digest('hex')
    const entry = new CacheEntry(200, [
      Buffer.from('content-type'),
      Buffer.from('application/octet-stream'),
    ])
    entry.addBody(Buffer.from(key))
    files[hash] = entry.encode()
    files[`${hash}.key`] = key
  }
  const dir = t.testdir({ 'registry-client': files })
  const { command, views, CacheView } = await mockCommand(t)
  const options = { cache: dir }
  Object.assign(options, {
    packageInfo: track(new PackageInfoClient(options)),
  })
  const conf = markdownConf(['ls'], options)
  const out = views.markdown(await command(conf), {}, conf) ?? ''
  t.ok(out.length <= MAX_DOC, 'within the budget')
  checkMarkdown(t, out, { cut: true })
  const [first, note = ''] = out.split('\n')
  t.equal(first, '300 cache entries')
  const [, shown, rest] =
    /^truncated: (\d+) of 300 keys; `([^`]+)` prints every key$/.exec(
      note,
    ) ?? []
  t.ok(Number(shown) > 100 && Number(shown) < 300, 'a cut')

  // the command it names prints every key
  t.equal(rest, 'vlt cache ls --view=human')
  const human = {
    positionals: ['ls'],
    options,
    values: { view: 'human' },
  } as unknown as LoadedConfig
  new CacheView({}, human)
  await command(human)
  t.strictSame(
    logged.map(([k]) => k).sort(),
    [...keys].sort(),
    'every key',
  )
  logged.length = 0

  // removed keys can no longer be listed
  const entry = new CacheEntry(200, []).toJSON()
  const removed =
    views.markdown(
      Object.fromEntries(keys.map(k => [k, entry])),
      {},
      markdownConf(['clean'], {}),
    ) ?? ''
  t.ok(removed.length <= MAX_DOC, 'within the budget')
  t.match(
    removed,
    /^removed 300 cache entries\ntruncated: \d+ of 300 keys; the others were removed too\n\n```text\n/,
  )
})
