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
  directRows,
  foldedRows,
  transitiveRows,
} from '../../../src/commands/diff/rows.ts'
import type {
  CheckRow,
  TransitiveRow,
} from '../../../src/commands/diff/rows.ts'
import {
  CAP,
  entriesOf,
  listOf,
  queryOpens,
  SECTIONS,
  viewerRows,
} from '../../../src/commands/diff/sections.ts'
import type {
  Entry,
  Listed,
  SectionKey,
  Switches,
  ViewerRow,
  ViewerRows,
} from '../../../src/commands/diff/sections.ts'
import {
  alsoSection,
  pkgText,
} from '../../../src/commands/diff/text-direct.ts'
import { transitiveSection } from '../../../src/commands/diff/text-transitive.ts'
import {
  checkFirstRows,
  cmp,
  short,
} from '../../../src/commands/diff/text.ts'

type Side = LockfileDiffTypes.Side
type WorkspaceSlot = LockfileDiffTypes.WorkspaceSlot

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

// lockfiles written in the test
const root = joinDepIDTuple(['file', '.'])
const wsA = joinDepIDTuple(['workspace', 'packages/a'])
const wsB = joinDepIDTuple(['workspace', 'packages/b'])
const wsC = joinDepIDTuple(['workspace', 'packages/c'])
const pkg = (spec: string) =>
  joinDepIDTuple(['registry', 'npm', spec])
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
const empty = lock([], [])

const none = new Set<never>()
const switches = (s: Partial<Switches> = {}): Switches => ({
  hidden: false,
  all: false,
  open: none,
  openMembers: none,
  direct: false,
  query: '',
  ...s,
})

/** every row, and the members of each */
const walk = (rows: ViewerRow[]): ViewerRow[] =>
  rows.flatMap(r => [r, ...('members' in r ? walk(r.members) : [])])

const everyRow = (built: ViewerRows) =>
  walk(built.sections.flatMap(s => s.rows))

/** a check row by its values, whatever keys told it apart */
const valuesOf = (r: CheckRow) =>
  JSON.stringify({ ...r, key: undefined })

/** the text's checks, but advisories */
const checks = (result: LockfileDiff) =>
  checkFirstRows(result, true).filter(r => r.row.kind !== 'advisory')

/** the dependencies of each workspace added or removed, by place */
const slotsOf = (result: LockfileDiff) =>
  new Map(
    result.workspaces.flatMap((w, i) =>
      w.change === 'moved' ?
        []
      : w.slots.map((s, n): [WorkspaceSlot, string] => [
          s,
          JSON.stringify(['slot', i, n]),
        ]),
    ),
  )

/**
 * The values of the four functions and of the workspaces, each once,
 * but advisories
 */
const values = (result: LockfileDiff) => [
  ...directRows(result).map(r => r.key),
  ...slotsOf(result).values(),
  ...transitiveRows(result).map(r => r.key),
  ...foldedRows(result).map(r => r.key),
  ...checks(result).map(r => valuesOf(r.row)),
]

/** the values rows hold, as often as they hold them */
const held = (
  rows: ViewerRow[],
  slots: Map<WorkspaceSlot, string>,
): string[] =>
  rows.flatMap(r =>
    r.kind === 'direct' ?
      r.rows.map(d =>
        'workspace' in d ? String(slots.get(d.slot)) : d.key,
      )
    : r.kind === 'transitive' || r.kind === 'folded' ? [r.row.key]
    : r.kind === 'check' ? [valuesOf(r.row)]
    : r.kind === 'member' ? []
    : held(r.members, slots),
  )

/** the versions on one side only that rows name */
const named = (rows: ViewerRow[]) =>
  new Set(
    rows.flatMap(r => {
      const ends =
        r.kind === 'direct' ? r.rows
        : r.kind === 'transitive' ? [r.row]
        : []
      return ends.flatMap(({ from, to }) => [
        ...(from ? [JSON.stringify(['base', from])] : []),
        ...(to ? [JSON.stringify(['head', to])] : []),
      ])
    }),
  )

/** what a row is sorted by: the workspaces, or dependents, it reaches */
const reachOf = (r: ViewerRow) =>
  r.kind !== 'transitive' ? r.workspaces.length
  : r.row.kind === 're-resolution' ? r.row.kept.length
  : r.row.kind === 'instance' || r.row.kind === 'dependencies' ? 0
  : r.workspaces.length

/** a row's name and versions, as it is sorted */
const nameOf = (r: ViewerRow): [string, string, string] => {
  const [first] = r.kind === 'family' ? r.members : [r]
  const { name, from, to } =
    r.kind === 'direct' ? r.rows[0]
    : first?.kind === 'transitive' ? first.row
    : { name: '', from: undefined, to: undefined }
  return [
    r.kind === 'family' && first?.kind === 'transitive' ?
      `${r.members.length} ${String(first.row.only)}-only packages`
    : name,
    from?.version ?? '',
    to?.version ?? '',
  ]
}

/**
 * Direct first, then the widest, then name, then the versions, in
 * code-unit order, then key
 */
const byDesign = (a: ViewerRow, b: ViewerRow) => {
  const [an, af, at] = nameOf(a)
  const [bn, bf, bt] = nameOf(b)
  return (
    Number(b.direct) - Number(a.direct) ||
    reachOf(b) - reachOf(a) ||
    cmp(an, bn) ||
    cmp(af, bf) ||
    cmp(at, bt) ||
    cmp(a.key, b.key)
  )
}
const inOrder = (rows: ViewerRow[]) =>
  rows.every((r, i) => {
    const prev = rows[i - 1]
    return !prev || byDesign(prev, r) < 0
  })

/** a transitive row's package and versions, as the text says them */
const what = (r: TransitiveRow) => {
  const { target, from = target, to = target } = r
  return (
    pkgText({ ...target, version: '' }) +
    ' ' +
    (r.replacement ?
      `${short(from.version)} → ${short(to.version)}`
    : short(target.version))
  )
}

const sorted = (lists: string[][]) =>
  lists
    .map(list => [...list].sort(cmp))
    .sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)))

/** the members of each family the text folds */
const textFamilies = (result: LockfileDiff) =>
  sorted(
    transitiveSection(result)
      .rows.filter(r =>
        /^\d+ (dev|optional)-only packages/.test(String(r.cells[0])),
      )
      .map(r => r.members ?? []),
  )

const viewerFamilies = (built: ViewerRows) =>
  sorted(
    everyRow(built).flatMap(r =>
      r.kind === 'family' ?
        [
          r.members.flatMap(m =>
            m.kind === 'transitive' ? [what(m.row)] : [],
          ),
        ]
      : [],
    ),
  )

const rowsOf = (entries: Entry[]) =>
  entries.filter(e => e.kind === 'row' && !e.of).length

t.test('every fixture pair', async t => {
  const cases: [string, LockfileData, LockfileData][] = []
  for (const dir of readdirSync(fixtures).sort(cmp)) {
    const files = readdirSync(resolve(fixtures, dir)).sort(cmp)
    for (const base of files) {
      for (const head of files) {
        if (base === head) continue
        cases.push([
          `${dir}: ${base} to ${head}`,
          read(`${dir}/${base}`),
          read(`${dir}/${head}`),
        ])
      }
    }
    const first =
      files.includes('before.json') ? 'before.json' : files[0]
    const data = read(`${dir}/${String(first)}`)
    cases.push(
      [`${dir}: nothing to ${String(first)}`, empty, data],
      [`${dir}: ${String(first)} to nothing`, data, empty],
    )
  }
  const order = SECTIONS.map(s => s.key)

  for (const [name, base, head] of cases) {
    const result = diff(base, head)
    const built = viewerRows(result)
    const rows = everyRow(built)
    const want = values(result)
    t.equal(new Set(want).size, want.length, `${name}: values`)
    t.strictSame(
      held(
        built.sections.flatMap(s => s.rows),
        slotsOf(result),
      ).sort(cmp),
      want.sort(cmp),
      `${name}: every value in one row`,
    )
    const said = named(rows)
    t.strictSame(
      result.packages.flatMap(({ kind, name, versions = [] }) =>
        versions.flatMap(({ version, on }) => {
          const ref = JSON.stringify([on, { kind, name, version }])
          return on === 'both' || said.has(ref) ? [] : [ref]
        }),
      ),
      [],
      `${name}: every version that came or went in a row`,
    )
    t.strictSame(
      rows.flatMap(r =>
        r.kind === 'check' ? [{ row: r.row, text: r.text }] : [],
      ),
      checks(result),
      `${name}: the text's checks and sentences, in its order`,
    )
    t.strictSame(
      viewerFamilies(built),
      textFamilies(result),
      `${name}: the text's families`,
    )

    const keys = rows.map(r => r.key)
    t.equal(new Set(keys).size, keys.length, `${name}: unique keys`)
    t.strictSame(
      everyRow(viewerRows(result)).map(r => r.key),
      keys,
      `${name}: the same keys each time`,
    )
    const at = built.sections.map(s => order.indexOf(s.key))
    t.ok(
      at.every((i, n) => i !== -1 && (!n || i > Number(at[n - 1]))),
      `${name}: sections in order`,
    )
    for (const s of built.sections) {
      t.ok(
        walk(s.rows).every(r => r.section === s.key),
        `${name}: ${s.label}: its rows`,
      )
      if (s.key !== 'hidden' && s.key !== 'check') {
        t.ok(inOrder(s.rows), `${name}: ${s.label}: sorted`)
      }
      for (const r of s.rows) {
        if (r.kind === 'family' || r.kind === 'follows') {
          t.ok(inOrder(r.members), `${name}: ${s.label}: members`)
        }
      }
    }

    const hidden = built.sections.find(s => s.key === 'hidden')
    t.equal(
      built.hidden,
      (hidden?.rows ?? []).reduce(
        (n, r) => n + ('count' in r ? r.count : 0),
        0,
      ),
      `${name}: the hidden count`,
    )
    // each class counts what the text's row of it says
    const counts = new Map(
      hidden?.rows.map(r => [r.key, 'count' in r ? r.count : 0]),
    )
    t.strictSame(
      foldedRows(result).flatMap(f =>
        f.kind === 'stored-flag' ? [] : [counts.get(f.key)],
      ),
      alsoSection(result, { all: true }).rows.map(r =>
        Number(
          /(\d+) (?:package|record|dependency link)/.exec(
            String(r.cells[0]),
          )?.[1],
        ),
      ),
      `${name}: each class counted as the text counts it`,
    )

    // a heading counts what its section lists when open, and the
    // hidden one what its classes count
    const open = listOf(
      built,
      switches({
        hidden: true,
        all: true,
        openMembers: new Set(keys),
      }),
    )
    const shut = listOf(built, switches({ hidden: true }))
    for (const [i, s] of open.entries()) {
      const capped = shut[i]
      const listed = rowsOf(s.entries)
      t.equal(listed, s.rows.length, `${name}: ${s.label}: open`)
      t.equal(s.count, listed, `${name}: ${s.label}: its heading`)
      t.equal(capped?.count, s.count, `${name}: ${s.label}: count`)
      const more = capped?.entries.find(e => e.kind === 'more')
      t.equal(
        Number(capped && rowsOf(capped.entries)) +
          (more?.kind === 'more' ? more.more : 0),
        listed,
        `${name}: ${s.label}: shown and more`,
      )
    }

    // direct only: the direct rows and the checks, in their order
    const kept = (l: Listed[]) => l.map(s => [s.key, s.rows])
    t.strictSame(
      kept(listOf(built, switches({ hidden: true, direct: true }))),
      built.sections.flatMap(s => {
        const rows = s.rows.filter(r => r.direct || s.key === 'check')
        return rows.length ? [[s.key, rows]] : []
      }),
      `${name}: direct only`,
    )
    // a query for the name of a package of a row finds that row
    const found = rows.find(r => r.kind === 'transitive')
    if (found?.kind === 'transitive') {
      const q = found.row.name.toUpperCase()
      const listed = listOf(built, switches({ query: q }))
      // the row, or its family or class
      const has = (r: ViewerRow) =>
        r === found || ('members' in r && r.members.includes(found))
      t.ok(
        listed.some(l => l.rows.some(has)),
        `${name}: a query for ${found.row.name}`,
      )
      for (const l of listed) {
        t.equal(
          l.count,
          l.rows.length,
          `${name}: ${l.label}: counted`,
        )
      }
    }
  }
})

t.test('sections and glyphs', async t => {
  const glyphs = (result: LockfileDiff, s: Partial<Switches> = {}) =>
    listOf(viewerRows(result), switches({ hidden: true, ...s })).map(
      ({ label, count, entries }) => [
        `${count} ${label}`,
        ...entries.map(e =>
          e.kind === 'row' ?
            `${e.of ? '  ' : ''}${e.row.glyph} ${e.row.kind}`
          : e.kind,
        ),
      ],
    )
  t.strictSame(
    glyphs(
      pair(
        'vltpkg-f9956d13/before.json',
        'vltpkg-f9956d13/after.json',
      ),
    ),
    [
      [
        '9 MAJOR VERSIONS',
        ...Array(6).fill('major transitive'),
        'more',
      ],
      ['4 REMOVED', ...Array(4).fill('removed transitive')],
      ['6 ADDED', ...Array(6).fill('added transitive')],
      [
        '4 UPGRADED',
        'upgrade direct',
        ...Array(3).fill('upgrade transitive'),
      ],
      ['3 RE-RESOLVED', ...Array(3).fill('re-resolved transitive')],
      [
        '4 HIDDEN BY DEFAULT',
        'hidden folded',
        'hidden folded',
        'hidden folded',
        'hidden follows',
      ],
    ],
  )
  t.strictSame(
    glyphs(
      pair(
        'vltpkg-7b624ae1d/before.json',
        'vltpkg-7b624ae1d/after.json',
      ),
      {
        openMembers: new Set([JSON.stringify(['hidden', 'follows'])]),
      },
    ),
    [
      [
        '7 MAJOR VERSIONS',
        'major direct',
        ...Array(6).fill('major transitive'),
      ],
      ['1 REMOVED', 'removed family'],
      ['1 ADDED', 'added family'],
      [
        '6 UPGRADED',
        ...Array(4).fill('outside transitive'),
        'upgrade transitive',
        'upgrade transitive',
      ],
      ['1 RE-RESOLVED', 'edited direct'],
      [
        '3 HIDDEN BY DEFAULT',
        'hidden follows',
        ...Array(3).fill('  major transitive'),
        'hidden folded',
        'hidden folded',
      ],
    ],
    'a dependency whose spec changed, and majors that follow',
  )
  const labels = (base: string, head: string) =>
    viewerRows(pair(base, head)).sections.map(s => [
      s.label,
      ...s.rows.map(r => r.glyph),
    ])
  t.strictSame(
    labels(
      'downgrade-major/before.json',
      'downgrade-major/after.json',
    ),
    [['DOWNGRADED', 'downgrade']],
  )
  t.strictSame(
    labels(
      'npm-alias/alias-added.json',
      'npm-alias/alias-retargeted.json',
    ),
    [['RE-RESOLVED', 're-resolved']],
    'a dependency that now resolves to another package',
  )
  t.strictSame(labels('catalog/before.json', 'catalog/after.json'), [
    ['CHECK FIRST', 'check'],
    ['UPGRADED', 'upgrade'],
  ])
  t.strictSame(
    labels(
      'peer-variants-regrouped/before.json',
      'peer-variants-regrouped/regrouped.json',
    ).at(-1),
    ['RE-RESOLVED', 'edited', 'edited'],
    'instances whose own dependencies changed',
  )
  t.strictSame(
    labels('modifiers/before.json', 'modifiers/after.json'),
    [
      ['CHECK FIRST', 'check'],
      ['DOWNGRADED', 'downgrade'],
      ['RE-RESOLVED', 'edited'],
    ],
  )

  // a major release type, a prerelease too
  const one = pkg('m@1.0.0')
  const pre = pkg('m@2.0.0-0')
  t.strictSame(
    viewerRows(
      diff(
        lock([one], [[root, 'm', `prod ^1.0.0 ${one}`]]),
        lock([pre], [[root, 'm', `prod ^2.0.0-0 ${pre}`]]),
      ),
    ).sections.map(s => [s.label, ...s.rows.map(r => r.glyph)]),
    [['MAJOR VERSIONS', 'major']],
    'a premajor',
  )

  // a git dependency locked to another commit
  const head = read('gitdep/gitdep-added.json')
  const [node] = Object.values(head.nodes)
  t.ok(node)
  if (node) {
    node[2] = 'sha512-x=='
    node[3] =
      'https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/' +
      '7dad0ef8d3f10af8ebd462c3853b73247b5c00d5'
  }
  t.strictSame(
    viewerRows(diff(read('gitdep/gitdep-added.json'), head))
      .sections.find(s => s.key === 'upgraded')
      ?.rows.map(r => r.glyph),
    ['outside'],
    'versions that are not semver',
  )

  // the advisories are not this section's
  const result = structuredClone(
    pair('upgrade-patch/before.json', 'upgrade-patch/after.json'),
  )
  result.advisories = {
    status: 'complete',
    checked: 1,
    unchecked: [],
    introduced: [
      {
        name: 'ms',
        version: '2.1.3',
        type: 'cve',
        id: 'CVE-1',
        severity: 'high',
      },
    ],
    fixed: [],
    carried: 0,
  }
  t.strictSame(
    viewerRows(result).sections.map(s => s.key),
    ['upgraded'],
  )
})

/** a dependency: who has it, its name, type and spec, and its target */
type Dep = [from: DepID, name: string, spec: string, to: DepID]

/**
 * The root and workspaces `a` and `b`, each with a dependency on `k`
 * on both sides, and the dependencies of each side.
 */
const workspaces = (base: Dep[], head: Dep[]) => {
  const k = pkg('k@1.0.0')
  const side = (deps: Dep[]) =>
    lock(
      [k, ...new Set(deps.map(([, , , to]) => to))],
      [
        ...[root, wsA, wsB].map((ws): Edge => [
          ws,
          'k',
          `prod * ${k}`,
        ]),
        ...deps.map(([from, name, spec, to]): Edge => [
          from,
          name,
          `${spec} ${to}`,
        ]),
      ],
    )
  return diff(side(base), side(head))
}

/** each section's rows: its glyph, name, versions and workspaces */
const said = (result: LockfileDiff) =>
  viewerRows(result).sections.map(s => [
    s.key,
    ...s.rows.map(r => {
      const [name, from, to] =
        r.kind === 'direct' ?
          [r.rows[0].name, r.rows[0].from, r.rows[0].to]
        : r.kind === 'transitive' ? [r.row.name, r.row.from, r.row.to]
        : ['', undefined, undefined]
      return [
        r.direct ? 'direct' : 'transitive',
        name,
        from?.version,
        to?.version,
        r.workspaces.map(i => result.importers[i]),
      ].join(' ')
    }),
  ])

t.test('one row per movement', async t => {
  const one = pkg('m@1.0.0')
  const two = pkg('m@2.0.0')
  const x = pkg('x@1.0.0')
  const result = workspaces(
    [
      [wsA, 'm', 'prod ^1.0.0', one],
      [wsB, 'm', 'dev ^1.0.0', one],
      [root, 'gone', 'prod *', x],
      [wsA, 'gone', 'dev *', x],
    ],
    [
      [wsA, 'm', 'prod ^2.0.0', two],
      [wsB, 'm', 'dev ^2.0.0', two],
      [wsA, 'x', 'prod *', x],
      [wsB, 'x', 'optional *', x],
    ],
  )
  t.equal(result.dependencies.length, 6, 'six edits')
  t.strictSame(said(result), [
    ['major', 'direct m 1.0.0 2.0.0 packages/a,packages/b'],
    ['removed', 'direct gone 1.0.0  .,packages/a'],
    ['added', 'direct x  1.0.0 packages/a,packages/b'],
  ])
  const [major] = viewerRows(result).sections
  const [row] = major?.rows ?? []
  t.equal(row?.kind === 'direct' && row.rows.length, 2, 'both edits')
  t.equal(
    row?.key,
    directRows(result).find(r => r.name === 'm')?.key,
    'the key of its first edit',
  )

  // other versions, and spec edits, are rows of their own
  const three = pkg('m@2.0.1')
  t.strictSame(
    said(
      workspaces(
        [
          [wsA, 'm', 'prod ^1.0.0', one],
          [wsB, 'm', 'prod ^1.0.0', one],
          [root, 'm', 'prod ^1.0.0', one],
        ],
        [
          [wsA, 'm', 'prod ^2.0.0', two],
          [wsB, 'm', 'prod ^2.0.1', three],
          [root, 'm', 'prod ~1.0.0', one],
        ],
      ),
    ),
    [
      [
        'major',
        'direct m 1.0.0 2.0.0 packages/a',
        'direct m 1.0.0 2.0.1 packages/b',
      ],
      ['re-resolved', 'direct m 1.0.0 1.0.0 .'],
    ],
  )
})

t.test(
  'the dependencies of a workspace added or removed',
  async t => {
    t.strictSame(
      said(
        pair('workspaces/before.json', 'workspaces/ws-added.json'),
      ),
      [['added', 'direct mri  1.2.0 packages/c']],
    )
    t.strictSame(
      said(
        pair('workspaces/ws-added.json', 'workspaces/before.json'),
      ),
      [['removed', 'direct mri 1.2.0  packages/c']],
    )

    // every package added
    const result = diff(
      empty,
      read('vltpkg-v1.0.1-v1.9.0/after.json'),
    )
    const section = added(viewerRows(result))
    t.equal(result.totals.added, 21)
    t.equal(section?.rows.length, 21, 'a row each')
    t.strictSame(
      section?.rows.flatMap(r =>
        r.kind === 'direct' ?
          [`${r.rows[0].name} ${r.rows[0].to?.version}`]
        : [],
      ),
      [
        'esbuild 0.27.7',
        'fumadocs-mdx 15.4.4',
        'radix-ui 1.6.7',
        'shadcn 4.21.0',
        'tap 21.8.0',
      ],
      'the dependencies of the workspaces added',
    )

    // one version that a new workspace and an existing one add
    const x = pkg('x@1.0.0')
    const k = pkg('k@1.0.0')
    const before = lock(
      [k],
      [
        [root, 'k', `prod * ${k}`],
        [wsA, 'k', `prod * ${k}`],
      ],
    )
    const after = lock(
      [k, x],
      [
        [root, 'k', `prod * ${k}`],
        [wsA, 'k', `prod * ${k}`],
        [wsA, 'x', `prod ^1.0.0 ${x}`],
        [wsC, 'x', `dev ^1.0.0 ${x}`],
        [wsC, 'k', `prod * ${k}`],
        [wsC, 'gone', 'prod ^1.0.0 MISSING'],
      ],
    )
    const both = diff(before, after)
    t.strictSame(said(both), [
      [
        'added',
        'direct x  1.0.0 packages/a,packages/c',
        'direct gone   packages/c',
        'direct k  1.0.0 packages/c',
      ],
    ])
    const rows = added(viewerRows(both))?.rows ?? []
    t.strictSame(
      rows.map(r =>
        r.kind === 'direct' ?
          r.rows.map(d =>
            'workspace' in d ?
              [d.key, d.workspace.path, d.importer, d.slot.type]
            : [d.key],
          )
        : [],
      ),
      [
        [
          [directRows(both)[0]?.key],
          [
            JSON.stringify([
              'workspace-dependency',
              'added',
              'packages/c',
              'x',
            ]),
            'packages/c',
            2,
            'dev',
          ],
        ],
        [
          [
            JSON.stringify([
              'workspace-dependency',
              'added',
              'packages/c',
              'gone',
            ]),
            'packages/c',
            2,
            'prod',
          ],
        ],
        [
          [
            JSON.stringify([
              'workspace-dependency',
              'added',
              'packages/c',
              'k',
            ]),
            'packages/c',
            2,
            'prod',
          ],
        ],
      ],
      'an edit first, then the workspace that says it too',
    )
    t.strictSame(
      rows.map(r => r.key),
      rows.map(r => (r.kind === 'direct' ? r.rows[0].key : '')),
      'the key of its first edit',
    )
    t.strictSame(said(diff(after, before)), [
      [
        'removed',
        'direct x 1.0.0  packages/a,packages/c',
        'direct gone   packages/c',
        'direct k 1.0.0  packages/c',
      ],
    ])
  },
)

t.test('sort order', async t => {
  const a = pkg('a@1.0.0')
  const b = pkg('b@1.0.0')
  const c = pkg('c@1.0.0')
  const d = pkg('d@1.0.0')
  const e1 = pkg('e@1.0.0')
  const e2 = pkg('e@2.0.0')
  const n = pkg('n@1.0.0')
  const m1 = pkg('m@1.0.0')
  const result = workspaces(
    [
      [wsA, 'n', 'prod ^1.0.0', n],
      [wsB, 'n', 'prod ^1.0.0', n],
      [wsA, 'm', 'dev ^1.0.0', m1],
      [wsB, 'm', 'prod ^1.0.0', m1],
    ],
    [
      [root, 'b', 'prod *', b],
      [wsA, 'c', 'prod *', c],
      [wsB, 'c', 'prod *', c],
      [root, 'a', 'prod *', a],
      [c, 'd', 'prod *', d],
      [a, 'e', 'prod *', e2],
      [b, 'e', 'prod *', e1],
      // the same versions: by key
      [wsA, 'n', 'prod ~1.0.0', n],
      [wsB, 'n', 'dev ^1.0.0', n],
      // the same name and first version: by the second, whatever the
      // key says
      [wsA, 'm', 'dev ^1.0.0', pkg('m@1.0.2')],
      [wsB, 'm', 'prod ^1.0.0', pkg('m@1.0.1')],
    ],
  )
  const want = [
    [
      'added',
      'direct c  1.0.0 packages/a,packages/b',
      'direct a  1.0.0 .',
      'direct b  1.0.0 .',
      'transitive d  1.0.0 packages/a,packages/b',
      'transitive e  1.0.0 .',
      'transitive e  2.0.0 .',
    ],
    [
      'upgraded',
      'direct m 1.0.0 1.0.1 packages/b',
      'direct m 1.0.0 1.0.2 packages/a',
    ],
  ]
  t.strictSame(said(result).slice(0, 2), want)
  const keys = (r: LockfileDiff) =>
    viewerRows(r)
      .sections.find(s => s.key === 're-resolved')
      ?.rows.map(r => r.key)
  const same = keys(result)
  t.equal(same?.length, 2, 'two edits of one version')
  t.strictSame(same, [...(same ?? [])].sort(cmp), 'by key')

  // whatever order the diff lists them in
  const reversed = structuredClone(result)
  reversed.dependencies.reverse()
  reversed.packages.reverse()
  t.strictSame(said(reversed).slice(0, 2), want)
  t.strictSame(keys(reversed), same)

  // the first version before the second
  const later = workspaces(
    [
      [wsA, 'm', 'prod ^1.0.0', pkg('m@1.0.1')],
      [wsB, 'm', 'prod ^1.0.0', pkg('m@1.0.2')],
    ],
    [
      [wsA, 'm', 'prod ^1.0.0', pkg('m@1.0.5')],
      [wsB, 'm', 'prod ^1.0.0', pkg('m@1.0.3')],
    ],
  )
  t.strictSame(said(later), [
    [
      'upgraded',
      'direct m 1.0.1 1.0.5 packages/a',
      'direct m 1.0.2 1.0.3 packages/b',
    ],
  ])

  // a re-resolution by the dependents it is for, then the instances
  // whose own dependencies changed
  const y1 = pkg('y@1.0.0')
  const y2 = pkg('y@2.0.0')
  const b11 = pkg('b@1.1.0')
  const j = pkg('j@1.0.0')
  const aa = pkg('aa@1.0.0')
  const ks = [1, 2, 3, 4].map(i => pkg(`k${i}@1.0.0`))
  const resolved = (now: boolean) =>
    lock(
      [y1, y2, b, b11, j, aa, ...ks],
      [
        [root, 'y', `prod ^1.0.0 ${y1}`],
        [root, 'b', `prod ^1.0.0 ${b}`],
        [root, 'j', `prod * ${j}`],
        [root, 'aa', `prod * ${aa}`],
        [j, 'y', `prod * ${y2}`],
        [j, 'b', `prod * ${b11}`],
        ...ks.map((id, i): Edge => [
          root,
          `k${i + 1}`,
          `prod * ${id}`,
        ]),
        ...ks
          .slice(0, 3)
          .map((id): Edge => [id, 'y', `prod * ${now ? y2 : y1}`]),
        ...ks
          .slice(3)
          .map((id): Edge => [id, 'b', `prod * ${now ? b11 : b}`]),
        ...(now ? [[aa, 'y', `prod * ${y1}`] satisfies Edge] : []),
      ],
    )
  const again = (base: LockfileData, head: LockfileData) =>
    viewerRows(diff(base, head)).sections.map(s => [
      s.key,
      ...s.rows.map(r =>
        r.kind === 'transitive' ?
          `${r.glyph} ${r.row.kind} ${r.row.name} ${r.row.kept.length}`
        : r.kind,
      ),
    ])
  t.strictSame(again(resolved(false), resolved(true)), [
    [
      're-resolved',
      'major re-resolution y 3',
      're-resolved re-resolution b 1',
      'edited dependencies aa 0',
    ],
  ])
  t.strictSame(
    again(resolved(true), resolved(false)),
    [
      [
        're-resolved',
        'major re-resolution y 3',
        're-resolved re-resolution b 1',
        'edited dependencies aa 0',
      ],
    ],
    'a major downgrade is a major too',
  )

  // an instance whose own dependencies changed reaches no one, where
  // a workspace's dependency moved to it too
  const p0 = pkg('p@1.0.0')
  const pa = joinDepIDTuple(['registry', 'npm', 'p@1.0.0', 'a'])
  const q1 = pkg('q@1.0.0')
  const q2 = pkg('q@2.0.0')
  const k = pkg('k@1.0.0')
  const instances = viewerRows(
    diff(
      lock(
        [p0, pa, q1, q2, k, aa],
        [
          [root, 'p', `prod * ${p0}`],
          [root, 'k', `prod * ${k}`],
          [root, 'aa', `prod * ${aa}`],
          [k, 'p', `prod * ${pa}`],
          [p0, 'q', `prod * ${q1}`],
          [pa, 'q', `prod * ${q2}`],
        ],
      ),
      lock(
        [pa, q1, q2, k, aa],
        [
          [root, 'p', `prod * ${pa}`],
          [root, 'k', `prod * ${k}`],
          [root, 'aa', `prod * ${aa}`],
          [root, 'q', `prod * ${q1}`],
          [k, 'p', `prod * ${pa}`],
          [pa, 'q', `prod * ${q2}`],
          [aa, 'q', `prod * ${q2}`],
        ],
      ),
    ),
  ).sections.find(s => s.key === 're-resolved')?.rows
  t.strictSame(
    instances?.map(r =>
      r.kind === 'transitive' ?
        [r.row.kind, r.row.name, r.workspaces]
      : r.kind,
    ),
    [
      ['dependencies', 'aa', []],
      ['instance', 'p', [0]],
    ],
  )
})

/** a direct dependency of `type` updated, which brings `n` packages */
const family = (type: string, n: number) => {
  const side = (top: DepID, version?: string) => {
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
  return diff(side(pkg('top@1.0.0')), side(pkg('top@1.1.0'), '1.0.0'))
}

const added = (built: ViewerRows) =>
  built.sections.find(s => s.key === 'added')

t.test('families', async t => {
  const ten = viewerRows(family('dev', 10))
  const section = added(ten)
  t.equal(section?.rows.length, 1, 'one row')
  const [row] = section?.rows ?? []
  t.equal(row?.kind, 'family')
  t.equal(row?.glyph, 'added')
  t.strictSame(
    row?.kind === 'family' &&
      row.members.map(m => m.kind === 'transitive' && m.row.name),
    ['q0', 'q1', 'q2', 'q3', 'q4', 'q5', 'q6', 'q7', 'q8', 'q9'],
    'its members, each a row',
  )
  t.strictSame(row?.workspaces, [0])
  const [listed] = listOf(ten, switches()).filter(
    s => s.key === 'added',
  )
  t.equal(listed?.count, 1, 'counts one')
  t.equal(listed?.entries.length, 1)
  const reversed = structuredClone(family('dev', 10))
  reversed.packages.reverse()
  const [again] = added(viewerRows(reversed))?.rows ?? []
  t.strictSame(
    again?.kind === 'family' && again.members.map(m => m.key),
    row?.kind === 'family' && row.members.map(m => m.key),
    'its members sorted, whatever order the diff lists them in',
  )

  // by its name as it prints, among rows that reach as far
  const top = pkg('top@1.1.0')
  const other = pkg('other@1.0.0')
  const qs = Array.from({ length: 10 }, (_, i) => pkg(`q${i}@1.0.0`))
  const plain = (name: string) => pkg(`${name}@1.0.0`)
  t.strictSame(
    added(
      viewerRows(
        diff(
          lock(
            [pkg('top@1.0.0'), other],
            [
              [root, 'top', `dev ^1.0.0 ${pkg('top@1.0.0')}`],
              [root, 'other', `prod * ${other}`],
            ],
          ),
          lock(
            [top, other, plain('0zero'), plain('a1'), ...qs],
            [
              [root, 'top', `dev ^1.0.0 ${top}`],
              [root, 'other', `prod * ${other}`],
              [other, '0zero', `prod * ${plain('0zero')}`],
              [other, 'a1', `prod * ${plain('a1')}`],
              ...qs.map((id, i): Edge => [
                top,
                `q${i}`,
                `prod * ${id}`,
              ]),
            ],
          ),
        ),
      ),
    )?.rows.map(r =>
      r.kind === 'transitive' ? r.row.name
      : r.kind === 'family' ? `family of ${r.members.length}`
      : r.kind,
    ),
    ['0zero', 'family of 10', 'a1'],
    '10 dev-only packages',
  )

  const nine = added(viewerRows(family('dev', 9)))
  t.equal(nine?.rows.length, 9, 'from 10 rows')
  t.ok(nine?.rows.every(r => r.kind === 'transitive'))
  t.equal(
    added(viewerRows(family('prod', 10)))?.rows.length,
    10,
    'production packages',
  )

  // as it prints: a control character, and the text of its escape
  const result = structuredClone(family('dev', 10))
  for (const [i, p] of result.packages.entries()) {
    for (const v of p.versions ?? []) {
      if (v.via) {
        v.via.name =
          i % 2 ? `top${String.fromCodePoint(7)}` : 'top\\u{7}'
      }
    }
  }
  t.equal(added(viewerRows(result))?.rows.length, 1, 'one family')
  t.strictSame(
    viewerFamilies(viewerRows(result)),
    textFamilies(result),
    "the text's family",
  )
})

/** `n` direct dependencies of the root added */
const many = (n: number) => {
  const ids = Array.from({ length: n }, (_, i) => pkg(`p${i}@1.0.0`))
  return viewerRows(
    diff(
      empty,
      lock(
        ids,
        ids.map((id, i): Edge => [root, `p${i}`, `prod * ${id}`]),
      ),
    ),
  )
}

t.test('a section shows its first rows', async t => {
  t.equal(CAP, 6)
  const list = (n: number, s: Partial<Switches> = {}) => {
    const [section] = listOf(many(n), switches(s))
    return [
      section?.count,
      ...(section?.entries ?? []).map(e =>
        e.kind === 'row' ? 'row'
        : e.kind === 'more' ? `${e.more} more ${e.key}`
        : `fewer ${e.key}`,
      ),
    ]
  }
  const rows = (n: number) => Array<string>(n).fill('row')
  t.strictSame(list(6), [6, ...rows(6)])
  t.strictSame(list(7), [7, ...rows(7)], 'all of 7')
  t.strictSame(list(8), [8, ...rows(6), '2 more ["more","added"]'])
  const open = new Set<SectionKey>(['added'])
  t.strictSame(list(7, { open }), [7, ...rows(7)], 'nothing to fold')
  t.strictSame(list(8, { open }), [
    8,
    ...rows(8),
    'fewer ["fewer","added"]',
  ])
  t.strictSame(list(8, { all: true }), list(8, { open }), 'all open')
  t.strictSame(
    list(8, { all: true, open }),
    list(8),
    'with all, an open section is folded',
  )
  t.strictSame(
    list(8, { open: new Set<SectionKey>(['upgraded']) }),
    list(8),
    'another section open',
  )
  const built = many(9)
  const [section] = built.sections
  t.ok(section)
  if (section) {
    t.strictSame(
      entriesOf(section, true, none).map(e => e.key),
      [...section.rows.map(r => r.key), '["fewer","added"]'],
    )
    t.strictSame(
      entriesOf(section, false, none)
        .filter(e => e.kind === 'row')
        .map(e => e.key),
      section.rows.slice(0, CAP).map(r => r.key),
    )
    t.strictSame(
      entriesOf(section, 'uncapped', none).map(e => e.key),
      section.rows.map(r => r.key),
      'uncapped: every row, no `more` and no `fewer`',
    )
  }
})

t.test('members listed under their row', async t => {
  const built = viewerRows(family('dev', 10))
  const [row] = added(built)?.rows ?? []
  const listed = (openMembers: ReadonlySet<string>) =>
    listOf(built, switches({ openMembers }))
      .find(s => s.key === 'added')
      ?.entries.map(e => [
        e.key,
        e.kind === 'row' ? e.of?.key : undefined,
      ])
  t.strictSame(listed(none), [[row?.key, undefined]])
  const open = listed(new Set([String(row?.key)]))
  t.equal(open?.length, 11)
  t.strictSame(open?.[0], [row?.key, undefined])
  t.ok(
    open?.slice(1).every(([, of]) => of === row?.key),
    'each under its family',
  )
  t.strictSame(
    open?.slice(1).map(([key]) => key),
    row?.kind === 'family' ? row.members.map(m => m.key) : [],
  )

  // past the cap, a family's members wait for the section to open
  const ids = Array.from({ length: 8 }, (_, i) => pkg(`a${i}@1.0.0`))
  const result = diff(
    lock(
      [pkg('top@1.0.0')],
      [[root, 'top', `dev ^1.0.0 ${pkg('top@1.0.0')}`]],
    ),
    lock(
      [
        pkg('top@1.1.0'),
        ...ids,
        ...Array.from({ length: 10 }, (_, i) => pkg(`q${i}@1.0.0`)),
      ],
      [
        [root, 'top', `dev ^1.0.0 ${pkg('top@1.1.0')}`],
        ...ids.map((id, i): Edge => [root, `a${i}`, `prod * ${id}`]),
        ...Array.from({ length: 10 }, (_, i): Edge => [
          pkg('top@1.1.0'),
          `q${i}`,
          `prod * ${pkg(`q${i}@1.0.0`)}`,
        ]),
      ],
    ),
  )
  const big = viewerRows(result)
  const fam = everyRow(big).find(r => r.kind === 'family')
  const section = (s: Partial<Switches>) =>
    listOf(
      big,
      switches({ openMembers: new Set([String(fam?.key)]), ...s }),
    ).find(l => l.key === 'added')
  t.equal(section({})?.count, 9, 'eight direct rows and a family')
  t.notOk(
    section({})?.entries.some(e => e.key === fam?.key),
    'the family is past the cap',
  )
  t.equal(
    section({ all: true })?.entries.filter(
      e => e.kind === 'row' && e.of?.key === fam?.key,
    ).length,
    10,
    'listed once open',
  )
})

t.test('hidden by default', async t => {
  const built = viewerRows(
    pair(
      'vltpkg-7b624ae1d/before.json',
      'vltpkg-7b624ae1d/after.json',
    ),
  )
  const keys = (l: Listed[]) => l.map(s => s.key)
  t.notOk(keys(listOf(built, switches())).includes('hidden'))
  t.equal(
    keys(listOf(built, switches({ hidden: true }))).at(-1),
    'hidden',
  )
  const hidden = built.sections.find(s => s.key === 'hidden')
  t.strictSame(
    hidden?.rows.map(r => [
      r.kind,
      r.kind === 'folded' ? r.row.kind : '',
      'count' in r ? r.count : 0,
      'members' in r ? r.members.length : 0,
    ]),
    [
      ['follows', '', 3, 3],
      ['folded', 'links', 2, 2],
      ['folded', 'variants', 1, 1],
    ],
    'by count, the largest first',
  )
  t.equal(built.hidden, 6, 'the sum of their counts')
  t.strictSame(
    listOf(built, switches({ hidden: true }))
      .filter(s => s.key === 'hidden')
      .map(s => [s.count, s.rows.length]),
    [[3, 3]],
    'the heading counts its rows, one per class',
  )
  const [follows] = hidden?.rows ?? []
  t.strictSame(
    follows?.kind === 'follows' &&
      follows.members.map(m => [
        m.section,
        m.glyph,
        m.kind === 'transitive' && m.row.follows,
      ]),
    Array(3).fill(['hidden', 'major', true]),
    'every re-resolution that follows its dependent, under 10 too',
  )
  t.strictSame(follows?.workspaces, [])

  // whatever order the diff lists them in
  const result7b = pair(
    'vltpkg-7b624ae1d/before.json',
    'vltpkg-7b624ae1d/after.json',
  )
  const reversed = structuredClone(result7b)
  reversed.packages.reverse()
  const members = (r: LockfileDiff) => {
    const [row] =
      viewerRows(r).sections.find(s => s.key === 'hidden')?.rows ?? []
    return row?.kind === 'follows' ? row.members.map(m => m.key) : []
  }
  t.equal(members(result7b).length, 3)
  t.strictSame(members(reversed), members(result7b), 'sorted members')

  // the links a move says, workspaces and dependents, more than moves
  const linked = structuredClone(result7b)
  const move = linked.packages
    .flatMap(p => [...(p.moves ?? []), ...(p.retargets ?? [])])
    .find(m => m.from === m.to && !m.dependencies)
  const [consumer] = move?.consumers ?? []
  t.ok(consumer)
  if (move && consumer) {
    move.consumers?.push({
      ...consumer,
      name: `${consumer.name}-too`,
    })
  }
  const links = viewerRows(linked)
    .sections.find(s => s.key === 'hidden')
    ?.rows.find(r => r.kind === 'folded' && r.row.kind === 'links')
  t.strictSame(
    links?.kind === 'folded' && [links.count, links.members.length],
    [3, 2],
  )

  // a re-resolution that follows its dependent, where a workspace's own
  // dependency moved with it
  const y1 = pkg('y@1.0.0')
  const k = pkg('k@1.0.0')
  const followed = viewerRows(
    diff(
      lock(
        [y1, pkg('a@1.0.0'), k],
        [
          [root, 'y', `prod ^1.0.0 ${y1}`],
          [root, 'a', `prod ^1.0.0 ${pkg('a@1.0.0')}`],
          [root, 'k', `prod * ${k}`],
          [pkg('a@1.0.0'), 'y', `prod * ${y1}`],
          [k, 'y', `prod * ${y1}`],
        ],
      ),
      lock(
        [y1, pkg('y@2.0.0'), pkg('a@2.0.0'), k],
        [
          [root, 'y', `prod ^2.0.0 ${pkg('y@2.0.0')}`],
          [root, 'a', `prod ^2.0.0 ${pkg('a@2.0.0')}`],
          [root, 'k', `prod * ${k}`],
          [pkg('a@2.0.0'), 'y', `prod * ${pkg('y@2.0.0')}`],
          [k, 'y', `prod * ${y1}`],
        ],
      ),
    ),
  ).sections.find(s => s.key === 'hidden')?.rows
  t.strictSame(
    followed?.map(r => [r.kind, r.workspaces]),
    [['follows', [0]]],
    'it lands where its members land',
  )

  // records counted, and names said once
  const drift = structuredClone(
    pair('format-drift/before.json', 'format-drift/after.json'),
  )
  const classes = (result: LockfileDiff) =>
    viewerRows(result).sections.map(s => [
      s.key,
      ...s.rows.map(r =>
        r.kind === 'folded' ?
          [
            r.row.kind,
            r.count,
            r.row.members.length,
            r.members.length,
          ]
        : r.kind,
      ),
    ])
  t.strictSame(
    classes(drift),
    [['hidden', ['rekeyed', 1, 1, 1], ['stored', 1, 1, 1]]],
    "a tie in the text's order",
  )
  const [change] = drift.content
  const [record] = change?.members ?? []
  t.ok(record)
  if (record) change?.members.push({ ...record })
  t.strictSame(classes(drift), [
    ['hidden', ['stored', 2, 2, 1], ['rekeyed', 1, 1, 1]],
  ])
  const result = structuredClone(
    pair('vltpkg-f9956d13/before.json', 'vltpkg-f9956d13/after.json'),
  )
  const [flag] = result.inconsistencies
  t.ok(flag)
  if (flag) result.inconsistencies.push({ ...flag })
  const flags = viewerRows(result).sections.find(
    s => s.key === 'hidden',
  )?.rows
  const counted = flags?.find(
    r => r.kind === 'folded' && r.row.members.length === 14,
  )
  t.strictSame(
    counted?.kind === 'folded' && [
      counted.count,
      counted.members.length,
      new Set(counted.members.map(m => m.key)).size,
    ],
    [13, 13, 13],
    'a package said once',
  )
  t.strictSame(
    counted?.kind === 'folded' &&
      counted.members.map(m => m.kind === 'member' && m.of),
    counted?.kind === 'folded' && Array(13).fill(counted.row),
  )

  // nothing hidden
  t.equal(
    viewerRows(
      pair('upgrade-patch/before.json', 'upgrade-patch/after.json'),
    ).hidden,
    0,
  )
})

/** what a listing shows: each heading's count and label, its entries */
const shown = (l: Listed[]) =>
  l.map(({ count, label, entries }) => [
    `${count} ${label}`,
    ...entries.map(e =>
      e.kind !== 'row' ? e.kind
      : e.row.kind === 'direct' ?
        `${e.of ? '  ' : ''}${e.row.rows[0].name}`
      : e.row.kind === 'transitive' ?
        `${e.of ? '  ' : ''}${e.row.row.name}`
      : e.row.kind === 'member' ? `  ${e.row.member.name}`
      : e.row.kind,
    ),
  ])

t.test('a query narrows the list', async t => {
  const showcase = viewerRows(
    pair('vltpkg-f9956d13/before.json', 'vltpkg-f9956d13/after.json'),
  )
  const query = (q: string, s: Partial<Switches> = {}) =>
    shown(listOf(showcase, switches({ query: q, ...s })))
  // the rows whose name holds it, case ignored, in their sections and
  // order; a hidden class lists the members it finds, `i` or not
  t.strictSame(query('ANSI-'), [
    ['2 MAJOR VERSIONS', 'ansi-regex', 'ansi-styles'],
    [
      '2 HIDDEN BY DEFAULT',
      'folded',
      '  ansi-regex',
      '  ansi-styles',
      'folded',
      '  ansi-regex',
      '  ansi-styles',
    ],
  ])
  t.strictSame(query('ansi-', { hidden: true }), query('ANSI-'))
  // no section capped: 9 rows, no `more` and no `fewer`
  const nine = many(9)
  t.strictSame(
    listOf(nine, switches({ query: 'P' })).map(l => [
      l.count,
      l.entries.length,
      l.entries.every(e => e.kind === 'row'),
    ]),
    [[9, 9, true]],
  )
  t.strictSame(
    listOf(nine, switches({ query: 'p', all: true })),
    listOf(nine, switches({ query: 'p' })),
    'open or not',
  )
  t.strictSame(query('zzz'), [], 'nothing matches')
  t.strictSame(
    query(''),
    shown(listOf(showcase, switches())),
    'an empty query narrows nothing',
  )
  // a dependency of a workspace by its name or its package's
  t.strictSame(query('ASTROJS/CHECK'), [
    ['1 UPGRADED', '@astrojs/check'],
  ])

  // a family stays when a member holds it; listed, only those members
  const families = viewerRows(
    pair(
      'vltpkg-7b624ae1d/before.json',
      'vltpkg-7b624ae1d/after.json',
    ),
  )
  const keys = new Set(everyRow(families).map(r => r.key))
  t.strictSame(shown(listOf(families, switches({ query: 'keyv' }))), [
    ['1 REMOVED', 'family'],
    ['1 ADDED', 'family'],
  ])
  t.strictSame(
    shown(
      listOf(
        families,
        switches({ query: 'keyv', openMembers: keys }),
      ),
    ),
    [
      ['1 REMOVED', 'family', '  keyv'],
      [
        '1 ADDED',
        'family',
        '  @keyv/bigmap',
        '  @keyv/serialize',
        '  keyv',
      ],
    ],
  )

  // a check row by what it is about: its option, the packages it
  // counts; not by the words its sentence adds
  const check = viewerRows(
    pair('url-userinfo/before.json', 'url-userinfo/after.json'),
  )
  const listed = (q: string) =>
    shown(listOf(check, switches({ query: q })))
  t.strictSame(listed('Registries'), [['1 CHECK FIRST', 'check']])
  t.strictSame(listed('acme'), [['1 CHECK FIRST', 'check']])
  t.strictSame(listed('local-'), [['2 ADDED', 'local-a', 'local-b']])
  const moved = viewerRows(
    pair(
      'registry-moved/before.json',
      'registry-moved/after-relock.json',
    ),
  )
  const kinds = (q: string) =>
    listOf(moved, switches({ query: q })).flatMap(l =>
      l.rows.map(r => (r.kind === 'check' ? r.row.kind : r.kind)),
    )
  t.strictSame(kinds(''), ['option', 'content', 'content'])
  t.strictSame(kinds('CHALK'), ['content', 'content'])
  t.strictSame(kinds('format'), [], 'not `artifact format`')
  t.strictSame(kinds('url'), [], 'not `registry url`')
  t.strictSame(kinds('option'), [], 'not the word `option`')
  // and the record, the stored name or the package of the others
  const others = (row: CheckRow): ViewerRow => ({
    key: row.key,
    section: 'check',
    glyph: 'check',
    direct: false,
    workspaces: [],
    kind: 'check',
    row,
    text: { cells: ['the words of its sentence'] },
  })
  const rare: ViewerRows = {
    sections: [
      {
        key: 'check',
        label: 'CHECK FIRST',
        rows: [
          others({
            key: 'unclassified',
            kind: 'unclassified',
            record: '~npm~left-pad@1.0.0',
            differences: [
              { kind: 'node', key: '~npm~left-pad@1.0.0' },
            ],
          }),
          others({
            key: 'name',
            kind: 'name',
            inconsistency: {
              side: 'head',
              id: pkg('right-pad@1.0.0'),
              package: { name: 'right-pad', version: '1.0.0' },
              kind: 'name',
              found: 'stored-as',
            },
          }),
          others({
            key: 'advisory',
            kind: 'advisory',
            ref: { name: 'pad-advised', version: '1.0.0' },
            advisories: [
              {
                name: 'pad-advised',
                version: '1.0.0',
                type: 'cve',
                severity: 'high',
              },
            ],
          }),
        ],
      },
    ],
    hidden: 0,
  }
  const about = (q: string) =>
    listOf(rare, switches({ query: q })).flatMap(l =>
      l.rows.map(r => r.key),
    )
  t.strictSame(about('pad'), ['unclassified', 'name', 'advisory'])
  t.strictSame(about('left'), ['unclassified'])
  t.strictSame(about('right'), ['name'])
  t.strictSame(about('stored-as'), ['name'], 'the name it stores')
  t.strictSame(about('advised'), ['advisory'])
  t.strictSame(about('sentence'), [], 'not the words of its sentence')

  // only a hidden class's own members open without Enter
  const [cls] =
    showcase.sections.find(s => s.key === 'hidden')?.rows ?? []
  const [major] = showcase.sections[0]?.rows ?? []
  t.ok(cls && queryOpens(cls, 'ansi'))
  t.notOk(cls && queryOpens(cls, ''), 'no query')
  t.notOk(
    major && queryOpens(major, 'ansi'),
    'not a row of a section',
  )
  const fam = everyRow(families).find(r => r.kind === 'family')
  t.notOk(fam && queryOpens(fam, 'keyv'), 'not a family')
})

t.test('direct dependencies only', async t => {
  const check = viewerRows(
    pair('url-userinfo/before.json', 'url-userinfo/after.json'),
  )
  t.strictSame(shown(listOf(check, switches())), [
    ['1 CHECK FIRST', 'check'],
    ['4 ADDED', 'local-a', 'local-b', 'ms-tarball', 'ms'],
  ])
  // the checks stay; each heading counts what is left
  t.strictSame(shown(listOf(check, switches({ direct: true }))), [
    ['1 CHECK FIRST', 'check'],
    ['3 ADDED', 'local-a', 'local-b', 'ms-tarball'],
  ])
  t.strictSame(
    shown(listOf(check, switches({ direct: true, query: 'ms' }))),
    [['1 ADDED', 'ms-tarball']],
    'with a query: both',
  )
  // the hidden rows are no dependency of a workspace
  const showcase = viewerRows(
    pair('vltpkg-f9956d13/before.json', 'vltpkg-f9956d13/after.json'),
  )
  t.strictSame(
    shown(listOf(showcase, switches({ direct: true, hidden: true }))),
    [['1 UPGRADED', '@astrojs/check']],
  )
  t.strictSame(
    shown(
      listOf(showcase, switches({ direct: true, query: 'yargs' })),
    ),
    [],
    'nothing matches',
  )
  // capped as before, on the rows that are left
  t.strictSame(
    listOf(many(9), switches({ direct: true })).map(l => [
      l.count,
      l.entries.length,
      l.entries.at(-1)?.kind,
    ]),
    [[9, CAP + 1, 'more']],
  )
})

t.test('fast enough to list on every key', async t => {
  const after = read('vltpkg-v1.0.1-v1.9.0/after.json')
  // a package with 1500 dependencies, each updated
  const top = pkg('top@1.0.0')
  const updated = (version: (i: number) => string) => {
    const ids = Array.from({ length: 1500 }, (_, i) =>
      pkg(`p${i}@${version(i)}`),
    )
    return lock(
      [top, ...ids],
      [
        [root, 'top', `prod * ${top}`],
        ...ids.map((id, i): Edge => [top, `p${i}`, `prod * ${id}`]),
      ],
    )
  }
  // the build's limit: ten times or more what it takes with coverage
  const cases: [string, LockfileDiff, number][] = [
    [
      'the largest pair',
      diff(read('vltpkg-v1.0.1-v1.9.0/before.json'), after),
      250,
    ],
    ['every package added', diff(empty, after), 250],
    [
      '1500 updates',
      diff(
        updated(() => '1.0.0'),
        updated(i => ['2.0.0', '1.0.1', '1.1.0'][i % 3] ?? ''),
      ),
      500,
    ],
  ]
  for (const [name, result, limit] of cases) {
    let start = performance.now()
    const built = viewerRows(result)
    const build = performance.now() - start
    const openMembers = new Set(everyRow(built).map(r => r.key))
    start = performance.now()
    for (let i = 0; i < 100; i++) {
      listOf(
        built,
        switches({ hidden: true, all: !!(i % 2), openMembers }),
      )
    }
    const list = (performance.now() - start) / 100
    t.ok(build < limit, `${name}: built once`)
    // one frame: a hundred times or more what it takes
    t.ok(list < 16, `${name}: listed on a key`)
  }
})
