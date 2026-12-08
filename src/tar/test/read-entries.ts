import { readFileSync, readdirSync, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import t from 'tap'
import { Header, Pax } from 'tar'
import type { HeaderData } from 'tar'
import { brotliCompressSync, gzipSync } from 'node:zlib'
import { findTarDir } from '../src/find-tar-dir.ts'
import {
  decompress,
  decompressSync,
  driveOf,
  entryPath,
  readEntries,
} from '../src/read-entries.ts'
import type { TarEntry } from '../src/read-entries.ts'
import { unpackSync } from '../src/unpack.ts'
import { makeTar } from './fixtures/make-tar.ts'

const pj = JSON.stringify({ name: 'p', version: '1.0.0' })
const pjEntry: (string | HeaderData)[] = [
  { path: 'package/package.json', size: pj.length },
  pj,
]

// path and kind of each entry, in order
const shape = (entries: TarEntry[]) =>
  entries.map(e =>
    e.type === 'file' ?
      `${e.path} ${e.body.toString()}${e.executable ? ' x' : ''}`
    : `${e.path}/`,
  )

// one pax record: the length prefix counts itself
const paxRecord = (kv: string) => {
  const rest = ` ${kv}\n`
  let len = rest.length + 1
  while (String(len).length + rest.length !== len) len++
  return `${len}${rest}`
}

// a raw header block, for fields node-tar's encoder will not write
const rawHeader = (data: HeaderData, edit: (b: Buffer) => void) => {
  const b = Buffer.alloc(512)
  new Header({ type: 'File', ...data }).encode(b, 0)
  edit(b)
  // recompute the checksum over the edited block
  b.fill(0x20, 148, 156)
  let sum = 0
  for (const byte of b) sum += byte
  b.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii')
  return b
}

t.test('files and directories', t => {
  const tar = makeTar([
    { path: 'package/', type: 'Directory' },
    ...pjEntry,
    { path: 'package/lib/', type: 'Directory' },
    { path: 'package/bin/x', size: 1, mode: 0o755 },
    'x',
    // only the world exec bit counts, as in unpack
    { path: 'package/bin/y', size: 1, mode: 0o744 },
    'y',
  ])
  const entries = readEntries(tar)
  t.strictSame(shape(entries), [
    '/',
    `package.json ${pj}`,
    'lib/',
    'bin/x x x',
    'bin/y y',
  ])
  t.strictSame(entries[1], {
    type: 'file',
    path: 'package.json',
    size: pj.length,
    executable: false,
    body: Buffer.from(pj),
  })
  t.strictSame(shape(readEntries(gzipSync(tar))), shape(entries))
  t.strictSame(
    shape(readEntries(brotliCompressSync(tar), { format: 'brotli' })),
    shape(entries),
  )
  t.end()
})

t.test('path rules', t => {
  const read = (chunks: (string | Uint8Array | HeaderData)[]) =>
    shape(readEntries(makeTar(chunks)))

  t.strictSame(
    read([
      { path: 'o-r-abc/package.json', size: 1 },
      'o',
      { path: 'other/x', size: 1 },
      'x',
    ]),
    ['package.json o'],
    'any top folder, set by the first entry',
  )
  t.strictSame(
    read([
      ...pjEntry,
      { path: 'package\\lib\\a.js', size: 1 },
      'a',
      { path: 'package//lib///b.js', size: 1 },
      'b',
    ]),
    [`package.json ${pj}`, 'lib/a.js a', 'lib/b.js b'],
    'backslashes and repeated separators',
  )
  t.strictSame(
    read([
      { path: 'package/a/./b', size: 1 },
      '1',
      { path: 'package/foo/../bar', size: 1 },
      '2',
      { path: 'package/a/b/..', type: 'Directory' },
    ]),
    ['a/b 1', 'bar 2', 'a/'],
    '. and .. resolved',
  )
  t.strictSame(
    read([
      ...pjEntry,
      { path: 'package/../x', size: 1 },
      'x',
      { path: 'package/a/../../x', size: 1 },
      'x',
      { path: 'package/a/../../package/x', size: 1 },
      'x',
      { path: '../x', size: 1 },
      'x',
      { path: 'package/../../escape', type: 'Directory' },
    ]),
    [`package.json ${pj}`],
    'escaping the root',
  )
  t.strictSame(
    read([
      { path: '/etc/passwd', size: 1 },
      'x',
      ...pjEntry,
      { path: '/package/x', size: 1 },
      'x',
    ]),
    [`package.json ${pj}`],
    'absolute paths, which also never set the top folder',
  )
  t.strictSame(
    read([
      ...pjEntry,
      { path: 'package/slinky', linkpath: 'x', type: 'SymbolicLink' },
      { path: 'package/hard', linkpath: 'x', type: 'Link' },
      { path: 'package/fifo', type: 'FIFO' },
      { path: 'package/char', type: 'CharacterDevice' },
    ]),
    [`package.json ${pj}`],
    'links and other types',
  )
  t.strictSame(
    read([{ path: '', size: 1 }, 'x', ...pjEntry]),
    [`package.json ${pj}`],
    'an empty path',
  )
  t.strictSame(
    read([
      new Pax({ path: 'package/' + 'p'.repeat(200) }).encode(),
      { path: 'package/short', size: 1 },
      'p',
      {
        path: '././@LongLink',
        type: 'NextFileHasLongPath',
        size: 208,
      },
      'package/' + 'l'.repeat(200),
      { path: 'package/short2', size: 1 },
      'l',
      new Pax({ dev: 1 }, true).encode(),
      { path: 'package/after-global', size: 1 },
      'g',
    ]),
    [
      'p'.repeat(200) + ' p',
      'l'.repeat(200) + ' l',
      'after-global g',
    ],
    'pax and GNU long names',
  )
  t.strictSame(
    read([
      { path: 'package/x', size: 1 },
      'a',
      { path: 'package/y', size: 1 },
      'y',
      { path: 'package/./x', size: 1 },
      'b',
    ]),
    ['x b', 'y y'],
    'last duplicate wins, in the place of the first',
  )
  t.strictSame(
    read([
      Buffer.from('not a valid tar header, ignore and skip this'),
      ...pjEntry,
    ]),
    [`package.json ${pj}`],
    'bad checksum skipped',
  )
  t.strictSame(
    read([
      { path: 'package/', type: 'Directory' },
      { path: 'package/.', size: 1 },
      'x',
      { path: 'package/a/..', size: 1 },
      'x',
    ]),
    ['/'],
    'a file cannot be the root',
  )
  // on Windows a drive letter is relative to the working drive, and
  // outside the root on any other; elsewhere it is part of the name
  const drive =
    process.platform === 'win32' ? driveOf(process.cwd()) : undefined
  t.strictSame(
    read([
      { path: 'package/c:foo', size: 1 },
      'c',
      { path: 'package/q:bar', size: 1 },
      'q',
    ]),
    drive === undefined ?
      ['c:foo c', 'q:bar q']
    : [
        ...(drive === 'c' ? ['foo c'] : []),
        ...(drive === 'q' ? ['bar q'] : []),
      ],
    'drive letters',
  )
  t.end()
})

t.test('a body may not run into the end of the tarball', t => {
  // 2048 bytes declared, one 512 byte block before the terminator
  const short = makeTar([
    ...pjEntry,
    { path: 'package/short', size: 2048 },
    Buffer.alloc(512, 'x'),
  ])
  const runsPast = {
    message: 'Invalid tarball: entry runs past the end',
    cause: { found: 2048, offset: 1024 },
  }
  t.throws(() => readEntries(short), runsPast)
  t.throws(() => unpackSync(short, t.testdirName), runsPast, 'unpack')
  // a body that ends right where the terminator starts is fine
  const exact = makeTar([
    ...pjEntry,
    { path: 'package/exact', size: 1000 },
    Buffer.alloc(1000, 'x'),
  ])
  // two headers, one body block, two padded body blocks, terminator
  t.equal(exact.length, 512 * 3 + 1024 + 1024)
  t.strictSame(
    readEntries(exact).map(e => e.path),
    ['package.json', 'exact'],
  )
  t.end()
})

t.test('file/directory collision', t => {
  const dir: HeaderData = { path: 'package/a/', type: 'Directory' }
  const file: HeaderData = { path: 'package/a', size: 1 }
  for (const chunks of [
    [file, 'x', dir],
    [dir, file, 'x'],
  ]) {
    t.throws(() => readEntries(makeTar(chunks)), {
      message: 'file/directory collision in tarball',
      cause: { path: 'a' },
    })
  }
  t.end()
})

t.test('path option', t => {
  const tar = makeTar([
    { path: 'o-r-abc/package.json', size: 1 },
    'r',
    { path: 'o-r-abc/pkgs/a/package.json', size: 1 },
    'a',
  ])
  t.strictSame(shape(readEntries(tar, { path: 'pkgs/a' })), [
    'package.json a',
  ])
  t.throws(() => readEntries(tar, { path: 'pkgs/b' }), {
    message: 'path not found in tarball',
    cause: { path: 'pkgs/b' },
  })
  t.end()
})

t.test('headers that tar programs read in different ways', t => {
  t.throws(
    () =>
      readEntries(
        makeTar([{ path: 'package/dir/', size: 1 }, 'x', ...pjEntry]),
      ),
    {
      message:
        'Invalid tarball: entry with a body and a directory name',
      cause: { offset: 0 },
    },
    'a body under a directory name',
  )
  for (const kv of ['size=1', 'path=package/x', 'linkpath=x']) {
    const record = paxRecord(kv)
    t.throws(
      () =>
        readEntries(
          makeTar([
            {
              path: 'pax_global_header',
              type: 'GlobalExtendedHeader',
              size: record.length,
            },
            record,
            ...pjEntry,
          ]),
        ),
      {
        message:
          'Invalid tarball: size or path in a global pax header',
        cause: { offset: 0 },
      },
      kv,
    )
  }
  t.throws(
    () =>
      readEntries(
        makeTar([
          { path: 'PaxHeader/x', type: 'ExtendedHeader', size: 8 },
          'garbage\n',
          ...pjEntry,
        ]),
      ),
    {
      message: 'Invalid tarball: unreadable header',
      cause: { offset: 0, cause: { message: 'invalid PAX record' } },
    },
    'a malformed pax record',
  )
  t.end()
})

t.test('entry sizes that are not safe integers', t => {
  for (const size of ['1.5', '9007199254740993', '1e400']) {
    const record = paxRecord(`size=${size}`)
    const tar = makeTar([
      {
        path: 'PaxHeader/x',
        type: 'ExtendedHeader',
        size: record.length,
      },
      record,
      { path: 'package/x', size: 1 },
      'x',
    ])
    t.throws(
      () => readEntries(tar),
      {
        message: 'Invalid tarball: unreadable header',
        cause: { offset: 0, cause: { message: 'invalid PAX size' } },
      },
      size,
    )
    t.throws(
      () => unpackSync(tar, t.testdirName),
      { message: 'Invalid tarball: unreadable header' },
      `unpack, ${size}`,
    )
  }
  // base-256: 0x80 then 11 bytes, here 2^64
  const huge = rawHeader({ path: 'package/x', size: 1 }, b => {
    b.fill(0, 124, 136)
    b[124] = 0x80
    b[127] = 1
  })
  t.throws(() => readEntries(makeTar([huge, 'x'])), {
    message: 'Invalid tarball: unreadable header',
    cause: { offset: 0 },
  })
  t.end()
})

t.test('limits', t => {
  const tar = makeTar([
    new Pax({ path: 'package/a-long-name' }).encode(),
    { path: 'package/x', size: 1 },
    'x',
    { path: 'package/é', size: 1 },
    'y',
    Buffer.from('bad checksum'),
  ])
  const err = (name: string, found: number, max: number) => ({
    cause: { code: 'ETARLIMIT', name, found, max },
  })
  // every header counts: pax, file, file, bad checksum
  t.equal(readEntries(tar, { maxEntries: 4 }).length, 2)
  t.throws(() => readEntries(tar, { maxEntries: 3 }), {
    message: 'tarball exceeds maximum entries',
    ...err('maxEntries', 4, 3),
  })
  // the paths after the pax header: package/a-long-name, package/é
  t.equal(readEntries(tar, { maxPathBytes: 19 }).length, 2)
  t.throws(() => readEntries(tar, { maxPathBytes: 18 }), {
    message: 'tarball entry path exceeds maximum bytes',
    ...err('maxPathBytes', 19, 18),
  })
  t.equal(readEntries(tar, { maxTotalPathBytes: 29 }).length, 2)
  t.throws(() => readEntries(tar, { maxTotalPathBytes: 28 }), {
    message: 'tarball exceeds maximum total path bytes',
    ...err('maxTotalPathBytes', 29, 28),
  })
  const paxSize = new Pax({ path: 'package/a-long-name' })
    .encode()
    .subarray(0, 512)
  const paxBody = new Header(paxSize).size ?? 0
  t.equal(
    readEntries(tar, { maxExtendedHeaderBytes: paxBody }).length,
    2,
  )
  t.throws(
    () => readEntries(tar, { maxExtendedHeaderBytes: paxBody - 1 }),
    {
      message: 'tarball extended header exceeds maximum bytes',
      ...err('maxExtendedHeaderBytes', paxBody, paxBody - 1),
    },
  )
  const longName = makeTar([
    { path: '././@LongLink', type: 'NextFileHasLongPath', size: 20 },
    'package/' + 'l'.repeat(12),
    { path: 'package/x', size: 1 },
    'x',
  ])
  t.throws(
    () => readEntries(longName, { maxExtendedHeaderBytes: 19 }),
    err('maxExtendedHeaderBytes', 20, 19),
  )

  t.test('maxUnpackedBytes', t => {
    // a gzip bomb: 4 MiB of zeros in a few KiB
    const bomb = gzipSync(
      makeTar([
        { path: 'package/zeros', size: 4 * 1024 * 1024 },
        Buffer.alloc(4 * 1024 * 1024),
      ]),
    )
    t.ok(bomb.length < 8 * 1024, 'compresses well')
    t.throws(
      () => readEntries(bomb, { maxUnpackedBytes: 1024 * 1024 }),
      {
        message: 'tarball exceeds maximum unpacked size',
        cause: {
          code: 'ETARLIMIT',
          name: 'maxUnpackedBytes',
          max: 1024 * 1024,
        },
      },
    )
    // zlib does not say how big it would have been
    const found = (f: () => unknown) => {
      try {
        f()
      } catch (er) {
        return 'found' in ((er as Error).cause as object)
      }
    }
    t.equal(
      found(() =>
        readEntries(bomb, { maxUnpackedBytes: 1024 * 1024 }),
      ),
      false,
      'no found for gzip',
    )
    t.equal(
      found(() =>
        readEntries(brotliCompressSync(tar), {
          format: 'brotli',
          maxUnpackedBytes: 1024,
        }),
      ),
      false,
      'no found for brotli',
    )
    t.throws(
      () =>
        readEntries(brotliCompressSync(tar), {
          format: 'brotli',
          maxUnpackedBytes: 1024,
        }),
      {
        cause: {
          code: 'ETARLIMIT',
          name: 'maxUnpackedBytes',
          max: 1024,
        },
      },
    )
    // a raw tar is held to it too, but only when it is passed in
    t.throws(
      () => readEntries(tar, { maxUnpackedBytes: tar.length - 1 }),
      err('maxUnpackedBytes', tar.length, tar.length - 1),
    )
    t.equal(
      readEntries(tar, { maxUnpackedBytes: tar.length }).length,
      2,
    )
    t.equal(
      readEntries(gzipSync(tar), { maxUnpackedBytes: tar.length })
        .length,
      2,
    )
    t.end()
  })

  t.test('an entry bomb stops at maxEntries', t => {
    const chunks: HeaderData[] = []
    for (let i = 0; i < 10_000; i++) {
      chunks.push({ path: `package/d${i}/`, type: 'Directory' })
    }
    const bomb = gzipSync(makeTar(chunks))
    t.equal(readEntries(bomb).length, 10_000, 'off by default')
    t.throws(() => readEntries(bomb, { maxEntries: 1000 }), {
      message: 'tarball exceeds maximum entries',
      ...err('maxEntries', 1001, 1000),
    })
    t.end()
  })

  t.test('invalid limits', t => {
    for (const bad of [0, -1, 1.5, NaN, Infinity]) {
      t.throws(() => readEntries(tar, { maxEntries: bad }), {
        message: 'invalid tarball limit',
        cause: { code: 'EINVAL', name: 'maxEntries', found: bad },
      })
    }
    t.end()
  })
  t.end()
})

t.test('unpack writes what readEntries reads', t => {
  const tar = makeTar([
    { path: 'package/', type: 'Directory' },
    ...pjEntry,
    { path: 'package/empty/', type: 'Directory' },
    { path: 'package/bin/x', size: 1, mode: 0o755 },
    'x',
    { path: 'package/a/./b', size: 1 },
    '1',
    { path: 'package/a/b', size: 1 },
    '2',
    { path: 'package/../escape', size: 1 },
    'e',
    { path: 'package/slinky', linkpath: 'x', type: 'SymbolicLink' },
    new Pax({ path: 'package/' + 'p'.repeat(150) }).encode(),
    { path: 'package/short', size: 1 },
    'p',
  ])
  const dir = t.testdirName
  unpackSync(tar, dir)
  const written = readdirSync(dir, { recursive: true })
    .map(f => String(f).replace(/\\/g, '/'))
    .sort()
  const entries = readEntries(tar)
  const read = new Set<string>()
  for (const e of entries) {
    if (e.path) read.add(e.path)
    if (e.type === 'file') {
      t.ok(readFileSync(`${dir}/${e.path}`).equals(e.body), e.path)
      if (process.platform !== 'win32') {
        t.equal(
          (statSync(`${dir}/${e.path}`).mode & 0o111) !== 0,
          e.executable,
          `${e.path} mode`,
        )
      }
      // ancestors of a file are written too
      for (
        let p = e.path.slice(0, Math.max(0, e.path.lastIndexOf('/')));
        p;
        p = p.slice(0, Math.max(0, p.lastIndexOf('/')))
      ) {
        read.add(p)
      }
    }
  }
  t.strictSame(written, [...read].sort())
  t.end()
})

t.test('rejects malformed tarballs', t => {
  const tar = makeTar([...pjEntry])
  t.throws(() => readEntries(tar.subarray(0, tar.length - 1024)), {
    message: 'Invalid tarball: not terminated by 1024 null bytes',
  })
  t.throws(() => readEntries(Buffer.alloc(512)), {
    message: 'Invalid tarball: not terminated by 1024 null bytes',
  })
  t.throws(() => readEntries(Buffer.alloc(5)), {
    message: 'Invalid tarball: length not divisible by 512',
  })
  t.end()
})

t.test('decompress', async t => {
  const tar = makeTar([...pjEntry])
  const bomb = gzipSync(Buffer.alloc(2 * 1024 * 1024))
  const brBomb = brotliCompressSync(Buffer.alloc(8 * 1024 * 1024))
  const limit = { message: 'tarball exceeds maximum unpacked size' }
  for (const [name, inflate] of [
    ['async', decompress],
    [
      'sync',
      async (...a: Parameters<typeof decompressSync>) =>
        decompressSync(...a),
    ],
  ] as const) {
    t.test(name, async t => {
      t.ok((await inflate(gzipSync(tar))).equals(tar), 'gzip')
      t.ok(
        (await inflate(brotliCompressSync(tar), 'brotli')).equals(
          tar,
        ),
        'brotli',
      )
      t.equal(await inflate(tar), tar, 'raw is not copied')
      await t.rejects(inflate(bomb), limit, 'gzip ratio')
      await t.rejects(
        inflate(brBomb, 'brotli'),
        limit,
        'brotli ratio',
      )
      await t.rejects(inflate(gzipSync(tar), undefined, 1024), {
        ...limit,
        cause: { code: 'ETARLIMIT', max: 1024 },
      })
      await t.rejects(inflate(tar, undefined, 1024), {
        ...limit,
        cause: { found: tar.length, max: 1024 },
      })
      await t.rejects(
        inflate(Buffer.from([0x1f, 0x8b, 0xff, 0xff, 0xff, 0xff])),
        { message: 'unknown compression method' },
      )
      await t.rejects(inflate(Buffer.from([0x1f, 0x8b])), {
        code: 'Z_BUF_ERROR',
      })
      await t.rejects(inflate(Buffer.from('not brotli'), 'brotli'), {
        code: /^ERR_/,
      })
    })
  }

  t.test('VLT_TAR_MAX_UNPACKED_BYTES', async t => {
    const prev = process.env.VLT_TAR_MAX_UNPACKED_BYTES
    t.teardown(() => {
      if (prev === undefined) {
        delete process.env.VLT_TAR_MAX_UNPACKED_BYTES
      } else {
        process.env.VLT_TAR_MAX_UNPACKED_BYTES = prev
      }
    })
    type Mod = typeof import('../src/read-entries.ts')
    process.env.VLT_TAR_MAX_UNPACKED_BYTES = '1024'
    const capped = await t.mockImport<Mod>('../src/read-entries.ts')
    t.throws(() => capped.decompressSync(gzipSync(tar)), {
      ...limit,
      cause: { max: 1024 },
    })
    // an explicit ceiling replaces it
    t.ok(
      capped
        .decompressSync(gzipSync(tar), undefined, 4096)
        .equals(tar),
    )
    for (const raw of ['nope', '0', '-1']) {
      process.env.VLT_TAR_MAX_UNPACKED_BYTES = raw
      const m = await t.mockImport<Mod>('../src/read-entries.ts')
      t.ok(m.decompressSync(gzipSync(tar)).equals(tar), raw)
    }
  })
})

t.test('driveOf', t => {
  t.equal(driveOf('C:\\Users\\x'), 'c')
  t.equal(driveOf('d:\\'), 'd')
  t.equal(driveOf('\\\\server\\share\\x'), '')
  t.end()
})

t.test('entryPath', t => {
  t.equal(entryPath('a/b/'), 'a/b')
  t.equal(entryPath(''), '')
  t.equal(entryPath('/x'), undefined, 'absolute')
  t.equal(entryPath('c:x'), 'c:x', 'a name off Windows')
  t.equal(entryPath('c:x', 'c'), 'x', 'drive-relative')
  t.equal(entryPath('C:x', 'c'), 'x', 'any case')
  t.equal(entryPath('d:x', 'c'), undefined, 'another drive')
  t.equal(entryPath('c:/x', 'c'), undefined, 'drive root')
  t.equal(entryPath('c:x', ''), undefined, 'target without a drive')
  t.end()
})

// entryPath against the resolve()/relative() check unpack used before
// it, under both path flavors: whatever the old check accepted lands at
// the same relative path, and whatever it refused is undefined.
t.test('entryPath differential vs resolve() impl', t => {
  const old = (
    path: typeof posix,
    entry: string,
    tarDir: string,
    target: string,
  ): string | undefined => {
    const p = entry.replace(/[\\/]+/g, '/')
    if (!p.startsWith(tarDir)) return undefined
    const dest = path.resolve(target, p.slice(tarDir.length))
    const rel = path.relative(target, dest)
    if (
      rel === '..' ||
      rel.startsWith(`..${path.sep}`) ||
      path.isAbsolute(rel)
    ) {
      return undefined
    }
    return rel.replace(/\\/g, '/')
  }
  const next = (entry: string, tarDir: string, drive?: string) => {
    const p = entry.replace(/[\\/]+/g, '/')
    if (!p.startsWith(tarDir)) return undefined
    return entryPath(p.slice(tarDir.length), drive)
  }

  const paths = [
    'package/package.json',
    'package/some/empty/dir',
    '../dots',
    '////package/safe.txt',
    '../etc/passwd',
    'package/../../../etc/passwd',
    'package/foo/../../../../../../tmp/evil',
    '..\\windows\\system32\\config',
    'package/../foobar/forbidden',
    'package/../foo.bar',
    'c:../../../windows/system32/evil.dll',
    'd:..\\..\\important\\file.txt',
    'c:foo/../../../escape.txt',
    'c:\\c:\\d:\\package/safe.txt',
    '../../../tmp/evil-dir',
    'package/../../escape-dir',
    '',
    '.',
    '..',
    'package',
    'package/',
    'package/.',
    'package/..',
    'package/../',
    'package/./',
    'package/./foo',
    'package/foo/.',
    'package/foo/..',
    'package/foo/../bar',
    'package/foo/../../bar',
    'package/a/./b',
    'package/a/b/c/../../d',
    'package/.hidden',
    'package/foo.',
    'package/...',
    'package//foo',
    'package\\\\foo',
    'package/c:foo',
    'package/C:foo',
    'package/c:',
    'package/c:/',
    'package/c:/windows/x',
    'package/c:c:foo',
    'package/c:./x',
    'package/c:foo/../..',
    'package/D:foo',
    'package/d:',
    'package/1:foo',
    'package/:foo',
    'package/a/c:b',
    'package/a:b/c',
    '/package/foo',
    'package/foo\\bar',
    'package/foo/bar/',
    'package/././foo',
    'package/foo/./../bar',
    'package/foo/bar/../..',
    'package/foo/bar/../../..',
    'PACKAGE/foo',
    'foo/bar',
  ]
  const targets: [typeof posix, string, string | undefined][] = [
    [posix, '/tmp/extract-target', undefined],
    [win32, 'C:\\Users\\extract-target', 'c'],
    [win32, 'c:\\Users\\extract-target', 'c'],
    [win32, 'D:\\x', 'd'],
    [win32, '\\\\server\\share\\extract-target', ''],
  ]
  for (const entry of paths) {
    const found = findTarDir(entry)
    const tarDirs = ['package/', ...(found ? [found] : [])]
    for (const [path, target, drive] of targets) {
      for (const tarDir of tarDirs) {
        t.equal(
          next(entry, tarDir, drive),
          old(path, entry, tarDir, target),
          JSON.stringify({ entry, tarDir, target }),
        )
      }
    }
  }
  t.end()
})
