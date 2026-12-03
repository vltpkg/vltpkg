import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import type { Test } from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import type { Graph } from '../../src/graph.ts'
import { lockfileDiff } from '../../src/lockfile-diff/index.ts'
import { narrowLockfileDiff } from '../../src/lockfile-diff/narrow.ts'
import type {
  LockfileDiff,
  SelectedIDs,
} from '../../src/lockfile-diff/types.ts'
import { loadStandalone } from '../../src/lockfile/load-standalone.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'
import type { Node } from '../../src/node.ts'

const fixtures = resolve(
  import.meta.dirname,
  '../fixtures/lockfile-diff',
)

const fixture = (path: string) =>
  JSON.parse(
    readFileSync(resolve(fixtures, path), 'utf8'),
  ) as LockfileData

/** the diff of two lockfiles, and the graphs it was made from */
const load = (a: string, b: string | LockfileData) => {
  const side = (data: LockfileData) => ({
    data,
    graph: loadStandalone(data, { projectRoot: fixtures }),
  })
  const base = side(fixture(a))
  const head = side(typeof b === 'string' ? fixture(b) : b)
  const arg = typeof b === 'string' ? b : ''
  return {
    diff: lockfileDiff(base, head, {
      base: { kind: 'file', arg: a, path: a, absent: false },
      head: { kind: 'file', arg, path: arg, absent: false },
    }),
    graphs: { base: base.graph, head: head.graph },
  }
}

const showcase = [
  'vltpkg-f9956d13/before.json',
  'vltpkg-f9956d13/after.json',
] as const
const ws = (path: string) => joinDepIDTuple(['workspace', path])
const none = new Set<DepID>()
const ids = (...list: string[]) => new Set(list as DepID[])
/** the ids of the nodes of a graph that `pick` keeps */
const nodes = (
  graph: Graph,
  pick: (n: Node) => boolean = () => true,
) => new Set([...graph.nodes.values()].filter(pick).map(n => n.id))
const named =
  (name: string) =>
  ({ graphs }: { graphs: { base: Graph; head: Graph } }) => ({
    base: nodes(graphs.base, n => n.name === name),
    head: nodes(graphs.head, n => n.name === name),
  })
const every = ({ base, head }: { base: Graph; head: Graph }) => ({
  base: nodes(base),
  head: nodes(head),
})

/**
 * What a narrowed diff keeps of the whole one, and its importer sets:
 * each index resolves, only sets in use, in the whole result's order.
 */
const check = (
  t: Test,
  diff: LockfileDiff,
  narrowed: LockfileDiff,
) => {
  for (const key of [
    'schemaVersion',
    'base',
    'head',
    'differs',
    'totals',
    'importers',
    'origins',
    'unclassified',
    'inconsistencies',
    'options',
  ] as const) {
    t.strictSame(narrowed[key], diff[key], `${key} of the whole diff`)
  }
  const used = new Set<number | undefined>()
  for (const d of narrowed.dependencies) used.add(d.importers)
  for (const p of narrowed.packages) {
    for (const v of p.versions ?? []) {
      used.add(v.direct?.base).add(v.direct?.head)
      used.add(v.reach?.base).add(v.reach?.head)
    }
    for (const m of [...(p.moves ?? []), ...(p.retargets ?? [])]) {
      used.add(m.importers)
    }
  }
  used.delete(undefined)
  t.strictSame(
    [...used].sort((a, b) => Number(a) - Number(b)),
    narrowed.sets.map((_, i) => i),
    'every set index resolves, and every set is in use',
  )
  const key = (rows: number[]) =>
    rows.map(r => String(r).padStart(9, '0')).join(',')
  t.strictSame(
    narrowed.sets.map(key),
    narrowed.sets.map(key).sort(),
    'sorted as the whole result sorts them',
  )
}

t.test('a target keeps the package entries it selected', async t => {
  const showcaseDiff = load(...showcase)
  const { diff, graphs } = showcaseDiff
  const given = structuredClone(diff)
  const yargs = named('yargs')(showcaseDiff)
  const whole = diff.packages.find(p => p.name === 'yargs')

  const both = narrowLockfileDiff(diff, graphs, {
    target: '#yargs',
    selected: yargs,
  })
  t.strictSame(both.packages, [{ ...whole, matched: 'both' }])
  t.strictSame(both.filter, {
    target: '#yargs',
    kept: 1,
    of: diff.packages.length,
    head: 1,
    totals: { added: 0, removed: 0, changed: 1 },
  })
  t.strictSame(
    [both.dependencies, both.workspaces, both.content],
    [[], [], []],
    'what it depends on is not the target',
  )
  t.strictSame(both.sets, diff.sets)
  check(t, diff, both)
  t.strictSame(diff, given, 'the diff given is not changed')
  t.strictSame(
    narrowLockfileDiff(both, graphs, { selected: yargs }).filter,
    { kept: 1, of: 1, head: 1, totals: both.filter?.totals },
    'a diff narrowed again gets a filter of its own',
  )

  const onBase = narrowLockfileDiff(diff, graphs, {
    target: '#yargs',
    selected: { base: yargs.base, head: none },
  })
  t.equal(onBase.packages[0]?.matched, 'base')
  t.equal(onBase.filter?.head, 0, 'nothing a gate counts')
  t.strictSame(onBase.filter?.totals, both.filter?.totals)
  const onHead = narrowLockfileDiff(diff, graphs, {
    target: '#yargs',
    selected: { base: none, head: yargs.head },
  })
  t.equal(onHead.packages[0]?.matched, 'head')
  t.equal(onHead.filter?.head, 1)
})

t.test(
  'a dependency edit is kept by what it resolves to',
  async t => {
    const showcaseDiff = load(...showcase)
    const { diff, graphs } = showcaseDiff
    t.equal(diff.dependencies.length, 1)
    const result = narrowLockfileDiff(diff, graphs, {
      target: '#@astrojs/check',
      selected: named('@astrojs/check')(showcaseDiff),
    })
    t.strictSame(
      result.dependencies,
      [{ ...diff.dependencies[0], matched: 'both' }],
      'its importers and brings as they were',
    )
    t.match(result.dependencies[0], {
      name: '@astrojs/check',
      brings: { added: 6, removed: 4 },
    })
    t.strictSame(
      result.packages.map(p => [p.name, p.matched]),
      [['@astrojs/check', 'both']],
    )
    t.equal(result.filter?.head, 2)
    check(t, diff, result)
  },
)

t.test('a selection that keeps nothing', async t => {
  const { diff, graphs } = load(...showcase)
  const result = narrowLockfileDiff(diff, graphs, {
    target: '#nothing',
    selected: { base: none, head: none },
  })
  t.strictSame(
    {
      packages: result.packages,
      dependencies: result.dependencies,
      workspaces: result.workspaces,
      content: result.content,
      sets: result.sets,
      filter: result.filter,
    },
    {
      packages: [],
      dependencies: [],
      workspaces: [],
      content: [],
      sets: [],
      filter: {
        target: '#nothing',
        kept: 0,
        of: diff.packages.length,
        head: 0,
        totals: { added: 0, removed: 0, changed: 0 },
      },
    },
  )
  check(t, diff, result)
})

t.test('workspaces, and a scope of one workspace', async t => {
  const a = ws('packages/a')
  const b = ws('packages/b')
  const c = ws('packages/c')
  const mri = '~npm~mri@1.2.0'
  const ms = '~npm~ms@2.1.3'
  const minimist = '~npm~minimist@1.2.8'
  const { diff, graphs } = load(
    'workspaces/before.json',
    'workspaces/ws-depends-on-ws.json',
  )
  t.strictSame(diff.importers, [
    '.',
    'packages/a',
    'packages/b',
    'packages/c',
  ])

  // packages/a, which now depends on packages/b
  const scopeA = narrowLockfileDiff(diff, graphs, {
    scope: '#a',
    selected: { base: ids(a, ms), head: ids(a, ms, b, minimist) },
    importers: { base: ids(a), head: ids(a) },
  })
  t.strictSame(
    scopeA.dependencies.map(d => [d.name, d.matched, d.importers]),
    [['b', 'head', 0]],
  )
  t.strictSame(scopeA.sets, [[1]])
  t.strictSame([scopeA.packages, scopeA.workspaces], [[], []])
  t.match(scopeA.filter, { scope: '#a', kept: 0, head: 1 })
  check(t, diff, scopeA)

  // packages/c, added on head: the edit of packages/a is not its own,
  // though what it resolves to is selected
  const scopeC = narrowLockfileDiff(diff, graphs, {
    selected: { base: none, head: ids(c, mri, b) },
    importers: { base: none, head: ids(c) },
  })
  t.strictSame(scopeC.dependencies, [])
  t.strictSame(scopeC.workspaces, [
    { ...diff.workspaces[0], matched: 'head' },
  ])
  t.strictSame(
    scopeC.packages.map(p => [p.name, p.matched, p.versions?.[0]]),
    [
      [
        'mri',
        'head',
        {
          ...diff.packages[0]?.versions?.[0],
          direct: { head: 0 },
          reach: { head: 0 },
        },
      ],
    ],
  )
  t.strictSame(scopeC.sets, [[3]])
  t.strictSame(scopeC.filter?.totals, {
    added: 1,
    removed: 0,
    changed: 0,
  })
  check(t, diff, scopeC)

  // a moved workspace: from on base, to on head
  const moved = load(
    'workspaces/ws-renamed.json',
    'workspaces/ws-moved.json',
  )
  const from = ws('packages/c')
  const to = ws('libs/c')
  const matched = (selected: SelectedIDs) =>
    narrowLockfileDiff(moved.diff, moved.graphs, {
      selected,
    }).workspaces.map(w => [w.change, w.matched])
  t.strictSame(matched({ base: ids(from), head: none }), [
    ['moved', 'base'],
  ])
  t.strictSame(matched({ base: none, head: ids(to) }), [
    ['moved', 'head'],
  ])
  t.strictSame(matched({ base: ids(from), head: ids(to) }), [
    ['moved', 'both'],
  ])
  t.strictSame(matched({ base: ids(to), head: ids(from) }), [])

  // a removed workspace and package, judged on base
  const removed = load(
    'workspaces/ws-moved.json',
    'workspaces/ws-removed.json',
  )
  const gone = narrowLockfileDiff(removed.diff, removed.graphs, {
    selected: { base: ids(to, mri), head: none },
  })
  t.strictSame(
    [...gone.workspaces, ...gone.packages].map(e => e.matched),
    ['base', 'base'],
  )
  t.match(gone.filter, {
    head: 0,
    totals: { added: 0, removed: 1, changed: 0 },
  })
  check(t, removed.diff, gone)
  const onHead = narrowLockfileDiff(removed.diff, removed.graphs, {
    selected: { base: none, head: ids(to, mri) },
  })
  t.strictSame([onHead.workspaces, onHead.packages], [[], []])
})

t.test('a scope cuts sets of several importers', async t => {
  const regrouped = load(
    'peer-variants-regrouped/before.json',
    'peer-variants-regrouped/merged.json',
  )
  const { diff, graphs } = regrouped
  t.strictSame(diff.sets, [[1], [1, 2], [1, 2, 3], [1, 3], [3]])
  const selected = every(graphs)
  const scoped = (path: string) =>
    narrowLockfileDiff(diff, graphs, {
      selected,
      importers: { base: ids(ws(path)), head: ids(ws(path)) },
    })

  const a = scoped('packages/a')
  t.strictSame(a.sets, [[1]])
  t.strictSame(
    a.dependencies.map(d => [d.name, d.importers, d.matched]),
    [['immer', 0, 'head']],
  )
  t.match(a.packages, [
    {
      name: 'zustand',
      matched: 'both',
      versions: [
        { reach: { base: 0, head: 0 }, direct: { base: 0, head: 0 } },
      ],
      retargets: [{ importers: 0 }],
    },
  ])
  check(t, diff, a)

  const c = scoped('packages/c')
  t.strictSame(c.sets, [[3]])
  t.strictSame(
    c.dependencies.map(d => [d.name, d.importers, d.matched]),
    [
      ['immer', 0, 'head'],
      ['react', 0, 'head'],
      ['zustand', 0, 'head'],
    ],
  )
  const [zustand] = c.packages
  t.strictSame(zustand?.versions?.[0]?.reach, { head: 0 })
  t.strictSame(zustand?.versions?.[0]?.direct, { head: 0 })
  t.notOk(
    zustand?.retargets?.[0] && 'importers' in zustand.retargets[0],
    'an emptied set is left out',
  )
  check(t, diff, c)

  const outside = narrowLockfileDiff(diff, graphs, {
    selected,
    importers: { base: none, head: none },
  })
  t.strictSame(outside.sets, [])
  t.strictSame(outside.dependencies, [])
  t.notOk(
    outside.packages[0]?.versions?.[0] &&
      'reach' in outside.packages[0].versions[0],
  )
  check(t, diff, outside)
})

t.test('a content change keeps its selected members', async t => {
  const { diff, graphs } = load(
    'registry-moved/before.json',
    'registry-moved/after-relock.json',
  )
  const chalk = '~npm~chalk@4.1.2'
  t.strictSame(
    diff.content.map(c => c.members.length),
    [2, 2, 2],
  )
  const result = narrowLockfileDiff(diff, graphs, {
    target: '#chalk',
    selected: { base: ids(chalk), head: ids(chalk) },
  })
  t.strictSame(
    result.content,
    diff.content.map(c => ({
      ...c,
      members: c.members.filter(m => m.name === 'chalk'),
      matched: 'both',
    })),
  )
  t.strictSame(result.filter, {
    target: '#chalk',
    kept: 0,
    of: 0,
    head: 3,
    totals: { added: 0, removed: 0, changed: 1 },
  })
  check(t, diff, result)

  const onBase = narrowLockfileDiff(diff, graphs, {
    selected: { base: ids(chalk), head: none },
  })
  t.strictSame(
    onBase.content.map(c => c.matched),
    ['base', 'base', 'base'],
  )
  t.equal(onBase.filter?.head, 0)
  const nothing = narrowLockfileDiff(diff, graphs, {
    selected: { base: ids('~npm~other@1.0.0'), head: none },
  })
  t.strictSame(nothing.content, [])
})

t.test('dev-only versions are those selected', async t => {
  const result = load(
    'prod-to-dev/before.json',
    'prod-to-dev/after.json',
  )
  t.equal(result.diff.devOnly?.head?.length, 6)
  const { diff, graphs } = result
  const chalk = named('chalk')(result)
  t.strictSame(
    narrowLockfileDiff(diff, graphs, { selected: chalk }).devOnly,
    { head: [{ name: 'chalk', version: '4.1.2' }] },
  )
  t.strictSame(
    narrowLockfileDiff(diff, graphs, {
      selected: { base: chalk.base, head: none },
    }).devOnly,
    { head: [{ name: 'chalk', version: '4.1.2' }] },
    'selected on the other side',
  )
  t.notOk(
    'devOnly' in
      narrowLockfileDiff(diff, graphs, {
        selected: { base: none, head: none },
      }),
  )
})

t.test('selecting every node keeps the whole diff', async t => {
  const whole = (
    a: string,
    b: string | LockfileData,
    name: string,
  ) => {
    const { diff, graphs } = load(a, b)
    const all = narrowLockfileDiff(diff, graphs, {
      selected: every(graphs),
    })
    t.match(
      all.filter,
      {
        kept: diff.packages.length,
        of: diff.packages.length,
        totals: {
          added: diff.totals.added,
          removed: diff.totals.removed,
          changed: diff.totals.changed,
        },
      },
      name,
    )
    check(t, diff, all)
    const bare = structuredClone(all)
    delete bare.filter
    for (const e of [
      ...bare.packages,
      ...bare.dependencies,
      ...bare.workspaces,
      ...bare.content,
    ]) {
      delete e.matched
    }
    t.equal(JSON.stringify(bare), JSON.stringify(diff), name)
  }
  for (const [a, b] of [
    showcase,
    ['workspaces/before.json', 'workspaces/ws-depends-on-ws.json'],
    ['workspaces/ws-renamed.json', 'workspaces/ws-moved.json'],
    ['workspaces/ws-moved.json', 'workspaces/ws-removed.json'],
    [
      'peer-variants-regrouped/before.json',
      'peer-variants-regrouped/merged.json',
    ],
    [
      'registry-moved/before.json',
      'registry-moved/after-relock.json',
    ],
    [
      'scoped-registry-added/before.json',
      'scoped-registry-added/after-relock.json',
    ],
    ['modifiers/before.json', 'modifiers/after.json'],
    ['vltpkg-5a05caac1/before.json', 'vltpkg-5a05caac1/after.json'],
    ['prod-to-dev/before.json', 'prod-to-dev/after.json'],
  ] as const) {
    whole(a, b, b)
  }

  // a git dependency locked to another commit at the same id: no
  // version entry names either commit
  const id = 'git~github_cnpm+abbrev-js~v4.0.0'
  const pinned = fixture('gitdep/gitdep-added.json')
  pinned.nodes[id] = [
    0,
    'abbrev',
    null,
    'https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/0123456789abcdef0123456789abcdef01234567',
  ]
  whole('gitdep/gitdep-added.json', pinned, 'a git commit at one id')
})
