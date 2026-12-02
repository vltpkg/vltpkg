import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import t from 'tap'

// the files of the lockfile diff: none may hold a raw control or
// format character, which an editor or a review can show as nothing
const roots = [
  'src/graph/src/lockfile-diff',
  'src/graph/test/lockfile-diff',
  'src/graph/test/fixtures/lockfile-diff',
  'src/graph/src/lockfile/load-standalone.ts',
  'src/graph/test/lockfile/load-standalone.ts',
  'src/cli-sdk/src/commands/diff',
  'src/cli-sdk/src/commands/diff.ts',
  'src/cli-sdk/test/commands/diff',
  'src/cli-sdk/test/commands/diff.ts',
  'infra/smoke-test/test/diff-viewer.ts',
]

// TAB, LF and CR are allowed
const ranges = [
  [0x0, 0x8],
  [0xb, 0xc],
  [0xe, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x61c, 0x61c],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0xffff, 0xffff],
  [0xe0000, 0xe0fff],
] as const

const rawChars = (file: string, text: string) => {
  const found: string[] = []
  let line = 1
  for (const ch of text) {
    const code = ch.codePointAt(0)!
    if (code === 0xa) line++
    if (ranges.some(([a, z]) => code >= a && code <= z)) {
      found.push(
        `${file}:${line}: U+${code.toString(16).toUpperCase().padStart(4, '0')}`,
      )
    }
  }
  return found
}

const files = (path: string): string[] =>
  statSync(path).isDirectory() ?
    readdirSync(path).flatMap(name => files(join(path, name)))
  : [path]

t.test('the checker', async t => {
  t.strictSame(
    rawChars('a.ts', `ok\r\n\tok\nx${String.fromCharCode(0x202e)}`),
    ['a.ts:3: U+202E'],
  )
})

t.test('no raw control or format characters', async t => {
  const top = resolve(import.meta.dirname, '../../../../..')
  for (const root of roots) {
    // a missing root throws: a rename cannot skip it
    const found = files(resolve(top, root)).flatMap(file =>
      rawChars(relative(top, file), readFileSync(file, 'utf8')),
    )
    t.strictSame(found, [], root)
  }
})
