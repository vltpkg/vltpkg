import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type {
  LockfileData,
  LockfileDiff,
  LockfileDiffTypes,
} from '@vltpkg/graph'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { directRows } from '../../../src/commands/diff/rows.ts'
import type { DirectRow } from '../../../src/commands/diff/rows.ts'
import { cmp } from '../../../src/commands/diff/text.ts'

type PackageRef = LockfileDiffTypes.PackageRef
type Side = LockfileDiffTypes.Side
type Nodes = Record<string, unknown[]>

const fixtures = resolve(
  import.meta.dirname,
  '../../../../graph/test/fixtures/lockfile-diff',
)

const read = (path: string) =>
  JSON.parse(
    readFileSync(resolve(fixtures, path), 'utf8'),
  ) as LockfileData

const file = (arg: string): Side => ({
  kind: 'file',
  arg,
  path: arg,
  absent: false,
})

const diff = (base: LockfileData, head: LockfileData) => {
  const side = (data: LockfileData) => ({
    data,
    graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
  })
  return lockfileDiff(side(base), side(head), {
    base: file('./base.json'),
    head: file('./head.json'),
  })
}

/** two fixture files, read in place */
const pair = (base: string, head: string) =>
  diff(read(base), read(head))

/** a fixture against a copy of a fixture edited in code */
const edited = (
  base: string,
  path: string,
  edit: (head: LockfileData, nodes: Nodes) => void,
) => {
  const head = read(path)
  edit(head, head.nodes)
  return diff(read(base), head)
}

const ref = ({ kind, name, version }: PackageRef) =>
  `${kind ? `${kind} ` : ''}${name}@${version}`

/** the values of a row, its indexes read back from the diff */
const view = (result: LockfileDiff, r: DirectRow) => ({
  name: r.name,
  sign: r.sign,
  from: r.from && ref(r.from),
  to: r.to && ref(r.to),
  movement: r.movement,
  otherPackage: r.otherPackage,
  types: r.types,
  specs: r.specs,
  workspaces: result.sets[r.set]?.map(i => result.importers[i]),
  locked: r.locked,
  brings: r.brings,
  bins: r.bins,
  peers: r.peers.map(ref),
  slots: r.slots.map(s => s.name),
  moves: r.moves.map(m => `${m.from} → ${m.to}`),
  package:
    r.packageIndex === undefined ?
      undefined
    : result.packages[r.packageIndex]?.name,
  gone: r.gone?.version,
  fresh: r.fresh?.version,
})

const views = (result: LockfileDiff) =>
  directRows(result).map(r => view(result, r))

/** the values of a row that says no more than its edit */
const plain = {
  sign: undefined,
  movement: undefined,
  otherPackage: undefined,
  workspaces: ['.'],
  locked: undefined,
  brings: { added: 0, removed: 0 },
  bins: { added: [], dropped: [] },
  peers: [],
  slots: [],
  moves: [],
  package: undefined,
  gone: undefined,
  fresh: undefined,
}

const patch = {
  direction: 'up',
  releaseType: 'patch',
  withinCaret: true,
} as const
const major = {
  direction: 'up',
  releaseType: 'major',
  withinCaret: false,
} as const

t.test('every fixture pair', async t => {
  type Named = Pick<PackageRef, 'kind' | 'name'>
  const same = (a?: Named, b?: Named) =>
    a?.kind === b?.kind && a?.name === b?.name
  for (const dir of readdirSync(fixtures).sort(cmp)) {
    const files = readdirSync(resolve(fixtures, dir)).sort(cmp)
    for (const base of files) {
      for (const head of files) {
        if (base === head) continue
        const result = pair(`${dir}/${base}`, `${dir}/${head}`)
        const rows = directRows(result)
        const name = `${dir}: ${base} to ${head}`
        t.strictSame(
          rows.map(r => r.change),
          result.dependencies,
          `${name}: one row per edit, in order`,
        )
        t.equal(
          new Set(rows.map(r => r.key)).size,
          rows.length,
          `${name}: one key per row`,
        )
        for (const [i, r] of rows.entries()) {
          const at = `${name}: ${r.name}`
          t.equal(r.index, i, at)
          t.equal(r.change, result.dependencies[i], at)
          t.equal((JSON.parse(r.key) as unknown[])[0], 'direct', at)
          t.equal(r.set, r.change.importers, at)
          t.equal(r.target, r.to ?? r.from, at)
          t.ok(
            r.packageIndex === undefined ?
              !result.packages.some(p => same(p, r.target))
            : same(result.packages[r.packageIndex], r.target),
            `${at}: the package of its target`,
          )
          if (r.movement) {
            t.ok(same(r.from, r.to), `${at}: a move of one package`)
            t.notOk(r.otherPackage, at)
          }
          t.equal(
            !!r.otherPackage,
            !r.sign && !same(r.from, r.to),
            `${at}: another package on one side`,
          )
          t.ok(
            r.moves.every(
              m =>
                m.from === r.from?.version && m.to === r.to?.version,
            ),
            `${at}: moves between its versions`,
          )
          t.ok(
            !r.gone ||
              (r.gone.on === 'base' &&
                r.gone.version === r.from?.version),
            at,
          )
          t.ok(
            !r.fresh ||
              (r.fresh.on === 'head' &&
                r.fresh.version === r.to?.version),
            at,
          )
        }
      }
    }
  }
})

t.test('versions, movement and workspaces', async t => {
  t.strictSame(
    views(
      pair(
        'multi-version-two-to-three/before.json',
        'multi-version-two-to-three/after.json',
      ),
    ),
    [
      {
        ...plain,
        name: 'ms',
        from: 'ms@0.7.2',
        to: 'ms@0.7.3',
        movement: patch,
        types: ['prod'],
        specs: ['0.7.2', '0.7.3'],
        workspaces: ['packages/a'],
        moves: ['0.7.2 → 0.7.3'],
        package: 'ms',
        gone: '0.7.2',
        fresh: '0.7.3',
      },
      {
        ...plain,
        name: 'ms',
        from: 'ms@2.1.2',
        to: 'ms@2.1.3',
        movement: patch,
        types: ['prod'],
        specs: ['2.1.2', '2.1.3'],
        workspaces: ['packages/b'],
        moves: ['2.1.2 → 2.1.3'],
        package: 'ms',
        gone: '2.1.2',
        fresh: '2.1.3',
      },
      {
        ...plain,
        name: 'ms',
        sign: '+',
        from: undefined,
        to: 'ms@1.0.0',
        types: ['prod'],
        specs: ['1.0.0'],
        workspaces: ['packages/c'],
        package: 'ms',
        fresh: '1.0.0',
      },
    ],
  )

  // a version that stays on one end: no bins, and the move is a
  // retarget
  t.strictSame(
    views(
      pair(
        'multi-version-converge/before.json',
        'multi-version-converge/after.json',
      ),
    ).map(({ from, to, movement, moves, gone, fresh, bins }) => ({
      from,
      to,
      movement,
      moves,
      gone,
      fresh,
      bins,
    })),
    [
      {
        from: 'ms@1.0.0',
        to: 'ms@2.0.0',
        movement: major,
        moves: ['1.0.0 → 2.0.0'],
        gone: '1.0.0',
        fresh: '2.0.0',
        bins: { added: [], dropped: [] },
      },
      {
        from: 'ms@2.1.2',
        to: 'ms@2.1.3',
        movement: patch,
        moves: ['2.1.2 → 2.1.3'],
        gone: '2.1.2',
        fresh: undefined,
        bins: { added: [], dropped: [] },
      },
    ],
  )

  // the bins of a version new on head, against one that stays: none
  const [, stays] = views(
    edited(
      'multi-version-converge/after.json',
      'multi-version-converge/before.json',
      (_, nodes) => {
        nodes['~npm~ms@2.1.2']![8] = { ms: 'bin.js' }
      },
    ),
  )
  t.strictSame(
    stays && {
      from: stays.from,
      to: stays.to,
      gone: stays.gone,
      fresh: stays.fresh,
      bins: stays.bins,
    },
    {
      from: 'ms@2.1.3',
      to: 'ms@2.1.2',
      gone: undefined,
      fresh: '2.1.2',
      bins: { added: [], dropped: [] },
    },
    'no bins when one end is on both sides',
  )

  const [glob] = views(
    pair('upgrade-major/after.json', 'upgrade-major/before.json'),
  )
  t.strictSame(
    glob && {
      movement: glob.movement,
      brings: glob.brings,
      bins: glob.bins,
      slots: glob.slots.length,
    },
    {
      movement: {
        direction: 'down',
        releaseType: 'major',
        withinCaret: false,
      },
      brings: { added: 7, removed: 31 },
      bins: { added: [], dropped: ['glob'] },
      slots: 11,
    },
    'a downgrade that drops a bin',
  )

  const git = 'git~github_cnpm+abbrev-js~v4.0.0'
  const codeload =
    'https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/'
  const commit = '7dad0ef8d3f10af8ebd462c3853b73247b5c00d5'
  const [abbrev] = views(
    edited(
      'gitdep/gitdep-added.json',
      'gitdep/gitdep-added.json',
      (_, nodes) => {
        nodes[git]![2] = 'sha512-x=='
        nodes[git]![3] = codeload + commit
      },
    ),
  )
  t.match(
    abbrev,
    {
      movement: { direction: 'other' },
      to: `git github:npm/abbrev-js@${commit}`,
      specs: ['github:npm/abbrev-js#v4.0.0'],
      package: 'github:npm/abbrev-js',
    },
    'a git dependency locked to another commit',
  )
})

t.test('dependency types and specs', async t => {
  t.strictSame(
    views(pair('prod-to-dev/before.json', 'prod-to-dev/after.json')),
    [
      {
        ...plain,
        name: 'chalk',
        from: 'chalk@4.1.2',
        to: 'chalk@4.1.2',
        types: ['prod', 'dev'],
        specs: ['4.1.2'],
      },
    ],
  )
  t.strictSame(
    views(
      pair(
        'spec-range-only/before.json',
        'spec-range-only/after.json',
      ),
    ),
    [
      {
        ...plain,
        name: 'ms',
        from: 'ms@2.1.3',
        to: 'ms@2.1.3',
        types: ['prod'],
        specs: ['^2.1.3', '~2.1.3'],
      },
    ],
  )
})

t.test('a version that was already locked, or stays', async t => {
  const promoted = 'transitive-promoted-to-direct'
  const supports = {
    ...plain,
    name: 'supports-color',
    types: ['prod'],
    specs: ['^7.1.0'],
  }
  t.strictSame(
    views(pair(`${promoted}/before.json`, `${promoted}/after.json`)),
    [
      {
        ...supports,
        sign: '+',
        from: undefined,
        to: 'supports-color@7.2.0',
        locked: 'already',
      },
    ],
  )
  t.strictSame(
    views(pair(`${promoted}/after.json`, `${promoted}/before.json`)),
    [
      {
        ...supports,
        sign: '-',
        from: 'supports-color@7.2.0',
        to: undefined,
        locked: 'stays',
      },
    ],
  )

  // a workspace is never locked
  const [ws] = directRows(
    pair(
      'workspaces/before.json',
      'workspaces/ws-depends-on-ws.json',
    ),
  )
  t.equal(ws?.sign, '+')
  t.equal(ws?.target?.kind, 'workspace')
  t.equal(ws?.locked, undefined)

  // a version new on head is not locked
  const [, localB] = directRows(
    pair(
      'file-link-remote/file-added.json',
      'file-link-remote/file-to-link.json',
    ),
  )
  t.equal(localB?.sign, '+')
  t.equal(localB?.target?.kind, 'file')
  t.equal(localB?.fresh?.on, 'head')
  t.equal(localB?.locked, undefined)
})

t.test('bins and brings of a version that came or went', async t => {
  const esbuild = 'optional-platform-packages'
  const [added] = views(
    pair(`${esbuild}/before.json`, `${esbuild}/esbuild-added.json`),
  )
  const [removed] = views(
    pair(`${esbuild}/esbuild-added.json`, `${esbuild}/before.json`),
  )
  t.strictSame(
    [added, removed].map(v => v && [v.sign, v.brings, v.bins]),
    [
      [
        '+',
        { added: 23, removed: 0 },
        { added: ['esbuild'], dropped: [] },
      ],
      [
        '-',
        { added: 0, removed: 23 },
        { added: [], dropped: ['esbuild'] },
      ],
    ],
  )
})

t.test('another package, or nothing, on one side', async t => {
  t.strictSame(
    views(
      edited(
        'npm-alias/alias-added.json',
        'npm-alias/alias-retargeted.json',
        (_, nodes) => {
          nodes['~npm~mri@1.2.0']![8] = { mri: 'bin.js' }
        },
      ),
    ),
    [
      {
        ...plain,
        name: 'foo',
        from: 'ms@2.1.3',
        to: 'mri@1.2.0',
        otherPackage: true,
        types: ['prod'],
        specs: ['npm:ms@2.1.3', 'npm:mri@1.2.0'],
        bins: { added: ['mri'], dropped: [] },
        package: 'mri',
        gone: '2.1.3',
        fresh: '1.2.0',
      },
    ],
  )

  const missing = (head: LockfileData) => {
    head.edges['file~_d chalk'] = 'prod 4.1.2 MISSING'
  }
  const chalk = { ...plain, name: 'chalk', types: ['prod'] }
  t.strictSame(
    views(
      edited(
        'add-prod-dep/before.json',
        'add-prod-dep/after.json',
        missing,
      ),
    ),
    [
      {
        ...chalk,
        sign: '+',
        from: undefined,
        to: undefined,
        specs: ['4.1.2'],
      },
    ],
    'an added dependency that resolves to nothing',
  )
  t.strictSame(
    views(
      edited(
        'add-prod-dep/after.json',
        'add-prod-dep/after.json',
        missing,
      ),
    ),
    [
      {
        ...chalk,
        from: 'chalk@4.1.2',
        to: undefined,
        otherPackage: true,
        specs: ['4.1.2'],
      },
    ],
    'a dependency that no longer resolves, on a version that stays',
  )
  t.strictSame(
    views(
      edited(
        'add-prod-dep/after.json',
        'add-prod-dep/after.json',
        (head, nodes) => {
          nodes['file~chalk'] = [0, 'chalk', null, 'chalk']
          head.edges['file~_d chalk'] = 'prod file:chalk file~chalk'
        },
      ),
    ),
    [
      {
        ...chalk,
        from: 'chalk@4.1.2',
        to: 'file chalk@',
        otherPackage: true,
        specs: ['4.1.2', 'file:./chalk'],
        package: 'chalk',
        fresh: '',
      },
    ],
    'a dependency on another kind of package of the same name',
  )
})

t.test('the peers and dependencies that moved with it', async t => {
  const moved = (result: LockfileDiff) =>
    views(result).map(
      ({ name, to, movement, brings, peers, slots, moves }) => ({
        name,
        to,
        movement,
        brings,
        peers,
        slots,
        moves,
      }),
    )
  t.strictSame(
    moved(
      pair(
        'peer-set-rekey-single/before.json',
        'peer-set-rekey-single/after.json',
      ),
    ),
    [
      {
        name: 'react',
        to: 'react@18.2.0',
        movement: major,
        brings: { added: 0, removed: 1 },
        peers: ['use-sync-external-store@1.2.0'],
        slots: ['object-assign'],
        moves: ['17.0.2 → 18.2.0'],
      },
    ],
  )
  // moved as a retarget: the version of one end stays
  t.strictSame(
    moved(
      pair(
        'peer-set-rekey-workspaces/before.json',
        'peer-set-rekey-workspaces/split.json',
      ),
    ),
    [
      {
        name: 'react',
        to: 'react@18.2.0',
        movement: major,
        brings: { added: 0, removed: 0 },
        peers: ['use-sync-external-store@1.2.0'],
        slots: [],
        moves: ['17.0.2 → 18.2.0'],
      },
      {
        name: 'react',
        to: 'react@16.14.0',
        movement: { ...major, direction: 'down' },
        brings: { added: 2, removed: 0 },
        peers: [],
        slots: [],
        moves: ['18.2.0 → 16.14.0'],
      },
    ],
  )

  // the moves of a package between other versions or that share one
  // end with the row, consumers that moved too or are not peers, and
  // lists in the order of the moves
  const result = structuredClone(
    pair(
      'multi-version-two-to-three/before.json',
      'multi-version-two-to-three/after.json',
    ),
  )
  const peer = (name: string) => ({
    name,
    version: '1.0.0',
    peer: true as const,
  })
  const slot = (name: string) => ({
    name,
    to: { type: 'prod' as const, spec: '^1' },
  })
  const moves = [
    {
      from: '0.7.2',
      to: '0.7.3',
      consumers: [
        peer('b'),
        { ...peer('c'), was: '0.9.0' },
        { name: 'd', version: '1.0.0' },
      ],
      dependencies: [slot('x')],
    },
    { from: '2.1.2', to: '2.1.3', consumers: [peer('e')] },
    {
      from: '0.7.2',
      to: '0.8.0',
      consumers: [peer('f')],
      dependencies: [slot('z')],
    },
  ]
  const retargets = [
    {
      from: '0.7.2',
      to: '0.7.3',
      consumers: [peer('a'), peer('b')],
      dependencies: [slot('x'), slot('y')],
    },
    { from: '0.6.0', to: '0.7.3', consumers: [peer('g')] },
  ]
  result.packages = result.packages.map(p =>
    p.name === 'ms' ? { ...p, moves, retargets } : p,
  )
  const [first, second, third] = directRows(result)
  t.strictSame(first?.moves, [moves[0], retargets[0]])
  t.strictSame(first?.peers.map(ref), [
    'b@1.0.0',
    'a@1.0.0',
    'b@1.0.0',
  ])
  t.strictSame(
    first?.slots.map(s => s.name),
    ['x', 'x', 'y'],
  )
  t.strictSame(second?.peers.map(ref), ['e@1.0.0'])
  t.strictSame(second?.slots, [])
  t.strictSame(third?.moves, [], 'no movement, no moves')

  // a move of a package the diff has no entry for
  result.packages = result.packages.filter(p => p.name !== 'ms')
  const [lone] = directRows(result)
  t.ok(lone?.movement)
  t.equal(lone?.packageIndex, undefined)
  t.strictSame(lone?.moves, [])
  t.equal(lone?.gone, undefined)
  t.equal(lone?.fresh, undefined)
})

t.test('a key that holds whatever else the diff says', async t => {
  const result = pair(
    'multi-version-two-to-three/before.json',
    'multi-version-two-to-three/after.json',
  )
  const before = directRows(result)
  const [first] = result.dependencies
  const more = directRows({
    ...result,
    dependencies: [
      { ...first!, name: 'a' },
      ...[...result.dependencies].reverse(),
    ],
  })
  t.equal(
    before[0]?.key,
    JSON.stringify(['direct', 'ms', first?.from, first?.to]),
  )
  t.strictSame(
    more.slice(1).map(r => [r.key, r.index]),
    [...before].reverse().map(r => [r.key, 3 - r.index]),
  )
  t.not(more[0]?.key, before[0]?.key)

  // two edits that differ only in the url credentials the diff hides
  const url = 'https://registry.npmjs.org/ms/-/ms-2.1.2.tgz'
  const id = 'remote~https_c++registry.npmjs.org+ms+-+ms-2.1.2.tgz'
  const node = (token: string) => [0, 'ms', null, `${url}?${token}`]
  const twins = directRows(
    edited(
      'workspaces/before.json',
      'workspaces/before.json',
      (head, nodes) => {
        nodes[`${id}_mtoken=one`] = node('token=one')
        nodes[`${id}_mtoken=two`] = node('token=two')
        head.edges['workspace~packages+a ms-tarball'] =
          `prod ${url}?token=one ${id}_mtoken=one`
        head.edges['workspace~packages+b ms-tarball'] =
          `prod ${url}?token=two ${id}_mtoken=two`
      },
    ),
  )
  const [one, two] = twins
  const added = ['direct', 'ms-tarball', null, one?.change.to]
  t.equal(twins.length, 2)
  t.strictSame(two?.change.to, one?.change.to)
  t.strictSame(
    twins.map(r => r.key),
    [JSON.stringify(added), JSON.stringify([...added, 1])],
    'told apart by their order',
  )
})
