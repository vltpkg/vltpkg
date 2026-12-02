import { joinDepIDTuple } from '@vltpkg/dep-id'
import { lockfile } from '@vltpkg/graph'
import {
  closeSync,
  ftruncateSync,
  openSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { inspect } from 'node:util'
import t from 'tap'
import {
  fileSide,
  MAX_LOCKFILE_BYTES,
  worktreeSide,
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
