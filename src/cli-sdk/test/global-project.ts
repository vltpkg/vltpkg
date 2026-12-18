import { readFileSync, statSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import {
  assertGlobalName,
  ensureGlobalProject,
  globalBinDir,
  globalCommands,
  globalWorkspaceName,
  globalWorkspacePath,
  globalWorkspacesDir,
  isInside,
  isSelfUpdateArgs,
  samePath,
} from '../src/global-project.ts'
import type { LoadedConfig } from '../src/config/index.ts'

t.test('constants', async t => {
  t.strictSame(
    [...globalCommands],
    ['install', 'uninstall', 'list', 'query', 'build'],
  )
  t.equal(globalWorkspacesDir, 'packages')
  t.equal(globalBinDir('/g'), resolve('/g', 'bin'))
})

t.test('samePath', async t => {
  t.test('linux', async t => {
    t.intercept(process, 'platform', { value: 'linux' })
    t.equal(samePath('/a/b', '/a/b/'), true)
    t.equal(samePath('/a/b', '/a/B'), false)
  })
  t.test('win32', async t => {
    t.intercept(process, 'platform', { value: 'win32' })
    t.equal(samePath('/a/b', '/A/B/'), true)
    t.equal(samePath('/a/b', '/a/c'), false)
  })
})

t.test('isInside', async t => {
  const d = resolve('/a/b')
  t.equal(isInside(d, resolve(d, 'c/d')), true, 'child')
  t.equal(isInside(d, d), false, 'self')
  t.equal(isInside(d, resolve('/a/bc')), false, 'sibling')
  t.equal(isInside(d, resolve('/a')), false, 'parent')
})

t.test('isSelfUpdateArgs', async t => {
  const c = (positionals: string[], command = 'install', g = '/g') =>
    ({
      command,
      globalRoot: g,
      positionals,
    }) as unknown as LoadedConfig
  t.equal(isSelfUpdateArgs(c(['vlt'])), true)
  t.equal(isSelfUpdateArgs(c(['x', 'vlt@1'])), true)
  t.equal(isSelfUpdateArgs(c(['vltx'])), false)
  t.equal(isSelfUpdateArgs(c(['@s/vlt'])), false)
  for (const tgz of [
    './vlt-1.3.0.tgz',
    'file:vlt-1.3.0.tgz',
    'C:\\x\\vlt-1.3.0.tgz',
    'https://r.example/vlt/-/vlt-1.3.0.tgz',
  ]) {
    t.equal(isSelfUpdateArgs(c([tgz])), true, tgz)
  }
  for (const tgz of ['./notvlt-1.0.0.tgz', './vlt-x.tgz']) {
    t.equal(isSelfUpdateArgs(c([tgz])), false, tgz)
  }
  t.equal(isSelfUpdateArgs(c(['vlt'], 'uninstall')), false)
  t.equal(isSelfUpdateArgs(c(['vlt'], 'install', '')), false)
})

t.test('names and paths', async t => {
  t.equal(globalWorkspaceName('eslint'), 'eslint-ws')
  t.equal(globalWorkspaceName('@s/p'), '@s/p-ws')
  t.equal(globalWorkspacePath('eslint'), 'packages/eslint-ws')
  t.equal(globalWorkspacePath('@s/p'), 'packages/@s+p-ws')
})

t.test('assertGlobalName', async t => {
  for (const name of ['eslint', '@s/p', 'Legacy_Name', 'a.b-c~d']) {
    t.doesNotThrow(() => assertGlobalName(name), name)
  }
  for (const name of [
    '../x',
    '..',
    '.',
    'a/b',
    '@s/../x',
    '@s/a/b',
    '@s/',
    'a\\b',
    '',
  ]) {
    t.throws(
      () => assertGlobalName(name),
      {
        message: 'Invalid package name',
        cause: { code: 'EUSAGE', found: name },
      },
      JSON.stringify(name),
    )
  }
  t.throws(() => globalWorkspacePath('../evil'), {
    cause: { code: 'EUSAGE' },
  })
})

t.test('ensureGlobalProject', async t => {
  const dir = t.testdir()
  const root = resolve(dir, 'global')
  ensureGlobalProject(root)
  const read = (f: string) => readFileSync(resolve(root, f), 'utf8')
  t.strictSame(JSON.parse(read('package.json')), {
    name: 'vlt-global',
    private: true,
  })
  t.strictSame(JSON.parse(read('vlt.json')), {
    workspaces: 'packages/*',
  })
  t.match(read('vlt.json'), /\n$/)
  t.ok(
    statSync(resolve(root, 'packages')).isDirectory(),
    'packages dir created',
  )

  // existing files are kept
  writeFileSync(resolve(root, 'package.json'), '{"name":"mine"}')
  ensureGlobalProject(root)
  t.equal(read('package.json'), '{"name":"mine"}')

  t.test('other write errors are thrown', async t => {
    const fs = await import('node:fs')
    const { ensureGlobalProject } = await t.mockImport<
      typeof import('../src/global-project.ts')
    >('../src/global-project.ts', {
      'node:fs': t.createMock(fs, {
        writeFileSync: () => {
          throw Object.assign(new Error('nope'), { code: 'EACCES' })
        },
      }),
    })
    t.throws(() => ensureGlobalProject(t.testdir()), {
      code: 'EACCES',
    })
  })
})
