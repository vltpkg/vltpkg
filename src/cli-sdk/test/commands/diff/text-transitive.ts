import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type {
  LockfileData,
  LockfileDiff,
  LockfileDiffTypes,
  LockfileNode,
} from '@vltpkg/graph'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import {
  allOnlyRows,
  transitiveSection,
} from '../../../src/commands/diff/text-transitive.ts'
import { renderText } from '../../../src/commands/diff/text.ts'

type Side = LockfileDiffTypes.Side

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

/** the section and the rows `Also` ends with, laid out */
const text = (result: LockfileDiff, all = false) =>
  renderText(
    {
      header: [],
      sections: [
        transitiveSection(result, { all }),
        { title: 'Also', rows: allOnlyRows(result, { all }) },
      ].filter(s => s.rows.length),
    },
    { all },
  )

/** the lines of the text, without their padding */
const lines = (result: LockfileDiff, all = false) =>
  text(result, all)
    .split('\n')
    .slice(2)
    .map(line => line.trim().replace(/ {2,}/g, '  '))

// lockfiles written in the test
const root = joinDepIDTuple(['file', '.'])
const pkg = (spec: string, extra?: string) =>
  joinDepIDTuple(['registry', 'npm', spec, extra])
const node = (name: string): LockfileNode => [
  0,
  name,
  `sha512-${name}==`,
]
type Edge = [from: DepID, name: string, value: string]
const lock = (ids: DepID[], edges: Edge[]): LockfileData => ({
  lockfileVersion: 1,
  options: {},
  nodes: Object.fromEntries(
    ids.map(id => [
      id,
      node(String(id.split('~')[2]).replace(/@.*/, '')),
    ]),
  ),
  edges: Object.fromEntries(
    edges.map(([from, name, value]) => [`${from} ${name}`, value]),
  ) as LockfileData['edges'],
})

t.test('fixtures', async t => {
  const steps = (dir: string, names: string[]) =>
    names
      .slice(1)
      .map((name, i): [string, LockfileDiff] => [
        `${dir}: ${names[i]} to ${name}`,
        pair(`${dir}/${names[i]}.json`, `${dir}/${name}.json`),
      ])
  const fixture = (dir: string): [string, LockfileDiff] => [
    dir,
    pair(`${dir}/before.json`, `${dir}/after.json`),
  ]
  const esbuild = 'optional-platform-packages'
  const cases: [string, LockfileDiff][] = [
    fixture('upgrade-major'),
    fixture('transitive-only-update'),
    fixture('transitive-only-relock'),
    fixture('multi-version-converge'),
    fixture('transitive-promoted-to-direct'),
    ...steps('peer-variants-regrouped', [
      'before',
      'after',
      'regrouped',
      'merged',
    ]),
    ...steps(esbuild, ['before', 'esbuild-added', 'esbuild-bumped']),
    [
      `${esbuild}: esbuild-added to before`,
      pair(`${esbuild}/esbuild-added.json`, `${esbuild}/before.json`),
    ],
    fixture('vltpkg-7b624ae1d'),
    fixture('vltpkg-f9956d13'),
    fixture('vltpkg-v1.0.1-v1.9.0'),
  ]
  for (const [name, result] of cases) {
    t.matchSnapshot(text(result), name)
    t.matchSnapshot(text(result, true), `${name}, all`)
  }
})

t.test('rows the direct rows already say', async t => {
  t.strictSame(
    lines(
      pair('upgrade-major/before.json', 'upgrade-major/after.json'),
    ).slice(0, 3),
    [
      'brace-expansion 1.1.22 → 2.1.8  major  via glob  root',
      'minimatch 3.1.5 → 9.0.9  major  via glob  root',
      '+ @isaacs/cliui 8.0.2  via glob  root',
    ],
    'not glob itself',
  )
  const promoted = 'transitive-promoted-to-direct'
  t.equal(
    text(pair(`${promoted}/before.json`, `${promoted}/after.json`)),
    '',
  )
  // a direct dependency added, and what it brings
  const q = pkg('q@1.0.0')
  const w = pkg('w@1.0.0')
  t.strictSame(
    lines(
      diff(
        lock([], []),
        lock(
          [q, w],
          [
            [root, 'q', `prod * ${q}`],
            [q, 'w', `prod * ${w}`],
          ],
        ),
      ),
    ),
    ['+ w 1.0.0  via q  root'],
  )
})

/** `n` dependencies of an unchanged package, each updated */
const updates = (n: number, minor: number) => {
  const top = pkg('top@1.0.0')
  const side = (version: (i: number) => string) => {
    const ids = Array.from({ length: n }, (_, i) =>
      pkg(`p${i}@${version(i)}`),
    )
    return lock(
      [top, ...ids],
      [
        [root, 'top', `prod ^1.0.0 ${top}`],
        ...ids.map((id, i): Edge => [
          top,
          `p${i}`,
          `prod ^1.0.0 ${id}`,
        ]),
      ],
    )
  }
  return diff(
    side(() => '1.0.0'),
    side(i => (i < n - minor ? '1.0.1' : '1.1.0')),
  )
}

t.test('updates within the caret range fold from 10', async t => {
  const nine = lines(updates(9, 3))
  t.equal(nine.length, 9)
  t.equal(nine[8], 'p8 1.0.0 → 1.1.0  minor  under top  root')
  t.strictSame(lines(updates(10, 3)), [
    '10 updates within range: 7 patch, 3 minor (--all lists them)',
  ])
  const all = lines(updates(10, 5), true)
  t.equal(all[0], '10 updates within range: 5 minor, 5 patch')
  t.equal(
    all[1],
    'p0 1.0.0 → 1.0.1  patch  under top  root  for top 1.0.0',
  )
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

t.test('dev-only and optional-only families', async t => {
  t.strictSame(lines(family('dev', 10)), [
    '+ 10 dev-only packages  via top (--all lists them)',
  ])
  const all = lines(family('dev', 10), true)
  t.equal(all[0], '+ 10 dev-only packages  via top')
  t.equal(all[1], '+ q0 1.0.0  dev  via top  root')
  t.strictSame(
    transitiveSection(family('dev', 10)).rows[0]?.members,
    Array.from({ length: 10 }, (_, i) => `q${i} 1.0.0`),
    'the fold names what it folds, for the viewer',
  )
  t.equal(
    lines(family('prod', 10)).length,
    10,
    'production packages are listed',
  )
  t.equal(lines(family('dev', 9)).length, 9, 'from 10 rows')
  t.strictSame(
    lines(family('dev', 10, '1.0.0', '2.0.0')).slice(0, 2),
    [
      'q0 1.0.0 → 2.0.0  major, dev  via top  root',
      'q1 1.0.0 → 2.0.0  major, dev  via top  root',
    ],
    'majors are listed',
  )
  t.strictSame(lines(family('optional', 10, '0.1.0', '0.2.0')), [
    '10 optional-only packages 0.1.0 → 0.2.0  minor, outside ^0.1.0  via top (--all lists them)',
  ])
  t.strictSame(
    lines(family('dev', 10, '1.0.0', '1.0.1', 'prod')).slice(0, 1),
    ['10 updates within range: 10 patch (--all lists them)'],
    'no longer dev-only: not a family, and `Also` says it',
  )
  t.strictSame(lines(family('dev', 1, '1.0.0', '1.0.1', 'prod')), [
    'q0 1.0.0 → 1.0.1  patch  via top  root',
  ])
})

t.test('a family is what prints alike', async t => {
  const result = structuredClone(family('dev', 10))
  // a control character, and the text of its escape
  for (const [i, p] of result.packages.entries()) {
    for (const v of p.versions ?? []) {
      if (v.via) {
        v.via.name =
          i % 2 ? `top${String.fromCodePoint(7)}` : 'top\\u{7}'
      }
    }
  }
  t.strictSame(lines(result), [
    '+ 10 dev-only packages  via top\\u{7} (--all lists them)',
  ])
})

/**
 * `n` packages that each re-resolve a dependency onto a version that
 * was already locked, the old one staying; with `changed`, as part of
 * their own update.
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

t.test('re-resolutions', async t => {
  t.strictSame(
    lines(reResolved(1, false)),
    [
      'x0 1.0.0 → 2.0.0  major  for c0 1.0.0  1.0.0 stays, 2.0.0 was already locked',
    ],
    'for a dependent that kept its version',
  )
  t.strictSame(lines(reResolved(10, true)), [
    "10 re-resolutions that come with their dependent's own update (--all lists them)",
  ])
  t.equal(
    lines(reResolved(10, true), true)[1],
    'x0 1.0.0 → 2.0.0  major  for c0 1.0.1 (was 1.0.0)  1.0.0 stays, 2.0.0 was already locked',
  )
  t.equal(lines(reResolved(9, true)).length, 9, 'from 10 rows')
})

t.test('a move a direct row says is not repeated', async t => {
  const one = pkg('foo@1.0.0')
  const two = pkg('foo@2.0.0')
  const [c, d, e] = ['c', 'd', 'e'].map(n => pkg(`${n}@1.0.0`))
  const side = (foo: DepID) =>
    lock(
      [one, two, c!, d!, e!].filter(id => id !== one || foo === one),
      [
        [root, 'foo', `prod * ${foo}`],
        [root, 'c', `prod * ${c}`],
        [root, 'd', `prod * ${d}`],
        [root, 'e', `prod * ${e}`],
        [c!, 'foo', `peer * ${foo}`],
        [d!, 'foo', `prod ^2.0.0 ${two}`],
        [e!, 'foo', `prod * ${foo}`],
      ],
    )
  t.strictSame(
    lines(diff(side(one), side(two))),
    [
      'foo 1.0.0 → 2.0.0  major  for e 1.0.0  2.0.0 was already locked',
    ],
    'the peer is said by the direct row',
  )

  // one workspace drops foo 1, another adds foo 2: two direct rows,
  // and no move between them
  const [wa, wb, wc] = ['a', 'b', 'c'].map(n =>
    joinDepIDTuple(['workspace', `packages/${n}`]),
  )
  const p = pkg('p@1.0.0')
  const split = (foo: DepID, from: DepID, spec: string) =>
    lock(
      [p, foo],
      [
        [from, 'foo', `prod ${spec} ${foo}`],
        [wa!, 'x', `prod * ${p}`],
        [wb!, 'y', `prod * ${p}`],
        [wc!, 'p', `prod ^1.0.0 ${p}`],
        [p, 'foo', `peer * ${foo}`],
      ],
    )
  const result = diff(
    split(one, wa!, '^1.0.0'),
    split(two, wb!, '^2.0.0'),
  )
  t.strictSame(
    lines(result),
    ['foo 1.0.0 → 2.0.0  major  3 workspaces'],
    'two direct rows',
  )
  t.equal(
    lines(result, true)[0],
    'foo 1.0.0 → 2.0.0  major  3 workspaces: packages/a, packages/b, packages/c  for p 1.0.0',
  )
})

t.test('the first row printed lists the workspaces', async t => {
  const [wa, wb] = ['a', 'b'].map(n =>
    joinDepIDTuple(['workspace', `packages/${n}`]),
  )
  const top = pkg('top@1.0.0')
  const side = (aa: string, zz: string) =>
    lock(
      [top, pkg(`aa@${aa}`), pkg(`zz@${zz}`)],
      [
        [wa!, 'top', `prod ^1.0.0 ${top}`],
        [wb!, 'top', `prod ^1.0.0 ${top}`],
        [top, 'aa', `prod ^1.0.0 ${pkg(`aa@${aa}`)}`],
        [top, 'zz', `prod * ${pkg(`zz@${zz}`)}`],
      ],
    )
  const result = diff(side('1.0.0', '1.0.0'), side('1.0.1', '2.0.0'))
  t.strictSame(lines(result, true).slice(0, 2), [
    'zz 1.0.0 → 2.0.0  major  under top  2 workspaces: packages/a, packages/b  for top 1.0.0',
    'aa 1.0.0 → 1.0.1  patch  under top  2 workspaces  for top 1.0.0',
  ])
})

t.test('via, under, and in one order', async t => {
  const [a1, b1, c1] = ['a', 'b', 'c'].map(n => pkg(`${n}@1.0.0`))
  const [a2, b2, c2] = ['a', 'b', 'c'].map(n => pkg(`${n}@1.0.1`))
  const z = pkg('z@1.0.0')
  t.strictSame(
    lines(
      diff(
        lock(
          [a1!, b1!, c1!],
          [
            [root, 'a', `prod ^1 ${a1}`],
            [root, 'b', `prod ^1 ${b1}`],
            [root, 'c', `prod ^1 ${c1}`],
          ],
        ),
        lock(
          [a2!, b2!, c2!, z],
          [
            [root, 'a', `prod ^1 ${a2}`],
            [root, 'b', `prod ^1 ${b2}`],
            [root, 'c', `prod ^1 ${c2}`],
            [a2!, 'z', `prod ^1 ${z}`],
            [b2!, 'z', `prod ^1 ${z}`],
            [c2!, 'z', `prod ^1 ${z}`],
          ],
        ),
      ),
    ),
    ['+ z 1.0.0  via a and 2 more  root'],
  )

  // a package that did not change, and the moves under it
  const top = pkg('top@1.0.0')
  const side = (versions: string[], extra: DepID[]) => {
    const ids = versions.map(v => pkg(v))
    return lock(
      [top, pkg('n@1.0.0'), ...ids, ...extra],
      [
        [root, 'top', `prod * ${top}`],
        [root, 'n', `prod * ${pkg('n@1.0.0')}`],
        ...[...ids, ...extra].map((id): Edge => [
          top,
          String(id.split('~')[2]).replace(/@.*/, ''),
          `prod * ${id}`,
        ]),
      ],
    )
  }
  const result = diff(
    side(
      ['d@2.0.0', 'm@1.0.0', 'o@0.1.0', 'u@1.0.0', 'n@1.0.0'],
      [pkg('r@1.0.0')],
    ),
    side(
      ['d@1.0.0', 'm@2.0.0', 'o@0.2.0', 'u@1.0.1', 'n@3.0.0'],
      [pkg('arm64@0.1.0'), pkg('arm@0.1.0'), pkg('x@10.0.0')],
    ),
  )
  t.strictSame(lines(result), [
    'd 2.0.0 → 1.0.0  major downgrade  under top  root',
    'm 1.0.0 → 2.0.0  major  under top  root',
    'n 1.0.0 → 3.0.0  major  for top 1.0.0  1.0.0 stays',
    'o 0.1.0 → 0.2.0  minor, outside ^0.1.0  under top  root',
    'top@1.0.0  its dependencies changed',
    '+ arm 0.1.0 (prod *)',
    '+ arm64 0.1.0 (prod *)',
    '- r 1.0.0 (prod *)',
    '+ x 10.0.0 (prod *)',
    'u 1.0.0 → 1.0.1  patch  under top  root',
    '+ n 3.0.0  next to 1.0.0  under top  root',
    '+ arm 0.1.0  under top  root',
    '+ arm64 0.1.0  under top  root',
    '+ x 10.0.0  under top  root',
    '- r 1.0.0  under top  root',
  ])
})

t.test(
  'the dependencies of two instances of one version',
  async t => {
    const v1 = pkg('v@1.0.0', 'peer.1')
    const v2 = pkg('v@1.0.0', 'peer.2')
    const [p1, p2, tt, y] = [
      'p@1.0.0',
      'p@2.0.0',
      't@1.0.0',
      'y@1.0.0',
    ].map(s => pkg(s))
    const result = diff(
      lock(
        [v1, p1!, tt!],
        [
          [root, 'p', `prod ^1 ${p1}`],
          [root, 't', `prod * ${tt}`],
          [tt!, 'v', `prod * ${v1}`],
          [v1, 'p', `peer * ${p1}`],
        ],
      ),
      lock(
        [v2, p2!, tt!, y!],
        [
          [root, 'p', `prod ^2 ${p2}`],
          [root, 't', `prod * ${tt}`],
          [tt!, 'v', `prod * ${v2}`],
          [v2, 'p', `peer * ${p2}`],
          [v2, 'y', `prod ^1 ${y}`],
        ],
      ),
    )
    t.strictSame(lines(result), [
      'v@1.0.0  its dependencies changed  for t 1.0.0',
      '+ y 1.0.0 (prod ^1)',
      '+ y 1.0.0  under t  root',
    ])
  },
)

t.test('rows of results the fixtures do not give', async t => {
  const result = structuredClone(
    pair('add-prod-dep/before.json', 'add-prod-dep/after.json'),
  )
  const some = result.sets.push([0]) - 1
  result.workspaces = [
    {
      change: 'added',
      path: 'packages/a',
      slots: [
        {
          name: 'ms',
          type: 'prod',
          spec: '^2',
          target: { name: 'ms', version: '2.1.3' },
        },
        {
          name: 'my-ms',
          type: 'dev',
          spec: 'npm:ms@^2',
          target: { name: 'ms', version: '2.1.3' },
        },
        {
          name: 'gone',
          type: 'optional',
          spec: '*',
          unresolved: true,
        },
      ],
    },
    {
      change: 'removed',
      path: 'packages/b',
      slots: [
        {
          name: 'local',
          type: 'prod',
          spec: 'file:../local',
          target: { kind: 'file', name: 'local', version: '' },
        },
      ],
    },
    { change: 'added', path: 'packages/c', slots: [] },
    {
      change: 'moved',
      from: 'packages/d',
      to: 'packages/e',
      inferred: true,
      slots: [],
    },
  ]
  result.packages = [
    {
      name: 'art',
      versions: [
        {
          version: '1.0.0',
          on: 'head',
          head: [
            pkg('art@1.0.0', 'peer.1'),
            pkg('art@1.0.0', 'peer.2'),
          ],
          dev: true,
          optional: [pkg('art@1.0.0', 'peer.1')],
          artifact: {
            origin: 0,
            format: 'tar.br',
            integrity: 'sha512-art==',
            bins: { art: 'bin.js' },
            platform: { os: ['linux'] },
            location: './node_modules/art',
            typeTarget: 'index.d.ts',
            flags: 13,
          },
          instances: [
            {
              ids: [pkg('art@1.0.0', 'peer.1')],
              slots: [
                {
                  name: 'ms',
                  type: 'peer',
                  spec: '^2',
                  target: { name: 'ms', version: '2.1.3' },
                },
              ],
            },
          ],
          reach: { head: some },
        },
        {
          version: '2.0.0',
          on: 'both',
          base: [pkg('art@2.0.0')],
          head: [pkg('art@2.0.0'), pkg('art@2.0.0', 'peer.1')],
          instances: [
            {
              side: 'head',
              ids: [pkg('art@2.0.0', 'peer.1')],
              slots: [
                {
                  name: 'ms',
                  type: 'prod',
                  spec: '^2',
                  target: { name: 'ms', version: '2.1.3' },
                },
              ],
            },
          ],
        },
        {
          version: '0.9.0',
          on: 'base',
          base: [pkg('art@0.9.0')],
          instances: [
            {
              slots: [
                {
                  name: 'ms',
                  type: 'prod',
                  spec: '^2',
                  target: { name: 'ms', version: '2.1.3' },
                },
              ],
            },
          ],
        },
      ],
      // a move between instances of one version that has no
      // dependency change, and one with importers whose dependencies
      // changed
      moves: [
        { from: '2.0.0', to: '2.0.0', importers: some },
        {
          from: '2.0.0',
          to: '2.0.0',
          importers: some,
          dependencies: [
            {
              name: 'ms',
              to: {
                type: 'prod',
                spec: '^2',
                target: { name: 'ms', version: '2.1.3' },
              },
            },
          ],
        },
      ],
      // a re-resolution of an importer only
      retargets: [
        {
          from: '0.9.0',
          to: '2.0.0',
          importers: some,
          movement: {
            direction: 'up',
            releaseType: 'major',
            withinCaret: false,
          },
        },
      ],
    },
    {
      kind: 'git',
      name: 'github:a/b',
      versions: [
        {
          version: 'a'.repeat(40),
          on: 'head',
          head: [
            joinDepIDTuple(['git', 'github:a/b', 'a'.repeat(40)]),
          ],
          artifact: { resolved: 'https://codeload.example/a/b' },
          via: { name: 'top', version: '1.0.0', more: 1 },
        },
        {
          version: 'b'.repeat(40),
          on: 'base',
          base: [
            joinDepIDTuple(['git', 'github:a/b', 'b'.repeat(40)]),
          ],
        },
      ],
      replacements: [
        {
          from: 'b'.repeat(40),
          to: 'a'.repeat(40),
          direction: 'other',
          pairedBy: 'slot',
        },
      ],
      moves: [
        {
          from: 'b'.repeat(40),
          to: 'a'.repeat(40),
          importers: some,
          consumers: [{ name: 'top', version: '1.0.0', as: 'ab' }],
        },
      ],
    },
  ]
  result.content = [
    {
      field: 'dev',
      change: 'changed',
      from: false,
      to: true,
      members: [
        { name: 'ms', version: '2.1.3', id: pkg('ms@2.1.3') },
      ],
    },
    {
      field: 'optional',
      change: 'changed',
      from: true,
      to: false,
      members: [
        { name: 'ms', version: '2.1.3', id: pkg('ms@2.1.3') },
      ],
    },
    {
      field: 'integrity',
      change: 'changed',
      members: [
        { name: 'ms', version: '2.1.3', id: pkg('ms@2.1.3') },
      ],
    },
  ]
  t.strictSame(allOnlyRows(result), [], 'only with --all')
  t.matchSnapshot(text(result), 'folded')
  t.matchSnapshot(text(result, true), 'all')
})

t.test('text from a lockfile prints as data', async t => {
  const bad =
    '\u{0}\u{7}\u{1b}[2J\u{1b}]8;;https://x.example\u{7}\r\n\u{7f}'
  const odd = '\u{9b}\u{202e}\u{200b}'
  const relock = 'transitive-only-relock'
  const result = structuredClone(
    pair(`${relock}/before.json`, `${relock}/after.json`),
  )
  result.origins = [`https://r${odd}.example/`]
  result.workspaces = [
    {
      change: 'added',
      path: `packages/w${odd}`,
      slots: [
        {
          name: `n${bad}`,
          type: 'prod',
          spec: `^1${bad}`,
          target: { name: `t${odd}`, version: `1${bad}` },
        },
      ],
    },
  ]
  for (const p of result.packages) {
    p.name = `${p.name}${odd}`
    for (const v of p.versions ?? []) {
      if (v.via) v.via.name = `${v.via.name}${bad}`
      if (v.artifact) {
        v.artifact = {
          origin: 0,
          integrity: `sha512-${bad}`,
          resolved: `https://x.example/${bad}`,
          bins: { [`b${bad}`]: `x${odd}.js` },
          platform: { os: [`o${bad}`] },
          location: `./l${bad}`,
          typeTarget: `t${odd}`,
          flags: `f${bad}`,
        }
        v.instances = [
          {
            slots: [
              { name: `s${odd}`, type: 'prod', spec: `^1${bad}` },
            ],
          },
        ]
      }
    }
    for (const m of p.moves ?? []) {
      m.consumers = m.consumers?.map(c => ({ ...c, as: `a${bad}` }))
      m.dependencies = [
        { name: `d${bad}`, to: { type: 'prod', spec: `^1${odd}` } },
      ]
    }
  }
  const all = text(result, true)
  const raw =
    /[\u{0}-\u{8}\u{b}-\u{1f}\u{7f}-\u{9f}\u{ad}\u{61c}\u{180e}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{feff}\u{fff9}-\u{fffb}\u{ffff}\u{e0000}-\u{e0fff}]/u
  t.notOk(raw.test(all), 'no raw control or format character')
  t.notOk(raw.test(text(result)), 'nor without --all')
  t.matchSnapshot(all)
})
