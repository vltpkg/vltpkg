import assert from 'node:assert'
import type { SpawnOptions } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import * as fsPromisesOrig from 'node:fs/promises'
import t from 'tap'
import type { Test } from 'tap'

const mockRollbackRemove = async (
  t: Test,
  { testdir }: { testdir: Parameters<Test['testdir']>[0] },
) => {
  type MockSpawn = {
    cmd: string
    args: string[]
    options: SpawnOptions
    reffed: boolean
    unref: () => any
  }

  let mockedSpawn: MockSpawn | null = null

  const mockSpawn = (
    cmd: string,
    args: string[],
    options: SpawnOptions,
  ): MockSpawn => {
    const cp = {
      cmd,
      args,
      options,
      reffed: true,
      unref: () => (cp.reffed = false),
    }
    mockedSpawn = cp
    return cp
  }

  const { RollbackRemove } = await t.mockImport<
    typeof import('../src/index.ts')
  >('../src/index.ts', {
    child_process: {
      spawn: mockSpawn,
    },
  })

  t.chdir(t.testdir(testdir))

  return {
    remover: new RollbackRemove(),
    hasSpawned: () => mockedSpawn !== null,
    getSpawn: () => {
      assert(mockedSpawn)
      return mockedSpawn
    },
  }
}

t.test('delete some stuff', async t => {
  const { remover, getSpawn, hasSpawned } = await mockRollbackRemove(
    t,
    {
      testdir: {
        a: {
          b: '',
          c: '',
        },
        d: {
          e: '',
          f: '',
        },
      },
    },
  )

  // no-op if nothing has been removed
  remover.confirm()
  t.strictSame(hasSpawned(), false)

  await remover.rm('a/b')
  await remover.rm('a/b')
  await remover.rm('d')
  await remover.rm('noent')
  t.matchOnly(
    new Set(readdirSync('a')),
    new Set([/^\.VLT\.DELETE\.[0-9]+\.b$/, 'c']),
  )
  t.matchOnly(
    new Set(readdirSync(t.testdirName)),
    new Set([/^\.VLT\.DELETE\.[0-9]+\.d$/, 'a']),
  )

  remover.confirm()
  t.matchStrict(getSpawn(), {
    cmd: process.execPath,
    args: [/[\\/]remove\.ts$/, /^a[\\/]\.VLT\.DELETE\.[0-9]+$/],
    options: { detached: true, stdio: 'ignore' },
    reffed: false,
  })
  t.matchStrict(
    readFileSync(getSpawn().args[1]!, 'utf8').split('\0'),
    [
      /^a[\\/]\.VLT\.DELETE\.[0-9]+\.b$/,
      /^.[\\/]\.VLT\.DELETE\.[0-9]+\.d$/,
    ],
  )
})

t.test(
  'writes the list beside the shallowest parked entry',
  async t => {
    const { remover, getSpawn } = await mockRollbackRemove(t, {
      testdir: { x: { y: { z: '' } } },
    })

    await remover.rm('x/y/z')
    await remover.rm('x/y')
    remover.confirm()
    const list = getSpawn().args[1]!
    t.match(list, /^x[\\/]\.VLT\.DELETE\.[0-9]+$/)
    t.matchStrict(readFileSync(list, 'utf8').split('\0'), [
      /^x[\\/]y[\\/]\.VLT\.DELETE\.[0-9]+\.z$/,
      /^x[\\/]\.VLT\.DELETE\.[0-9]+\.y$/,
    ])
  },
)

t.test('do not delete some stuff', async t => {
  const { remover, hasSpawned } = await mockRollbackRemove(t, {
    testdir: {
      a: {
        b: '',
        c: '',
      },
      d: {
        e: '',
        f: '',
      },
    },
  })

  // no-op if nothing has been removed
  remover.confirm()
  t.strictSame(hasSpawned(), false)

  await remover.rm('a/b')
  await remover.rm('d')
  await remover.rm('noent')
  t.matchOnly(
    new Set(readdirSync('a')),
    new Set([/^\.VLT\.DELETE\.[0-9]+\.b$/, 'c']),
  )
  t.matchOnly(
    new Set(readdirSync(t.testdirName)),
    new Set([/^\.VLT\.DELETE\.[0-9]+\.d$/, 'a']),
  )

  await remover.rollback()
  t.strictSame(hasSpawned(), false)
  t.strictSame(new Set(readdirSync('a')), new Set(['b', 'c']))
  t.strictSame(
    new Set(readdirSync(t.testdirName)),
    new Set(['d', 'a']),
  )
})

t.test('deno', async t => {
  t.intercept(
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
    globalThis as typeof globalThis & { Deno?: any },
    'Deno',
    {
      value: {},
    },
  )

  t.intercept(process, 'platform', { value: 'linux' })

  const { remover, getSpawn } = await mockRollbackRemove(t, {
    testdir: {
      a: {
        b: '',
      },
    },
  })

  await remover.rm('a/b')

  remover.confirm()

  t.matchStrict(getSpawn(), {
    args: [
      '--unstable-node-globals',
      '--unstable-bare-node-builtins',
      /[\\/]remove\.ts$/,
      /\.VLT\.DELETE\.[0-9]+$/,
    ],
    options: {
      detached: true,
    },
    reffed: false,
  })
})

t.test('deno + windows', async t => {
  t.intercept(
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
    globalThis as typeof globalThis & { Deno?: any },
    'Deno',
    {
      value: {},
    },
  )

  t.intercept(process, 'platform', { value: 'win32' })

  const { remover, getSpawn } = await mockRollbackRemove(t, {
    testdir: {
      a: {
        b: '',
      },
    },
  })

  await remover.rm('a/b')

  remover.confirm()

  t.matchStrict(getSpawn(), {
    args: [
      '--unstable-node-globals',
      '--unstable-bare-node-builtins',
      /[\\/]remove\.ts$/,
      /\.VLT\.DELETE\.[0-9]+$/,
    ],
    options: {
      detached: false,
    },
    reffed: true,
  })
})

t.test(
  'rm() does not register a path when rename fails with an unexpected error',
  async t => {
    let shouldFail = false
    const { RollbackRemove } = await t.mockImport<
      typeof import('../src/index.ts')
    >('../src/index.ts', {
      'node:fs/promises': {
        ...fsPromisesOrig,
        rename: async (src: string, dest: string) => {
          if (shouldFail) {
            const err = new Error(
              'EBUSY: resource busy or locked',
            ) as NodeJS.ErrnoException
            err.code = 'EBUSY'
            throw err
          }
          return fsPromisesOrig.rename(src, dest)
        },
      },
    })

    t.chdir(
      t.testdir({
        a: { b: 'important data' },
      }),
    )

    const remover = new RollbackRemove()
    shouldFail = true
    await t.rejects(remover.rm('a/b'), { code: 'EBUSY' })

    // The failed rename must leave both the file and rollback state untouched.
    t.strictSame(readdirSync('a'), ['b'])

    await remover.rollback()
    t.strictSame(readdirSync('a'), ['b'])
    t.strictSame(readFileSync('a/b', 'utf8'), 'important data')
  },
)
