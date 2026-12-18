import { EventEmitter } from 'node:events'
import * as FS from 'node:fs'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, posix, relative, resolve, win32 } from 'node:path'
import t from 'tap'
import type { Test } from 'tap'
import type {
  LinkJob,
  LinkJobBase,
  LinkReply,
} from '../src/link-worker.ts'
import { storeIndexPath, storeLinkInfo } from '../src/store-index.ts'
import type { StoreIndex } from '../src/store-index.ts'
import { unpackToStoreSync } from '../src/unpack.ts'
import { makeTar } from './fixtures/make-tar.ts'

type LinkWorker = typeof import('../src/link-worker.ts')
type Files = [path: string, body: string, mode?: number][]

// every instance comes from t.mockImport, as the one the worker
// listener test needs does: tap's mocked copies of a module do not
// merge their top-level coverage with a plain import's
const { handleJob } = await t.mockImport<LinkWorker>(
  '../src/link-worker.ts',
)

const prevMask = process.umask(0o022)
t.teardown(() => {
  process.umask(prevMask)
})
const isWin = process.platform === 'win32'

const small: Files = [
  [
    'package.json',
    JSON.stringify({
      name: 'pkg',
      version: '1.0.0',
      bin: 'bin/cli.js',
    }),
  ],
  ['index.js', 'index'],
  ['bin/cli.js', 'cli'],
  ['lib/deep/b.js', 'b', 0o755],
  // sorts after package.json, so its deferral is observable
  ['readme.md', 'rm'],
]

// what the explode child does: write, sidecar, then rename into place
const makeEntry = (t: Test, files = small) => {
  const store = t.testdir({ store: {} }) + '/store'
  const entry = resolve(store, 'abc')
  const tmp = resolve(store, '.tmp/abc.1')
  const tar = makeTar(
    files.flatMap(([path, body, mode]) => [
      { path: 'package/' + path, size: body.length, mode },
      body,
    ]),
  )
  const { index } = unpackToStoreSync(tar, tmp)
  writeFileSync(storeIndexPath(entry), JSON.stringify(index))
  renameSync(tmp, entry)
  const target = resolve(
    store,
    '../project/node_modules/.vlt/x/node_modules/pkg',
  )
  const job: LinkJobBase = {
    storeEntry: entry,
    target,
    tmp: resolve(dirname(target), '.pkg.tmp'),
    copy: false,
  }
  return { entry, index, target, job }
}

const run = (h: LinkWorker['handleJob'], job: LinkJob) => {
  const replies: LinkReply[] = []
  h({ postMessage: r => void replies.push(r) }, job)
  return replies[0]
}

// each linked file, as its '/'-path in the entry
const recordLinks = async (
  t: Test,
  entry: string,
  onLink: (p: string) => void,
) =>
  t.mockImport<LinkWorker>('../src/link-worker.ts', {
    'node:fs': t.createMock(FS, {
      linkSync: (src: FS.PathLike, dst: FS.PathLike) => {
        onLink(relative(entry, String(src)).replaceAll('\\', '/'))
        FS.linkSync(src, dst)
      },
    }),
  })

const checkTree = (
  t: Test,
  entry: string,
  index: StoreIndex,
  target: string,
  nlink: number,
) => {
  for (const [p, size] of index.files) {
    const s = statSync(resolve(entry, p))
    const l = statSync(resolve(target, p))
    t.equal(l.size, size, p)
    t.equal(l.nlink, nlink, `${p} nlink`)
    t.equal(
      readFileSync(resolve(target, p), 'utf8'),
      readFileSync(resolve(entry, p), 'utf8'),
    )
    if (!isWin) t.equal(l.mode & 0o777, s.mode & 0o777, `${p} mode`)
  }
  t.strictSame(readdirSync(dirname(target)), ['pkg'], 'no tmp left')
}

t.test(
  'a small package is placed whole, package.json last',
  async t => {
    const { entry, index, target, job } = makeEntry(t)
    const order: string[] = []
    const { handleJob } = await recordLinks(t, entry, p =>
      order.push(p),
    )
    t.strictSame(run(handleJob, { ...job, kind: 'link', parts: 3 }), {
      result: storeLinkInfo('link', index),
    })
    t.equal(order.length, index.files.length)
    t.equal(order.at(-1), 'package.json')
    // its parent did not exist
    checkTree(t, entry, index, target, 2)
  },
)

t.test('copy jobs copy, keeping exec bits', async t => {
  const { entry, index, target, job } = makeEntry(t)
  mkdirSync(dirname(target), { recursive: true })
  t.strictSame(
    run(handleJob, { ...job, copy: true, kind: 'link', parts: 1 }),
    { result: storeLinkInfo('copy', index) },
  )
  checkTree(t, entry, index, target, 1)
  if (!isWin) {
    t.equal(
      statSync(resolve(target, 'bin/cli.js')).mode & 0o111,
      0o111,
    )
  }
})

t.test('misses: no sidecar, symlinked parent', async t => {
  const { entry, target, job } = makeEntry(t)
  t.strictSame(
    run(handleJob, {
      ...job,
      storeEntry: entry + '-gone',
      kind: 'link',
      parts: 1,
    }),
    { result: false },
  )
  const real = resolve(dirname(dirname(target)), 'real')
  mkdirSync(real, { recursive: true })
  symlinkSync(real, dirname(target), 'junction')
  t.strictSame(run(handleJob, { ...job, kind: 'link', parts: 1 }), {
    result: false,
  })
  t.strictSame(readdirSync(real), [], 'nothing placed')
})

t.test(
  'above 500 files: split, parts by directory, then finish',
  async t => {
    const files: Files = [
      ['package.json', '{"name":"big"}'],
      ['z.js', 'z'],
    ]
    for (let i = 0; i < 600; i++) {
      const d = String.fromCharCode(97 + (i % 6))
      files.push([`${d}${i % 4 ? '/x' : ''}/f${i}.js`, String(i)])
      // sorts after d/x/*: d's files are not contiguous
      if (i < 6) files.push([`${d}/y.js`, 'y'])
    }
    const { entry, index, target, job } = makeEntry(t, files)
    const parts = 3
    const placed = new Map<string, number>()
    let current = -1
    const { handleJob } = await recordLinks(t, entry, p => {
      t.notOk(placed.has(p), `${p} placed once`)
      placed.set(p, current)
    })
    const pj = index.files.find(f => f[0] === 'package.json')
    t.strictSame(run(handleJob, { ...job, kind: 'link', parts }), {
      split: { info: storeLinkInfo('link', index), pj },
    })
    t.equal(placed.size, 0, 'directories only')
    t.equal(readdirSync(job.tmp).length, 6)
    for (current = 0; current < parts; current++) {
      t.strictSame(
        run(handleJob, {
          ...job,
          kind: 'part',
          part: current,
          parts,
        }),
        { done: true },
      )
    }
    t.equal(placed.size, index.files.length - 1)
    t.notOk(placed.has('package.json'), 'not in any part')
    const dirParts = new Map<string, Set<number>>()
    for (const [p, part] of placed) {
      const d = posix.dirname(p)
      dirParts.set(d, (dirParts.get(d) ?? new Set()).add(part))
    }
    for (const [d, s] of dirParts)
      t.equal(s.size, 1, `${d}: one part`)
    t.equal(new Set(placed.values()).size, parts, 'every part works')
    t.equal(existsSync(target), false, 'not in place before finish')
    t.strictSame(run(handleJob, { ...job, kind: 'finish', pj }), {
      done: true,
    })
    checkTree(t, entry, index, target, 2)
  },
)

t.test('anything unexpected bails', async t => {
  t.test('source gone', async t => {
    const { entry, job } = makeEntry(t)
    rmSync(resolve(entry, 'index.js'))
    t.strictSame(run(handleJob, { ...job, kind: 'link', parts: 1 }), {
      bail: true,
    })
  })
  t.test('target in the way', async t => {
    const { target, job } = makeEntry(t)
    mkdirSync(resolve(target, 'other'), { recursive: true })
    t.strictSame(run(handleJob, { ...job, kind: 'link', parts: 1 }), {
      bail: true,
    })
    t.strictSame(readdirSync(target), ['other'], 'left alone')
  })
  t.test('EEXIST', async t => {
    const { job } = makeEntry(t)
    mkdirSync(job.tmp, { recursive: true })
    t.strictSame(run(handleJob, { ...job, kind: 'link', parts: 1 }), {
      bail: true,
    })
  })
  t.test('a part whose sidecar is gone', async t => {
    const { entry, job } = makeEntry(t)
    rmSync(storeIndexPath(entry))
    t.strictSame(
      run(handleJob, { ...job, kind: 'part', part: 0, parts: 2 }),
      { bail: true },
    )
  })
  t.test('VLT_STORE_VERIFY=1: package.json size', async t => {
    process.env.VLT_STORE_VERIFY = '1'
    t.teardown(() => {
      delete process.env.VLT_STORE_VERIFY
    })
    const { handleJob } = await t.mockImport<LinkWorker>(
      '../src/link-worker.ts',
    )
    const { entry, index, target, job } = makeEntry(t)
    t.strictSame(run(handleJob, { ...job, kind: 'link', parts: 1 }), {
      result: storeLinkInfo('link', index),
    })
    writeFileSync(
      storeIndexPath(entry),
      JSON.stringify({
        ...index,
        files: index.files.map(f =>
          f[0] === 'package.json' ? [f[0], 1, f[2]] : f,
        ),
      }),
    )
    const other = { ...job, target: target + '-other' }
    t.strictSame(
      run(handleJob, { ...other, kind: 'link', parts: 1 }),
      {
        bail: true,
      },
    )
  })
})

t.test('finish with no package.json renames', async t => {
  const { target, job } = makeEntry(t)
  mkdirSync(job.tmp, { recursive: true })
  t.strictSame(run(handleJob, { ...job, kind: 'finish' }), {
    done: true,
  })
  t.strictSame(readdirSync(target), [])
})

// both mappers run on every platform: CI coverage is per-OS
for (const path of [win32, posix]) {
  t.test(
    `${path === win32 ? 'windows' : 'posix'} separators`,
    async t => {
      const index: StoreIndex = {
        v: 1,
        files: [
          ['lib/a.js', 1, 0],
          ['package.json', 2, 0],
        ],
        dirs: ['lib'],
        scripts: false,
      }
      const calls: string[][] = []
      const { handleJob } = await t.mockImport<LinkWorker>(
        '../src/link-worker.ts',
        {
          'node:path': path,
          'node:fs': t.createMock(FS, {
            readFileSync: () => JSON.stringify(index),
            lstatSync: () => ({ isSymbolicLink: () => false }),
            mkdirSync: (p: string) => {
              calls.push(['mkdir', p])
            },
            linkSync: (a: string, b: string) => {
              calls.push(['link', a, b])
            },
            renameSync: (a: string, b: string) => {
              calls.push(['rename', a, b])
            },
          }),
        },
      )
      const s = path.sep
      const root = path === win32 ? 'C:' : ''
      const target = [root, 'proj', 'node_modules', 'pkg'].join(s)
      const tmp = [root, 'proj', 'node_modules', '.pkg.1'].join(s)
      const entry = [root, 'store', 'v1', 'abc'].join(s)
      const job = { storeEntry: entry, target, tmp, copy: false }
      t.strictSame(
        run(handleJob, { ...job, kind: 'link', parts: 1 }),
        {
          result: storeLinkInfo('link', index),
        },
      )
      t.strictSame(calls, [
        ['mkdir', tmp],
        ['mkdir', tmp + s + 'lib'],
        [
          'link',
          [entry, 'lib', 'a.js'].join(s),
          [tmp, 'lib', 'a.js'].join(s),
        ],
        [
          'link',
          entry + s + 'package.json',
          tmp + s + 'package.json',
        ],
        ['rename', tmp, target],
      ])
    },
  )
}

t.test('listens when run as a worker', async t => {
  const replies: LinkReply[] = []
  const port = Object.assign(new EventEmitter(), {
    postMessage: (r: LinkReply) => void replies.push(r),
  })
  await t.mockImport<LinkWorker>('../src/link-worker.ts', {
    'node:worker_threads': { isMainThread: false, parentPort: port },
  })
  const d = t.testdir()
  port.emit('message', {
    kind: 'link',
    storeEntry: d + '/none',
    target: d + '/nm/x',
    tmp: d + '/nm/.x.1',
    copy: false,
    parts: 1,
  } satisfies LinkJob)
  t.strictSame(replies, [{ result: false }])
})
