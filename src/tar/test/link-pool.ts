import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import * as os from 'node:os'
import { dirname, resolve } from 'node:path'
import * as workerThreads from 'node:worker_threads'
import t from 'tap'
import type { Test } from 'tap'
import * as linkTree from '../src/link-tree.ts'
import { storeCopiedPath } from '../src/store-entry.ts'
import { storeIndexPath, storeLinkInfo } from '../src/store-index.ts'
import type { StoreIndex } from '../src/store-index.ts'
import { unpackToStoreSync } from '../src/unpack.ts'
import { makeTar } from './fixtures/make-tar.ts'

type LinkPoolModule = typeof import('../src/link-pool.ts')
type Files = [path: string, body: string, mode?: number][]

const prevMask = process.umask(0o022)
t.teardown(() => {
  process.umask(prevMask)
})
const isWin = process.platform === 'win32'

// Workers inherit tap's three `--import` loaders and boot in about a
// second each: start them without, as test/placement-pool.ts does.
class LeanWorker extends workerThreads.Worker {
  constructor(
    ...[file, options]: ConstructorParameters<
      typeof workerThreads.Worker
    >
  ) {
    super(file, {
      ...options,
      execArgv: [],
      env: {
        ...process.env,
        NODE_OPTIONS: '--no-warnings --experimental-strip-types',
      },
    })
  }
}

const stub = resolve(
  import.meta.dirname,
  'fixtures/stub-link-worker.ts',
)

// The pool, with the real worker or the stub; `workers` are the threads
// it started
const load = async (
  t: Test,
  mocks: Record<string, unknown> = {},
  worker?: string,
) => {
  const workers: LeanWorker[] = []
  class RecordedWorker extends LeanWorker {
    constructor(...args: ConstructorParameters<typeof LeanWorker>) {
      super(...args)
      workers.push(this)
    }
  }
  const mod = await t.mockImport<LinkPoolModule>(
    '../src/link-pool.ts',
    {
      'node:worker_threads': {
        ...workerThreads,
        Worker: RecordedWorker,
      },
      ...(worker && {
        '../src/link-worker.ts': { __CODE_SPLIT_SCRIPT_NAME: worker },
      }),
      ...mocks,
    },
  )
  return { ...mod, workers }
}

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
]

const big: Files = [['package.json', '{"name":"big"}']]
for (let i = 0; i < 600; i++) {
  const d = String.fromCharCode(97 + (i % 5))
  big.push([`${d}${i % 3 ? '/deep/er' : ''}/f${i}.js`, String(i)])
}

// what the explode child does: write, sidecar, then rename into place
const makeEntry = (
  store: string,
  name: string,
  files = small,
  scripts = false,
) => {
  const entry = resolve(store, name)
  const tmp = resolve(store, '.tmp', name)
  const tar = makeTar(
    files.flatMap(([path, body, mode]) => [
      { path: 'package/' + path, size: body.length, mode },
      body,
    ]),
  )
  const { index } = unpackToStoreSync(tar, tmp)
  writeFileSync(
    storeIndexPath(entry),
    JSON.stringify({ ...index, scripts }),
  )
  renameSync(tmp, entry)
  return { entry, index: { ...index, scripts } }
}

// the same files, contents, modes and links as the inline twin
const sameTree = (
  t: Test,
  index: StoreIndex,
  target: string,
  twin: string,
) => {
  for (const [p] of index.files) {
    const a = statSync(resolve(target, p))
    const b = statSync(resolve(twin, p))
    t.equal(a.size, b.size, p)
    t.equal(a.nlink, b.nlink, `${p} nlink`)
    if (!isWin) t.equal(a.mode, b.mode, `${p} mode`)
    t.equal(
      readFileSync(resolve(target, p), 'utf8'),
      readFileSync(resolve(twin, p), 'utf8'),
    )
  }
  t.strictSame(
    readdirSync(dirname(target)).filter(n => n.startsWith('.')),
    [],
    'no tmp left',
  )
}

t.test('linkThreads is min(3, cores - 1)', async t => {
  let cores = 0
  const { LinkPool, linkThreads } = await load(t, {
    'node:os': { ...os, availableParallelism: () => cores },
  })
  for (const [n, threads] of [
    [8, 3],
    [4, 3],
    [3, 2],
    [2, 1],
    [1, 0],
  ]) {
    cores = n!
    t.equal(linkThreads(), threads, `${n} cores`)
  }
  const pool = new LinkPool()
  pool.warm(1e6)
  t.equal(pool.workerCount, 0, 'one core: inline')
})

t.test('warm starts the workers once; none when closed', async t => {
  const { LinkPool, workers } = await load(t)
  const pool = new LinkPool(2)
  t.teardown(() => pool.close())
  pool.warm(224)
  t.equal(pool.workerCount, 0, 'two workers need 225 links')
  pool.warm(225)
  pool.warm(225)
  t.equal(pool.workerCount, 2)
  t.equal(workers.length, 2)
  const closed = new LinkPool(2)
  await closed.close()
  closed.warm(450)
  t.equal(closed.workerCount, 0)
  t.equal(workers.length, 2, 'none started once closed')
})

t.test('warmed: trees and replies match inline', async t => {
  const d = t.testdir({ store: {}, a: {}, b: {} })
  const store = resolve(d, 'store')
  const { LinkPool } = await load(t)
  const pool = new LinkPool(2)
  t.teardown(() => pool.close())
  pool.warm(450)
  const cases = [
    { name: 'small', ...makeEntry(store, 'small'), copy: false },
    { name: 'big', ...makeEntry(store, 'big', big), copy: false },
    { name: 'copy', ...makeEntry(store, 'copy'), copy: true },
    {
      name: 'scripts',
      ...makeEntry(store, 'scripts', small, true),
      copy: false,
    },
  ]
  const infos = await Promise.all(
    cases.map(({ name, entry, copy }) =>
      pool.link(entry, resolve(d, 'a/nm', name), copy),
    ),
  )
  for (const { name, entry, index, copy } of cases) {
    t.equal(
      existsSync(storeCopiedPath(entry)),
      copy || index.scripts,
      `${name}: marked copied`,
    )
  }
  for (const [i, { name, entry, index, copy }] of cases.entries()) {
    const target = resolve(d, 'a/nm', name)
    const twin = resolve(d, 'b/nm', name)
    const inline = linkTree.linkFromStore(entry, twin, { copy })
    t.ok(inline)
    if (!inline) continue
    t.strictSame(infos[i], storeLinkInfo(inline.how, index), name)
    sameTree(t, index, target, twin)
  }
  t.equal(
    await pool.link(resolve(store, 'missing'), resolve(d, 'a/nm/m')),
    false,
    'a miss',
  )
})

t.test('a bail is redone inline', async t => {
  const d = t.testdir({ store: {} })
  const store = resolve(d, 'store')
  const { LinkPool } = await load(t, {}, stub)
  const pool = new LinkPool(2)
  t.teardown(() => pool.close())
  pool.warm(450)
  const { entry, index } = makeEntry(store, 'e')
  for (const how of ['bail', 'bail-part', 'bail-finish']) {
    const target = resolve(d, 'nm', how)
    t.strictSame(
      await pool.link(entry, target),
      storeLinkInfo('link', index),
      how,
    )
    t.equal(statSync(resolve(target, 'package.json')).nlink > 1, true)
  }
})

t.test("a lost worker's job is redone inline", async t => {
  const d = t.testdir({ store: {} })
  const store = resolve(d, 'store')
  const { entry, index } = makeEntry(store, 'e')
  const info = storeLinkInfo('link', index)

  t.test('one of two: the other carries on', async t => {
    const { LinkPool } = await load(t, {}, stub)
    const pool = new LinkPool(2)
    t.teardown(() => pool.close())
    pool.warm(450)
    t.strictSame(
      await Promise.all([
        pool.link(entry, resolve(d, 'nm1/crash')),
        pool.link(entry, resolve(d, 'nm1/exit')),
      ]),
      [info, info],
    )
    t.equal(pool.workerCount, 0)
    t.strictSame(
      await pool.link(entry, resolve(d, 'nm1/other')),
      info,
      'none left: inline',
    )
  })

  t.test('the last one: its queue too', async t => {
    const { LinkPool } = await load(t, {}, stub)
    const pool = new LinkPool(1)
    t.teardown(() => pool.close())
    pool.warm(450)
    t.strictSame(
      await Promise.all([
        pool.link(entry, resolve(d, 'nm2/crash')),
        pool.link(entry, resolve(d, 'nm2/queued')),
      ]),
      [info, info],
    )
  })

  t.test('between a split and its parts', async t => {
    const { LinkPool, workers } = await load(t, {}, stub)
    const pool = new LinkPool(1)
    t.teardown(() => pool.close())
    pool.warm(450)
    const [w] = workers
    if (!w) throw new Error('no worker')
    t.teardown(() => w.terminate())
    // after the pool takes the split, before it posts the parts
    w.on('message', () => w.emit('exit', 1))
    t.strictSame(
      await pool.link(entry, resolve(d, 'nm3/split')),
      info,
    )
  })

  t.test('lost while idle', async t => {
    process.env.STUB_LINK_WORKER_BOOT = 'exit'
    t.teardown(() => delete process.env.STUB_LINK_WORKER_BOOT)
    const { LinkPool, workers } = await load(t, {}, stub)
    const pool = new LinkPool(1)
    t.teardown(() => pool.close())
    pool.warm(450)
    const [w] = workers
    if (!w) throw new Error('no worker')
    // an idle worker is unref'd: keep the test alive until it exits
    w.ref()
    await new Promise(r => w.once('exit', r))
    t.equal(pool.workerCount, 0)
    t.strictSame(await pool.link(entry, resolve(d, 'nm4/x')), info)
  })
})

t.test('inline errors keep their code', async t => {
  const d = t.testdir({ store: {}, nm: 'a file' })
  const { entry } = makeEntry(resolve(d, 'store'), 'e')
  const { rimraf, rimrafSync } = await import('rimraf')
  let calls = 0
  const { LinkPool } = await load(t, {
    // the first removal, of the worker's tmp, fails too: still the
    // inline error is the one reported
    rimraf: {
      rimraf,
      rimrafSync: (p: string) => {
        if (!calls++)
          throw Object.assign(new Error('busy'), { code: 'EBUSY' })
        return rimrafSync(p)
      },
    },
  })
  const pool = new LinkPool(1)
  t.teardown(() => pool.close())
  pool.warm(450)
  // mkdir under a file
  await t.rejects(pool.link(entry, resolve(d, 'nm/x')), {
    code: isWin ? 'ENOENT' : 'ENOTDIR',
  })
})

t.test('after a downgrade, jobs are copies', async t => {
  const d = t.testdir({ store: {} })
  const { entry, index } = makeEntry(resolve(d, 'store'), 'e')
  const { LinkPool } = await load(t, {
    '../src/link-tree.ts': {
      ...linkTree,
      linksDowngraded: () => true,
    },
  })
  const pool = new LinkPool(1)
  t.teardown(() => pool.close())
  pool.warm(450)
  const target = resolve(d, 'nm/x')
  t.strictSame(
    await pool.link(entry, target),
    storeLinkInfo('copy', index),
  )
  t.equal(statSync(resolve(target, 'package.json')).nlink, 1)
})

t.test('close rejects held jobs', async t => {
  const d = t.testdir({ store: {} })
  const { entry, index } = makeEntry(resolve(d, 'store'), 'e')
  const { LinkPool, workers } = await load(t, {}, stub)
  const pool = new LinkPool(2)
  pool.warm(450)
  // two hold a worker each, the third queues
  const settled = Promise.all(
    ['a', 'b', 'c'].map(n =>
      t.rejects(pool.link(entry, resolve(d, n, 'hang')), {
        message: 'link pool closed',
      }),
    ),
  )
  const closed = pool.close()
  // a reply delivered while close() terminates the worker is ignored
  for (const w of workers) w.emit('message', { result: false })
  await closed
  await settled
  await pool.close()
  t.strictSame(
    await pool.link(entry, resolve(d, 'nm/late')),
    storeLinkInfo('link', index),
    'closed: inline',
  )
})

t.test('a worker that fails to start', async t => {
  const d = t.testdir({ store: {} })
  const { entry, index } = makeEntry(resolve(d, 'store'), 'e')
  let n = 0
  const { LinkPool } = await load(t, {
    'node:worker_threads': {
      ...workerThreads,
      Worker: class extends LeanWorker {
        constructor(
          ...args: ConstructorParameters<typeof LeanWorker>
        ) {
          if (++n > 1) throw new Error('out of threads')
          super(...args)
        }
      },
    },
  })
  const pool = new LinkPool(3)
  t.teardown(() => pool.close())
  pool.warm(450)
  t.equal(pool.workerCount, 1, 'keeps the one that started')
  mkdirSync(resolve(d, 'nm'))
  t.strictSame(
    await pool.link(entry, resolve(d, 'nm/x')),
    storeLinkInfo('link', index),
  )
})
