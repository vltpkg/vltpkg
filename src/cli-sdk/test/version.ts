import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { version } from '../src/version.ts'

t.test('is the version in package.json', async t => {
  const pkg = JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, '../package.json'),
      'utf8',
    ),
  ) as { version: string }
  t.equal(version, pkg.version)
})
