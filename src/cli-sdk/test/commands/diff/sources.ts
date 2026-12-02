import { joinDepIDTuple } from '@vltpkg/dep-id'
import { lockfile } from '@vltpkg/graph'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  closeSync,
  ftruncateSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { inspect } from 'node:util'
import t from 'tap'
import type { Test } from 'tap'
import {
  fileSide,
  MAX_LOCKFILE_BYTES,
  resolveSides,
  sideLabel,
  worktreeSide,
} from '../../../src/commands/diff/sources.ts'
import type {
  Side,
  SourceOptions,
} from '../../../src/commands/diff/sources.ts'

const lock = (
  edges: Record<string, string> = {},
  nodes: Record<string, unknown[]> = {},
  lockfileVersion: unknown = 1,
) => JSON.stringify({ lockfileVersion, options: {}, nodes, edges })

const empty = {
  lockfileVersion: 1,
  options: {},
  nodes: {},
  edges: {},
}

const ws = (path: string) => `workspace~${path.replaceAll('/', '+')}`

t.test('a file side', async t => {
  const dir = t.testdir({
    sub: { 'old.json': lock() },
    'bom.json': `\u{feff}${lock()}`,
  })
  const options = { projectRoot: dir, cwd: resolve(dir, 'sub') }

  const side = fileSide('./old.json', options)
  t.strictSame(
    side.info,
    {
      kind: 'file',
      arg: './old.json',
      path: './old.json',
      absent: false,
    },
    'the path as typed, relative to cwd',
  )
  t.strictSame(side.data, empty)

  const abs = resolve(dir, 'sub/old.json')
  t.equal(fileSide(abs, options).info.path, abs, 'an absolute path')
  t.strictSame(
    fileSide('../bom.json', options).data,
    empty,
    'a byte order mark is left out',
  )

  const none = fileSide('/dev/null', options)
  t.strictSame(none.info, {
    kind: 'file',
    arg: '/dev/null',
    path: '/dev/null',
    absent: true,
  })
  t.strictSame(none.data, empty, 'an absent lockfile is empty')
  t.equal(none.importerManifest('.'), undefined)
})

t.test('the working tree', async t => {
  const dir = t.testdir({
    project: { 'vlt-lock.json': lock() },
    bare: {},
  })
  const projectRoot = resolve(dir, 'project')
  const side = worktreeSide({ projectRoot, cwd: projectRoot })
  t.strictSame(side.info, {
    kind: 'worktree',
    arg: '',
    absent: false,
  })
  t.strictSame(side.data, empty)

  const bare = resolve(dir, 'bare')
  const none = worktreeSide({ projectRoot: bare, cwd: bare })
  t.strictSame(
    none.info,
    { kind: 'worktree', arg: '', absent: true },
    'a project without a lockfile is an absent side',
  )
  t.strictSame(none.data, empty)
})

t.test('importer manifests', async t => {
  const edges = Object.fromEntries(
    [
      'packages/a',
      'packages/odd',
      'packages/dir',
      'packages/big',
      'packages/bad',
      '../outside',
      'linked',
      'C:/x',
      '/abs',
    ].map(path => [`${ws(path)} foo`, 'prod * ~npm~foo@1.0.0']),
  )
  const dir = t.testdir({
    project: {
      'package.json': JSON.stringify({
        name: 'root',
        version: '1.0.0',
      }),
      'vlt-lock.json': lock(edges),
      'other.json': lock(edges),
      packages: {
        a: {
          'package.json': JSON.stringify({
            name: 'a',
            version: '2.0.0',
          }),
        },
        odd: { 'package.json': JSON.stringify({ name: 1 }) },
        dir: { 'package.json': { README: 'not a manifest' } },
        // valid JSON: only its size keeps it from being read
        big: {
          'package.json': JSON.stringify({
            name: 'big',
            pad: 'x'.repeat(4 * 1024 * 1024),
          }),
        },
        bad: { 'package.json': '{ not json' },
      },
    },
    outside: {
      'package.json': JSON.stringify({
        name: 'out',
        version: '1.0.0',
      }),
    },
  })
  const projectRoot = resolve(dir, 'project')
  symlinkSync(
    resolve(dir, 'outside'),
    resolve(projectRoot, 'linked'),
    'junction',
  )
  const options = { projectRoot, cwd: projectRoot }

  for (const [name, side] of [
    ['the working tree', worktreeSide(options)],
    ['./vlt-lock.json', fileSide('./vlt-lock.json', options)],
  ] as const) {
    t.strictSame(
      side.importerManifest('.'),
      { name: 'root', version: '1.0.0' },
      `${name}: the root`,
    )
    t.strictSame(
      side.importerManifest('packages/a'),
      { name: 'a', version: '2.0.0' },
      `${name}: a workspace`,
    )
    t.strictSame(
      side.importerManifest('packages/odd'),
      {},
      `${name}: only string fields`,
    )
    for (const path of [
      'packages/dir',
      'packages/big',
      'packages/bad',
      '../outside',
      'linked',
      'C:/x',
      '/abs',
    ]) {
      t.equal(
        side.importerManifest(path),
        undefined,
        `${name}: ${path}`,
      )
    }
  }
  t.equal(
    fileSide('./other.json', options).importerManifest('.'),
    undefined,
    'another lockfile of the project has no importer manifests',
  )

  writeFileSync(
    resolve(projectRoot, 'vlt-lock.json'),
    JSON.stringify({ ...empty, edges: null }),
  )
  t.equal(
    worktreeSide(options).importerManifest('.'),
    undefined,
    'a lockfile the loader refuses has no importer manifests',
  )
})

t.test('the loader takes a side as it is', async t => {
  const projectRoot = t.testdir({
    'package.json': JSON.stringify({
      name: 'root',
      version: '1.0.0',
    }),
    'vlt-lock.json': lock(
      { [`${ws('packages/w')} foo`]: 'prod ^1.0.0 ~npm~foo@1.0.0' },
      { '~npm~foo@1.0.0': [0, 'foo'] },
    ),
    packages: {
      w: {
        'package.json': JSON.stringify({
          name: 'w-name',
          version: '0.1.0',
        }),
      },
    },
  })
  const { data, importerManifest } = worktreeSide({
    projectRoot,
    cwd: projectRoot,
  })
  const graph = lockfile.loadStandalone(data, {
    projectRoot,
    importerManifest,
  })
  t.equal(graph.mainImporter.name, 'root')
  t.equal(
    graph.nodes.get(joinDepIDTuple(['workspace', 'packages/w']))
      ?.name,
    'w-name',
  )
})

t.test(
  'a side that cannot be read is an error naming it',
  async t => {
    const secret = 'do-not-print-me'
    const installed = (slot: number) => {
      const tuple: unknown[] = [
        0,
        'foo',
        null,
        null,
        null,
        null,
        null,
      ]
      tuple[slot] = slot === 9 ? 2 : { name: 'foo' }
      return lock({}, { '~npm~foo@1.0.0': tuple })
    }
    const dir = t.testdir({
      'dir.json': {},
      'invalid.json': `{ "${secret}": not json`,
      'conflict.json': `<<<<<<< ours\n{ "${secret}": 1 }\n=======\n{}\n>>>>>>> theirs\n`,
      'array.json': '[]',
      'v0.json': lock({}, {}, 0),
      'string.json': lock({}, {}, '1'),
      'none.json': JSON.stringify({
        options: {},
        nodes: {},
        edges: {},
      }),
      'no-nodes.json': JSON.stringify({ lockfileVersion: 1 }),
      'manifest.json': installed(5),
      'raw.json': installed(6),
      'built.json': installed(9),
      project: { 'vlt-lock.json': 'nope' },
    })
    const options = { projectRoot: dir, cwd: dir }
    // the error of a file side, its message and its whole cause
    const fails = (arg: string, message: string, found?: unknown) => {
      let er: unknown
      try {
        fileSide(arg, options)
      } catch (e) {
        er = e
      }
      t.equal((er as Error | undefined)?.message, message, arg)
      t.strictSame(
        (er as Error | undefined)?.cause,
        found === undefined ?
          { code: 'EDIFF' }
        : { code: 'EDIFF', found },
        `${arg}: cause`,
      )
      return er
    }

    fails('./missing.json', 'There is no file at ./missing.json')
    fails(
      './dir.json',
      'The lockfile of ./dir.json is not a regular file: a side is a lockfile',
    )
    // an fs error other than ENOENT, on every platform
    fails(
      './a\u{0}b.json',
      'Could not read the lockfile of ./a\\u{0}b.json',
      'ERR_INVALID_ARG_VALUE',
    )

    // the size is checked before anything is read
    const fd = openSync(resolve(dir, 'big.json'), 'w')
    ftruncateSync(fd, MAX_LOCKFILE_BYTES + 1)
    closeSync(fd)
    fails(
      './big.json',
      'The lockfile of ./big.json is larger than 64 MiB and was not read',
      MAX_LOCKFILE_BYTES + 1,
    )

    for (const arg of ['./invalid.json', './conflict.json']) {
      const er = fails(
        arg,
        `The lockfile of ${arg} is not valid JSON`,
      )
      t.notMatch(
        inspect(er, { depth: Infinity }),
        secret,
        'what the file holds is never quoted',
      )
    }
    fails(
      './array.json',
      'The lockfile of ./array.json is not a JSON object',
    )
    fails(
      './v0.json',
      'The lockfile of ./v0.json has lockfileVersion 0: only version 1 can be compared',
    )
    fails(
      './none.json',
      'The lockfile of ./none.json has no lockfileVersion: only version 1 can be compared',
    )
    fails(
      './string.json',
      'The lockfile of ./string.json has a lockfileVersion that is not a number: only version 1 can be compared',
    )
    for (const arg of [
      './manifest.json',
      './raw.json',
      './built.json',
    ]) {
      fails(
        arg,
        `The lockfile of ${arg} records what is installed (manifests or build state), not what is locked: it cannot be compared`,
      )
    }
    t.strictSame(
      fileSide('./no-nodes.json', options).data,
      { lockfileVersion: 1 },
      'other shapes are left to the loader',
    )

    const project = resolve(dir, 'project')
    t.throws(
      () => worktreeSide({ projectRoot: project, cwd: project }),
      {
        message: 'The lockfile of the working tree is not valid JSON',
        cause: { code: 'EDIFF' },
      },
    )

    const er = fails(
      './\u{202e}nosj.\u{1b}[2J.json',
      'There is no file at ./\\u{202e}nosj.\\u{1b}[2J.json',
    )
    t.notMatch(
      (er as Error).message,
      /[\u{1b}\u{202e}]/u,
      'a path is printed escaped',
    )
  },
)

// git as these tests make it: no user or system config, one author
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'a',
  GIT_AUTHOR_EMAIL: 'a@example.com',
  GIT_COMMITTER_NAME: 'a',
  GIT_COMMITTER_EMAIL: 'a@example.com',
})

const setEnv = (t: Test, name: string, value: string) => {
  const old = process.env[name]
  t.teardown(() => {
    if (old === undefined) delete process.env[name]
    else process.env[name] = old
  })
  process.env[name] = value
}

/** A lockfile of `n` packages: what a side read is its count. */
const L = (n: number) =>
  lock(
    {},
    Object.fromEntries(
      Array.from({ length: n }, (_, i) => [
        `~npm~p${i}@1.0.0`,
        [0, `p${i}`],
      ]),
    ),
  )

const count = ({ info, data }: Side) =>
  info.absent ? 0 : Object.keys(data.nodes).length

const got = async (args: string[], options: SourceOptions) => {
  const { base, head } = await resolveSides(args, options)
  return [count(base), count(head)]
}

/** What `resolveSides` rejects with. */
const rejection = (args: string[], options: SourceOptions) =>
  resolveSides(args, options).then(
    () => {
      throw new Error('resolved')
    },
    (er: unknown) => er as Error & { cause: { found?: unknown } },
  )

const repo = (t: Test, dir = t.testdir()) => {
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  const write = (path: string, text: string | Uint8Array) => {
    mkdirSync(dirname(resolve(dir, path)), { recursive: true })
    writeFileSync(resolve(dir, path), text)
  }
  const commit = (message: string) => {
    git('add', '-A')
    git('commit', '-q', '--allow-empty', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  return {
    dir,
    git,
    write,
    commit,
    options: { projectRoot: dir, cwd: dir },
  }
}

// the first test that runs git: `@vltpkg/git` keeps the path of git
// only once it finds one
t.test('without git', async t => {
  const dir = t.testdir({ 'a.json': L(1), 'b.json': L(2), bin: {} })
  setEnv(t, 'PATH', resolve(dir, 'bin'))
  const options = { projectRoot: dir, cwd: dir }
  await t.rejects(resolveSides(['HEAD~1', './a.json'], options), {
    message:
      "git could not be run to read 'HEAD~1': write both sides as paths to compare files",
    cause: { code: 'EDIFF', found: 'No git binary found in $PATH' },
  })
  await t.rejects(resolveSides([], options), {
    message:
      'git could not be run to read HEAD: write both sides as paths to compare files',
  })
  t.strictSame(await got(['./a.json', './b.json'], options), [1, 2])
  t.strictSame(
    await got(['./a.json'], options),
    [1, 0],
    'the working tree needs no git',
  )
})

t.test('arguments', async t => {
  const options = { projectRoot: t.testdir(), cwd: t.testdirName }
  const usage = async (args: string[], message: string) =>
    t.rejects(
      resolveSides(args, options),
      { message, cause: { code: 'EUSAGE', found: args } },
      args.join(' '),
    )
  await usage(
    ['a', 'b', 'c'],
    'Too many arguments: a lockfile diff has at most two sides',
  )
  const range =
    'A range is the only argument and has two ends: <a>..<b> or <a>...<b>'
  for (const args of [
    ['HEAD~1..HEAD', 'HEAD'],
    ['HEAD', 'HEAD~1...HEAD'],
    ['HEAD....main'],
    ['a..b..c'],
  ]) {
    await usage(args, range)
  }
  // written as a path: a file, never a range or a revision
  for (const arg of [
    './a..b.json',
    '../x',
    '/x/y',
    '.\\x',
    '..\\x',
    '\\x',
    'C:/x',
    'c:\\x',
  ]) {
    await t.rejects(
      resolveSides([arg, '/dev/null'], options),
      { message: `There is no file at ${arg}` },
      arg,
    )
  }
  await t.rejects(resolveSides(['/dev/null', '/dev/null'], options), {
    message:
      'There is no vlt-lock.json on either side: /dev/null and /dev/null',
    cause: { code: 'EDIFF' },
  })
})

t.test('revisions and ranges', async t => {
  const { git, write, commit, options } = repo(t)
  write('vlt-lock.json', L(1))
  const one = commit('lockfile state one')
  write('vlt-lock.json', L(2))
  const two = commit('lockfile state two')
  git('tag', 'light', one)
  git('tag', '-a', '-m', 'annotated', 'annotated', one)
  git('branch', 'release/1.2.json', one)
  git('branch', 'vlt-lock.json', one)
  git('update-ref', 'refs/heads/-dash', one)

  git('checkout', '-q', '--detach', one)
  t.strictSame(await got([], options), [1, 1], 'a detached HEAD')
  git('checkout', '-q', 'main')
  write('vlt-lock.json', L(3))

  const { base, head } = await resolveSides([], options)
  t.strictSame(base.info, {
    kind: 'revision',
    arg: '',
    commit: two,
    absent: false,
  })
  t.strictSame(head.info, {
    kind: 'worktree',
    arg: '',
    absent: false,
  })
  t.equal(sideLabel(base.info), two.slice(0, 12))
  t.equal(sideLabel(head.info), 'the working tree')

  for (const [args, pair] of [
    [[], [2, 3]],
    [['HEAD~1'], [1, 3]],
    [
      ['HEAD~1', 'HEAD'],
      [1, 2],
    ],
    [['HEAD~1..HEAD'], [1, 2]],
    [['HEAD~1..'], [1, 2]],
    [['..HEAD~1'], [2, 1]],
    [['..'], [2, 2]],
    [
      ['light', 'annotated'],
      [1, 1],
    ],
    [
      [one, two.slice(0, 7)],
      [1, 2],
    ],
    [
      [':/state one', ':/state two'],
      [1, 2],
    ],
    [
      ['release/1.2.json', 'vlt-lock.json'],
      [1, 1],
    ],
    [['-dash'], [1, 3]],
  ] as const) {
    t.strictSame(await got([...args], options), pair, args.join(' '))
  }

  const tagged = await resolveSides(['annotated'], options)
  t.equal(
    tagged.base.info.commit,
    one,
    'a tag is peeled to its commit',
  )
  t.equal(
    sideLabel(tagged.base.info),
    `annotated (${one.slice(0, 12)})`,
  )
  const short = await resolveSides([one.slice(0, 7)], options)
  t.equal(sideLabel(short.base.info), one.slice(0, 12))
  const range = await resolveSides(['..HEAD~1'], options)
  t.strictSame(
    [range.base.info.arg, range.head.info.arg],
    ['HEAD', 'HEAD~1'],
    'an empty end is HEAD',
  )
})

t.test('the merge base', async t => {
  const { git, write, commit, options } = repo(t)
  write('vlt-lock.json', L(1))
  const one = commit('one')
  git('checkout', '-q', '-b', 'feat')
  write('vlt-lock.json', L(2))
  const two = commit('two')
  git('checkout', '-q', 'main')
  write('vlt-lock.json', L(3))
  commit('three')
  git('checkout', '-q', '--orphan', 'island')
  const island = commit('island')
  git('checkout', '-q', 'main')

  const { base, head } = await resolveSides(['main...feat'], options)
  t.strictSame(base.info, {
    kind: 'revision',
    arg: 'main...feat',
    commit: one,
    mergeBase: true,
    absent: false,
  })
  t.strictSame(head.info, {
    kind: 'revision',
    arg: 'feat',
    commit: two,
    absent: false,
  })
  t.equal(
    sideLabel(base.info),
    `the merge base of main...feat (${one.slice(0, 12)})`,
  )
  t.strictSame([count(base), count(head)], [1, 2])
  t.strictSame(await got(['...feat'], options), [1, 2])
  t.strictSame(await got(['main...'], options), [3, 3])

  await t.rejects(resolveSides(['main...island'], options), {
    message: "No merge base of 'main' and 'island'",
    cause: { code: 'EDIFF' },
  })
  await t.rejects(
    resolveSides(['mian...HEAD'], options),
    {
      message: /^'mian' is not a revision of this repository$/,
      cause: {
        code: 'EDIFF',
        found: 'fatal: Needed a single revision',
      },
    },
    'an end that is not a revision is named',
  )
  // a ref name can hold a character that reorders text
  git('branch', 'is\u{202e}land', island)
  const er = await rejection(['main...is\u{202e}land'], options)
  t.equal(er.message, "No merge base of 'main' and 'is\\u{202e}land'")
})

t.test('a project below the root of its repository', async t => {
  const { dir, write, commit } = repo(t)
  write('README', 'no project yet')
  const before = commit('before')
  write(
    'apps/web/vlt-lock.json',
    lock({ [`${ws('packages/a')} foo`]: 'prod * ~npm~foo@1.0.0' }),
  )
  write(
    'apps/web/package.json',
    JSON.stringify({ name: 'web', version: '1.0.0' }),
  )
  write(
    'apps/web/packages/a/package.json',
    JSON.stringify({ name: 'a', version: '2.0.0' }),
  )
  commit('web')
  const projectRoot = resolve(dir, 'apps/web')
  const options = { projectRoot, cwd: projectRoot }
  // the manifests are the commit's, not the working tree's
  write(
    'apps/web/package.json',
    JSON.stringify({ name: 'changed', version: '1.0.0' }),
  )

  const { base, head } = await resolveSides([before, 'HEAD'], options)
  t.strictSame(base.info, {
    kind: 'revision',
    arg: before,
    commit: before,
    absent: true,
  })
  t.equal(head.info.absent, false)
  t.strictSame(head.importerManifest('.'), {
    name: 'web',
    version: '1.0.0',
  })
  t.strictSame(head.importerManifest('packages/a'), {
    name: 'a',
    version: '2.0.0',
  })
  const index = await resolveSides([':0', 'HEAD'], options)
  t.strictSame(index.base.importerManifest('packages/a'), {
    name: 'a',
    version: '2.0.0',
  })
  t.strictSame(
    worktreeSide(options).importerManifest('.'),
    { name: 'changed', version: '1.0.0' },
    'the working tree reads them from disk',
  )
})

t.test('importer manifests of a git side', async t => {
  const { write, commit, options } = repo(t)
  const paths = [
    '../outside',
    'packages/aa',
    'packages/big',
    'packages/missing',
    'packages/u',
    // one object per line of what git reads
    'packages/a\nb',
    'packages/zz',
  ]
  write(
    'vlt-lock.json',
    lock(
      Object.fromEntries(
        paths.map(path => [
          `${ws(path)} foo`,
          'prod * ~npm~foo@1.0.0',
        ]),
      ),
    ),
  )
  write('package.json', JSON.stringify({ name: 'root' }))
  write('packages/aa/package.json/README', 'not a manifest')
  write(
    'packages/big/package.json',
    JSON.stringify({ name: 'big', pad: 'x'.repeat(4 * 1024 * 1024) }),
  )
  // longer in bytes than in characters
  const u = JSON.stringify({ name: '\u{fc}n\u{ef}\u{1f4e6}' })
  write('packages/u/package.json', u)
  write(
    'packages/zz/package.json',
    JSON.stringify({ name: 'zz-name' }),
  )
  commit('one')

  const { base } = await resolveSides(['HEAD'], options)
  t.strictSame(base.importerManifest('.'), { name: 'root' })
  t.strictSame(base.importerManifest('packages/u'), {
    name: '\u{fc}n\u{ef}\u{1f4e6}',
  })
  t.strictSame(
    base.importerManifest('packages/zz'),
    { name: 'zz-name' },
    'read past a directory and multi-byte text',
  )
  for (const path of [
    '../outside',
    'packages/aa',
    'packages/big',
    'packages/missing',
    'packages/a\nb',
  ]) {
    t.equal(base.importerManifest(path), undefined, path)
  }

  // bytes that are not UTF-8 lose the place in what git printed
  write(
    'packages/u/package.json',
    Buffer.concat([
      Buffer.from(u.slice(0, -2)),
      Buffer.from([0xff, 0x22, 0x7d]),
    ]),
  )
  commit('two')
  const after = await resolveSides(['HEAD'], options)
  t.strictSame(after.base.importerManifest('.'), { name: 'root' })
  t.equal(after.base.importerManifest('packages/u'), undefined)
  t.equal(
    after.base.importerManifest('packages/zz'),
    undefined,
    'what follows is not guessed',
  )
})

t.test('index stages', async t => {
  const { git, write, commit, options } = repo(t)
  write('vlt-lock.json', L(1))
  commit('one')
  write('vlt-lock.json', L(2))
  git('add', 'vlt-lock.json')
  write('vlt-lock.json', L(3))

  const { base } = await resolveSides([':0'], options)
  t.strictSame(base.info, {
    kind: 'index',
    arg: ':0',
    stage: 0,
    absent: false,
  })
  t.equal(sideLabel(base.info), 'index stage 0')
  t.strictSame(
    await got([':0'], options),
    [2, 3],
    'the index against the working tree',
  )
  t.strictSame(await got(['HEAD', ':0'], options), [1, 2])
  await t.rejects(resolveSides([':2'], options), {
    message: 'vlt-lock.json has no stage 2 entry in the index',
    cause: { code: 'EDIFF' },
  })

  git('rm', '-q', '-f', '--cached', 'vlt-lock.json')
  const removed = await resolveSides([':0'], options)
  t.strictSame(
    removed.base.info,
    { kind: 'index', arg: ':0', stage: 0, absent: true },
    'an index without the lockfile is an absent side',
  )
  t.equal(count(removed.head), 3)
})

t.test('the stages of a merge conflict', async t => {
  const { git, write, commit, options } = repo(t)
  write('vlt-lock.json', L(1))
  commit('base')
  git('checkout', '-q', '-b', 'other')
  write('vlt-lock.json', L(2))
  commit('theirs')
  git('checkout', '-q', 'main')
  write('vlt-lock.json', L(3))
  commit('ours')
  t.throws(() => git('merge', '-q', 'other'), 'a conflict')

  t.strictSame(await got([':2', ':3'], options), [3, 2])
  t.strictSame(await got([':1', ':3'], options), [1, 2])
  await t.rejects(resolveSides([':0'], options), {
    message:
      'vlt-lock.json has no stage 0 entry in the index (it is unmerged: use :2 and :3)',
    cause: { code: 'EDIFF' },
  })
  await t.rejects(resolveSides([':2'], options), {
    message: 'The lockfile of the working tree is not valid JSON',
  })
})

t.test(
  'a sparse checkout reads the working tree from the index',
  async t => {
    const { dir, git, write, commit, options } = repo(t)
    write('vlt-lock.json', L(1))
    commit('one')
    write('vlt-lock.json', L(2))
    git('add', 'vlt-lock.json')
    git('update-index', '--skip-worktree', 'vlt-lock.json')
    rmSync(resolve(dir, 'vlt-lock.json'))

    const { head } = await resolveSides([], options)
    t.strictSame(head.info, {
      kind: 'worktree',
      arg: '',
      absent: false,
    })
    t.equal(count(head), 2)
  },
)

t.test('absent sides', async t => {
  const { dir, write, commit, options } = repo(t)
  write('README', 'no lockfile')
  const none = commit('none')
  write('vlt-lock.json', L(1))
  commit('one')

  const { base } = await resolveSides([none, 'HEAD'], options)
  t.strictSame(base.info, {
    kind: 'revision',
    arg: none,
    commit: none,
    absent: true,
  })
  t.strictSame(base.data, empty, 'an absent lockfile is empty')
  t.strictSame(await got([none], options), [0, 1])

  rmSync(resolve(dir, 'vlt-lock.json'))
  await t.rejects(resolveSides([none], options), {
    message: `There is no vlt-lock.json on either side: ${none.slice(0, 12)} and the working tree`,
    cause: { code: 'EDIFF' },
  })
})

t.test(
  'a revision that is not there is an error naming it',
  async t => {
    const { dir, write, commit, options } = repo(t)
    write('vlt-lock.json', L(1))
    commit('one')
    const fails = async (
      arg: string,
      message: string,
      found?: string,
    ) => {
      const er = await rejection([arg], options)
      t.equal(er.message, message, arg)
      t.match(
        er.cause,
        found === undefined ?
          { code: 'EDIFF' }
        : { code: 'EDIFF', found },
        arg,
      )
    }

    await fails(
      'mian',
      "'mian' is not a revision of this repository",
      'fatal: Needed a single revision',
    )
    writeFileSync(resolve(dir, 'old.json'), L(1))
    await fails(
      'old.json',
      "'old.json' is not a revision of this repository; to read the file, write it as a path: ./old.json",
    )
    await fails('HEAD^{tree}', "'HEAD^{tree}' is not a commit")
    await t.rejects(resolveSides(['HEAD:vlt-lock.json'], options), {
      message:
        "'HEAD:vlt-lock.json' is not a commit: <revision>:<path> is not accepted, the lockfile of a revision is read from its commit",
      cause: { code: 'EUSAGE', found: 'HEAD:vlt-lock.json' },
    })
    await fails(
      'no\u{1b}[31mpe',
      "'no\\u{1b}[31mpe' is not a revision of this repository",
    )

    // a blob that git cannot read
    const blob = execFileSync(
      'git',
      ['rev-parse', 'HEAD:vlt-lock.json'],
      {
        cwd: dir,
        encoding: 'utf8',
      },
    ).trim()
    const object = resolve(
      dir,
      '.git/objects',
      blob.slice(0, 2),
      blob.slice(2),
    )
    chmodSync(object, 0o644)
    rmSync(object)
    await t.rejects(resolveSides(['HEAD'], options), {
      message:
        /^git could not read the lockfile of HEAD \([0-9a-f]{12}\)$/,
      cause: { code: 'EDIFF', found: /^fatal: / },
    })
  },
)

t.test('outside a repository', async t => {
  const dir = t.testdir({ 'a.json': L(1), 'b.json': L(2) })
  setEnv(t, 'GIT_CEILING_DIRECTORIES', dirname(dir))
  const options = { projectRoot: dir, cwd: dir }
  for (const arg of ['HEAD~1', ':0', 'main...feat']) {
    await t.rejects(
      resolveSides([arg], options),
      {
        message: `Not in a git repository, so '${arg}' cannot be read: write both sides as paths to compare files`,
        cause: { code: 'EDIFF' },
      },
      arg,
    )
  }
  t.strictSame(await got(['./a.json', './b.json'], options), [1, 2])
  t.strictSame(
    await got(['./a.json'], options),
    [1, 0],
    'a working tree without a lockfile',
  )
})

t.test('a repository git will not open', async t => {
  const { write, commit, options } = repo(t)
  write('vlt-lock.json', L(1))
  commit('one')
  // how a checkout that belongs to another user looks to git
  setEnv(t, 'GIT_TEST_ASSUME_DIFFERENT_OWNER', '1')
  const er = await rejection(['HEAD'], options)
  t.equal(
    er.message,
    "git could not open the repository of this project to read 'HEAD'",
  )
  t.match(
    (er.cause.found as string[])[0],
    /^fatal: detected dubious ownership/,
  )
})

t.test('a shallow clone', async t => {
  const dir = t.testdir({ origin: {} })
  const origin = repo(t, resolve(dir, 'origin'))
  origin.write('vlt-lock.json', L(1))
  origin.commit('one')
  origin.git('checkout', '-q', '-b', 'feat')
  origin.write('vlt-lock.json', L(2))
  origin.commit('two')
  origin.git('checkout', '-q', 'main')
  origin.write('vlt-lock.json', L(3))
  origin.commit('three')
  origin.git(
    'clone',
    '-q',
    '--depth=1',
    '--no-single-branch',
    pathToFileURL(origin.dir).href,
    resolve(dir, 'clone'),
  )
  const clone = resolve(dir, 'clone')
  const options = { projectRoot: clone, cwd: clone }

  t.strictSame(await got(['HEAD'], options), [3, 3])
  const shallow =
    ' (this is a shallow clone: the history may not have been fetched)'
  await t.rejects(resolveSides(['HEAD~1'], options), {
    message: `'HEAD~1' is not a revision of this repository${shallow}`,
  })
  await t.rejects(resolveSides(['HEAD...origin/feat'], options), {
    message: `No merge base of 'HEAD' and 'origin/feat'${shallow}`,
  })
})

t.test('a partial clone whose remote is gone', async t => {
  const dir = t.testdir({ origin: {} })
  const origin = repo(t, resolve(dir, 'origin'))
  origin.git('config', 'uploadpack.allowFilter', 'true')
  origin.write('vlt-lock.json', L(1))
  origin.commit('one')
  origin.write('vlt-lock.json', L(2))
  origin.commit('two')
  const clone = resolve(dir, 'clone')
  origin.git(
    'clone',
    '-q',
    '--filter=tree:0',
    pathToFileURL(origin.dir).href,
    clone,
  )
  renameSync(origin.dir, resolve(dir, 'gone'))
  const options = { projectRoot: clone, cwd: clone }
  t.strictSame(await got(['HEAD'], options), [2, 2])
  await t.rejects(resolveSides(['HEAD~1'], options), {
    message:
      /^git could not read the lockfile of HEAD~1 \([0-9a-f]{12}\)$/,
    cause: { code: 'EDIFF', found: /^fatal: / },
  })
})

t.test(
  'a tree that git cannot read is not an absent side',
  async t => {
    const { dir, git, write, commit, options } = repo(t)
    write('vlt-lock.json', L(1))
    commit('one')
    write('vlt-lock.json', L(2))
    commit('two')
    const tree = git('rev-parse', 'HEAD~1^{tree}')
    const object = resolve(
      dir,
      '.git/objects',
      tree.slice(0, 2),
      tree.slice(2),
    )
    chmodSync(object, 0o644)
    rmSync(object)
    await t.rejects(resolveSides(['HEAD~1', 'HEAD'], options), {
      message:
        /^git could not read the lockfile of HEAD~1 \([0-9a-f]{12}\)$/,
      cause: { code: 'EDIFF', found: 'fatal: not a tree object' },
    })
  },
)

t.test('a lockfile in git over the cap is not read', async t => {
  const { dir, git, write, commit, options } = repo(t)
  write('vlt-lock.json', L(1))
  commit('one')
  const fd = openSync(resolve(dir, 'vlt-lock.json'), 'w')
  ftruncateSync(fd, MAX_LOCKFILE_BYTES + 1)
  closeSync(fd)
  git('add', 'vlt-lock.json')
  await t.rejects(resolveSides([':0', 'HEAD'], options), {
    message:
      'The lockfile of index stage 0 is larger than 64 MiB and was not read',
    cause: { code: 'EDIFF', found: MAX_LOCKFILE_BYTES + 1 },
  })
})

t.test("git's warnings go to stderr", async t => {
  const { git, write, commit, options } = repo(t)
  write('vlt-lock.json', L(1))
  const one = commit('one')
  write('vlt-lock.json', L(2))
  const two = commit('two')
  const twin = 'tw\u{202e}in'
  git('tag', twin, one)
  git('branch', twin, two)
  const errors = t.capture(console, 'error').args
  const { base } = await resolveSides([twin, 'HEAD'], options)
  t.equal(base.info.commit, one, 'the tag, as git reads it')
  t.strictSame(errors(), [
    ["warning: refname 'tw\\u{202e}in' is ambiguous."],
  ])
})
