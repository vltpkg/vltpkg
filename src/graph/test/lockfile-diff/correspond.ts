import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { Spec } from '@vltpkg/spec'
import { Edge } from '../../src/edge.ts'
import {
  correspond,
  slotSpec,
} from '../../src/lockfile-diff/correspond.ts'
import type {
  Correspondence,
  NodePair,
} from '../../src/lockfile-diff/correspond.ts'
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

/** a lockfile with a registry record for every id in `nodes` */
const lock = (nodes: string[], edges: EdgeRecord[]) =>
  ({
    lockfileVersion: 1,
    options: {},
    nodes: Object.fromEntries(nodes.map(id => [id, [0]])),
    edges: Object.fromEntries(
      edges.map(([from, name, value]) => [`${from} ${name}`, value]),
    ),
  }) as LockfileData

const graph = (data: LockfileData | string) =>
  loadStandalone(typeof data === 'string' ? fixture(data) : data, {
    projectRoot,
  })

const run = (
  base: LockfileData | string,
  head: LockfileData | string,
  absent?: { base?: boolean; head?: boolean },
) => correspond(graph(base), graph(head), absent)

/** the pairs of two ids: base, head, kind, continues */
const moves = (c: Correspondence) =>
  c.pairs
    .filter(p => p.base.id !== p.head.id)
    .map(p => [p.base.id, p.head.id, p.kind, p.continues])

/** the pairs with slots that differ, by base id */
const slots = (c: Correspondence) =>
  c.pairs
    .filter(p => p.slots.length)
    .map(p => [p.base.id, p.slots.map(s => s.name)])

const via = (p: NodePair) =>
  p.via.map(v => `${v.parent.base.id} ${v.name}`)

const find = (c: Correspondence, base: string, head: string) => {
  const p = c.pairs.find(
    p => p.base.id === base && p.head.id === head,
  )
  if (!p) throw new Error(`no pair ${base} ${head}`)
  return p
}

const root = 'file~_d'
const wsA = 'workspace~packages+a'
const wsB = 'workspace~packages+b'
const wsC = 'workspace~packages+c'

t.test('several versions of one package', async t => {
  const c = run(
    'multi-version-two-to-three/before.json',
    'multi-version-two-to-three/after.json',
  )
  t.strictSame(moves(c), [
    ['~npm~ms@0.7.2', '~npm~ms@0.7.3', 'version', true],
    ['~npm~ms@2.1.2', '~npm~ms@2.1.3', 'version', true],
  ])
  t.strictSame(via(find(c, '~npm~ms@0.7.2', '~npm~ms@0.7.3')), [
    `${wsA} ms`,
  ])
  t.strictSame(via(find(c, '~npm~ms@2.1.2', '~npm~ms@2.1.3')), [
    `${wsB} ms`,
  ])
  t.strictSame(slots(c), [
    [wsA, ['ms']],
    [wsB, ['ms']],
    [wsC, ['ms']],
  ])
  const added = find(c, wsC, wsC).slots[0]
  t.equal(added?.base, undefined, 'a slot only on head')
  t.equal(added?.head?.to?.id, '~npm~ms@1.0.0')
  t.notOk(
    c.pairs.some(p => p.head.id === '~npm~ms@1.0.0'),
    'no version is paired with the new one',
  )

  t.strictSame(
    moves(
      run(
        'multi-version-converge/before.json',
        'multi-version-converge/after.json',
      ),
    ),
    [
      // 2.1.3 was already locked for packages/b
      ['~npm~ms@2.1.2', '~npm~ms@2.1.3', 'version', false],
      ['~npm~ms@1.0.0', '~npm~ms@2.0.0', 'version', true],
    ],
  )
})

t.test('peer contexts', async t => {
  const r17 = '~npm~react@17.0.2'
  const r18 = '~npm~react@18.2.0'
  const r16 = '~npm~react@16.14.0'
  const uses0 =
    '~npm~use-sync-external-store@1.2.0~peer.e36bf6ab4f8a8ed0'
  const uses1 =
    '~npm~use-sync-external-store@1.2.0~peer.0df72515a50372ba'

  const single = run(
    'peer-set-rekey-single/before.json',
    'peer-set-rekey-single/after.json',
  )
  t.strictSame(moves(single), [
    [r17, r18, 'version', true],
    [uses0, uses1, 'instance', true],
  ])
  t.strictSame(via(find(single, r17, r18)), [
    `${root} react`,
    `${uses0} react`,
  ])
  t.strictSame(slots(single), [
    [root, ['react']],
    [r17, ['object-assign']],
  ])

  const workspaces = run(
    'peer-set-rekey-workspaces/before.json',
    'peer-set-rekey-workspaces/after.json',
  )
  t.strictSame(moves(workspaces), [
    // 18.2.0 was already locked for packages/b
    [r17, r18, 'version', false],
    [uses0, uses1, 'instance', true],
  ])
  t.strictSame(via(find(workspaces, uses0, uses1)), [
    `${wsA} use-sync-external-store`,
    `${wsB} use-sync-external-store`,
  ])

  t.strictSame(
    moves(
      run(
        'peer-set-rekey-workspaces/after.json',
        'peer-set-rekey-workspaces/split.json',
      ),
    ),
    [[r18, r16, 'version', false]],
  )
})

t.test('peer variants regrouped', async t => {
  const dir = 'peer-variants-regrouped'
  const ab = '~npm~zustand@4.5.5~peer.c0063485d4681f35'
  const withImmer = '~npm~zustand@4.5.5~peer.581514067416abc6'
  const withTypes = '~npm~zustand@4.5.5~peer.697792e5df9c0514'

  const appears = run(`${dir}/before.json`, `${dir}/after.json`)
  t.strictSame(
    moves(appears),
    [],
    'no pair for a variant that appears',
  )
  t.strictSame(slots(appears), [
    [wsC, ['@types/react', 'react', 'zustand']],
  ])

  // packages/a gains immer and joins the variant packages/b has
  t.strictSame(
    moves(run(`${dir}/after.json`, `${dir}/regrouped.json`)),
    [[ab, withImmer, 'instance', false]],
  )
  t.strictSame(
    moves(run(`${dir}/regrouped.json`, `${dir}/merged.json`)),
    [[withTypes, withImmer, 'instance', false]],
  )
  const merged = run(`${dir}/before.json`, `${dir}/merged.json`)
  t.strictSame(moves(merged), [[ab, withImmer, 'instance', false]])
  t.strictSame(slots(merged), [
    [wsA, ['immer']],
    [wsC, ['immer', 'react', 'zustand']],
  ])
})

t.test('a dependency already locked becomes direct', async t => {
  const c = run(
    'transitive-promoted-to-direct/before.json',
    'transitive-promoted-to-direct/after.json',
  )
  t.strictSame(moves(c), [])
  t.strictSame(slots(c), [[root, ['supports-color']]])
  t.equal(
    find(c, root, root).slots[0]?.head?.to?.id,
    '~npm~supports-color@7.2.0',
  )
})

t.test('a workspace that moved is one importer', async t => {
  const c = run(
    'workspaces/ws-renamed.json',
    'workspaces/ws-moved.json',
  )
  const moved = c.importers.filter(m => m.moved)
  t.strictSame(
    moved.map(m => [m.base?.id, m.head?.id]),
    [[wsC, 'workspace~libs+c']],
  )
  t.strictSame(moves(c), [[wsC, 'workspace~libs+c', 'same', true]])
  t.strictSame(slots(c), [], 'its slots were compared')
  t.equal(c.importers.length, 4)
})

t.test('the showcase commit', async t => {
  const base = graph('vltpkg-f9956d13/before.json')
  const head = graph('vltpkg-f9956d13/after.json')
  const c = correspond(base, head)
  const check = find(
    c,
    '~npm~@astrojs+check@0.9.9~peer.27',
    '~npm~@astrojs+check@0.9.10~peer.31',
  )
  t.match(check, { kind: 'version', continues: true })
  t.strictSame(via(check), ['workspace~www+docs @astrojs/check'])
  const yargs = find(c, '~npm~yargs@17.7.3', '~npm~yargs@18.1.0')
  t.match(yargs, { kind: 'version', continues: true })
  t.strictSame(via(yargs), [
    '~npm~@astrojs+check@0.9.9~peer.27 yargs',
  ])
  const cliui = find(c, '~npm~cliui@8.0.1', '~npm~cliui@9.0.1')
  t.match(cliui, { kind: 'version', continues: true })
  t.strictSame(via(cliui), ['~npm~yargs@17.7.3 cliui'])
  t.ok(c.pairs.length < 2 * (base.nodes.size + head.nodes.size))
})

t.test('slots that differ', async t => {
  const a1 = '~npm~a@1.0.0'
  const x = '~npm~x@1.0.0'
  const y = '~npm~y@1.0.0'
  const base = lock(
    [a1, '~npm~c@1.0.0', '~npm~d@1.0.0', x, '~npm~g@1.0.0'],
    [
      [root, 'a', `prod ^1.0.0 ${a1}`],
      [root, 'c', 'prod ^1.0.0 ~npm~c@1.0.0'],
      [root, 'd', 'prod ^1.0.0 ~npm~d@1.0.0'],
      [root, 'e', 'prod ^1.0.0 MISSING'],
      [root, 'f', `prod * ${x}`],
      [root, 'g', 'prod ^1.0.0 ~npm~g@1.0.0'],
      [root, 'w', `prod workspace:* ${wsA}`],
    ],
  )
  const head = lock(
    [
      '~npm~b@1.0.0',
      '~npm~c@1.0.0',
      '~npm~d@1.0.0',
      '~npm~e@1.0.0',
      y,
      '~npm~g@1.0.1',
    ],
    [
      [root, 'b', 'prod ^1.0.0 ~npm~b@1.0.0'],
      [root, 'c', 'dev ^1.0.0 ~npm~c@1.0.0'],
      [root, 'd', 'prod ~1.0.0 ~npm~d@1.0.0'],
      [root, 'e', 'prod ^1.0.0 ~npm~e@1.0.0'],
      [root, 'f', `prod * ${y}`],
      [root, 'g', 'prod ^1.0.0 ~npm~g@1.0.1'],
      [root, 'w', `prod workspace:* ${wsB}`],
    ],
  )
  const c = run(base, head)
  t.strictSame(slots(c), [
    [root, ['a', 'b', 'c', 'd', 'e', 'f', 'w']],
  ])
  const slot = (name: string) =>
    find(c, root, root).slots.find(s => s.name === name)
  t.ok(slot('a')?.base && !slot('a')?.head, 'a slot only on base')
  t.ok(slot('b')?.head && !slot('b')?.base, 'a slot only on head')
  t.equal(slot('e')?.base?.to, undefined, 'unresolved on base')
  t.equal(slot('e')?.head?.to?.id, '~npm~e@1.0.0')
  t.strictSame(moves(c), [
    [x, y, 'other', false],
    ['~npm~g@1.0.0', '~npm~g@1.0.1', 'version', true],
    [wsA, wsB, 'other', false],
  ])
  t.strictSame(via(find(c, x, y)), [`${root} f`])
})

t.test('a cycle is walked once', async t => {
  const side = (v: string) =>
    lock(
      [`~npm~a@${v}`, `~npm~b@${v}`],
      [
        [root, 'a', `prod ^1.0.0 ~npm~a@${v}`],
        [`~npm~a@${v}`, 'b', `prod ^1.0.0 ~npm~b@${v}`],
        [`~npm~b@${v}`, 'a', `prod ^1.0.0 ~npm~a@${v}`],
      ],
    )
  const c = run(side('1.0.0'), side('1.0.1'))
  t.strictSame(moves(c), [
    ['~npm~a@1.0.0', '~npm~a@1.0.1', 'version', true],
    ['~npm~b@1.0.0', '~npm~b@1.0.1', 'version', true],
  ])
  t.equal(c.pairs.length, 3)
  t.strictSame(via(find(c, '~npm~a@1.0.0', '~npm~a@1.0.1')), [
    `${root} a`,
    '~npm~b@1.0.0 a',
  ])
})

t.test('an absent side', async t => {
  const data = lock(
    ['~npm~a@1.0.0'],
    [
      [root, 'a', 'prod ^1.0.0 ~npm~a@1.0.0'],
      [wsA, 'a', 'prod ^1.0.0 ~npm~a@1.0.0'],
    ],
  )
  const empty = lock([], [])
  const noBase = run(empty, data, { base: true })
  t.strictSame(noBase.pairs, [], 'nothing is seeded')
  t.strictSame(
    noBase.importers.map(m => [m.base?.id, m.head?.id, m.moved]),
    [
      [undefined, root, false],
      [undefined, wsA, false],
    ],
  )
  const noHead = run(data, empty, { head: true })
  t.strictSame(noHead.pairs, [])
  t.strictSame(
    noHead.importers.map(m => [m.base?.id, m.head?.id, m.moved]),
    [
      [root, undefined, false],
      [wsA, undefined, false],
    ],
  )
})

t.test('records no importer reaches are compared', async t => {
  const side = (v: string) =>
    lock(
      ['~npm~lone@1.0.0', `~npm~dep@${v}`],
      [['~npm~lone@1.0.0', 'dep', `prod * ~npm~dep@${v}`]],
    )
  const c = run(side('1.0.0'), side('2.0.0'))
  t.strictSame(moves(c), [
    ['~npm~dep@1.0.0', '~npm~dep@2.0.0', 'version', true],
  ])
  t.strictSame(via(find(c, '~npm~dep@1.0.0', '~npm~dep@2.0.0')), [
    '~npm~lone@1.0.0 dep',
  ])
})

t.test('instances no slot leads to', async t => {
  await t.test('one on each side', async t => {
    // the alias that led to it was renamed
    const one = '~npm~swr@2.0.0~peer.1'
    const two = '~npm~swr@2.0.0~peer.2'
    const c = run(
      lock(
        [one, '~npm~q@1.0.0'],
        [
          [root, 'old', `prod npm:swr@^2.0.0 ${one}`],
          [one, 'q', 'peer ^1.0.0 ~npm~q@1.0.0'],
        ],
      ),
      lock(
        [two, '~npm~q@1.0.0'],
        [
          [root, 'new', `prod npm:swr@^2.0.0 ${two}`],
          [two, 'q', 'peer ^1.0.0 || ^2.0.0 ~npm~q@1.0.0'],
        ],
      ),
    )
    t.strictSame(moves(c), [[one, two, 'instance', true]])
    t.strictSame(via(find(c, one, two)), [], 'no slot led to it')
    t.strictSame(slots(c), [
      [root, ['new', 'old']],
      [one, ['q']],
    ])
  })

  await t.test('several on a side', async t => {
    const p = (peer: string) => `~npm~p@1.0.0~peer.${peer}`
    const q1 = '~npm~q@1.0.0'
    const q2 = '~npm~q@2.0.0'
    const c = run(
      lock(
        [p('a'), p('b'), p('e'), q1, q2],
        [
          [p('a'), 'q', `prod ^1.0.0 ${q1}`],
          [p('b'), 'q', `prod ^2.0.0 ${q2}`],
        ],
      ),
      lock(
        [p('c'), p('d'), q1, q2],
        [
          [p('c'), 'q', `prod ^2.0.0 ${q2}`],
          [p('d'), 'q', `dev ^1.0.0 ${q1}`],
        ],
      ),
    )
    t.strictSame(
      moves(c),
      [
        [p('b'), p('c'), 'instance', true],
        [p('a'), p('d'), 'instance', true],
      ],
      'the same slots first, then in id order; one is left over',
    )
    t.strictSame(slots(c), [[p('a'), ['q']]])
  })

  await t.test('an instance a slot continued', async t => {
    const a = (peer: string) => `~npm~a@1.0.0~peer.${peer}`
    const b = (peer: string) => `~npm~b@1.0.0~peer.${peer}`
    const c = run(
      lock(
        [a('1'), b('0'), b('1')],
        [[a('1'), 'b', `prod * ${b('1')}`]],
      ),
      lock(
        [a('2'), b('2'), b('3')],
        [[a('2'), 'b', `prod * ${b('2')}`]],
      ),
    )
    t.strictSame(moves(c), [
      [a('1'), a('2'), 'instance', true],
      [b('1'), b('2'), 'instance', true],
      [b('0'), b('3'), 'instance', true],
    ])
    t.strictSame(via(find(c, b('1'), b('2'))), [`${a('1')} b`])
  })
})

t.test('too many pairs', async t => {
  // ten parents whose ten slots each lead to another child on head:
  // every child of base is paired with every child of head
  const n = 10
  const child = (i: number) => `~npm~c${i % n}@1.0.0`
  const side = (step: number) => {
    const parents = Array.from(
      { length: n },
      (_, i) => `~npm~p${i}@1.0.0`,
    )
    return lock(
      [...parents, ...parents.map((_, i) => child(i))],
      parents.flatMap((p, i) => [
        [root, `p${i}`, `prod * ${p}`] as EdgeRecord,
        ...parents.map(
          (_, j) =>
            [
              p,
              `s${j}`,
              `prod * ${child(i + step * j)}`,
            ] as EdgeRecord,
        ),
      ]),
    )
  }
  const base = graph(side(1))
  const head = graph(side(2))
  t.throws(() => correspond(base, head), {
    message: /too different/,
    cause: {
      code: 'EINVAL',
      max: 2 * (base.nodes.size + head.nodes.size),
    },
  })
})

t.test('the key order of a lockfile does not matter', async t => {
  const reversed = (path: string) => {
    const data = fixture(path)
    return {
      ...data,
      nodes: Object.fromEntries(Object.entries(data.nodes).reverse()),
      edges: Object.fromEntries(Object.entries(data.edges).reverse()),
    }
  }
  const all = (c: Correspondence) =>
    c.pairs.map(p => [
      p.base.id,
      p.head.id,
      p.kind,
      p.continues,
      via(p),
      p.slots.map(s => s.name),
    ])
  const dir = 'multi-version-two-to-three'
  t.strictSame(
    all(
      run(
        reversed(`${dir}/before.json`),
        reversed(`${dir}/after.json`),
      ),
    ),
    all(run(`${dir}/before.json`, `${dir}/after.json`)),
  )
})

t.test('slotSpec', async t => {
  const g = graph(lock([], []))
  t.equal(
    slotSpec(new Edge('prod', Spec.parse('a', ''), g.mainImporter)),
    '*',
    'an empty spec is stored as *',
  )
  t.equal(
    slotSpec(
      new Edge('prod', Spec.parse('a', '^1.0.0'), g.mainImporter),
    ),
    '^1.0.0',
  )
})
