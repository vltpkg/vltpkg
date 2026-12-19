import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import {
  readStoreIndex,
  storeIndexPath,
  storeLinkInfo,
} from '../src/store-index.ts'
import type { StoreIndex } from '../src/store-index.ts'

const valid: StoreIndex = {
  v: 1,
  files: [
    ['bin/cli.js', 10, 1],
    ['package.json', 20, 0],
  ],
  dirs: ['bin'],
  scripts: false,
  bins: { cli: 'bin/cli.js' },
  name: 'x',
  version: '1.0.0',
  manifest: '{"name":"x","version":"1.0.0","bin":"bin/cli.js"}',
}

t.test('storeIndexPath', async t => {
  t.equal(storeIndexPath('/s/v1/abc'), '/s/v1/abc.json')
})

t.test('readStoreIndex', async t => {
  const d = t.testdir({
    'ok.json': JSON.stringify(valid),
    'min.json': JSON.stringify({
      v: 1,
      files: [],
      dirs: [],
      scripts: true,
    }),
    'bad.json': '{not json',
  })
  t.strictSame(readStoreIndex(resolve(d, 'ok')), valid)
  t.strictSame(readStoreIndex(resolve(d, 'min')), {
    v: 1,
    files: [],
    dirs: [],
    scripts: true,
  })
  t.equal(readStoreIndex(resolve(d, 'missing')), undefined)
  t.equal(readStoreIndex(resolve(d, 'bad')), undefined)
})

t.test('malformed index is a miss', async t => {
  const d = t.testdir()
  const cases: [string, unknown][] = [
    ['null', null],
    ['array', []],
    ['string', 'x'],
    ['v2', { ...valid, v: 2 }],
    ['scripts', { ...valid, scripts: 'yes' }],
    ['name', { ...valid, name: 1 }],
    ['version', { ...valid, version: 1 }],
    ['bins array', { ...valid, bins: ['x'] }],
    ['bins value', { ...valid, bins: { x: 1 } }],
    ['dirs', { ...valid, dirs: 'bin' }],
    ['files', { ...valid, files: {} }],
    ['manifest object', { ...valid, manifest: {} }],
    [
      'normalizedManifest object',
      { ...valid, normalizedManifest: {} },
    ],
    ['file not array', { ...valid, files: ['a'] }],
    ['file length', { ...valid, files: [['a', 1]] }],
    ['file size', { ...valid, files: [['a', '1', 0]] }],
    ['file exec', { ...valid, files: [['a', 1, 2]] }],
    ['file path type', { ...valid, files: [[1, 1, 0]] }],
  ]
  for (const p of [
    '',
    '.',
    '..',
    '/abs',
    'a/../b',
    'a/./b',
    'a//b',
    'a/',
    '../x',
    'a\\b',
    '..\\x',
  ]) {
    cases.push([`file path ${p}`, { ...valid, files: [[p, 1, 0]] }])
    cases.push([`dir path ${p}`, { ...valid, dirs: [p] }])
  }
  for (const [name, index] of cases) {
    writeFileSync(resolve(d, 'x.json'), JSON.stringify(index))
    t.equal(readStoreIndex(resolve(d, 'x')), undefined, name)
  }
  // odd but safe names are fine
  writeFileSync(
    resolve(d, 'x.json'),
    JSON.stringify({
      ...valid,
      files: [
        ['...', 1, 0],
        ['.a/..b/c.', 1, 0],
      ],
    }),
  )
  t.ok(readStoreIndex(resolve(d, 'x')))
})

t.test('storeLinkInfo', async t => {
  t.strictSame(storeLinkInfo('link', valid), {
    how: 'link',
    manifest: valid.manifest,
    normalized: false,
    bindingGyp: false,
    scripts: false,
  })
  const normalizedManifest = '{"name":"x"}'
  t.match(storeLinkInfo('copy', { ...valid, normalizedManifest }), {
    how: 'copy',
    manifest: normalizedManifest,
    normalized: true,
  })
  const gyp: StoreIndex = {
    ...valid,
    files: [...valid.files, ['binding.gyp', 2, 0]],
  }
  t.equal(storeLinkInfo('link', gyp).bindingGyp, false, 'no scripts')
  t.match(storeLinkInfo('link', { ...gyp, scripts: true }), {
    bindingGyp: true,
    scripts: true,
  })
})
