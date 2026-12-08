import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type {
  LockfileData,
  LockfileDiff,
  LockfileDiffTypes,
} from '@vltpkg/graph'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import {
  advisoryRows,
  checkRows,
  directRows,
  families,
  FOLD,
  foldedRows,
  transitiveRows,
} from '../../../src/commands/diff/rows.ts'
import type {
  CheckKeys,
  CheckRow,
  DirectRow,
  FoldedRow,
  TransitiveRow,
} from '../../../src/commands/diff/rows.ts'
import { cmp } from '../../../src/commands/diff/text.ts'

type Advisory = LockfileDiffTypes.Advisory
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

/** the values of a transitive row, its indexes read back */
const transitiveView = (result: LockfileDiff, r: TransitiveRow) => ({
  kind: r.kind,
  rank: r.rank,
  sign: r.sign,
  from: r.from && ref(r.from),
  to: r.to && ref(r.to),
  movement: r.movement && {
    direction: r.movement.direction,
    releaseType: r.movement.releaseType,
    withinCaret: r.movement.withinCaret,
  },
  only: r.only,
  via: r.via?.name,
  workspaces:
    r.set === undefined ?
      undefined
    : result.sets[r.set]?.map(i => result.importers[i]),
  update: r.update,
  follows: r.follows,
  importers: r.importers.map(set =>
    result.sets[set]?.map(i => result.importers[i]),
  ),
  consumers: r.consumers.map(ref),
  kept: r.kept.map(ref),
  peers: r.peers.map(ref),
  next: r.next,
  stays: r.stays,
  alreadyLocked: r.alreadyLocked,
  slots: r.slots.map(s => s.name),
  moves: r.moves.map(m => `${m.from} → ${m.to}`),
  package: result.packages[r.packageIndex]?.name,
  gone: r.gone?.version,
  fresh: r.fresh?.version,
})

const transitiveViews = (result: LockfileDiff) =>
  transitiveRows(result).map(r => transitiveView(result, r))

/** the values a transitive row that says no more than its kind has */
const bare = {
  sign: undefined,
  movement: undefined,
  only: undefined,
  via: undefined,
  workspaces: undefined,
  update: undefined,
  follows: undefined,
  importers: [],
  consumers: [],
  kept: [],
  peers: [],
  next: [],
  stays: undefined,
  alreadyLocked: undefined,
  slots: [],
  moves: [],
  gone: undefined,
  fresh: undefined,
}

/** the values of a folded class */
const foldedView = (f: FoldedRow) => ({
  kind: f.kind,
  members: f.members.map(ref),
  ...(f.kind === 'variants' ? { n: f.members.map(m => m.n) }
  : f.kind === 'links' ? { links: f.links }
  : f.kind === 'stored' ?
    { field: f.field, changes: f.changes.length }
  : f.kind === 'dev-only' ? { side: f.side }
  : f.kind === 'flag' ?
    { side: f.side, flag: f.flag, ids: f.inconsistencies.length }
  : f.kind === 'stored-flag' ?
    { field: f.content.field, to: f.content.to }
  : {}),
})

/** the values of a check row */
const checkView = (r: CheckRow) => {
  switch (r.kind) {
    case 'unclassified':
      return {
        kind: r.kind,
        record: r.record,
        keys: r.differences.map(u => u.key),
      }
    case 'option':
      return { kind: r.kind, option: r.option }
    case 'content':
      return {
        kind: r.kind,
        field: r.content.field,
        change: r.content.change,
        members: r.members.map(ref),
        integrity: r.integrity.map(ref),
      }
    case 'name':
      return {
        kind: r.kind,
        side: r.inconsistency.side,
        package: ref(r.inconsistency.package),
        found: r.inconsistency.found,
      }
    case 'cause':
      return {
        kind: r.kind,
        cause: r.cause,
        members: r.members.map(ref),
        of: r.of,
      }
    case 'advisory':
      return {
        kind: r.kind,
        package: ref(r.ref),
        ids: r.advisories.map(a => a.id),
        from: r.from,
      }
  }
}

const checkViews = (result: LockfileDiff, keys?: CheckKeys) =>
  checkRows(result, keys).map(checkView)

// lockfiles written in the test
const root = joinDepIDTuple(['file', '.'])
const pkg = (spec: string, extra?: string) =>
  joinDepIDTuple(['registry', 'npm', spec, extra])
type Edge = [from: DepID, name: string, value: string]
const lock = (ids: DepID[], edges: Edge[]): LockfileData => ({
  lockfileVersion: 1,
  options: {},
  nodes: Object.fromEntries(
    ids.map(id => [
      id,
      [0, String(id.split('~')[2]).replace(/@.*/, ''), 'sha512-x=='],
    ]),
  ),
  edges: Object.fromEntries(
    edges.map(([from, name, value]) => [`${from} ${name}`, value]),
  ) as LockfileData['edges'],
})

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

        const transitive = transitiveRows(result)
        const folded = foldedRows(result)
        const checks = checkRows(result)
        const keys = [
          ['direct', rows.map(r => r.key)],
          ['transitive', transitive.map(r => r.key)],
          ['folded', folded.map(r => r.key)],
          ['check', checks.map(r => r.key)],
        ] as const
        const all = keys.flatMap(([, list]) => list)
        t.equal(
          new Set(all).size,
          all.length,
          `${name}: one key per row of any kind`,
        )
        for (const [first, list] of keys) {
          t.ok(
            list.every(
              key => (JSON.parse(key) as unknown[])[0] === first,
            ),
            `${name}: keys led by '${first}'`,
          )
        }
        for (const r of transitive) {
          const at = `${name}: ${r.kind} ${ref(r.target)}`
          t.equal(r.direct, false, at)
          t.ok(
            same(result.packages[r.packageIndex], r.target),
            `${at}: its package`,
          )
          t.equal(r.target, r.to ?? r.from, at)
          t.equal(
            r.family !== undefined,
            !!r.only && r.rank >= 2,
            `${at}: a family when it may fold`,
          )
          t.ok(
            r.moves.every(
              m =>
                m.from === r.from?.version && m.to === r.to?.version,
            ),
            `${at}: moves between its versions`,
          )
          t.strictSame(
            r.kept,
            r.consumers.filter(c => !c.was),
            `${at}: kept`,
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
        t.ok(
          folded.every(f => f.members.length),
          `${name}: classes with members`,
        )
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

t.test('transitive rows', async t => {
  const update = pair(
    'transitive-only-update/before.json',
    'transitive-only-update/after.json',
  )
  t.strictSame(transitiveViews(update), [
    {
      ...bare,
      kind: 'replacement',
      rank: 4,
      from: 'supports-color@7.1.0',
      to: 'supports-color@7.2.0',
      movement: {
        direction: 'up',
        releaseType: 'minor',
        withinCaret: true,
      },
      via: 'chalk',
      workspaces: ['.'],
      update: 'minor',
      consumers: ['chalk@4.1.2'],
      kept: ['chalk@4.1.2'],
      moves: ['7.1.0 → 7.2.0'],
      package: 'supports-color',
      gone: '7.1.0',
      fresh: '7.2.0',
    },
  ])
  const [replaced] = transitiveRows(update)
  const [entry] = update.packages
  t.equal(
    replaced?.replacement,
    entry?.replacements?.[0],
    'its entry',
  )
  t.equal(replaced?.movement, replaced?.replacement)
  t.strictSame(replaced && JSON.parse(replaced.key), [
    'transitive',
    'replacement',
    null,
    'supports-color',
    '7.1.0',
    '7.2.0',
  ])

  // versions added, removed and next to a version that stays
  const added = pair(
    'add-prod-dep/before.json',
    'add-prod-dep/after.json',
  )
  const plus = {
    ...bare,
    kind: 'version',
    rank: 6,
    sign: '+',
    from: undefined,
    via: 'chalk',
    workspaces: ['.'],
  }
  t.strictSame(transitiveViews(added).slice(0, 2), [
    {
      ...plus,
      to: 'ansi-styles@4.3.0',
      package: 'ansi-styles',
      fresh: '4.3.0',
    },
    {
      ...plus,
      to: 'color-convert@2.0.1',
      package: 'color-convert',
      fresh: '2.0.1',
    },
  ])
  t.strictSame(
    transitiveViews(
      pair('add-prod-dep/after.json', 'add-prod-dep/before.json'),
    )[0],
    {
      ...plus,
      rank: 7,
      sign: '-',
      from: 'ansi-styles@4.3.0',
      to: undefined,
      package: 'ansi-styles',
      fresh: undefined,
      gone: '4.3.0',
    },
  )
  t.strictSame(
    transitiveViews(
      pair(
        'transitive-promoted-to-direct/before.json',
        'transitive-promoted-to-direct/after.json',
      ),
    ),
    [],
    'a version a direct row names',
  )
  t.notOk(
    transitiveViews(
      pair('upgrade-major/before.json', 'upgrade-major/after.json'),
    ).some(r => r.package === 'glob'),
    'nor a move a direct row says',
  )

  const relock = 'vltpkg-7b624ae1d'
  const down = transitiveViews(
    pair(`${relock}/after.json`, `${relock}/before.json`),
  )
  const espree = down.filter(r => r.package === 'espree')
  t.equal(espree.length, 2, 'two rows of espree')
  t.match(espree, [
    {
      kind: 'version',
      rank: 5,
      sign: '+',
      to: 'espree@10.4.0',
      next: ['11.2.0'],
      only: 'dev',
      fresh: '10.4.0',
    },
    {
      kind: 're-resolution',
      rank: 0,
      from: 'espree@11.2.0',
      to: 'espree@10.4.0',
      movement: { direction: 'down', releaseType: 'major' },
      consumers: ['eslint@9.39.5'],
      kept: [],
      follows: true,
      stays: true,
      alreadyLocked: undefined,
      gone: undefined,
      fresh: '10.4.0',
    },
  ])
  t.match(
    transitiveViews(
      pair(`${relock}/before.json`, `${relock}/after.json`),
    ).find(r => r.package === 'espree' && r.kind === 're-resolution'),
    {
      kind: 're-resolution',
      rank: 1,
      stays: undefined,
      alreadyLocked: true,
      gone: '10.4.0',
      fresh: undefined,
    },
  )

  // the instances whose dependencies changed
  t.strictSame(
    transitiveViews(
      pair(
        'file-link-remote/file-added.json',
        'file-link-remote/file-to-link.json',
      ),
    ).filter(r => r.kind === 'dependencies'),
    [
      {
        ...bare,
        kind: 'dependencies',
        rank: 3,
        from: 'file local-a@',
        to: 'file local-a@',
        slots: ['ms'],
        package: 'local-a',
      },
    ],
  )
  const regrouped = pair(
    'peer-variants-regrouped/after.json',
    'peer-variants-regrouped/merged.json',
  )
  t.strictSame(
    transitiveViews(regrouped).filter(r => r.kind === 'instance'),
    [
      {
        ...bare,
        kind: 'instance',
        rank: 3,
        from: 'zustand@4.5.5',
        to: 'zustand@4.5.5',
        importers: [['packages/c']],
        slots: ['@types/react', 'immer'],
        moves: ['4.5.5 → 4.5.5'],
        package: 'zustand',
      },
      {
        ...bare,
        kind: 'instance',
        rank: 3,
        from: 'zustand@4.5.5',
        to: 'zustand@4.5.5',
        importers: [['packages/a']],
        slots: ['immer'],
        moves: ['4.5.5 → 4.5.5'],
        package: 'zustand',
      },
    ],
  )
  const dependencies = transitiveRows(
    pair(
      'file-link-remote/file-added.json',
      'file-link-remote/file-to-link.json',
    ),
  ).find(r => r.kind === 'dependencies')
  t.strictSame(
    dependencies?.slots,
    dependencies?.dependencies?.changes,
  )

  // a package that kept its version, and whose peer moved with it
  t.match(
    transitiveViews(
      pair(
        'vltpkg-f9956d13/before.json',
        'vltpkg-f9956d13/after.json',
      ),
    ).filter(r => r.peers.length),
    [
      {
        kind: 'replacement',
        from: 'prettier@3.9.5',
        to: 'prettier@3.9.6',
        kept: [
          'volar-service-prettier@0.0.71',
          'yaml-language-server@1.23.0',
        ],
        peers: ['volar-service-prettier@0.0.71'],
      },
    ],
  )
})

t.test('the versions a version added is next to', async t => {
  // ten dev-only versions added, each next to two that stay: half
  // reached by a move and a retarget, half by two retargets
  const result = structuredClone(family('dev', 10))
  for (const [i, p] of result.packages.entries()) {
    if (p.name === 'top') continue
    const to = '1.0.0'
    if (i % 2) {
      p.moves = [{ from: '2.0.0', to }]
      p.retargets = [{ from: '0.1.0', to }]
    } else {
      p.retargets = [
        { from: '0.1.0', to },
        { from: '2.0.0', to },
      ]
    }
  }
  const rows = transitiveRows(result)
  t.strictSame(
    rows.map(r => r.next),
    rows.map(() => ['0.1.0', '2.0.0']),
    'in code-unit order, whichever list a move is in',
  )
  t.strictSame(
    families(rows).map(f => f.length),
    [10],
    'one family',
  )
})

t.test('re-resolutions', async t => {
  /**
   * `n` packages that each re-resolve a dependency onto a version
   * that was already locked, the old one staying; with `changed`, as
   * part of their own update
   */
  const reResolved = (n: number, changed: boolean) => {
    const b = pkg('b@1.0.0')
    const d = pkg('d@1.0.0')
    const side = (version: string, x: string) => {
      const xs = Array.from({ length: n }, (_, i) => [
        pkg(`x${i}@1.0.0`),
        pkg(`x${i}@2.0.0`),
      ])
      const cs = Array.from({ length: n }, (_, i) =>
        pkg(`c${i}@${version}`),
      )
      return lock(
        [b, d, ...xs.flat(), ...cs],
        [
          [root, 'b', `prod * ${b}`],
          [root, 'd', `prod * ${d}`],
          ...xs.flatMap(([one, two], i): Edge[] => [
            [b, `x${i}`, `prod ^1.0.0 ${one}`],
            [d, `x${i}`, `prod ^2.0.0 ${two}`],
          ]),
          ...cs.flatMap((c, i): Edge[] => [
            [root, `c${i}`, `prod ^1.0.0 ${c}`],
            [c, `x${i}`, `prod * ${pkg(`x${i}@${x}`)}`],
          ]),
        ],
      )
    }
    return diff(
      side('1.0.0', '1.0.0'),
      side(changed ? '1.0.1' : '1.0.0', '2.0.0'),
    )
  }
  const resolved = {
    ...bare,
    kind: 're-resolution',
    rank: 1,
    from: 'x0@1.0.0',
    to: 'x0@2.0.0',
    movement: {
      direction: 'up',
      releaseType: 'major',
      withinCaret: false,
    },
    stays: true,
    alreadyLocked: true,
    moves: ['1.0.0 → 2.0.0'],
    package: 'x0',
  }
  t.strictSame(transitiveViews(reResolved(1, false)), [
    { ...resolved, consumers: ['c0@1.0.0'], kept: ['c0@1.0.0'] },
  ])
  t.strictSame(
    transitiveViews(reResolved(1, true)).filter(
      r => r.kind === 're-resolution',
    ),
    [{ ...resolved, consumers: ['c0@1.0.1'], follows: true }],
    'with its dependent own update',
  )

  // a peer a direct row names is not a dependent
  const one = pkg('foo@1.0.0')
  const two = pkg('foo@2.0.0')
  const [c, e] = ['c', 'e'].map(n => pkg(`${n}@1.0.0`))
  const side = (foo: DepID) =>
    lock(
      [two, c!, e!, ...(foo === one ? [one] : [])],
      [
        [root, 'foo', `prod * ${foo}`],
        [root, 'c', `prod * ${c}`],
        [root, 'e', `prod * ${e}`],
        [c!, 'foo', `peer * ${foo}`],
        [e!, 'foo', `prod * ${foo}`],
        [root, 'two', `prod ^2.0.0 ${two}`],
      ],
    )
  t.match(transitiveViews(diff(side(one), side(two))), [
    {
      kind: 're-resolution',
      consumers: ['e@1.0.0'],
      kept: ['e@1.0.0'],
      alreadyLocked: true,
    },
  ])
})

/**
 * A direct dependency of `type` (on head, `now`) edited, which brings
 * `n` packages
 */
const family = (
  type: string,
  n: number,
  from?: string,
  to = '1.0.0',
  now = type,
) => {
  const side = (top: DepID, version?: string, type = now) => {
    const ids =
      version ?
        Array.from({ length: n }, (_, i) => pkg(`q${i}@${version}`))
      : []
    return lock(
      [top, ...ids],
      [
        [root, 'top', `${type} ^1.0.0 ${top}`],
        ...ids.map((id, i): Edge => [top, `q${i}`, `prod * ${id}`]),
      ],
    )
  }
  return diff(
    side(pkg('top@1.0.0'), from, type),
    side(pkg('top@1.1.0'), to),
  )
}

t.test('families', async t => {
  t.equal(FOLD, 10)
  const added = transitiveRows(family('dev', 10))
  t.equal(added.length, 10)
  t.strictSame(families(added), [added], 'one family of 10 rows')
  t.match(added[0], {
    sign: '+',
    only: 'dev',
    via: { name: 'top', edit: true },
  })
  t.strictSame(
    families(transitiveRows(family('dev', 9))),
    [],
    'from 10 rows',
  )
  t.strictSame(
    families(transitiveRows(family('prod', 10))),
    [],
    'production packages',
  )
  t.ok(
    transitiveRows(family('dev', 10, '1.0.0', '2.0.0')).every(
      r => r.only === 'dev' && r.family === undefined,
    ),
    'a major never folds',
  )
  const minor = transitiveRows(
    family('optional', 10, '0.1.0', '0.2.0'),
  )
  t.equal(families(minor)[0]?.length, 10, 'replacements fold')
  t.not(
    minor[0]?.family,
    added[0]?.family,
    'by versions and movement',
  )
  t.ok(
    transitiveRows(family('dev', 10, '1.0.0', '1.0.1', 'prod')).every(
      r => r.replacement && r.only === undefined && !r.family,
    ),
    'only when both ends are dev-only',
  )

  // and by direct dependency
  const result = structuredClone(family('dev', 10))
  const [first, second] = result.packages
  const head = (p?: (typeof result.packages)[number]) =>
    p?.versions?.find(v => v.on === 'head')
  delete head(first)!.via
  head(second)!.via = { name: 'top', version: '1.1.0', more: 1 }
  const [a, b, c] = transitiveRows(result).map(r => r.family)
  t.ok(a && b && c, 'all of a family')
  t.equal(new Set([a, b, c]).size, 3)
})

t.test('folded rows', async t => {
  const folded = (base: string, head: string) =>
    foldedRows(pair(base, head)).map(foldedView)
  t.strictSame(
    folded('format-drift/before.json', 'format-drift/after.json'),
    [
      { kind: 'rekeyed', members: ['use-sync-external-store@1.2.0'] },
      {
        kind: 'stored',
        members: ['@types/minimist@1.2.5'],
        field: 'typeTarget',
        changes: 1,
      },
    ],
  )
  const regrouped = 'peer-variants-regrouped'
  t.strictSame(
    [
      ...folded(
        `${regrouped}/after.json`,
        `${regrouped}/before.json`,
      ),
      ...folded(
        `${regrouped}/before.json`,
        `${regrouped}/after.json`,
      ),
    ],
    [
      { kind: 'variants', members: ['zustand@4.5.5'], n: [-1] },
      { kind: 'variants', members: ['zustand@4.5.5'], n: [1] },
    ],
  )
  t.strictSame(
    folded(
      'vltpkg-7b624ae1d/before.json',
      'vltpkg-7b624ae1d/after.json',
    ).slice(1),
    [
      {
        kind: 'links',
        members: [
          '@eslint-community/eslint-utils@4.10.1',
          '@eslint-community/eslint-utils@4.10.1',
        ],
        links: 2,
      },
    ],
  )
  const chalk = [
    'ansi-styles@4.3.0',
    'chalk@4.1.2',
    'color-convert@2.0.1',
    'color-name@1.1.4',
    'has-flag@4.0.0',
    'supports-color@7.2.0',
  ]
  t.strictSame(
    folded('prod-to-dev/before.json', 'prod-to-dev/after.json'),
    [
      { kind: 'dev-only', members: chalk, side: 'head' },
      {
        kind: 'stored-flag',
        members: chalk,
        field: 'dev',
        to: true,
      },
    ],
  )
  const showcase = folded(
    'vltpkg-f9956d13/before.json',
    'vltpkg-f9956d13/after.json',
  )
  t.equal(showcase.length, 3, 'three classes')
  t.match(showcase, [
    { kind: 'rekeyed' },
    { kind: 'flag', side: 'base', flag: 'dev', ids: 13 },
    { kind: 'flag', side: 'head', flag: 'dev', ids: 9 },
  ])

  // versions replaced by one that is, or is no longer, dev-only
  t.strictSame(
    foldedRows(family('dev', 1, '1.0.0', '1.0.1', 'prod')).map(
      foldedView,
    ),
    [
      {
        kind: 'dev-only',
        members: ['q0@1.0.1', 'top@1.1.0'],
        side: 'base',
      },
    ],
  )
  t.strictSame(
    foldedRows(family('prod', 1, '1.0.0', '1.0.1', 'dev')).map(
      foldedView,
    ),
    [
      {
        kind: 'dev-only',
        members: ['q0@1.0.1', 'top@1.1.0'],
        side: 'head',
      },
    ],
  )

  // links of workspaces, and of no one
  const result = structuredClone(
    pair(
      'transitive-only-update/before.json',
      'transitive-only-update/after.json',
    ),
  )
  const [p] = result.packages
  p!.moves = [
    { from: '7.2.0', to: '7.2.0', importers: 0 },
    { from: '7.2.0', to: '7.2.0', importers: 0, consumers: [] },
  ]
  t.match(foldedRows(result), [{ kind: 'links', links: 2 }])
  p!.moves = [{ from: '7.2.0', to: '7.2.0' }]
  t.strictSame(foldedRows(result), [], 'counts no link')
})

t.test('check rows', async t => {
  t.strictSame(
    checkViews(pair('catalog/before.json', 'catalog/after.json')),
    [
      {
        kind: 'option',
        option: {
          section: 'catalog',
          key: 'ms',
          from: '2.1.2',
          to: '2.1.3',
        },
      },
    ],
  )
  const moved = 'registry-moved'
  const chalk = ['ansi-styles@4.3.0', 'chalk@4.1.2']
  t.strictSame(
    checkViews(
      pair(`${moved}/before.json`, `${moved}/after-relock.json`),
    ),
    [
      {
        kind: 'option',
        option: {
          section: 'registries',
          key: 'npm',
          to: 'https://registry.npmjs.org/',
          packages: 2,
        },
      },
      {
        kind: 'content',
        field: 'format',
        change: 'changed',
        members: chalk,
        integrity: chalk,
      },
      {
        kind: 'content',
        field: 'origin',
        change: 'changed',
        members: chalk,
        integrity: [],
      },
    ],
  )
  const scoped = 'scoped-registry-added'
  const minimist = ['@types/minimist@1.2.5']
  t.strictSame(
    checkViews(
      pair(`${scoped}/before.json`, `${scoped}/after-relock.json`),
    ),
    [
      {
        kind: 'option',
        option: {
          section: 'scoped-registries',
          key: '@types',
          to: 'https://registry.npmjs.org/',
          packages: 1,
        },
      },
      {
        kind: 'content',
        field: 'format',
        change: 'changed',
        members: minimist,
        integrity: minimist,
      },
      {
        kind: 'content',
        field: 'origin',
        change: 'changed',
        members: minimist,
        integrity: [],
      },
    ],
    'one package: a row of its own',
  )
  t.strictSame(
    checkViews(
      pair(
        'vltpkg-5a05caac1/before.json',
        'vltpkg-5a05caac1/after.json',
      ),
    ),
    [
      {
        kind: 'content',
        field: 'integrity',
        change: 'removed',
        members: ['@eslint/js@9.39.3', '@types/node@22.19.11'],
        integrity: [],
      },
    ],
    'integrity removed: one bucket',
  )
})

t.test('check rows of results the fixtures do not give', async t => {
  const result = structuredClone(
    pair('upgrade-patch/before.json', 'upgrade-patch/after.json'),
  )
  result.unclassified.push(
    { kind: 'lockfile', key: 'extra', head: '1' },
    { kind: 'tuple', key: '~npm~ms@2.1.3 padding', base: 'null' },
    {
      kind: 'tuple',
      key: '~npm~ms@2.1.3 slot 11',
      base: 'a',
      head: 'b',
    },
  )
  const member = (name: string, extra?: string) => ({
    name,
    version: '1.0.0',
    id: pkg(`${name}@1.0.0`, extra),
  })
  const [one, two] = [member('p0'), member('p1')]
  result.content.push(
    {
      field: 'bins',
      change: 'added',
      members: [{ ...one, to: { p: 'p.js' } }],
    },
    {
      field: 'flags',
      change: 'changed',
      from: 0,
      to: 8,
      members: [one, two],
    },
    // the integrity of p0 changed with its artifact format
    {
      field: 'format',
      change: 'changed',
      from: 'tgz',
      to: 'tar.br',
      members: [one, member('p3')],
    },
    {
      field: 'integrity',
      change: 'changed',
      members: [
        { ...one, from: 'sha512-a==', to: 'sha512-b==' },
        { ...two, from: 'sha512-c==', to: 'sha512-d==' },
        // a peer variant that says the same
        {
          ...member('p1', 'peer.1'),
          from: 'sha512-c==',
          to: 'sha512-d==',
        },
      ],
    },
    {
      field: 'integrity',
      change: 'added',
      members: [
        { ...one, to: 'sha512-e==' },
        { ...member('p0', 'peer.1'), to: 'sha512-f==' },
      ],
    },
    {
      field: 'location',
      change: 'changed',
      members: [
        { ...one, from: './a', to: './b' },
        { ...two, from: './a', to: './b' },
        { ...member('p2'), from: './c', to: './d' },
      ],
    },
    {
      field: 'resolved',
      change: 'changed',
      storedOnly: true,
      members: [{ ...one, from: 'x', to: 'y' }],
    },
    {
      field: 'optional',
      change: 'changed',
      from: false,
      to: true,
      members: [one],
    },
  )
  result.inconsistencies.push(
    {
      side: 'head',
      id: one.id,
      package: one,
      kind: 'name',
      found: 'q',
    },
    {
      side: 'head',
      id: member('p0', 'peer.1').id,
      package: one,
      kind: 'name',
      found: 'q',
    },
  )
  const advisory = (ref: string, id: string): Advisory => {
    const at = ref.lastIndexOf('@')
    return {
      name: ref.slice(0, at),
      version: ref.slice(at + 1),
      id,
      type: 'cve',
      severity: 'high',
    }
  }
  result.advisories = {
    status: 'complete',
    checked: 2,
    unchecked: [],
    introduced: [
      advisory('debug@4.3.7', 'CVE-1'),
      advisory('debug@4.3.7', 'CVE-2'),
      advisory('new@1.0.0', 'CVE-3'),
    ],
    fixed: [],
    carried: 0,
  }
  t.strictSame(checkViews(result), [
    { kind: 'unclassified', record: 'extra', keys: ['extra'] },
    {
      kind: 'unclassified',
      record: '~npm~ms@2.1.3',
      keys: ['~npm~ms@2.1.3 padding', '~npm~ms@2.1.3 slot 11'],
    },
    {
      kind: 'content',
      field: 'bins',
      change: 'added',
      members: ['p0@1.0.0'],
      integrity: [],
    },
    {
      kind: 'content',
      field: 'flags',
      change: 'changed',
      members: ['p0@1.0.0', 'p1@1.0.0'],
      integrity: [],
    },
    {
      kind: 'content',
      field: 'format',
      change: 'changed',
      members: ['p0@1.0.0', 'p3@1.0.0'],
      integrity: ['p0@1.0.0'],
    },
    {
      kind: 'content',
      field: 'integrity',
      change: 'changed',
      members: ['p1@1.0.0'],
      integrity: [],
    },
    {
      kind: 'content',
      field: 'integrity',
      change: 'added',
      members: ['p0@1.0.0'],
      integrity: [],
    },
    {
      kind: 'content',
      field: 'integrity',
      change: 'added',
      members: ['p0@1.0.0'],
      integrity: [],
    },
    {
      kind: 'content',
      field: 'location',
      change: 'changed',
      members: ['p0@1.0.0', 'p1@1.0.0'],
      integrity: [],
    },
    {
      kind: 'content',
      field: 'location',
      change: 'changed',
      members: ['p2@1.0.0'],
      integrity: [],
    },
    { kind: 'name', side: 'head', package: 'p0@1.0.0', found: 'q' },
    {
      kind: 'advisory',
      package: 'debug@4.3.7',
      ids: ['CVE-1', 'CVE-2'],
      from: '4.3.4',
    },
    {
      kind: 'advisory',
      package: 'new@1.0.0',
      ids: ['CVE-3'],
      from: undefined,
    },
  ])
  // the rows it ends with, from any list of advisories
  t.strictSame(
    advisoryRows(result, result.advisories.introduced),
    checkRows(result).filter(r => r.kind === 'advisory'),
  )
  t.strictSame(advisoryRows(result, []), [])

  // keys that say two values alike make them one row
  const names: CheckKeys = {
    ref: ({ name }) => name,
    change: ({ change }) => change,
    cause: ({ kind }) => kind,
  }
  t.strictSame(
    checkViews(result, names).filter(
      r => r.kind === 'content' && r.field === 'location',
    ),
    [
      {
        kind: 'content',
        field: 'location',
        change: 'changed',
        members: ['p0@1.0.0', 'p1@1.0.0', 'p2@1.0.0'],
        integrity: [],
      },
    ],
  )
})

t.test('buckets whose values print alike', async t => {
  const result = structuredClone(
    pair('upgrade-patch/before.json', 'upgrade-patch/after.json'),
  )
  const member = (name: string) => ({
    name,
    version: '1.0.0',
    id: pkg(`${name}@1.0.0`),
  })
  // a number and a string: values that print alike
  result.content.push(
    {
      field: 'flags',
      change: 'changed',
      from: 0,
      to: 8,
      members: [member('a'), member('b')],
    },
    {
      field: 'flags',
      change: 'changed',
      from: '0',
      to: '8',
      members: [member('c'), member('d')],
    },
    {
      field: 'flags',
      change: 'changed',
      from: '0',
      to: '8',
      members: [member('a'), member('b')],
    },
  )
  const alike: CheckKeys = {
    ref,
    change: (_, { from, to }) => `${String(from)} → ${String(to)}`,
    cause: ({ kind }) => kind,
  }
  t.strictSame(
    checkViews(result, alike).map(r =>
      r.kind === 'content' ? r.members : r.kind,
    ),
    [
      ['a@1.0.0', 'b@1.0.0'],
      ['c@1.0.0', 'd@1.0.0'],
    ],
    'one row per set of packages that print alike',
  )
})

t.test('what versions new on head are fetched from', async t => {
  const result = edited(
    'add-prod-dep/before.json',
    'add-prod-dep/after.json',
    (head, nodes) => {
      nodes['~npm~chalk@4.1.2']![2] = null
      nodes['~npm~color-name@1.1.4']![2] = null
      nodes['~npm~ansi-styles@4.3.0']![3] =
        'https://mirror.example/ansi-styles-4.3.0.tgz'
      nodes['~npm~has-flag@4.0.0']![0] = 12
      nodes['~npm~supports-color@7.2.0']![0] = 12
      // a git package: no integrity and no registry url to look at
      nodes['git~github_cnpm+abbrev-js~v4.0.0'] = [8, 'abbrev']
      head.edges['file~_d abbrev'] =
        'prod github:npm/abbrev-js#v4.0.0 git~github_cnpm+abbrev-js~v4.0.0'
    },
  )
  const causes = checkViews(result).filter(r => r.kind === 'cause')
  t.strictSame(causes, [
    {
      kind: 'cause',
      cause: { kind: 'integrity' },
      members: ['chalk@4.1.2', 'color-name@1.1.4'],
      of: 7,
    },
    {
      kind: 'cause',
      cause: { kind: 'flags', flags: 12 },
      members: ['has-flag@4.0.0', 'supports-color@7.2.0'],
      of: 7,
    },
    {
      kind: 'cause',
      cause: { kind: 'flags', flags: 8 },
      members: ['git github:npm/abbrev-js@v4.0.0'],
      of: 7,
    },
    {
      kind: 'cause',
      cause: {
        kind: 'url',
        url: 'https://mirror.example/ansi-styles-4.3.0.tgz',
      },
      members: ['ansi-styles@4.3.0'],
      of: 7,
    },
  ])
  const [first] = checkRows(result).filter(r => r.kind === 'cause')
  t.match(first, { members: [{ packageIndex: Number }] })
})
