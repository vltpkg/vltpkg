import t from 'tap'
import { runMultiple } from './fixtures/run.ts'
import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { ansiToAnsi } from 'ansi-to-pre'

t.test('help', async t => {
  const { status } = await runMultiple(t, ['install', '--help'])
  t.equal(status, 0)
})

t.test('install a package', async t => {
  const { status } = await runMultiple(t, ['i', 'eslint'], {
    test: async ({ t, dirs }) => {
      const lock = JSON.parse(
        readFileSync(join(dirs.project, 'vlt-lock.json'), 'utf-8'),
      )
      t.ok(
        lock.edges['file~_d eslint'],
        'eslint should be in the lockfile',
      )
    },
  })
  t.equal(status, 0)
})

t.test('a repeated install is up to date', async t => {
  const { status } = await runMultiple(t, ['i', 'abbrev'], {
    match: ['status'],
    test: async ({ t, dirs, run }) => {
      const file = (f: string) => join(dirs.project, f)
      const lockfiles = () =>
        ['vlt-lock.json', 'node_modules/.vlt-lock.json'].map(f =>
          readFileSync(file(f), 'utf8'),
        )
      // package.json was created by that run: nothing recorded yet
      const full = await run(['install', '--view=json'])
      t.ok(
        existsSync(file('node_modules/.vlt/state.json')),
        'recorded by the no-op',
      )
      const before = lockfiles()
      const hit = await run(['install', '--view=json'])
      t.equal(hit.status, 0)
      t.equal(hit.stdout, full.stdout, 'reports what a no-op does')
      t.strictSame(lockfiles(), before, 'lockfiles unchanged')
      // a lost link is made again
      rmSync(file('node_modules/abbrev'), { recursive: true })
      const repaired = await run(['install'])
      t.equal(repaired.status, 0)
      t.ok(
        lstatSync(file('node_modules/abbrev')).isSymbolicLink(),
        'linked again',
      )
    },
  })
  t.equal(status, 0)
})

t.test('a silent install with nothing to do', async t => {
  const { status } = await runMultiple(t, ['i', 'abbrev'], {
    match: ['status'],
    test: async ({ t, dirs, run }) => {
      const file = (f: string) => join(dirs.project, f)
      const lockfiles = () =>
        ['vlt-lock.json', 'node_modules/.vlt-lock.json'].map(f =>
          readFileSync(file(f), 'utf8'),
        )
      const silent = ['install', '--view=silent']
      t.equal((await run(silent)).status, 0, 'recorded')
      const before = lockfiles()
      const hit = await run(silent)
      // an env the recorded state does not match: the full CLI
      const full = await run(silent, { env: { VLT_SMOKE_MISS: '1' } })
      for (const { status, stdout, stderr } of [hit, full]) {
        t.strictSame([status, stdout, stderr], [0, '', ''])
      }
      t.strictSame(lockfiles(), before, 'lockfiles unchanged')
      rmSync(file('node_modules/abbrev'), { recursive: true })
      t.equal((await run(silent)).status, 0)
      t.ok(
        lstatSync(file('node_modules/abbrev')).isSymbolicLink(),
        'linked again',
      )
    },
  })
  t.equal(status, 0)
})

t.test('tty', { skip: process.platform === 'win32' }, async t => {
  const { status, output } = await runMultiple(t, ['i', 'abbrev'], {
    tty: true,
    match: ['status'],
    cleanOutput: v =>
      stripVTControlCharacters(ansiToAnsi(v))
        .replace(/\d+(ms)/, '{{TIME}}$1')
        .replace(/\d+( requests)/, '{{REQUESTS}}$1'),
  })
  t.match(output, '{{REQUESTS}}')
  t.match(output, '{{TIME}}')
  t.match(output, 'resolving dependencies')
  t.match(output, 'extracting files')
  t.equal(status, 0)
})

t.test(
  'global install offers PATH setup',
  { skip: process.platform === 'win32' },
  async t => {
    const { status, output } = await runMultiple(
      t,
      ['install', '-g', 'semver', '--yes'],
      {
        tty: true,
        env: { SHELL: '/bin/bash' },
        match: ['status'],
        test: async ({ t, dirs }) => {
          t.match(
            readFileSync(join(dirs.root, '.profile'), 'utf-8'),
            '# vlt\n',
          )
          t.ok(existsSync(join(dirs.data, 'vlt', 'global', 'env')))
        },
      },
    )
    t.match(output, 'Run `vlt setup --path` to add it')
    t.match(output, 'Added')
    t.equal(status, 0)
  },
)

t.test(
  'no registry configured installs through the public mirror',
  async t => {
    const mirror = 'https://registry.vlt.io/upstream/npm/'
    const { status } = await runMultiple(t, ['i', 'abbrev@1.1.1'], {
      match: ['status'],
      // drop the registry env that run.ts sets by default
      env: { VLT_REGISTRY: undefined, VLT_REGISTRIES: undefined },
      test: async ({ t, dirs }) => {
        const lock = JSON.parse(
          readFileSync(join(dirs.project, 'vlt-lock.json'), 'utf-8'),
        )
        t.notOk(
          lock.options.registries,
          'the built-in npm alias is not recorded',
        )
        t.notOk(
          lock.options.registry,
          'the default registry is not recorded',
        )
        t.match(
          lock.nodes['~npm~abbrev@1.1.1'][3],
          new RegExp(`^${mirror.replaceAll('.', '\\.')}`),
          'resolved through the public mirror',
        )
      },
    })
    t.equal(status, 0)
  },
)

t.test('no registry configured, whoami still needs one', async t => {
  const { status, output } = await runMultiple(t, ['whoami'], {
    match: ['status'],
    env: { VLT_REGISTRY: undefined, VLT_REGISTRIES: undefined },
  })
  t.not(status, 0, 'exits non-zero')
  t.match(output, 'Missing registry configuration')
  t.match(output, 'publishConfig.registry')
  t.match(output, 'https://docs.vlt.sh/cli')
})

t.test('no registry configured, --help still works', async t => {
  const { status, output } = await runMultiple(
    t,
    ['install', '--help'],
    {
      match: ['status'],
      env: { VLT_REGISTRY: '', VLT_REGISTRIES: '' },
    },
  )
  t.equal(status, 0, 'exits zero')
  t.match(output, 'vlt install')
})

t.test('no registries.npm configured', async t => {
  const mirror = 'https://registry.vlt.io/upstream/npm/'
  const { status } = await runMultiple(t, ['i', 'abbrev'], {
    match: ['status'],
    // scalar --registry still set via the fixture default; the npm
    // alias falls back to the built-in, and bare specs use the scalar
    env: { VLT_REGISTRIES: '' },
    test: async ({ t, dirs }) => {
      const lock = JSON.parse(
        readFileSync(join(dirs.project, 'vlt-lock.json'), 'utf-8'),
      ) as {
        options: { registry?: string }
        nodes: Record<string, unknown[]>
      }
      t.equal(
        lock.options.registry,
        'https://registry.npmjs.org/',
        'bare specs resolve through the scalar',
      )
      t.notOk(
        Object.values(lock.nodes).some(
          n => typeof n[3] === 'string' && n[3].startsWith(mirror),
        ),
        'nothing resolved through the public mirror',
      )
    },
  })
  t.equal(status, 0)
})

t.test('failed install exits on its own', async t => {
  // 404 for all but `hang`, which never gets an answer
  const server = createServer((req, res) => {
    if (req.url?.includes('hang')) return
    res.statusCode = 404
    res.setHeader('content-type', 'application/json')
    res.end('{"error":"not found"}')
  })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  t.teardown(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  const reg = `http://127.0.0.1:${port}/`
  const { status, signal, output } = await runMultiple(
    t,
    ['install'],
    {
      packageJson: {
        name: 'x',
        dependencies: { hang: '1', missing: '1' },
      },
      env: { VLT_REGISTRY: reg, VLT_REGISTRIES: `npm=${reg}` },
      timeout: 30_000,
      match: ['status'],
    },
  )
  t.equal(signal, null, 'not killed')
  t.equal(status, 1)
  t.match(output, 'failed to fetch packument: 404')
  t.notMatch(output, /Node\.js v\d/, 'no crash')
})
