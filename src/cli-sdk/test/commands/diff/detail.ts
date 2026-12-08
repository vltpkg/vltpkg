import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type { LockfileData, LockfileDiffTypes } from '@vltpkg/graph'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { cellsOf } from '../../../src/commands/diff/app.ts'
import {
  detailOf,
  linesOf,
  reachedOn,
} from '../../../src/commands/diff/detail.ts'
import type { Para } from '../../../src/commands/diff/detail.ts'
import type { FoldedRow } from '../../../src/commands/diff/rows.ts'
import {
  viewerRows,
  withAdvisories,
} from '../../../src/commands/diff/sections.ts'
import type {
  Entry,
  ViewerRow,
} from '../../../src/commands/diff/sections.ts'
import { seg, widthOf } from '../../../src/commands/diff/segs.ts'
import type { Seg } from '../../../src/commands/diff/segs.ts'

type Advisories = LockfileDiffTypes.Advisories
type Advisory = LockfileDiffTypes.Advisory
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

const file = (path: string): Side => ({
  kind: 'file',
  arg: `./${path}`,
  path: `./${path}`,
  absent: false,
})

/** every row of a diff, and the members of each */
const walk = (rows: ViewerRow[]): ViewerRow[] =>
  rows.flatMap(r => [r, ...('members' in r ? walk(r.members) : [])])

/** the detail of two lockfiles */
const diffOf = (base: LockfileData, head: LockfileData) => {
  const side = (data: LockfileData) => ({
    data,
    graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
  })
  const b = side(base)
  const h = side(head)
  const diff = lockfileDiff(b, h, {
    base: file('before.json'),
    head: file('after.json'),
  })
  // as the viewer builds them
  const rows = viewerRows(diff, reachedOn(diff, h.graph))
  const cells = cellsOf(diff)
  return {
    diff,
    base: b.graph,
    head: h.graph,
    rows,
    cells,
    all: walk(rows.sections.flatMap(s => s.rows)),
    detail: detailOf({
      diff,
      base: b.graph,
      head: h.graph,
      rows,
      cells,
    }),
  }
}
type Diffed = ReturnType<typeof diffOf>

/** a committed pair of lockfiles */
const pair = (
  dir: string,
  base = 'before.json',
  head = 'after.json',
) => diffOf(read(`${dir}/${base}`), read(`${dir}/${head}`))

/** a fixture against a copy of a fixture edited in code */
const edited = (
  base: string,
  path: string,
  edit: (head: LockfileData, nodes: Nodes) => void,
) => {
  const head = read(path)
  edit(head, head.nodes)
  return diffOf(read(base), head)
}

// lockfiles written in the test
const root = joinDepIDTuple(['file', '.'])
const ws = (path: string) => joinDepIDTuple(['workspace', path])
const pkg = (spec: string) =>
  joinDepIDTuple(['registry', 'npm', spec])
type Edge = [from: DepID, name: string, value: string]
const lock = (ids: DepID[], edges: Edge[]): LockfileData => ({
  lockfileVersion: 1,
  options: {},
  nodes: Object.fromEntries(
    ids.map(id => [
      id,
      id.startsWith('workspace') ?
        [0, String(id.split('~')[1]).replace(/^.*\+/, '')]
      : [
          0,
          String(id.split('~')[2]).replace(/@[^@]*$/, ''),
          'sha512-x==',
        ],
    ]),
  ),
  edges: Object.fromEntries(
    edges.map(([from, name, value]) => [`${from} ${name}`, value]),
  ) as LockfileData['edges'],
})

const entryOf = (row: ViewerRow): Entry => ({
  kind: 'row',
  key: row.key,
  row,
})

/** a row's package name, or what it is */
const nameOf = (row: ViewerRow) =>
  row.kind === 'transitive' ? row.row.name
  : row.kind === 'direct' ? row.rows[0].name
  : row.kind === 'member' ? row.member.name
  : row.kind

const plain = (line: Seg[]) => line.map(s => s.text).join('')

/** the first row of a diff with that name, or of that kind */
const find = (d: Diffed, name: string, n = 0) => {
  const row = d.all.filter(r => nameOf(r) === name)[n]
  if (!row) throw new Error(`no row ${name}`)
  return row
}

/** the detail of a row as plain lines */
const said = (d: Diffed, row: ViewerRow, width = 48, full = false) =>
  linesOf(d.detail(entryOf(row)), width, full).map(plain)

/** the headings of a detail */
const blocks = (lines: string[]) =>
  lines.filter((l, i) => i > 1 && /^[A-Z0-9][A-Z0-9 -]+$/.test(l))

const showcase = pair('vltpkg-f9956d13')

/** the first row of a diff that `is` */
const rowOf = (d: Diffed, is: (row: ViewerRow) => boolean) => {
  const row = d.all.find(is)
  if (!row) throw new Error('no such row')
  return row
}

const of =
  (kind: ViewerRow['kind'], name?: string) => (row: ViewerRow) =>
    row.kind === kind && (name === undefined || nameOf(row) === name)

/** the lines of one block of a detail, after its heading */
const block = (lines: string[], heading: string) => {
  const at = lines.indexOf(heading)
  if (at === -1) return undefined
  const end = lines.indexOf('', at)
  return lines.slice(at + 1, end === -1 ? undefined : end)
}

/** a raw control or format character */
const raw =
  /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{ad}\u{61c}\u{180e}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{feff}\u{fff9}-\u{fffb}\u{e0000}-\u{e0fff}]/u

t.test('a package beside the list, and with the keys', async t => {
  const yargs = find(showcase, 'yargs')
  const beside = said(showcase, yargs)
  t.matchSnapshot(beside.join('\n'), 'beside the list')
  t.strictSame(beside.slice(0, 2), [
    '▲ yargs  17.7.3 → 18.1.0',
    'major update · transitive',
  ])
  t.strictSame(blocks(beside), [
    'WHY IT IS HERE',
    'REACHES',
    'ITS DEPENDENCIES',
    'ALSO MOVED',
    'ARTIFACT',
  ])
  const full = said(showcase, yargs, 48, true)
  t.matchSnapshot(full.join('\n'), 'with the keys')

  // a long integrity: cut beside the list, in full with the keys
  const integrity =
    'sha512-2rAgRKu54VsHkqI0/tYkmluGXHD4KW7yZoycuqDQ15QOTnc2VVfy0nN/1eMhnQLO00A+dwtK20xuCnc1YGeUyg=='
  t.strictSame(block(beside, 'ARTIFACT'), [
    '  registry.npmjs.org  .tgz',
    `  ${integrity.slice(0, 45)}…`,
  ])
  const art = block(full, 'ARTIFACT') ?? []
  t.equal(art[0], '  registry.npmjs.org  .tgz')
  t.equal(
    art
      .slice(1)
      .map(l => l.trim())
      .join(''),
    integrity,
    'wrapped whole',
  )
  t.ok(
    art.slice(2).every(l => l.startsWith('    ')),
    'its lines after the first deeper',
  )
  t.ok(
    art.every(l => l.length <= 48),
    'no line wider than the detail',
  )

  // its colours
  const segs = linesOf(showcase.detail(entryOf(yargs)), 48, false)
  const styleOf = (text: string) =>
    segs.flat().find(s => s.text.includes(text))
  t.match(styleOf('▲'), { colour: 'yellow' })
  t.match(styleOf('yargs'), { bold: true })
  t.match(styleOf('17.7.3 → 18.1.0'), { colour: 'yellow' })
  t.match(styleOf('major update'), { dim: true })
  t.match(styleOf('WHY IT IS HERE'), { bold: true, colour: 'gray' })
  t.match(styleOf('└─'), { colour: 'gray' })
  t.match(styleOf(' 0.9.10'), { dim: true })
  t.match(styleOf(' 18.1.0'), { colour: 'yellow' })
  t.match(styleOf('~ '), { colour: 'blue' })
  t.match(styleOf('- '), { colour: 'red' })
  t.match(styleOf('sha512-'), { dim: true })
})

t.test('the detail is made again only for another row', async t => {
  const [a, b] = showcase.all.map(entryOf)
  if (!a || !b) throw new Error('two rows')
  const first = showcase.detail(a)
  t.equal(showcase.detail(a), first, 'the same row: the same detail')
  t.not(showcase.detail(b), first)
  t.strictSame(showcase.detail(a), first)
})

// routes to `t`: from root through the workspace packages/a and then x;
// from packages/a, b and e through one dependency; from packages/c
// directly; from packages/d through two
const via = (name: string, version = '1.0.0') =>
  pkg(`${name}@${version}`)
const routed = (version: string, ways = 5) => {
  const target = via('t', version)
  const edges: Edge[] = [
    [root, 'a', `prod workspace:* ${ws('packages/a')}`],
    [ws('packages/a'), 'x', `prod ^1 ${via('x')}`],
    [via('x'), 't', `prod * ${target}`],
    [ws('packages/b'), 'y', `prod ^1 ${via('y')}`],
    [via('y'), 't', `prod * ${target}`],
    [ws('packages/c'), 't', `prod * ${target}`],
    [ws('packages/d'), 'z', `prod ^1 ${via('z')}`],
    [via('z'), 'w', `prod ^1 ${via('w')}`],
    [via('w'), 't', `prod * ${target}`],
  ]
  if (ways > 4) {
    edges.push(
      [ws('packages/e'), 'q', `prod ^1 ${via('q')}`],
      [via('q'), 't', `prod * ${target}`],
    )
  }
  return lock(
    [target, ...['x', 'y', 'z', 'w', 'q'].map(n => via(n))].slice(
      0,
      ways > 4 ? 6 : 5,
    ),
    edges,
  )
}

t.test('WHY IT IS HERE', async t => {
  const d = diffOf(routed('1.0.0'), routed('2.0.0'))
  const lines = said(d, find(d, 't'))
  t.strictSame(
    block(lines, 'WHY IT IS HERE'),
    [
      '  packages/c',
      '  └─ t 2.0.0',
      '  2 workspaces',
      '  └─ x 1.0.0 › t 2.0.0',
      '  packages/b',
      '  └─ y 1.0.0 › t 2.0.0',
      '  2 more routes',
    ],
    'the shortest first, the same hops once, a workspace to a workspace left out',
  )
  const four = diffOf(routed('1.0.0', 4), routed('2.0.0', 4))
  t.equal(
    block(said(four, find(four, 't')), 'WHY IT IS HERE')?.at(-1),
    '  1 more route',
  )

  // root reaches two peer variants of t, through packages/a and b: it
  // takes the same hops twice, and is one of the workspaces once
  const variant = (name: string, version: string, peers: string) =>
    joinDepIDTuple(['registry', 'npm', `${name}@${version}`, peers])
  const variants = (version: string) =>
    lock(
      ['aaa', 'bbb'].flatMap(p => [
        variant('x', '1.0.0', `peer.${p}`),
        variant('t', version, `peer.${p}`),
      ]),
      [
        [root, 'a', `prod workspace:* ${ws('packages/a')}`],
        [root, 'b', `prod workspace:* ${ws('packages/b')}`],
        ...['a', 'b'].flatMap((w): Edge[] => [
          [
            ws(`packages/${w}`),
            'x',
            `prod ^1 ${variant('x', '1.0.0', `peer.${w.repeat(3)}`)}`,
          ],
          [
            variant('x', '1.0.0', `peer.${w.repeat(3)}`),
            't',
            `prod * ${variant('t', version, `peer.${w.repeat(3)}`)}`,
          ],
        ]),
      ],
    )
  const peers = diffOf(variants('1.0.0'), variants('2.0.0'))
  t.strictSame(
    block(said(peers, find(peers, 't')), 'WHY IT IS HERE'),
    ['  3 workspaces', '  └─ x 1.0.0 › t 2.0.0'],
    'a workspace counted once',
  )

  // a direct dependency of each workspace it reaches says no more
  t.equal(
    block(
      said(showcase, find(showcase, '@astrojs/check')),
      'WHY IT IS HERE',
    ),
    undefined,
  )
  // a removed version: its routes on base
  t.strictSame(
    block(
      said(showcase, find(showcase, 'color-convert')),
      'WHY IT IS HERE',
    ),
    [
      '  www/docs',
      '  └─ @astrojs/check 0.9.9 › yargs 17.7.3 ›',
      '     cliui 8.0.1 › wrap-ansi 7.0.0 ›',
      '     ansi-styles 4.3.0 › color-convert 2.0.1',
    ],
  )
  // a re-resolution: every dependent that kept its version, then routes
  const resolved = showcase.all.filter(
    r => r.kind === 'transitive' && r.row.kind === 're-resolution',
  )
  t.ok(resolved.length)
  for (const r of resolved) {
    if (r.kind !== 'transitive') continue
    const why = block(said(showcase, r, 48, true), 'WHY IT IS HERE')
    const text = why?.join(' ').replace(/ +/g, ' ') ?? ''
    t.match(why?.[0], /^ {2}for \S/, r.key)
    const { follows, kept, consumers } = r.row
    for (const c of follows ? consumers : kept) {
      t.ok(text.includes(`${c.name} ${c.version}`), c.name)
    }
  }
  t.match(
    block(
      said(
        showcase,
        rowOf(showcase, r =>
          r.key.includes('"re-resolution",null,"yaml"'),
        ),
        48,
      ),
      'WHY IT IS HERE',
    ),
    ['  for @astrojs/yaml2ts 0.2.4', '  www/docs', /^ {2}└─ /],
  )
  // one that follows its dependent's own update: what it had before
  const follows = rowOf(
    showcase,
    r => r.kind === 'transitive' && !!r.row.follows,
  )
  t.match(
    block(said(showcase, follows, 80), 'WHY IT IS HERE')?.[0],
    /^ {2}for \S+ \S+ \(was \S+\)/,
  )
  // an instance that moved: the workspaces whose dependency moved
  const regrouped = pair(
    'peer-variants-regrouped',
    'after.json',
    'merged.json',
  )
  t.match(
    block(
      said(
        regrouped,
        rowOf(
          regrouped,
          r => r.kind === 'transitive' && r.row.kind === 'instance',
        ),
      ),
      'WHY IT IS HERE',
    ),
    [/^ {2}for packages\/[a-c]$/],
  )

  // a url the diff says without its credentials: its routes
  const credentials = edited(
    'url-userinfo/before.json',
    'url-userinfo/after.json',
    head => {
      const value = head.edges['file~_d ms-tarball']
      if (!value) throw new Error('no ms-tarball')
      delete head.edges['file~_d ms-tarball']
      head.edges['file~local-a ms-tarball'] = value
      // another url, that is not it
      head.nodes['remote~https_c++x.example+other.tgz'] = [
        0,
        'other',
        null,
      ]
      head.edges['file~_d other'] =
        'prod https://x.example/other.tgz remote~https_c++x.example+other.tgz'
    },
  )
  const remote = rowOf(
    credentials,
    r =>
      r.kind === 'transitive' &&
      r.row.target.kind === 'remote' &&
      r.row.target.name.includes('***'),
  )
  t.strictSame(block(said(credentials, remote), 'WHY IT IS HERE'), [
    '  root',
    '  └─ local-a › ms-tarball',
  ])

  // no instance to read routes from: the direct dependency it hangs under
  const families = pair('vltpkg-7b624ae1d')
  const family = said(families, rowOf(families, of('family')))
  t.match(block(family, 'WHY IT IS HERE'), [/^ {2}(via|under) \S/])

  // a 70-character name: cut beside the list, wrapped with the keys
  const long = 'p'.repeat(70)
  const named = (version: string) =>
    lock(
      [pkg(`${long}@1.0.0`), via('t', version)],
      [
        [root, long, `prod * ${pkg(`${long}@1.0.0`)}`],
        [pkg(`${long}@1.0.0`), 't', `prod * ${via('t', version)}`],
      ],
    )
  const n = diffOf(named('1.0.0'), named('2.0.0'))
  t.strictSame(block(said(n, find(n, 't'), 42), 'WHY IT IS HERE'), [
    '  root',
    `  └─ ${'p'.repeat(36)}…`,
    '     t 2.0.0',
  ])
  t.strictSame(
    block(said(n, find(n, 't'), 42, true), 'WHY IT IS HERE'),
    [
      '  root',
      `  └─ ${'p'.repeat(37)}`,
      `     ${'p'.repeat(33)} 1.0`,
      '     .0 › t 2.0.0',
    ],
  )
})

t.test('REACHES', async t => {
  // a version: the workspaces that reach it
  const reached = (version: string) =>
    lock(
      [via('t', version), via('x')],
      [
        [root, 'a', `prod workspace:* ${ws('packages/a')}`],
        [ws('packages/a'), 'x', `prod ^1 ${via('x')}`],
        [ws('packages/b'), 'x', `prod ^1 ${via('x')}`],
        [via('x'), 't', `prod * ${via('t', version)}`],
      ],
    )
  const r = diffOf(reached('1.0.0'), reached('2.0.0'))
  t.strictSame(block(said(r, find(r, 't')), 'REACHES'), [
    '  all 3 workspaces',
    '  root, packages/a, packages/b',
  ])
  // a direct dependency: the workspaces its row lands in, as the list
  // says, though more reach its version
  const d = diffOf(routed('1.0.0'), routed('2.0.0'))
  const direct = find(d, 't')
  t.equal(direct.kind, 'direct')
  t.strictSame(block(said(d, direct), 'REACHES'), ['  packages/c'])
  t.strictSame(
    block(said(showcase, find(showcase, 'yargs')), 'REACHES'),
    ['  www/docs'],
    'one workspace',
  )

  // 40 workspaces: 3 lines of them beside the list
  const many = (version: string) =>
    lock(
      [via('m', version)],
      Array.from({ length: 40 }, (_, i): Edge => [
        ws(`w/${'x'.repeat(i % 7)}${i}`),
        'm',
        `prod * ${via('m', version)}`,
      ]),
    )
  const m = diffOf(many('1.0.0'), many('1.1.0'))
  const beside = block(said(m, find(m, 'm'), 42), 'REACHES') ?? []
  t.equal(beside.length, 4)
  t.equal(beside[0], '  40 workspaces')
  t.match(beside[3], /, … \d+ more$/)
  t.ok(beside.every(l => l.length <= 42))
  t.strictSame(
    block(said(m, find(m, 'm'), 42, true), 'REACHES'),
    beside,
    'the same with the keys',
  )
  for (const width of [40, 41, 43, 44, 45, 46, 47]) {
    const lines = block(said(m, find(m, 'm'), width), 'REACHES') ?? []
    t.equal(lines.length, 4, `${width} columns`)
    t.match(lines[3], /… \d+ more$/)
  }

  // reached by no workspace: nothing to say
  const orphan = (version: string) =>
    lock(
      [via('o', version), via('k')],
      [[root, 'k', `prod * ${via('k')}`]],
    )
  const o = diffOf(orphan('1.0.0'), orphan('1.1.0'))
  const lines = said(o, find(o, 'o'))
  t.strictSame(blocks(lines), ['ARTIFACT'])
})

t.test('where a package is reached', async t => {
  const d = diffOf(routed('1.0.0'), routed('2.0.0'))
  const at = reachedOn(d.diff, d.head)
  const paths = (version: string, name = 't', ids: DepID[] = []) =>
    at({ name, version }, ids).map(i => d.diff.importers[i])
  t.strictSame(
    paths('2.0.0'),
    [
      '.',
      'packages/a',
      'packages/b',
      'packages/c',
      'packages/d',
      'packages/e',
    ],
    'through other packages, and workspaces too',
  )
  t.strictSame(paths('1.0.0'), [], 'not in that graph')
  t.strictSame(paths('1.0.0', 'x'), ['.', 'packages/a'])
  // the instances it is about, when the graph has them
  t.strictSame(paths('2.0.0', 't', [via('w')]), ['packages/d'])
  t.strictSame(
    paths('1.0.0', 'x', [via('t', '1.0.0')]),
    ['.', 'packages/a'],
    'none of them: every instance of its version',
  )
  // through some of the packages that depend on it only
  const through = (...names: string[]) =>
    at(
      { name: 't', version: '2.0.0' },
      [],
      names.map(name => ({ name, version: '1.0.0' })),
    ).map(i => d.diff.importers[i])
  t.strictSame(through('x', 'w'), ['.', 'packages/a', 'packages/d'])
  t.strictSame(
    through('z', 'gone'),
    [],
    'one that does not depend on it, one not in the graph',
  )
  t.strictSame(through(), [], 'none')
  // under --scope, the workspaces the diff names: those inside it
  const scoped = {
    ...d.diff,
    filter: {
      scope: ':workspace',
      kept: 1,
      of: 1,
      head: 1,
      totals: { added: 0, removed: 0, changed: 1 },
    },
    sets: [[d.diff.importers.indexOf('packages/c')]],
  }
  t.strictSame(
    reachedOn(scoped, d.head)(
      { name: 't', version: '2.0.0' },
      [],
    ).map(i => d.diff.importers[i]),
    ['packages/c'],
  )
  t.strictSame(
    reachedOn(
      { ...scoped, filter: { ...scoped.filter, scope: undefined } },
      d.head,
    )({ name: 't', version: '2.0.0' }, []).length,
    6,
    'a target only: every workspace',
  )
  // a re-resolution lands where the dependents it is for are reached,
  // as its detail says
  const [row] =
    showcase.rows.sections.find(s => s.key === 're-resolved')?.rows ??
    []
  if (row?.kind !== 'transitive') throw new Error('no re-resolution')
  t.equal(row.row.kind, 're-resolution')
  t.strictSame(
    row.workspaces.map(i => showcase.diff.importers[i]),
    ['www/docs'],
  )
  t.strictSame(block(said(showcase, row), 'REACHES'), ['  www/docs'])
})

t.test('BRINGS', async t => {
  const added = pair('add-prod-dep')
  t.match(block(said(added, find(added, 'chalk')), 'BRINGS'), [
    /^ {2}\+\d+ packages$/,
  ])
  const removed = pair('add-prod-dep', 'after.json', 'before.json')
  t.strictSame(
    block(said(removed, find(removed, 'chalk')), 'BRINGS'),
    ['  -5 packages'],
  )
  const one = pair('bin-map-changes', 'after.json', 'before.json')
  t.strictSame(block(said(one, find(one, 'mkdirp')), 'BRINGS'), [
    '  +1 package',
  ])
  t.strictSame(
    block(said(showcase, find(showcase, '@astrojs/check')), 'BRINGS'),
    ['  +6 -4 packages'],
  )
  const patch = pair('upgrade-patch')
  t.equal(
    block(said(patch, find(patch, 'debug')), 'BRINGS'),
    undefined,
  )
  const segs = linesOf(
    removed.detail(entryOf(find(removed, 'chalk'))),
    48,
    false,
  ).flat()
  t.match(
    segs.find(s => s.text.startsWith('-5')),
    { colour: 'red' },
  )
  t.match(
    linesOf(added.detail(entryOf(find(added, 'chalk'))), 48, false)
      .flat()
      .find(s => s.text.startsWith('+')),
    { colour: 'green' },
  )
})

t.test('ITS DEPENDENCIES', async t => {
  const d = edited(
    'upgrade-patch/before.json',
    'upgrade-patch/after.json',
    head => {
      head.edges['~npm~debug@4.3.7 ms'] =
        'optional ^2.1.3 ~npm~ms@2.1.3'
      head.edges['~npm~debug@4.3.7 supports-color'] =
        'peerOptional * MISSING'
    },
  )
  t.strictSame(block(said(d, find(d, 'debug')), 'ITS DEPENDENCIES'), [
    '  ~ ms  2.1.2 → ^2.1.3, prod → optional',
    '  + supports-color  * (peerOptional)',
  ])
  const files = pair(
    'file-link-remote',
    'file-added.json',
    'file-to-link.json',
  )
  const instance = rowOf(
    files,
    r => r.kind === 'transitive' && r.row.kind === 'dependencies',
  )
  t.match(
    block(said(files, instance), 'ITS DEPENDENCIES'),
    [/^ {2}- ms {2}2\.1\.3$/],
    'a dependency it no longer has',
  )
  const unresolved = pair(
    'peer-variants-regrouped',
    'after.json',
    'merged.json',
  )
  t.match(
    unresolved.all
      .flatMap(r => said(unresolved, r))
      .filter(l => l.includes('(unresolved)')),
    [/^ {2}~ (\S+) {2}[\d.]+ → \(unresolved\)$/],
    'the package of its own name by its version',
  )
  // another package: by its name, and its kind
  const other = (target: DepID, node: [number, string, null]) =>
    edited(
      'upgrade-patch/before.json',
      'upgrade-patch/after.json',
      (head, nodes) => {
        nodes[target] = node
        head.edges['~npm~debug@4.3.7 ms'] = `prod 2.1.2 ${target}`
      },
    )
  const mx = other('~npm~mx@2.1.3', [0, 'mx', null])
  t.strictSame(
    block(said(mx, find(mx, 'debug')), 'ITS DEPENDENCIES'),
    ['  ~ ms  2.1.2 → mx 2.1.3'],
  )
  const local = other('file~ms', [0, 'ms', null])
  t.strictSame(
    block(said(local, find(local, 'debug')), 'ITS DEPENDENCIES'),
    ['  ~ ms  2.1.2 → file ms'],
  )
  t.equal(
    block(
      said(showcase, find(showcase, 'get-east-asian-width')),
      'ITS DEPENDENCIES',
    ),
    undefined,
  )
})

t.test('ALSO MOVED', async t => {
  t.strictSame(
    block(said(showcase, find(showcase, 'yargs')), 'ALSO MOVED'),
    ['  ▲ string-width  4.2.3 → 8.2.2'],
    'the re-resolutions that follow it',
  )
  const peers = pair('peer-set-rekey-single')
  t.match(block(said(peers, find(peers, 'react')), 'ALSO MOVED'), [
    /^ {2}\S+ \S+ {2}peer$/,
  ])
  t.equal(
    block(
      said(showcase, find(showcase, 'color-convert')),
      'ALSO MOVED',
    ),
    undefined,
  )
})

t.test('ARTIFACT', async t => {
  t.equal(
    block(
      said(showcase, find(showcase, 'color-convert')),
      'ARTIFACT',
    ),
    undefined,
    'a version that left',
  )
  const none = pair(
    'optional-platform-packages',
    'before.json',
    'esbuild-added.json',
  )
  const lines = said(none, find(none, '@esbuild/linux-arm64'))
  t.strictSame(block(lines, 'ARTIFACT'), [
    '  registry.vlt.io/upstream/npm  .tar.br',
    '  no integrity recorded',
  ])
  t.match(
    linesOf(
      none.detail(entryOf(find(none, '@esbuild/linux-arm64'))),
      48,
      false,
    )
      .flat()
      .find(s => s.text === 'no integrity recorded'),
    { colour: 'red' },
  )
  const url = `https://x.example/${'debug/'.repeat(8)}debug-4.3.7.tgz`
  const resolved = edited(
    'upgrade-patch/before.json',
    'upgrade-patch/after.json',
    (_, nodes) => {
      nodes['~npm~debug@4.3.7']![3] = url
    },
  )
  const art = block(
    said(resolved, find(resolved, 'debug')),
    'ARTIFACT',
  )
  t.equal(art?.at(-1), `  ${url.slice(0, 45)}…`, 'the url it stores')
  t.match(
    (
      block(
        said(resolved, find(resolved, 'debug'), 48, true),
        'ARTIFACT',
      ) ?? []
    )
      .slice(1)
      .map(l => l.trim())
      .join(''),
    /sha512-\S+==https:\/\/x\.example\/(debug\/){8}debug-4\.3\.7\.tgz$/,
    'the integrity and the url in full',
  )
  const files = pair(
    'file-link-remote',
    'before.json',
    'file-added.json',
  )
  t.match(
    block(said(files, find(files, 'local-a')), 'ARTIFACT'),
    [/^ {2}(sha512-|no integrity)/],
    'no registry',
  )
})

t.test('BOOKKEEPING', async t => {
  const rekeyed = said(
    showcase,
    rowOf(
      showcase,
      r => r.kind === 'member' && r.of.kind === 'rekeyed',
    ),
  )
  t.match(rekeyed[1], /^re-keyed$/)
  t.match(block(rekeyed, 'BOOKKEEPING'), [/^ {2}\S+ {2}re-keyed$/])
  const variants = pair('peer-variants-regrouped')
  const back = pair(
    'peer-variants-regrouped',
    'after.json',
    'before.json',
  )
  const counts = [variants, back].flatMap(d =>
    d.all
      .filter(of('member'))
      .flatMap(r => block(said(d, r), 'BOOKKEEPING') ?? []),
  )
  t.match(counts.join('\n'), /\d+ more peer variants?/)
  t.match(counts.join('\n'), /\d+ fewer peer variants?/)
  t.equal(
    block(said(showcase, find(showcase, 'yargs')), 'BOOKKEEPING'),
    undefined,
  )
})

t.test('a family: its packages', async t => {
  const d = pair('vltpkg-7b624ae1d')
  const family = rowOf(d, of('family'))
  const lines = said(d, family)
  const members = 'members' in family ? family.members.length : 0
  t.match(lines[0], /^[-+↑] \d+ dev-only packages/)
  const list = block(lines, `${members} PACKAGES`) ?? []
  t.equal(list.length, members)
  t.match(
    list[0],
    /^ {2}[-+↑] \S+ {2}\S+$/,
    'their names and versions: line 1 does not say them',
  )
  const added = rowOf(
    d,
    r => r.kind === 'family' && r.section === 'added',
  )
  t.strictSame(
    block(said(d, added), '11 PACKAGES')?.filter(l =>
      l.includes('hookified'),
    ),
    ['  + hookified  1.15.1', '  + hookified  2.2.0'],
    'two versions of one package',
  )
  // members that share their versions: line 1 says them
  const shared = pair(
    'optional-platform-packages',
    'esbuild-added.json',
    'esbuild-bumped.json',
  )
  const bumped = said(shared, rowOf(shared, of('family')))
  t.match(bumped[0], / {2}0\.21\.5 → 0\.23\.1$/)
  t.match(
    block(bumped, '23 PACKAGES')?.[0],
    /^ {2}↑ @esbuild\/\S+$/,
    'their names only',
  )
  t.equal(
    block(
      said(showcase, find(showcase, 'yargs')),
      `${members} PACKAGES`,
    ),
    undefined,
  )
})

t.test('what a row is', async t => {
  const first = (d: Diffed, name: string) => said(d, find(d, name))[1]
  t.equal(
    first(showcase, 'get-east-asian-width'),
    'added · transitive',
  )
  t.equal(first(showcase, 'color-convert'), 'removed · transitive')
  const resolved = rowOf(showcase, r => r.section === 're-resolved')
  t.match(
    said(showcase, resolved)[1],
    /^\S+ update · re-resolved · transitive/,
  )
  t.strictSame(
    said(
      showcase,
      rowOf(showcase, r =>
        r.key.includes('"re-resolution",null,"yaml"'),
      ),
      42,
    ).slice(1, 3),
    ['minor update · re-resolved · transitive', '2.8.3 stays'],
    'a line does not end in a `·`',
  )
  const locked = pair('vltpkg-7b624ae1d')
  const moved = locked.all.filter(
    r => r.kind === 'transitive' && r.row.kind === 're-resolution',
  )
  t.match(
    moved.map(r => said(locked, r, 80)[1]).join('\n'),
    /was already locked/,
  )
  const stays = pair('vltpkg-7b624ae1d', 'after.json', 'before.json')
  t.match(
    stays.all
      .filter(
        r =>
          r.kind === 'transitive' && r.row.kind === 're-resolution',
      )
      .map(r => said(stays, r, 80)[1])
      .join('\n'),
    / stays/,
  )
  const instance = pair(
    'peer-variants-regrouped',
    'after.json',
    'merged.json',
  )
  t.match(
    said(
      instance,
      rowOf(
        instance,
        r => r.kind === 'transitive' && r.row.kind === 'instance',
      ),
    )[1],
    /^moved to another instance · transitive/,
  )
  const deps = pair(
    'file-link-remote',
    'file-added.json',
    'file-to-link.json',
  )
  t.match(
    said(
      deps,
      rowOf(
        deps,
        r => r.kind === 'transitive' && r.row.kind === 'dependencies',
      ),
    )[1],
    /^its dependencies changed · transitive/,
  )
  t.equal(
    first(pair('downgrade-major'), 'debug'),
    'major downgrade · direct dependency',
  )
  t.equal(
    first(pair('add-prod-dep'), 'chalk'),
    'added · direct dependency',
  )
  t.equal(
    first(pair('add-prod-dep', 'after.json', 'before.json'), 'chalk'),
    'removed · direct dependency',
  )
  t.match(
    first(
      pair('npm-alias', 'alias-added.json', 'alias-retargeted.json'),
      'foo',
    ),
    /^another package · direct dependency/,
  )
  t.match(
    first(pair('spec-range-only'), 'ms'),
    /^spec \S+ → \S+ · direct/,
  )
  t.match(
    first(pair('prod-to-dev'), 'chalk'),
    /^prod → dev · direct dependency · dev/,
  )
  const added = pair('workspaces', 'before.json', 'ws-added.json')
  t.match(
    said(
      added,
      rowOf(
        added,
        r => r.kind === 'direct' && 'workspace' in r.rows[0],
      ),
    )[1],
    /^added · direct dependency/,
    'a dependency of a workspace added with it',
  )
  const git = read('gitdep/gitdep-added.json')
  const moved2 = read('gitdep/gitdep-added.json')
  const id = 'git~github_cnpm+abbrev-js~v4.0.0'
  moved2.nodes[id]![3] =
    'https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/2f9876814876b6a2b24d72639bd55a2c9ff2763d'
  const commit = diffOf(git, moved2)
  const abbrev = said(commit, find(commit, 'abbrev'), 80)
  t.equal(
    abbrev[0],
    '↑ abbrev (git github:npm/abbrev-js)  1f98768 → 2f98768',
  )
  t.match(abbrev[1], /^other commit · direct dependency/)
})

t.test('a member of each class of hidden changes', async t => {
  const content: LockfileDiffTypes.ContentChange = {
    field: 'dev',
    change: 'added',
    to: true,
    members: [],
  }
  const classes: [FoldedRow, string][] = [
    [{ key: 'a', kind: 'rekeyed', members: [] }, 're-keyed'],
    [
      { key: 'b', kind: 'variants', members: [] },
      'more or fewer peer variants',
    ],
    [
      { key: 'c', kind: 'links', links: 0, members: [] },
      'links moved between instances of one version',
    ],
    [
      {
        key: 'd',
        kind: 'stored',
        field: 'integrity',
        members: [],
        changes: [],
      },
      'stored differently (integrity)',
    ],
    [
      { key: 'e', kind: 'dev-only', side: 'head', members: [] },
      'now dev-only',
    ],
    [
      { key: 'f', kind: 'dev-only', side: 'base', members: [] },
      'no longer dev-only',
    ],
    [
      {
        key: 'g',
        kind: 'flag',
        side: 'base',
        flag: 'dev',
        members: [],
        inconsistencies: [],
      },
      'base lockfile: stored with the dev flag',
    ],
    [
      { key: 'h', kind: 'stored-flag', content, members: [] },
      'stored dev flag added',
    ],
  ]
  for (const [f, words] of classes) {
    const row: ViewerRow = {
      key: `member ${f.key}`,
      section: 'hidden',
      glyph: 'hidden',
      direct: false,
      workspaces: [],
      kind: 'member',
      of: f,
      member: { name: 'yargs', version: '18.1.0' },
    }
    const lines = said(showcase, row)
    t.strictSame(
      lines.slice(0, 2),
      ['= yargs  18.1.0', words],
      f.kind,
    )
  }
  // a version neither lockfile holds: nothing more to say
  const nowhere: ViewerRow = {
    key: 'member nowhere',
    section: 'hidden',
    glyph: 'hidden',
    direct: false,
    workspaces: [],
    kind: 'member',
    of: { key: 'a', kind: 'rekeyed', members: [] },
    member: { name: 'nowhere', version: '1.0.0' },
  }
  t.strictSame(said(showcase, nowhere), [
    '= nowhere  1.0.0',
    're-keyed',
  ])
})

t.test('a class of hidden changes, and its members', async t => {
  // a version whose links moved twice: one member
  const links = pair('vltpkg-7b624ae1d')
  const moved = said(
    links,
    rowOf(links, r => r.key === '["folded","links"]'),
  )
  t.strictSame(block(moved, '1 PACKAGE'), [
    '  = @eslint-community/eslint-utils  4.10.1',
  ])

  const drift = pair('format-drift')
  const lines = said(drift, rowOf(drift, of('folded')), 48)
  t.matchSnapshot(lines.join('\n'))
  t.match(
    lines[0],
    /^= 1 package re-keyed: other instance ids, same$/,
  )
  t.match(lines[1], /^ {2}version, artifact and dependencies$/)
  t.strictSame(blocks(lines), ['1 PACKAGE'])
  t.match(
    linesOf(
      drift.detail(entryOf(rowOf(drift, of('folded')))),
      48,
      false,
    )
      .flat()
      .find(s => s.text.startsWith('1 ')),
    { bold: true },
    'its sentence bold',
  )
  const follows = said(showcase, rowOf(showcase, of('follows')))
  t.match(follows[0], /^= \d+ re-resolutions? that follows? a/)
  t.match(
    block(
      follows,
      follows.find(l => /^\d+ PACKAGES?$/.test(l)) ?? '',
    ),
    [/^ {2}[▲→] \S+ {2}\S+ → \S+$/],
  )
})

t.test('a row of CHECK FIRST', async t => {
  const option = pair(
    'catalog',
    'after.json',
    'unused-entry-added.json',
  )
  const sentence = said(option, rowOf(option, of('check')), 42)
  t.match(
    sentence[0],
    /^! option catalog: mri \(missing\) → "1\.2\.0"/,
  )
  t.strictSame(blocks(sentence), [])
  t.match(
    linesOf(
      option.detail(entryOf(rowOf(option, of('check')))),
      42,
      false,
    )
      .flat()
      .find(s => s.text.startsWith('option')),
    { bold: true },
    'its sentence bold',
  )

  // its sentence wrapped, both values in full, then what it counts
  const moved = pair(
    'registry-moved',
    'before.json',
    'after-relock.json',
  )
  const content = rowOf(
    moved,
    r => r.kind === 'check' && !!r.text.sub?.length,
  )
  const lines = said(moved, content, 42)
  t.matchSnapshot(lines.join('\n'), 'a sentence, its integrity lines')
  t.ok(lines.every(l => l.length <= 42))
  t.ok(
    lines.slice(0, lines.indexOf('')).every(l => !l.endsWith('…')),
    'the sentence whole',
  )
  t.ok(blocks(lines).includes('INTEGRITY'))

  const bare = edited(
    'vltpkg-f9956d13/before.json',
    'vltpkg-f9956d13/after.json',
    (_, nodes) => {
      for (const node of Object.values(nodes)) node[2] = null
    },
  )
  const cause = said(
    bare,
    rowOf(bare, r => r.kind === 'check' && r.row.kind === 'cause'),
  )
  t.match(cause[0], /^! no integrity {2}19 of 19 new versions$/)
  t.equal(blocks(cause)[0], '19 PACKAGES')
  t.equal(block(cause, '19 PACKAGES')?.length, 19)

  const tuple = edited(
    'upgrade-patch/after.json',
    'upgrade-patch/after.json',
    (_, nodes) => {
      const node = nodes['~npm~debug@4.3.7'] ?? []
      while (node.length < 12) node.push(null)
      node.push('extra1', 'extra2')
    },
  )
  const differences = said(tuple, rowOf(tuple, of('check')))
  t.strictSame(block(differences, '2 DIFFERENCES'), [
    '  slot 12  (none) → extra1',
    '  slot 13  (none) → extra2',
  ])
})

t.test('a row of WORKSPACES', async t => {
  const place = (d: Diffed, path?: string) =>
    rowOf(
      d,
      r =>
        r.kind === 'workspace' &&
        (path === undefined || r.path === path),
    )
  const read = (d: Diffed, path?: string) =>
    said(d, place(d, path), 64)
  t.strictSame(read(showcase), [
    '· www/docs',
    'workspace · 1 direct dependency changed · 26 changes',
    '',
    '⏎ narrows the list to it',
  ])
  const added = pair('workspaces', 'before.json', 'ws-added.json')
  t.strictSame(read(added), [
    '+ packages/c',
    'workspace added · 1 direct dependency changed · 1 change',
    '',
    'ITS DEPENDENCIES',
    '  + mri  1.2.0',
    '',
    '⏎ narrows the list to it',
  ])
  const removed = pair('workspaces', 'ws-added.json', 'before.json')
  t.strictSame(read(removed).slice(0, 5), [
    '- packages/c',
    'workspace removed · 1 direct dependency changed · 1 change',
    '',
    'ITS DEPENDENCIES',
    '  - mri  1.2.0',
  ])
  const moved = pair('workspaces', 'ws-moved.json', 'ws-renamed.json')
  t.strictSame(read(moved), [
    '→ libs/c → packages/c',
    'workspace moved, inferred from its dependencies · 0 changes',
    '',
    '⏎ narrows the list to it',
  ])

  // the dependencies of one added, as the text says them
  const e = ws('packages/e')
  const f = ws('packages/f')
  const bar = pkg('bar@1.0.0')
  const ms = pkg('ms@2.0.0')
  const written = diffOf(
    lock([], []),
    // a workspace that only an edge names is an importer
    lock(
      [bar, ms],
      [
        [f, 'e', `prod workspace:* ${e}`],
        [f, 'foo', `prod npm:bar@^1.0.0 ${bar}`],
        [f, 'gone', 'prod ^1.0.0 MISSING'],
        [f, 'ms', `dev ^2.0.0 ${ms}`],
      ],
    ),
  )
  t.strictSame(
    block(read(written, 'packages/f'), 'ITS DEPENDENCIES'),
    [
      '  + e  workspace packages/e',
      '  + foo  bar 1.0.0',
      '  + gone  (unresolved)',
      '  + ms  2.0.0 (dev)',
    ],
  )
  t.strictSame(read(written, 'packages/e'), [
    '+ packages/e',
    'workspace added · 0 changes · no dependencies',
    '',
    '⏎ narrows the list to it',
  ])

  // the name of one added, removed or moved, as the text says it
  t.strictSame(
    read(pair('vltpkg-a56616c7b'), 'src/project').slice(0, 2),
    [
      '+ src/project  (@vltpkg/project)',
      'workspace added · 10 direct dependencies changed · 10 changes',
    ],
  )
  t.strictSame(
    read(pair('vltpkg-5a05caac1'), 'src/server').slice(0, 2),
    [
      '- src/server  (@vltpkg/server)',
      'workspace removed · 2 direct dependencies changed · 2 changes',
    ],
  )
  // the root names it by its dependency on it
  const mri = pkg('mri@1.2.0')
  const at = (path: string) =>
    lock(
      [mri],
      [
        [root, '@scope/c', `prod workspace:* ${ws(path)}`],
        [ws(path), 'mri', `prod 1.2.0 ${mri}`],
      ],
    )
  t.strictSame(
    read(diffOf(at('libs/c'), at('packages/c')), 'packages/c').slice(
      0,
      2,
    ),
    [
      '→ libs/c → packages/c  (@scope/c)',
      'workspace moved, inferred from its dependencies · 0 changes',
    ],
  )
})

t.test('a `▾ N more` or `▴ show fewer` entry', async t => {
  const more: Entry = {
    kind: 'more',
    key: 'more',
    section: 'major',
    more: 3,
  }
  t.strictSame(linesOf(showcase.detail(more), 48, false).map(plain), [
    '⏎ lists 3 more rows',
  ])
  // a narrowing leaves it fewer rows to list, under the same key
  t.strictSame(
    linesOf(showcase.detail({ ...more, more: 2 }), 48, false).map(
      plain,
    ),
    ['⏎ lists 2 more rows'],
  )
  const fewer: Entry = {
    kind: 'fewer',
    key: 'fewer',
    section: 'major',
  }
  t.strictSame(linesOf(showcase.detail(fewer), 48, true).map(plain), [
    '⏎ folds the section',
  ])
})

t.test('lines', async t => {
  const para = (pieces: Seg[][], more: Partial<Para> = {}): Para => ({
    pieces,
    indent: 2,
    hang: 4,
    ...more,
  })
  const words = (text: string) =>
    text.split(/(?<= )/).map(w => [seg(w)])
  t.strictSame(
    linesOf([para(words('aaa bbb ccc ddd'))], 10, false).map(plain),
    ['  aaa bbb', '    ccc', '    ddd'],
    'wrapped at a piece, the spaces it ends in dropped',
  )
  t.strictSame(
    linesOf([para([], { indent: 0 })], 10, false),
    [[]],
    'an empty line',
  )
  t.strictSame(
    linesOf(
      [para([[seg('abcdefghijklmnop')]], { long: 'value' })],
      10,
      false,
    ).map(plain),
    ['  abcdefg…'],
    'a value cut',
  )
  t.strictSame(
    linesOf(
      [para([[seg('abcdefghijklmnop')]], { long: 'value' })],
      10,
      true,
    ).map(plain),
    ['  abcdefgh', '    ijklmn', '    op'],
    'and wrapped in full',
  )
  t.strictSame(
    linesOf(
      [para([[seg('ab'), seg('文字文字文字')]], { long: 'whole' })],
      7,
      false,
    ).map(plain),
    ['  ab文', '    字', '    文', '    字', '    文', '    字'],
    'a wide character on the next line',
  )
  t.strictSame(
    linesOf(
      [para([[seg('abcdef')]], { long: 'whole', hang: 9 })],
      8,
      false,
    ).map(plain),
    ['  abcdef'],
  )
  t.strictSame(
    linesOf(
      [
        para([[seg('abcdefghij')]], {
          long: 'whole',
          indent: 9,
          hang: 9,
        }),
      ],
      8,
      false,
    ).map(plain),
    [
      `${' '.repeat(9)}ab`,
      `${' '.repeat(9)}cd`,
      `${' '.repeat(9)}ef`,
      `${' '.repeat(9)}gh`,
      `${' '.repeat(9)}ij`,
    ],
    'a line holds at least a character',
  )
  t.strictSame(
    linesOf(
      [
        para([[seg('   ', { bold: true })], [seg('a')]], {
          indent: 0,
        }),
      ],
      10,
      false,
    ),
    [[{ text: '   ', bold: true }, { text: 'a' }]],
  )
  t.strictSame(
    linesOf(
      [
        para([[seg('abcdefghijkl ')], [seg('xyz')]], {
          long: 'whole',
        }),
      ],
      10,
      false,
    ).map(plain),
    ['  abcdefgh', '    ijkl', '    xyz'],
    'a piece after one that wrapped goes whole to a line of its own',
  )
  const sep = seg(' · ')
  t.strictSame(
    linesOf(
      [
        para([[seg('aaa'), sep], [seg('bbb'), sep], [seg('cc')]], {
          indent: 0,
          hang: 0,
          sep: ' · ',
        }),
      ],
      9,
      false,
    ).map(plain),
    ['aaa · bbb', 'cc'],
    'a line does not end in its separator',
  )
})

t.test(
  'text from a lockfile, a ref or a path prints as data',
  async t => {
    const bad =
      '\u{0}\u{7}\u{1b}[2J\u{1b}]8;;https://x.example\u{7}\r\n\u{7f}'
    const odd = '\u{9b}\u{202e}\u{200b}'
    const d = edited(
      'upgrade-patch/before.json',
      'upgrade-patch/after.json',
      (head, nodes) => {
        head.options = { catalog: { [`ms${bad}`]: `^2${bad}` } }
        nodes['~npm~debug@4.3.7']![1] = `debug${bad}`
        nodes['~npm~debug@4.3.7']![2] = `sha512-${bad}`
        nodes['~npm~debug@4.3.7']![3] = `https://x.example/${bad}.tgz`
        nodes[`~npm~ev${odd}il@1.0.0-${odd}`] = [
          0,
          `ev${odd}il`,
          'sha512-x==',
        ]
        head.edges[`workspace~packages+w${odd} ev${odd}il`] =
          `prod 1.0.0${odd} ~npm~ev${odd}il@1.0.0-${odd}`
        head.edges[`file~_d ev${odd}il`] =
          `dev ^1${bad} ~npm~ev${odd}il@1.0.0-${odd}`
        head.edges[`~npm~debug@4.3.7 ev${odd}il`] =
          `prod ^1${bad} ~npm~ev${odd}il@1.0.0-${odd}`
      },
    )
    let checked = 0
    for (const row of d.all) {
      for (const full of [false, true]) {
        for (const width of [42, 78]) {
          const segs = linesOf(
            d.detail(entryOf(row)),
            width,
            full,
          ).flat()
          checked += segs.length
          t.strictSame(
            segs.filter(s => raw.test(s.text)),
            [],
            `${row.key} ${width} ${full}`,
          )
        }
      }
    }
    t.ok(checked > 100)
    const all = d.all.flatMap(r => said(d, r, 78, true)).join('\n')
    t.match(all, /ev\\u\{9b\}\\u\{202e\}\\u\{200b\}il/)
    t.match(all, /\\u\{1b\}\[2J/)
  },
)

/** a diff with a lookup of advisories, as the viewer builds it */
const audited = (d: Diffed, lookup: Advisories): Diffed => {
  const rows = withAdvisories(d.rows, d.diff, lookup)
  return {
    ...d,
    rows,
    all: walk(rows.sections.flatMap(s => s.rows)),
    detail: detailOf({ ...d, rows }),
  }
}

// severities as the lookup returns them: any word, or none
const advisory = (
  ref: string,
  severity: string | undefined,
  id?: string,
  type = 'cve',
): Advisory => {
  const at = ref.lastIndexOf('@')
  return {
    name: ref.slice(0, at),
    version: ref.slice(at + 1),
    ...(id === undefined ? {} : { id }),
    type,
    severity: severity as Advisory['severity'],
  }
}

const lookupOf = (
  introduced: Advisory[],
  fixed: Advisory[] = [],
): Advisories => ({
  status: 'complete',
  checked: 2,
  unchecked: [],
  introduced,
  fixed,
  carried: 0,
})

t.test('ADVISORIES', async t => {
  const patch = audited(
    pair('upgrade-patch'),
    lookupOf(
      [
        advisory('debug@4.3.7', 'low', 'CVE-2'),
        advisory('debug@4.3.7', 'high', 'CVE-5'),
        advisory('debug@4.3.7', 'high', 'CVE-1'),
        advisory('debug@4.3.7', 'unrated', 'CVE-4'),
        advisory('debug@4.3.7', 'grave', 'CVE-3'),
        advisory('debug@4.3.7', 'critical', undefined, 'malware'),
        advisory('debug@4.3.7', 'medium', 'GHSA-1'),
        advisory(
          'debug@4.3.7',
          undefined,
          undefined,
          'obfuscatedFile',
        ),
        advisory('ms@2.1.3', 'high', 'CVE-7'),
      ],
      [
        advisory('debug@4.3.4', 'high', 'CVE-0'),
        advisory('debug@4.3.4', 'low', 'CVE-00'),
      ],
    ),
  )
  const security = patch.all.filter(r => r.kind === 'advisory')
  t.equal(security.length, 2)
  const [debug] = security
  t.ok(debug)
  if (!debug) return
  const lines = said(patch, debug)
  t.strictSame(lines.slice(0, 2), [
    '! debug  4.3.7',
    '8 advisories this version brings',
  ])
  t.equal(blocks(lines)[0], 'ADVISORIES', 'its first block')
  // the known severities first, then any other word, then none; the
  // identifiers in a column; then what the version it replaces had
  t.strictSame(block(lines, 'ADVISORIES'), [
    '  critical  malware',
    '  high      CVE-1  CVE-5',
    '  medium    GHSA-1',
    '  low       CVE-2',
    '  grave     CVE-3',
    '  unrated   CVE-4',
    '  (none)    obfuscatedFile',
    '  fixes 2   CVE-0  CVE-00',
  ])
  t.matchSnapshot(lines.join('\n'), 'a row of SECURITY')

  // the same block first in the detail of the row that brings it
  const upgrade = find(patch, 'debug')
  const moved = said(patch, upgrade)
  t.equal(blocks(moved)[0], 'ADVISORIES')
  t.strictSame(block(moved, 'ADVISORIES'), block(lines, 'ADVISORIES'))
  t.strictSame(block(said(patch, find(patch, 'ms')), 'ADVISORIES'), [
    '  high     CVE-7',
  ])

  // its colours: red for critical and high, yellow for others, gray
  // for low; what it fixes green
  const segs = linesOf(patch.detail(entryOf(debug)), 48, false).flat()
  const styleOf = (text: string) => segs.find(s => s.text === text)
  t.match(styleOf('! '), { colour: 'red' })
  t.match(styleOf('4.3.7'), { colour: 'red' })
  t.match(styleOf('ADVISORIES'), { bold: true, colour: 'gray' })
  t.match(styleOf('critical'), { colour: 'red', bold: true })
  t.match(styleOf('high'), { colour: 'red', bold: true })
  t.match(styleOf('medium'), { colour: 'yellow', bold: true })
  t.match(styleOf('low'), { colour: 'gray', bold: true })
  t.match(styleOf('unrated'), { colour: 'yellow', bold: true })
  t.match(styleOf('grave'), { colour: 'yellow', bold: true })
  t.match(styleOf('(none)'), { colour: 'yellow', bold: true })
  t.match(styleOf('fixes 2'), { colour: 'green' })
  t.match(styleOf('CVE-1  '), { dim: false })
  t.match(styleOf('CVE-0  '), { dim: true })

  // many identifiers wrap under their column; one wider than the line
  // goes under it, cut beside the list
  const many = audited(
    pair('upgrade-patch'),
    lookupOf([
      ...Array.from({ length: 9 }, (_, i) =>
        advisory('ms@2.1.3', 'high', `CVE-2026-1${i}0000`),
      ),
      advisory('ms@2.1.3', 'low', `GHSA-${'x'.repeat(60)}`),
    ]),
  )
  const ms = many.all.find(r => r.kind === 'advisory')
  t.ok(ms)
  if (!ms) return
  t.strictSame(block(said(many, ms), 'ADVISORIES'), [
    '  high     CVE-2026-100000  CVE-2026-110000',
    '           CVE-2026-120000  CVE-2026-130000',
    '           CVE-2026-140000  CVE-2026-150000',
    '           CVE-2026-160000  CVE-2026-170000',
    '           CVE-2026-180000',
    '  low',
    `           GHSA-${'x'.repeat(31)}…`,
  ])
  t.strictSame(
    block(said(many, ms, 48, true), 'ADVISORIES')?.slice(-3),
    [
      '  low',
      `           GHSA-${'x'.repeat(32)}`,
      `           ${'x'.repeat(28)}`,
    ],
    'in full with the keys',
  )

  // a version that fixes some and brings none in
  const fixes = audited(
    pair('upgrade-patch'),
    lookupOf([], [advisory('ms@2.1.2', 'high', 'CVE-9')]),
  )
  t.equal(fixes.all.filter(r => r.kind === 'advisory').length, 0)
  t.strictSame(block(said(fixes, find(fixes, 'ms')), 'ADVISORIES'), [
    '  fixes 1  CVE-9',
  ])
  t.equal(
    block(said(fixes, find(fixes, 'debug')), 'ADVISORIES'),
    undefined,
    'nothing to say',
  )
  t.equal(
    block(
      said(pair('upgrade-patch'), find(patch, 'ms')),
      'ADVISORIES',
    ),
    undefined,
    'no lookup',
  )

  // a family: which of its packages bring some in, and how many; each
  // says its own
  const families = pair('vltpkg-7b624ae1d')
  const family = families.all.find(
    r => r.kind === 'family' && r.section === 'added',
  )
  const [member, other] =
    family?.kind === 'family' ? family.members : []
  const refOf = (r?: ViewerRow) =>
    r?.kind === 'transitive' ?
      `${r.row.target.name}@${r.row.target.version}`
    : ''
  t.ok(family && member && other)
  if (!family || !member) return
  const advised = audited(
    families,
    lookupOf([
      advisory(refOf(member), 'high', 'CVE-3'),
      advisory(refOf(other), 'high', 'CVE-4'),
      advisory(refOf(other), 'low', 'CVE-5'),
    ]),
  )
  t.strictSame(block(said(advised, family), 'ADVISORIES'), [
    '  + @cacheable/memory  2.2.0  1 advisory',
    '  + @cacheable/utils  2.5.0  2 advisories',
  ])
  t.strictSame(block(said(advised, member), 'ADVISORIES'), [
    '  high     CVE-3',
  ])
  t.equal(
    block(
      said(audited(families, lookupOf([])), family),
      'ADVISORIES',
    ),
    undefined,
    'a family none of whose packages brings any',
  )
  // a family of updates: what each fixes too
  const bumped = pair(
    'optional-platform-packages',
    'esbuild-added.json',
    'esbuild-bumped.json',
  )
  const updates = bumped.all.find(r => r.kind === 'family')
  const moves =
    updates?.kind === 'family' ?
      updates.members.flatMap(m =>
        m.kind === 'transitive' && m.row.from ?
          [{ from: m.row.from, to: m.row.target }]
        : [],
      )
    : []
  const [one, two] = moves
  t.ok(updates && one && two)
  if (!updates || !one || !two) return
  const at = (r: { name: string; version: string }) =>
    `${r.name}@${r.version}`
  const fixing = audited(
    bumped,
    lookupOf(
      [advisory(at(one.to), 'high', 'CVE-6')],
      [
        advisory(at(one.from), 'high', 'CVE-7'),
        advisory(at(two.from), 'high', 'CVE-8'),
      ],
    ),
  )
  t.strictSame(block(said(fixing, updates, 64), 'ADVISORIES'), [
    `  ↑ ${one.to.name}  ${one.to.version}  1 advisory  fixes 1`,
    `  ↑ ${two.to.name}  ${two.to.version}  fixes 1`,
  ])
  t.strictSame(
    block(said(fixing, updates), 'ADVISORIES')?.slice(0, 2),
    [
      `  ↑ ${one.to.name}  ${one.to.version}  1 advisory`,
      '    fixes 1',
    ],
    'wrapped under the name',
  )
  const familySegs = linesOf(
    advised.detail(entryOf(family)),
    48,
    false,
  ).flat()
  t.match(
    familySegs.find(s => s.text === '2 advisories'),
    { colour: 'red', bold: true },
  )

  // a severity wider than `critical`: its identifiers under it, the
  // others still in their column
  const wide = audited(
    pair('upgrade-patch'),
    lookupOf([
      advisory('ms@2.1.3', 'high', 'CVE-1'),
      advisory('ms@2.1.3', 'not-yet-rated', 'CVE-2'),
      advisory('ms@2.1.3', 'v'.repeat(70), 'CVE-3'),
    ]),
  )
  const wideRow = wide.all.find(r => r.kind === 'advisory')
  t.ok(wideRow)
  if (!wideRow) return
  t.strictSame(block(said(wide, wideRow), 'ADVISORIES'), [
    '  high      CVE-1',
    '  not-yet-rated',
    '            CVE-2',
    `  ${'v'.repeat(45)}…`,
    '            CVE-3',
  ])
  t.strictSame(
    block(said(wide, wideRow, 48, true), 'ADVISORIES')?.slice(3),
    [
      `  ${'v'.repeat(46)}`,
      `  ${'v'.repeat(24)}`,
      '            CVE-3',
    ],
    'in full with the keys',
  )

  // printed as plain data: a severity, an identifier, an alert type,
  // what it fixes
  const bidi = String.fromCodePoint(0x202e)
  const odd = audited(
    pair('upgrade-patch'),
    lookupOf(
      [
        advisory(
          'ms@2.1.3',
          `high${String.fromCodePoint(7)}`,
          `CVE-${bidi}6`,
        ),
        advisory(
          'ms@2.1.3',
          'low',
          undefined,
          `type${String.fromCodePoint(0x9b)}${bidi}`,
        ),
      ],
      [
        advisory(
          'ms@2.1.2',
          'high',
          `CVE-${String.fromCodePoint(0x1b)}7`,
        ),
      ],
    ),
  )
  const oddRow = odd.all.find(r => r.kind === 'advisory')
  t.ok(oddRow)
  if (!oddRow) return
  t.strictSame(
    linesOf(odd.detail(entryOf(oddRow)), 48, true)
      .flat()
      .filter(s => raw.test(s.text)),
    [],
  )
  // `low` is known, a severity with a control character is not
  t.strictSame(block(said(odd, oddRow), 'ADVISORIES'), [
    '  low       type\\u{9b}\\u{202e}',
    '  high\\u{7}',
    '            CVE-\\u{202e}6',
    '  fixes 1   CVE-\\u{1b}7',
  ])
})

t.test('every row of every fixture pair', async t => {
  for (const dir of readdirSync(fixtures)) {
    const files = readdirSync(resolve(fixtures, dir)).filter(f =>
      f.endsWith('.json'),
    )
    for (const a of files) {
      for (const b of files) {
        if (a === b) continue
        // with a lookup: each registry version new on head brings one
        // advisory in and fixes one the version it replaces had
        const plain = pair(dir, a, b)
        const d = audited(
          plain,
          lookupOf(
            plain.diff.packages.flatMap(
              ({ kind, name, versions = [] }) =>
                kind ?
                  []
                : versions
                    .filter(v => v.on === 'head')
                    .map(v =>
                      advisory(
                        `${name}@${v.version}`,
                        'high',
                        'CVE-1',
                      ),
                    ),
            ),
            plain.diff.packages.flatMap(
              ({ kind, name, replacements = [] }) =>
                kind ?
                  []
                : replacements.map(r =>
                    advisory(`${name}@${r.from}`, 'low', 'CVE-0'),
                  ),
            ),
          ),
        )
        for (const row of d.all) {
          for (const full of [false, true]) {
            const lines = linesOf(d.detail(entryOf(row)), 42, full)
            const where = `${dir} ${a} ${b}: ${row.key}`
            t.ok(lines.length, where)
            t.strictSame(
              lines.filter(l => widthOf(l) > 42),
              [],
              where,
            )
            t.strictSame(
              lines.flat().filter(s => raw.test(s.text)),
              [],
              where,
            )
          }
        }
      }
    }
  }
})
