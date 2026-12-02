import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { lockfileDiff } from '../../src/lockfile-diff/index.ts'
import type { LockfileDiff } from '../../src/lockfile-diff/types.ts'
import { loadStandalone } from '../../src/lockfile/load-standalone.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

// only used to build paths: nothing is read from it
const projectRoot = resolve(
  import.meta.dirname,
  '../fixtures/lockfile-diff',
)

const fixture = (path: string) =>
  JSON.parse(
    readFileSync(resolve(projectRoot, path), 'utf8'),
  ) as LockfileData

type EdgeRecord = [from: string, name: string, value: string]

const lock = (
  nodes: Record<string, unknown[]>,
  edges: EdgeRecord[],
): LockfileData =>
  ({
    lockfileVersion: 1,
    options: {},
    nodes,
    edges: Object.fromEntries(
      edges.map(([from, name, value]) => [`${from} ${name}`, value]),
    ),
  }) as unknown as LockfileData

const run = (
  base: LockfileData | string,
  head: LockfileData | string,
) => {
  const side = (data: LockfileData | string) => {
    const d = typeof data === 'string' ? fixture(data) : data
    return { data: d, graph: loadStandalone(d, { projectRoot }) }
  }
  const arg = (data: LockfileData | string) =>
    typeof data === 'string' ? data : ''
  return lockfileDiff(side(base), side(head), {
    base: { kind: 'file', arg: arg(base), absent: false },
    head: { kind: 'file', arg: arg(head), absent: false },
  })
}

const find = (result: LockfileDiff, name: string) => {
  const p = result.packages.find(p => p.name === name)
  if (!p) throw new Error(`no entry for ${name}`)
  return p
}

const names = (result: LockfileDiff) =>
  result.packages.map(p => p.name)

const counts = ({
  totals: { added, removed, changed },
}: LockfileDiff) => ({
  added,
  removed,
  changed,
})

/** the unclassified records that are not edges */
const notEdges = (result: LockfileDiff) =>
  result.unclassified.filter(d => d.kind !== 'edge')

const root = 'file~_d'
const ws = (path: string) => `workspace~${path.replace('/', '+')}`
const npm = (spec: string) => `~npm~${spec}`
const rec = (name: string, integrity = `sha512-${name}==`) => [
  0,
  name,
  integrity,
]

t.test(
  'versions pair by the slot that moved, not by position',
  async t => {
    // a: ms 0.7.2 -> 0.7.3, b: ms 2.1.2 -> 2.1.3, c gains ms 1.0.0
    const result = run(
      'multi-version-two-to-three/before.json',
      'multi-version-two-to-three/after.json',
    )
    const ms = find(result, 'ms')
    t.strictSame(ms.replacements, [
      {
        from: '0.7.2',
        to: '0.7.3',
        direction: 'up',
        releaseType: 'patch',
        withinCaret: true,
        pairedBy: 'slot',
      },
      {
        from: '2.1.2',
        to: '2.1.3',
        direction: 'up',
        releaseType: 'patch',
        withinCaret: true,
        pairedBy: 'slot',
      },
    ])
    t.strictSame(
      ms.versions?.map(v => [v.version, v.on]),
      [
        ['0.7.2', 'base'],
        ['0.7.3', 'head'],
        ['1.0.0', 'head'],
        ['2.1.2', 'base'],
        ['2.1.3', 'head'],
      ],
    )
    t.strictSame(counts(result), { added: 1, removed: 0, changed: 2 })
    const at = (path: string) => [result.importers.indexOf(path)]
    t.strictSame(
      ms.moves?.map(m => [
        m.from,
        m.to,
        result.sets[m.importers ?? -1],
      ]),
      [
        ['0.7.2', '0.7.3', at('packages/a')],
        ['2.1.2', '2.1.3', at('packages/b')],
      ],
    )
  },
)

/** each workspace's `ms` slot moves from one version to another */
const slotMoves = (moves: [string, string, string][]) => {
  const side = (i: 1 | 2) =>
    lock(
      Object.fromEntries(
        moves.map(m => [npm(`ms@${m[i]}`), rec('ms')]),
      ),
      moves.map(m => [ws(m[0]), 'ms', `prod * ${npm(`ms@${m[i]}`)}`]),
    )
  return run(side(1), side(2))
}

t.test(
  'the pair with more slots first, each version once',
  async t => {
    // 1.0.0 -> 2.0.0 (a), 1.0.0 -> 3.0.0 (b), 1.1.0 -> 2.0.0 (c and d)
    const result = slotMoves([
      ['a', '1.0.0', '2.0.0'],
      ['b', '1.0.0', '3.0.0'],
      ['c', '1.1.0', '2.0.0'],
      ['d', '1.1.0', '2.0.0'],
    ])
    const ms = find(result, 'ms')
    t.strictSame(
      ms.replacements?.map(r => [r.from, r.to, r.pairedBy]),
      [
        ['1.0.0', '3.0.0', 'slot'],
        ['1.1.0', '2.0.0', 'slot'],
      ],
    )
    t.strictSame(
      ms.moves?.map(m => [m.from, m.to, m.movement]),
      [
        [
          '1.0.0',
          '2.0.0',
          {
            direction: 'up',
            releaseType: 'major',
            withinCaret: false,
          },
        ],
        ['1.0.0', '3.0.0', undefined],
        ['1.1.0', '2.0.0', undefined],
      ],
      'a move that is not a replacement says how far it went',
    )
    t.strictSame(counts(result), { added: 0, removed: 0, changed: 2 })
    const tie = slotMoves([
      ['a', '1.0.0', '2.0.0'],
      ['b', '1.0.0', '10.0.0'],
    ])
    t.strictSame(
      find(tie, 'ms').replacements?.map(r => [r.from, r.to]),
      [['1.0.0', '2.0.0']],
      'a tie goes to the lower version, in semver order',
    )
  },
)

t.test('a single version left on each side', async t => {
  const leftover = (from: string, to: string, kind = 'registry') => {
    const id = (v: string) =>
      kind === 'git' ? `git~github_cnpm+ms~${v}` : npm(`ms@${v}`)
    const spec = (v: string) =>
      kind === 'git' ? `github:npm/ms#${v}` : v
    // a drops it and b takes another version: no slot moved
    const keep: EdgeRecord[] = [
      [ws('a'), 'keep', `prod 1.0.0 ${npm('keep@1.0.0')}`],
      [ws('b'), 'keep', `prod 1.0.0 ${npm('keep@1.0.0')}`],
    ]
    const result = run(
      lock(
        { [id(from)]: rec('ms'), [npm('keep@1.0.0')]: rec('keep') },
        [...keep, [ws('a'), 'ms', `prod ${spec(from)} ${id(from)}`]],
      ),
      lock(
        { [id(to)]: rec('ms'), [npm('keep@1.0.0')]: rec('keep') },
        [...keep, [ws('b'), 'ms', `prod ${spec(to)} ${id(to)}`]],
      ),
    )
    return [result.packages[0]?.replacements, counts(result)]
  }
  t.strictSame(
    leftover('1.0.0', '1.2.0'),
    [
      [
        {
          from: '1.0.0',
          to: '1.2.0',
          direction: 'up',
          releaseType: 'minor',
          withinCaret: true,
          pairedBy: 'name',
        },
      ],
      { added: 0, removed: 0, changed: 1 },
    ],
    'inside the caret range of the old one: paired by name',
  )
  const apart = [undefined, { added: 1, removed: 1, changed: 0 }]
  t.strictSame(leftover('1.0.0', '2.0.0'), apart, 'outside the range')
  t.strictSame(leftover('1.2.0', '1.0.0'), apart, 'a downgrade')
  t.strictSame(leftover('v1', 'v2', 'git'), apart, 'not semver')
})

t.test('a git dependency locked to another commit', async t => {
  const id = 'git~github_cnpm+abbrev-js~v4.0.0'
  const url = (sha: string) =>
    `https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/${sha}`
  const a = '1f9876814876b6a2b24d72639bd55a2c9ff2763d'
  const b = '7dad0ef2b6f0d07bb1b4e7c3a5e3d8f3a4f2c1b0'
  const side = (sha: string) =>
    lock({ [id]: [0, 'abbrev', null, url(sha)] }, [
      [root, 'abbrev', `prod github:npm/abbrev-js#v4.0.0 ${id}`],
    ])
  const result = run(side(a), side(b))
  t.strictSame(result.packages, [
    {
      kind: 'git',
      name: 'github:npm/abbrev-js',
      label: 'abbrev',
      replacements: [
        { from: a, to: b, direction: 'other', pairedBy: 'slot' },
      ],
    },
  ])
  t.strictSame(
    counts(result),
    { added: 0, removed: 0, changed: 1 },
    'the commit change at the same id is the replacement, counted once',
  )
  t.strictSame(result.unclassified, [])
})

t.test('a move: its consumers and its own dependencies', async t => {
  const ms1 = npm('ms@1.0.0')
  const ms2 = npm('ms@2.0.0')
  const consumers = (ms: string): EdgeRecord[] => [
    [npm('keep@1.0.0'), 'ms', `prod ^1.0.0 ${ms}`],
    [npm('alias-user@1.0.0'), 'ms', `prod * ${ms}`],
    [npm('alias-user@1.0.0'), 'ms1', `prod npm:ms@* ${ms}`],
    [npm('peer-user@1.0.0'), 'ms', `peer * ${ms}`],
    [root, 'ms', `prod * ${ms}`],
    [root, 'keep', `prod * ${npm('keep@1.0.0')}`],
    [root, 'alias-user', `prod * ${npm('alias-user@1.0.0')}`],
    [root, 'peer-user', `prod * ${npm('peer-user@1.0.0')}`],
  ]
  const nodes = {
    [npm('keep@1.0.0')]: rec('keep'),
    [npm('alias-user@1.0.0')]: rec('alias-user'),
    [npm('peer-user@1.0.0')]: rec('peer-user'),
    [npm('x@1.0.0')]: rec('x'),
    [npm('y@1.0.0')]: rec('y'),
    [npm('a@1.0.0')]: rec('a'),
    [npm('b@1.0.0')]: rec('b'),
  }
  const base = lock(
    {
      ...nodes,
      [ms1]: rec('ms'),
      [npm('debug@1.0.0')]: rec('debug'),
    },
    [
      ...consumers(ms1),
      [root, 'debug', `prod * ${npm('debug@1.0.0')}`],
      [npm('debug@1.0.0'), 'ms', `prod * ${ms1}`],
      [ms1, 'dep', `prod ^1.0.0 ${npm('x@1.0.0')}`],
      [ms1, 'other', `prod npm:a@1 ${npm('a@1.0.0')}`],
      [ms1, 'gone', `prod ^1.0.0 ${npm('x@1.0.0')}`],
    ],
  )
  const head = lock(
    {
      ...nodes,
      [ms2]: rec('ms'),
      [npm('debug@1.1.0')]: rec('debug'),
    },
    [
      ...consumers(ms2),
      [root, 'debug', `prod * ${npm('debug@1.1.0')}`],
      [npm('debug@1.1.0'), 'ms', `prod * ${ms2}`],
      [ms2, 'dep', `prod ^1.1.0 ${npm('x@1.0.0')}`],
      [ms2, 'other', `prod npm:b@1 ${npm('b@1.0.0')}`],
      [ms2, 'extra', `prod ^1.0.0 ${npm('y@1.0.0')}`],
      [ms2, 'opt', `optional ^1.0.0 MISSING`],
    ],
  )
  const result = run(base, head)
  const [move] = find(result, 'ms').moves ?? []
  t.strictSame(move, {
    from: '1.0.0',
    to: '2.0.0',
    importers: 0,
    consumers: [
      { name: 'alias-user', version: '1.0.0', as: 'ms1' },
      { name: 'alias-user', version: '1.0.0' },
      { name: 'debug', version: '1.1.0', was: '1.0.0' },
      { name: 'keep', version: '1.0.0', outside: true },
      { name: 'peer-user', version: '1.0.0', peer: true },
    ],
    dependencies: [
      {
        name: 'dep',
        from: { type: 'prod', spec: '^1.0.0' },
        to: { type: 'prod', spec: '^1.1.0' },
      },
      {
        name: 'extra',
        to: {
          type: 'prod',
          spec: '^1.0.0',
          target: { name: 'y', version: '1.0.0' },
        },
      },
      {
        name: 'gone',
        from: {
          type: 'prod',
          spec: '^1.0.0',
          target: { name: 'x', version: '1.0.0' },
        },
      },
      {
        name: 'opt',
        to: { type: 'optional', spec: '^1.0.0', unresolved: true },
      },
      {
        name: 'other',
        from: {
          type: 'prod',
          spec: 'npm:a@1',
          target: { name: 'a', version: '1.0.0' },
        },
        to: {
          type: 'prod',
          spec: 'npm:b@1',
          target: { name: 'b', version: '1.0.0' },
        },
      },
    ],
  })
  t.strictSame(
    result.sets,
    [[0]],
    'the root, as an index of importers',
  )
  t.strictSame(
    result.unclassified.map(d => d.key),
    [`${root} debug`, `${root} ms`],
    'only the edits to the importer: every edge of the move is named',
  )
})

t.test('instances of one version', async t => {
  const foo = (peer: number) => npm(`foo@1.0.0~peer.${peer}`)
  const side = (
    ids: number[],
    tuples: unknown[][] = ids.map(() => rec('foo')),
  ) =>
    lock(
      {
        ...Object.fromEntries(
          ids.map((n, i) => [foo(n), tuples[i]!]),
        ),
        [npm('p@1.0.0')]: rec('p'),
        [npm('q@1.0.0')]: rec('q'),
      },
      [
        [root, 'p', `prod * ${npm('p@1.0.0')}`],
        [root, 'q', `prod * ${npm('q@1.0.0')}`],
        [npm('p@1.0.0'), 'foo', `prod * ${foo(ids[0] ?? 0)}`],
        [npm('q@1.0.0'), 'foo', `prod * ${foo(ids.at(-1) ?? 0)}`],
      ],
    )

  t.test(
    'several on each side: which consumer went where',
    async t => {
      const result = run(side([1, 2]), side([3, 4]))
      t.strictSame(find(result, 'foo'), {
        name: 'foo',
        versions: [
          {
            version: '1.0.0',
            on: 'both',
            base: [foo(1), foo(2)],
            head: [foo(3), foo(4)],
          },
        ],
        moves: [
          {
            from: '1.0.0',
            to: '1.0.0',
            base: foo(1),
            head: foo(3),
            consumers: [{ name: 'p', version: '1.0.0' }],
          },
          {
            from: '1.0.0',
            to: '1.0.0',
            base: foo(2),
            head: foo(4),
            consumers: [{ name: 'q', version: '1.0.0' }],
          },
        ],
        rekeyed: ['1.0.0'],
      })
      t.strictSame(counts(result), {
        added: 0,
        removed: 0,
        changed: 0,
      })
      t.strictSame(result.unclassified, [])
    },
  )

  t.test('one split in two', async t => {
    const result = run(side([1]), side([3, 4]))
    t.strictSame(
      find(result, 'foo').moves?.map(m => [
        m.base,
        m.head,
        m.consumers,
      ]),
      [
        [undefined, foo(3), [{ name: 'p', version: '1.0.0' }]],
        [undefined, foo(4), [{ name: 'q', version: '1.0.0' }]],
      ],
    )
    t.strictSame(result.unclassified, [])
  })

  t.test('one on each side, the same record: re-keyed', async t => {
    const result = run(
      side([1], [[0, 'foo', 'sha512-foo==', null]]),
      side([2]),
    )
    t.strictSame(find(result, 'foo'), {
      name: 'foo',
      versions: [
        {
          version: '1.0.0',
          on: 'both',
          base: [foo(1)],
          head: [foo(2)],
        },
      ],
      rekeyed: ['1.0.0'],
    })
    t.strictSame(result.content, [])
    t.strictSame(result.unclassified, [])
  })

  t.test('no consumer, no slot that differs: no move', async t => {
    const loose = (peer: number) =>
      lock({ [foo(peer)]: rec('foo') }, [
        [root, 'x', `prod * ${npm('x@1.0.0')}`],
      ])
    const result = run(loose(1), loose(2))
    t.strictSame(find(result, 'foo').moves, undefined)
    t.strictSame(find(result, 'foo').rekeyed, ['1.0.0'])
  })

  t.test(
    'another integrity: a content change, not re-keyed',
    async t => {
      const result = run(
        side([1]),
        side([2], [rec('foo', 'sha512-b==')]),
      )
      t.strictSame(find(result, 'foo').rekeyed, undefined)
      t.strictSame(result.content, [
        {
          field: 'integrity',
          change: 'changed',
          members: [
            {
              name: 'foo',
              version: '1.0.0',
              base: foo(1),
              head: foo(2),
              from: 'sha512-foo==',
              to: 'sha512-b==',
            },
          ],
        },
      ])
      t.strictSame(counts(result), {
        added: 0,
        removed: 0,
        changed: 1,
      })
    },
  )

  t.test('a dependency at another version: not re-keyed', async t => {
    const bar = (
      v: string,
    ): [Record<string, unknown[]>, EdgeRecord] => [
      { [npm(`bar@${v}`)]: rec('bar') },
      [foo(1), 'bar', `prod ^1.0.0 ${npm(`bar@${v}`)}`],
    ]
    const withBar = (peer: number, v: string) => {
      const data = side([peer])
      const [nodes, edge] = bar(v)
      Object.assign(data.nodes, nodes)
      ;(data.edges as Record<string, string>)[`${foo(peer)} bar`] =
        edge[2]
      return data
    }
    const result = run(withBar(1, '1.0.0'), withBar(2, '1.1.0'))
    t.strictSame(find(result, 'foo').rekeyed, undefined)
    t.strictSame(find(result, 'bar').moves, [
      {
        from: '1.0.0',
        to: '1.1.0',
        consumers: [{ name: 'foo', version: '1.0.0' }],
      },
    ])
    t.strictSame(result.unclassified, [])
  })

  t.test('more or fewer peer variants', async t => {
    const more = run(
      side([1]),
      side([1, 2], [rec('foo'), [2, 'foo', 'sha512-b==']]),
    )
    t.strictSame(find(more, 'foo').versions, [
      {
        version: '1.0.0',
        on: 'both',
        base: [foo(1)],
        head: [foo(1), foo(2)],
      },
    ])
    t.strictSame(
      more.content.map(g => [g.field, g.members]),
      [
        [
          'integrity',
          [
            {
              name: 'foo',
              version: '1.0.0',
              base: foo(1),
              head: foo(2),
              from: 'sha512-foo==',
              to: 'sha512-b==',
            },
          ],
        ],
      ],
      'the extra instance is compared on its artifact, not its flags',
    )
    t.strictSame(counts(more), { added: 0, removed: 0, changed: 1 })

    const fewer = run(
      side([1, 2], [rec('foo'), rec('foo', 'sha512-b==')]),
      side([1]),
    )
    t.strictSame(
      fewer.content.map(g =>
        g.members.map(m => 'base' in m && m.base),
      ),
      [[foo(2)]],
    )
    t.strictSame(
      run(side([1]), side([1, 2])).content,
      [],
      'an extra instance with the same artifact',
    )
  })
})

t.test('what does not count as changed', async t => {
  const id = npm('foo@1.0.0')
  const side = (tuple: unknown[]) =>
    lock({ [id]: tuple }, [[root, 'foo', `prod * ${id}`]])
  const dev = run(side(rec('foo')), side([2, 'foo', 'sha512-foo==']))
  t.match(dev.content, [{ field: 'dev', change: 'changed' }])
  t.strictSame(counts(dev), { added: 0, removed: 0, changed: 0 })
  const drift = run(
    'format-drift/before.json',
    'format-drift/after.json',
  )
  t.match(drift.content, [{ field: 'typeTarget', storedOnly: true }])
  t.strictSame(counts(drift), { added: 0, removed: 0, changed: 0 })
  const integrity = run(
    side(rec('foo')),
    side(rec('foo', 'sha512-b==')),
  )
  t.strictSame(counts(integrity), {
    added: 0,
    removed: 0,
    changed: 1,
  })
})

t.test('packages by kind, then name', async t => {
  const result = run(
    lock({ [`file~d`]: [0, 'd'] }, [
      [root, 'd', `prod file:d file~d`],
    ]),
    lock(
      {
        [npm('b@1.0.0')]: rec('b'),
        [npm('a@1.0.0')]: rec('a'),
        'file~c': [0, 'c'],
        'git~github_cnpm+x~v1': [0],
      },
      [
        [root, 'b', `prod * ${npm('b@1.0.0')}`],
        [root, 'a', `prod * ${npm('a@1.0.0')}`],
        [root, 'c', `prod file:c file~c`],
        [root, 'x', `prod github:npm/x#v1 git~github_cnpm+x~v1`],
      ],
    ),
  )
  t.strictSame(
    result.packages.map(p => [p.kind, p.name, p.label]),
    [
      [undefined, 'a', undefined],
      [undefined, 'b', undefined],
      ['file', 'c', 'c'],
      ['file', 'd', 'd'],
      ['git', 'github:npm/x', undefined],
    ],
  )
})

t.test('kit pairs', async t => {
  const pair = (dir: string, a = 'before', b = 'after') => {
    const result = run(`${dir}/${a}.json`, `${dir}/${b}.json`)
    t.strictSame(
      notEdges(result),
      [],
      `${dir} ${a} ${b}: no record left`,
    )
    return result
  }
  const on = (result: LockfileDiff, name: string) =>
    find(result, name).versions?.map(v => [v.version, v.on])
  const replaced = (result: LockfileDiff, name: string) =>
    find(result, name).replacements?.map(
      ({ from, to, direction, releaseType, pairedBy }) => [
        from,
        to,
        direction,
        releaseType,
        pairedBy,
      ],
    )
  const importerEdge = (result: LockfileDiff) =>
    result.unclassified.map(d => d.key)

  t.test('01 a production dependency added', async t => {
    const result = pair('add-prod-dep')
    t.strictSame(on(result, 'chalk'), [['4.1.2', 'head']])
    t.strictSame(names(result), [
      'ansi-styles',
      'chalk',
      'color-convert',
      'color-name',
      'has-flag',
      'supports-color',
    ])
    t.ok(result.packages.every(p => p.versions?.[0]?.on === 'head'))
    t.strictSame(counts(result), { added: 6, removed: 0, changed: 0 })
  })

  t.test('02 removed, what else depends on stays', async t => {
    const result = pair('remove-prod-dep')
    t.strictSame(names(result), [
      'ansi-styles',
      'chalk',
      'color-convert',
      'color-name',
    ])
    t.strictSame(on(result, 'chalk'), [['4.1.2', 'base']])
    t.strictSame(counts(result), { added: 0, removed: 4, changed: 0 })
  })

  t.test('03a patch upgrade', async t => {
    const result = pair('upgrade-patch')
    t.strictSame(replaced(result, 'debug'), [
      ['4.3.4', '4.3.7', 'up', 'patch', 'slot'],
    ])
    t.strictSame(replaced(result, 'ms'), [
      ['2.1.2', '2.1.3', 'up', 'patch', 'slot'],
    ])
    t.strictSame(find(result, 'ms').moves?.[0]?.consumers, [
      { name: 'debug', version: '4.3.7', was: '4.3.4' },
    ])
    t.strictSame(importerEdge(result), [`${root} debug`])
  })

  t.test('03b minor upgrade', async t => {
    const result = pair('upgrade-minor')
    t.strictSame(replaced(result, 'semver'), [
      ['7.5.4', '7.6.3', 'up', 'minor', 'slot'],
    ])
    t.strictSame(on(result, 'lru-cache'), [['6.0.0', 'base']])
    t.strictSame(on(result, 'yallist'), [['4.0.0', 'base']])
  })

  t.test('04 major upgrade', async t => {
    const result = pair('upgrade-major')
    t.strictSame(replaced(result, 'glob'), [
      ['7.2.3', '10.4.5', 'up', 'major', 'slot'],
    ])
    t.strictSame(replaced(result, 'minimatch'), [
      ['3.1.5', '9.0.9', 'up', 'major', 'slot'],
    ])
    t.strictSame(replaced(result, 'brace-expansion'), [
      ['1.1.22', '2.1.8', 'up', 'major', 'slot'],
    ])
    t.strictSame(counts(result), {
      added: 31,
      removed: 7,
      changed: 3,
    })
  })

  t.test('05a major downgrade', async t => {
    const result = pair('downgrade-major')
    t.strictSame(find(result, 'debug').replacements, [
      {
        from: '4.3.7',
        to: '3.2.7',
        direction: 'down',
        releaseType: 'major',
        withinCaret: false,
        pairedBy: 'slot',
      },
    ])
    t.strictSame(importerEdge(result), [`${root} debug`])
  })

  t.test('05b patch downgrade', async t => {
    const result = pair('downgrade-patch')
    t.strictSame(replaced(result, 'debug'), [
      ['4.3.7', '4.3.4', 'down', 'patch', 'slot'],
    ])
    t.strictSame(importerEdge(result), [`${root} debug`])
  })

  t.test('06a a transitive dependency updated', async t => {
    const result = pair('transitive-only-update')
    t.strictSame(find(result, 'supports-color'), {
      name: 'supports-color',
      versions: [
        {
          version: '7.1.0',
          on: 'base',
          base: [npm('supports-color@7.1.0')],
        },
        {
          version: '7.2.0',
          on: 'head',
          head: [npm('supports-color@7.2.0')],
        },
      ],
      replacements: [
        {
          from: '7.1.0',
          to: '7.2.0',
          direction: 'up',
          releaseType: 'minor',
          withinCaret: true,
          pairedBy: 'slot',
        },
      ],
      moves: [
        {
          from: '7.1.0',
          to: '7.2.0',
          consumers: [{ name: 'chalk', version: '4.1.2' }],
        },
      ],
    })
    t.strictSame(result.unclassified, [])
  })

  t.test('06b relocked', async t => {
    const result = pair('transitive-only-relock')
    t.strictSame(replaced(result, 'ansi-styles'), [
      ['4.2.1', '4.3.0', 'up', 'minor', 'slot'],
    ])
    t.strictSame(replaced(result, 'supports-color'), [
      ['7.1.0', '7.2.0', 'up', 'minor', 'slot'],
    ])
    t.strictSame(on(result, '@types/color-name'), [['1.1.5', 'base']])
  })

  t.test('10 an npm alias', async t => {
    const added = pair('npm-alias', 'before', 'alias-added')
    t.strictSame(on(added, 'ms'), [['2.1.3', 'head']])
    const retargeted = pair(
      'npm-alias',
      'alias-added',
      'alias-retargeted',
    )
    t.strictSame(on(retargeted, 'ms'), [['2.1.3', 'base']])
    t.strictSame(on(retargeted, 'mri'), [['1.2.0', 'head']])
    t.ok(
      retargeted.packages.every(p => !p.replacements),
      'another package, not a replacement',
    )
    const moved = pair(
      'npm-alias',
      'alias-retargeted',
      'alias-version-moved',
    )
    t.strictSame(replaced(moved, 'mri'), [
      ['1.2.0', '1.1.6', 'down', 'minor', 'slot'],
    ])
    t.strictSame(
      find(moved, 'mri').moves?.map(
        m => moved.sets[m.importers ?? -1],
      ),
      [[0]],
      'the root moved it',
    )
  })

  t.test('12 file, link and remote tarball', async t => {
    const dir = 'file-link-remote'
    const file = pair(dir, 'before', 'file-added')
    t.strictSame(
      file.packages.map(p => [p.kind, p.name, p.versions?.[0]?.on]),
      [
        [undefined, 'ms', 'head'],
        ['file', 'local-a', 'head'],
      ],
    )
    const link = pair(dir, 'file-added', 'link-added')
    t.strictSame(
      link.packages.map(p => [p.kind, p.name]),
      [['file', 'local-b']],
    )
    const url = 'https://registry.npmjs.org/ms/-/ms-2.1.2.tgz'
    const remote = pair(dir, 'link-added', 'remote-added')
    t.strictSame(remote.packages, [
      {
        kind: 'remote',
        name: url,
        label: 'ms',
        versions: [
          {
            version: '',
            on: 'head',
            head: [
              'remote~https_c++registry.npmjs.org+ms+-+ms-2.1.2.tgz',
            ],
          },
        ],
      },
    ])
    const moved = pair(dir, 'remote-added', 'remote-moved')
    t.strictSame(
      moved.packages.map(p => [p.kind, p.name, p.versions?.[0]?.on]),
      [
        ['remote', url, 'base'],
        ['remote', url.replaceAll('2.1.2', '2.1.3'), 'head'],
      ],
    )
    t.strictSame(counts(moved), { added: 1, removed: 1, changed: 0 })
    const toLink = pair(dir, 'remote-moved', 'file-to-link')
    t.strictSame(on(toLink, 'ms'), [['2.1.3', 'base']])
  })
})

t.test('vltpkg v1.0.1 to v1.9.0, trimmed', async t => {
  const result = run(
    'vltpkg-v1.0.1-v1.9.0/before.json',
    'vltpkg-v1.0.1-v1.9.0/after.json',
  )
  const of = (name: string) => {
    const p = find(result, name)
    return [p.versions?.map(v => [v.version, v.on]), p.replacements]
  }
  t.strictSame(
    of('cookie'),
    [
      [
        ['0.7.2', 'head'],
        ['1.1.1', 'base'],
      ],
      undefined,
    ],
    'two unrelated subtrees: no major downgrade',
  )
  t.strictSame(of('p-limit'), [
    [
      ['2.3.0', 'head'],
      ['6.2.0', 'base'],
    ],
    undefined,
  ])
  t.strictSame(
    of('@esbuild/linux-x64'),
    [
      [
        ['0.25.12', 'base'],
        ['0.28.2', 'head'],
      ],
      undefined,
    ],
    'upward, outside the caret range',
  )
  t.strictSame(of('@radix-ui/number')[1], [
    {
      from: '1.1.2',
      to: '1.1.3',
      direction: 'up',
      releaseType: 'patch',
      withinCaret: true,
      pairedBy: 'name',
    },
  ])
  t.strictSame(of('cliui')[1], [
    {
      from: '8.0.1',
      to: '9.0.1',
      direction: 'up',
      releaseType: 'major',
      withinCaret: false,
      pairedBy: 'slot',
    },
  ])
  t.strictSame(find(result, 'cliui').moves?.[0]?.consumers, [
    { name: 'yargs', version: '18.1.0', was: '17.7.3' },
  ])
})
