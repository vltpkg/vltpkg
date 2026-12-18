import { readFileSync } from 'node:fs'
import t from 'tap'
import type { Test } from 'tap'

const mockUnzip = async (
  t: Test,
  mocks: Record<string, any> = {},
) => {
  let beforeExitHook: (() => void) | null = null

  const state = {
    unrefCalled: false,
    cmd: '',
    args: [] as string[],
    opts: {} as Record<string, any>,
    // the key file's text, read when the child is spawned
    written: '',
  }

  t.capture(process, 'on', (ev: string, fn: () => void) => {
    if (ev === 'beforeExit') {
      beforeExitHook = fn
    }
  })

  const { register } = await t.mockImport<
    typeof import('../src/index.ts')
  >('../src/index.ts', {
    ...mocks,
    child_process: {
      spawn: (
        cmd: string,
        args: string[],
        opts: Record<string, any>,
      ) => {
        state.cmd = cmd
        state.args = args
        state.opts = opts
        const file = args.find(a => a.includes('.unzip-keys.'))
        state.written = readFileSync(String(file), 'utf8')
        return {
          unref: () => {
            state.unrefCalled = true
          },
        }
      },
    },
  })

  return {
    register,
    beforeExit: () => beforeExitHook?.(),
    state,
  }
}

t.test('registering the beforeExit event', async t => {
  const { register, beforeExit, state } = await mockUnzip(t)
  const dir = t.testdir()

  register(dir, 'key 1')
  register(dir, 'key 2')
  register(dir, 'key 1')
  beforeExit()

  t.equal(state.cmd, process.execPath)
  t.equal(state.args.length, 3)
  t.match(state.args[0], /[\\/]unzip\.ts$/)
  t.equal(state.args[1], dir)
  const file = String(state.args[2])
  t.ok(file.startsWith(dir))
  t.match(file, /\.unzip-keys\.\d+\.\d+$/)
  t.strictSame(state.opts, {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env },
  })

  t.equal(state.unrefCalled, true)

  t.equal(state.written, 'key 1\0key 2\0')

  // a second exit hook run gets its own file
  register(dir, 'key 3')
  beforeExit()
  t.not(state.args[2], file)
  t.equal(state.written, 'key 3\0')
  t.equal(readFileSync(file, 'utf8'), 'key 1\0key 2\0')
})

t.test('passes the global store root to the child', async t => {
  t.intercept(process, 'env', {
    value: { ...process.env, VLT_STORE_LINKER: 'hardlink' },
  })
  const { register, beforeExit, state } = await mockUnzip(t)
  const dir = t.testdir()

  register(dir, 'key 1')
  register(dir, 'key 2', '/store/v1')
  register(dir, 'key 3', '/other')
  beforeExit()

  t.equal(state.args.length, 4)
  t.equal(state.args[1], dir)
  t.equal(state.args[3], '/store/v1')
  t.equal(state.opts.env.VLT_STORE_LINKER, 'hardlink')
  t.equal(state.written, 'key 1\0key 2\0key 3\0')
})

t.test('passes an integrity next to its key', async t => {
  const { register, beforeExit, state } = await mockUnzip(t)
  const dir = t.testdir()
  register(dir, 'key 1', '/s', 'sha512-a')
  register(dir, 'key 1', '/s')
  register(dir, 'key 2', '/s')
  beforeExit()
  t.equal(state.written, 'key 1\tsha512-a\0key 2\0')
})

t.test('no child when the key file cannot be written', async t => {
  const { register, beforeExit, state } = await mockUnzip(t)
  register(t.testdir() + '/missing', 'key 1')
  t.doesNotThrow(beforeExit)
  t.equal(state.cmd, '', 'not spawned')
})

t.test('shares the compile cache dir with the worker', async t => {
  const { register, beforeExit, state } = await mockUnzip(t, {
    'node:module': {
      default: { getCompileCacheDir: () => '/compile/cache' },
    },
  })

  register(t.testdir(), 'key 1')
  beforeExit()

  t.equal(state.opts.env.NODE_COMPILE_CACHE, '/compile/cache')
})

t.test('does not clobber an explicit NODE_COMPILE_CACHE', async t => {
  t.intercept(process, 'env', {
    value: { ...process.env, NODE_COMPILE_CACHE: '/explicit' },
  })

  const { register, beforeExit, state } = await mockUnzip(t, {
    'node:module': {
      default: { getCompileCacheDir: () => '/compile/cache' },
    },
  })

  register(t.testdir(), 'key 1')
  beforeExit()

  t.equal(state.opts.env.NODE_COMPILE_CACHE, '/explicit')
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

  const { register, beforeExit, state } = await mockUnzip(t)

  register(t.testdir(), 'key 1')
  beforeExit()

  t.equal(state.args.length, 5)
  t.equal(state.args[0], '--unstable-node-globals')
  t.equal(state.args[1], '--unstable-bare-node-builtins')

  t.equal(state.unrefCalled, true)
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

  const { register, beforeExit, state } = await mockUnzip(t)

  register(t.testdir(), 'key 1')
  beforeExit()

  t.equal(state.opts.detached, false, 'detached is false on windows')
  t.equal(state.unrefCalled, false, 'unref is not called on windows')
  t.equal(state.written, 'key 1\0')
})
