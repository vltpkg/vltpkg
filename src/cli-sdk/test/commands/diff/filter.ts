import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { lockfile } from '@vltpkg/graph'
import type { Graph, LockfileData } from '@vltpkg/graph'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import {
  filterFlags,
  selectSides,
} from '../../../src/commands/diff/filter.ts'

const fixtures = resolve(
  import.meta.dirname,
  '../../../../graph/test/fixtures/lockfile-diff',
)

const graph = (path: string) =>
  lockfile.loadStandalone(
    JSON.parse(
      readFileSync(resolve(fixtures, path), 'utf8'),
    ) as LockfileData,
    { projectRoot: fixtures },
  )

const graphs = (base: string, head: string) => ({
  base: graph(base),
  head: graph(head),
})

const npm = (spec: string) =>
  joinDepIDTuple(['registry', 'npm', spec])
const ws = (path: string) => joinDepIDTuple(['workspace', path])
// workspaces first: `~` sorts after letters
const sorted = (ids: Iterable<DepID> = []) => [...ids].sort()

t.test('filterFlags', async t => {
  t.equal(filterFlags({}), undefined)
  t.strictSame(filterFlags({ scope: ':root', target: '#a, #b' }), {
    scope: ':root',
    target: '#a, #b',
  })
  t.strictSame(filterFlags({ target: '[name=":scripts"]' }), {
    target: '[name=":scripts"]',
  })

  for (const [flags, message] of [
    [{ scope: '' }, '--scope needs a query'],
    [{ target: '  ' }, '--target needs a query'],
    [
      { target: ':scripts' },
      '--target cannot use :scripts: it reads installed manifests, which a lockfile does not hold',
    ],
    [
      { scope: ':not(:scripts)' },
      '--scope cannot use :scripts: it reads installed manifests, which a lockfile does not hold',
    ],
    [
      { target: ':malware' },
      '--target cannot use security selectors: `vlt diff lockfile` does not look up advisories',
    ],
    [
      { target: ':is(#a, :cve)' },
      '--target cannot use security selectors: `vlt diff lockfile` does not look up advisories',
    ],
  ] as const) {
    const key = Object.keys(flags)[0]
    t.throws(() => filterFlags(flags), {
      message,
      cause: { code: 'EUSAGE', found: `--${key}` },
    })
  }
  // the grammar check of the query language
  t.throws(() => filterFlags({ target: '#a, yarg' }), {
    cause: { code: 'EQUERY', found: 'yarg' },
  })
})

t.test('selectSides', async t => {
  const g = graphs(
    'vltpkg-f9956d13/before.json',
    'vltpkg-f9956d13/after.json',
  )
  const sizes = ({ base, head }: { base: Graph; head: Graph }) =>
    [base, head].map(x => [
      x.nodes.size,
      x.edges.size,
      x.importers.size,
    ])
  const before = sizes(g)

  const target = await selectSides(g, { target: '#yargs' })
  t.strictSame(sorted(target.selected.base), [npm('yargs@17.7.3')])
  t.strictSame(sorted(target.selected.head), [npm('yargs@18.1.0')])
  t.equal(target.importers, undefined)

  const scope = await selectSides(g, { scope: '#yargs' })
  for (const [side, has, lacks] of [
    [
      'base',
      ['yargs@17.7.3', 'cliui@8.0.1', 'require-directory@2.1.1'],
      ['yargs@18.1.0'],
    ],
    [
      'head',
      ['yargs@18.1.0', 'cliui@9.0.1'],
      ['yargs@17.7.3', 'require-directory@2.1.1'],
    ],
  ] as const) {
    const selected = scope.selected[side]
    for (const spec of has)
      t.ok(selected.has(npm(spec)), `${side} ${spec}`)
    for (const spec of lacks)
      t.notOk(selected.has(npm(spec)), `${side} ${spec}`)
  }
  t.strictSame(scope.importers, { base: new Set(), head: new Set() })

  const both = await selectSides(g, {
    scope: '#yargs',
    target: '#cliui',
  })
  t.strictSame(sorted(both.selected.base), [npm('cliui@8.0.1')])
  t.strictSame(sorted(both.selected.head), [npm('cliui@9.0.1')])

  const nothing = await selectSides(g, { target: '#lodash' })
  t.strictSame(nothing.selected, { base: new Set(), head: new Set() })

  await t.rejects(selectSides(g, { scope: '#no\u{202e}pe' }), {
    message:
      '--scope matches no package in either lockfile: #no\\u{202e}pe',
    cause: { code: 'EUSAGE', found: '--scope' },
  })
  await t.rejects(selectSides(g, { target: ':is(#a, :nope)' }), {
    message: 'Unsupported pseudo-class: :nope',
    cause: { code: 'EQUERY', found: ':nope' },
  })

  t.strictSame(sizes(g), before, 'the graphs are left as they were')
})

t.test('a workspace scope keeps its importers', async t => {
  const g = graphs(
    'workspaces/before.json',
    'workspaces/ws-depends-on-ws.json',
  )
  const { selected, importers } = await selectSides(g, {
    scope: ':workspace#a',
  })
  t.strictSame(sorted(selected.base), [
    ws('packages/a'),
    npm('ms@2.1.3'),
  ])
  t.strictSame(sorted(selected.head), [
    ws('packages/a'),
    ws('packages/b'),
    npm('minimist@1.2.8'),
    npm('ms@2.1.3'),
  ])
  t.strictSame(sorted(importers?.base), [ws('packages/a')])
  t.strictSame(sorted(importers?.head), [
    ws('packages/a'),
    ws('packages/b'),
  ])

  // a workspace only on head is a scope
  const added = await selectSides(g, { scope: ':workspace#c' })
  t.strictSame(sorted(added.selected.base), [])
  t.strictSame(sorted(added.selected.head), [
    ws('packages/c'),
    npm('mri@1.2.0'),
  ])
})
