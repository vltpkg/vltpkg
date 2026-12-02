import { error } from '@vltpkg/error-cause'
import fs from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import type { GitOptions } from '../src/index.ts'
import { spawn } from '../src/spawn.ts'

t.test('no git', async t => {
  await t.rejects(spawn(['status'], { git: false }), {
    message: 'No git binary found in $PATH',
    cause: { code: 'ENOGIT' },
  })
})

const slash = (s: string) => s.replace(/\\/g, '/')

const repo = t.testdir()

// init a repo.  this also tests the happy path and default options
t.test('setup repo', t => {
  const cwd = process.cwd()
  t.teardown(() => process.chdir(cwd))
  process.chdir(repo)
  return t.resolveMatch(spawn(['init']), {
    stdout: `Initialized empty Git repository in ${slash(fs.realpathSync.native(repo))}`,
  })
})

t.test('input', async t => {
  t.match(
    await spawn(['hash-object', '--stdin'], {
      cwd: repo,
      input: 'hello\n',
    }),
    { stdout: 'ce013625030ba8dba906f756967f9e9ca394464a' },
    'written to stdin, which is closed',
  )
  t.match(
    await spawn(['--version'], {
      cwd: repo,
      input: 'x'.repeat(16 * 1024 * 1024),
    }),
    { status: 0, stdout: /^git version / },
    'git that ends without reading it',
  )
})

t.test('argument test for allowReplace', async t => {
  // Note: the *actual* impact of allowReplace:true is tested in
  // test/clone.js, since it covers the use case that is relevant
  // for our purposes.  This just tests that the argument is added
  // by default.
  const { spawn: mockedSpawn } = await t.mockImport<
    typeof import('../src/spawn.ts')
  >('../src/spawn.ts', {
    '@vltpkg/promise-spawn': {
      promiseSpawn: async (_: string, args: string[]) => args,
    },
  })
  const result = await mockedSpawn(['a', 'b', 'c'])
  t.same(
    result,
    ['--no-replace-objects', 'a', 'b', 'c'],
    'replacements not allowed',
  )
})

t.test('retries', async t => {
  const gitMessage = 'Connection timed out'
  const te = resolve(repo, 'transient-error.js')
  fs.writeFileSync(
    te,
    `
console.error('${gitMessage.trim()}')
process.exit(1)
  `,
  )
  const retryOptions: GitOptions = {
    'fetch-retries': 2,
    'fetch-retry-factor': 1,
    'fetch-retry-maxtimeout': 1000,
    'fetch-retry-mintimeout': 1,
  }
  const er = error('A git connection error occurred', {
    command: process.execPath,
    args: [te],
    status: 1,
    signal: null,
    stdout: '',
    stderr: gitMessage,
  })
  await t.rejects(
    spawn([te], {
      cwd: repo,
      git: process.execPath,
      ...retryOptions,
      //@ts-expect-error
      allowReplace: true,
    }),
    er,
  )
  t.end()
})

t.test('missing pathspec', async t => {
  const gitMessage =
    "error: pathspec 'foo' did not match any file(s) known to git"
  const te = resolve(repo, 'pathspec-error.js')
  fs.writeFileSync(
    te,
    `
console.error("${gitMessage.trim()}")
process.exit(1)
  `,
  )
  const er = error('The git reference could not be found', {
    command: process.execPath,
    args: [te],
    status: 1,
    signal: null,
    stdout: '',
    stderr: gitMessage,
  })
  await t.rejects(
    spawn([te], {
      cwd: repo,
      git: process.execPath,
      //@ts-expect-error
      allowReplace: true,
    }),
    er,
  )
})

t.test('unknown git error', async t => {
  const gitMessage = 'error: something really bad happened to git'
  const te = resolve(repo, 'unknown-error.js')
  fs.writeFileSync(
    te,
    `
console.error("${gitMessage.trim()}")
process.exit(1)
  `,
  )
  const er = error('An unknown git error occurred', {
    command: process.execPath,
    args: [te],
    status: 1,
    signal: null,
    stdout: '',
    stderr: gitMessage,
  })
  await t.rejects(
    spawn([te], {
      cwd: repo,
      git: process.execPath,
      //@ts-expect-error
      allowReplace: true,
    }),
    er,
  )
})

t.test('timeout', async t => {
  const runs = resolve(repo, 'timeout-runs')
  const hang = resolve(repo, 'hang.cjs')
  // a git that never ends, whose helper (eg `git-remote-https` stuck
  // connecting) holds its pipes open for a while longer
  fs.writeFileSync(
    hang,
    `
const { appendFileSync } = require('node:fs')
const { spawn } = require('node:child_process')
appendFileSync(${JSON.stringify(runs)}, 'x')
console.error('Connection timed out')
spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20_000)'], {
  stdio: 'inherit',
})
setTimeout(() => {}, 60_000)
`,
  )
  const start = Date.now()
  await t.rejects(
    spawn([hang], {
      cwd: repo,
      git: process.execPath,
      // time for a busy CI box to start node and run the script
      timeout: 4000,
      'fetch-retry-mintimeout': 1,
      //@ts-expect-error
      allowReplace: true,
    }),
    {
      message: 'git did not finish within 4000ms',
      cause: { stderr: /Connection timed out/ },
    },
  )
  t.ok(Date.now() - start < 15_000, 'not held by the helper')
  t.equal(
    fs.readFileSync(runs, 'utf8'),
    'x',
    'not retried, though its message is one that is',
  )

  const quick = resolve(repo, 'quick.js')
  fs.writeFileSync(quick, `console.log('done')`)
  t.match(
    await spawn([quick], {
      cwd: repo,
      git: process.execPath,
      timeout: 10_000,
      //@ts-expect-error
      allowReplace: true,
    }),
    { status: 0, stdout: 'done' },
    'one that ends in time',
  )
})
