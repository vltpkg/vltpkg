import { spawnSync } from 'node:child_process'
import t from 'tap'
import { join, relative } from 'node:path'
import { readdirSync, writeFileSync } from 'node:fs'
import { __CODE_SPLIT_SCRIPT_NAME } from '../src/remove.ts'

const env = {
  ...process.env,
  NODE_OPTIONS: '--no-warnings --experimental-strip-types',
}

const readDirs = (dir: string) =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter(d => d.isFile())
    .map(d => relative(dir, join(d.parentPath, d.name)))
    .sort()
    .map(d => d.replaceAll('\\', '/'))

t.test('run the remover', async t => {
  const dir = t.testdir({
    a: {
      b: '',
      c: '',
    },
    d: {
      e: '',
      f: '',
    },
  })

  t.strictSame(readDirs(dir), ['a/b', 'a/c', 'd/e', 'd/f'])

  t.chdir(dir)
  writeFileSync('.VLT.DELETE.1', 'a/b\0./d\0')

  const { status } = spawnSync(
    process.execPath,
    [__CODE_SPLIT_SCRIPT_NAME, '.VLT.DELETE.1'],
    { env },
  )

  t.equal(status, 0)
  t.strictSame(readDirs(dir), ['a/c'])
})

t.test('no input', async t => {
  const dir = t.testdir({
    a: { b: '' },
  })

  t.chdir(dir)

  spawnSync(process.execPath, [__CODE_SPLIT_SCRIPT_NAME], {
    // verify that it works with no input
    env,
  })

  t.strictSame(readDirs(dir), ['a/b'])
})

t.test('missing list file', async t => {
  const dir = t.testdir({
    a: { b: '' },
  })

  t.chdir(dir)

  const { status } = spawnSync(
    process.execPath,
    [__CODE_SPLIT_SCRIPT_NAME, '.VLT.DELETE.1'],
    { env },
  )

  t.equal(status, 0)
  t.strictSame(readDirs(dir), ['a/b'])
})
