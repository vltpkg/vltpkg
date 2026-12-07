import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type {
  LockfileData,
  LockfileDiff,
  LockfileDiffTypes,
} from '@vltpkg/graph'
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import t from 'tap'
import {
  alsoSection,
  directSection,
} from '../../../src/commands/diff/text-direct.ts'
import { renderText } from '../../../src/commands/diff/text.ts'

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
  arg: `./${basename(path)}`,
  path: `./${basename(path)}`,
  absent: false,
})

const diff = (base: LockfileData, head: LockfileData) => {
  const side = (data: LockfileData) => ({
    data,
    graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
  })
  return lockfileDiff(side(base), side(head), {
    base: file('base.json'),
    head: file('head.json'),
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

/** the two sections, laid out as the whole text lays them out */
const text = (result: LockfileDiff, all = false) =>
  renderText(
    {
      header: [],
      sections: [
        directSection(result, { all }),
        alsoSection(result, { all }),
      ].filter(s => s.rows.length),
    },
    { all },
  )

/** the lines of the sections, without their padding */
const lines = (result: LockfileDiff, all = false) =>
  text(result, all)
    .split('\n')
    .map(line => line.trim().replace(/ {2,}/g, '  '))

const git = 'git~github_cnpm+abbrev-js~v4.0.0'
const codeload =
  'https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/'
const commit = '7dad0ef8d3f10af8ebd462c3853b73247b5c00d5'

/** the tag of a git dependency moved to another commit */
const tagMoved = () =>
  edited(
    'gitdep/gitdep-added.json',
    'gitdep/gitdep-added.json',
    head => {
      const id = 'git~github_cnpm+abbrev-js~v5.0.0'
      head.nodes = {
        [id]: [0, 'abbrev', 'sha512-x==', codeload + commit],
      }
      head.edges = {
        'file~_d abbrev': `prod github:npm/abbrev-js#v5.0.0 ${id}`,
      }
    },
  )

/** the commit a git dependency is locked to, under the same spec */
const commitMoved = () =>
  edited(
    'gitdep/gitdep-added.json',
    'gitdep/gitdep-added.json',
    (_, nodes) => {
      nodes[git]![2] = 'sha512-x=='
      nodes[git]![3] = codeload + commit
    },
  )

t.test('fixtures', async t => {
  const steps = (dir: string, names: string[]) =>
    names
      .slice(1)
      .map((name, i): [string, LockfileDiff] => [
        `${dir}: ${names[i]} to ${name}`,
        pair(`${dir}/${names[i]}.json`, `${dir}/${name}.json`),
      ])
  const fixture = (
    dir: string,
    swapped = false,
  ): [string, LockfileDiff] => {
    const [a, b] = swapped ? ['after', 'before'] : ['before', 'after']
    return [
      swapped ? `${dir}, swapped` : dir,
      pair(`${dir}/${a}.json`, `${dir}/${b}.json`),
    ]
  }
  const cases: [string, LockfileDiff][] = [
    fixture('add-prod-dep'),
    fixture('add-prod-dep', true),
    fixture('remove-prod-dep'),
    fixture('upgrade-patch'),
    fixture('downgrade-major'),
    fixture('prod-to-dev'),
    fixture('prod-to-dev', true),
    fixture('spec-range-only'),
    fixture('multi-version-two-to-three'),
    ...steps('npm-alias', [
      'before',
      'alias-added',
      'alias-retargeted',
      'alias-version-moved',
    ]),
    ['gitdep: a tag moved', tagMoved()],
    ...steps('file-link-remote', [
      'before',
      'file-added',
      'link-added',
      'remote-added',
      'remote-moved',
      'file-to-link',
    ]),
    fixture('peer-set-rekey-single'),
    ...steps('peer-set-rekey-workspaces', [
      'before',
      'after',
      'split',
    ]),
    ...steps('peer-variants-regrouped', [
      'before',
      'after',
      'regrouped',
      'merged',
    ]),
    fixture('transitive-promoted-to-direct'),
    fixture('transitive-promoted-to-direct', true),
    fixture('vltpkg-7b624ae1d'),
    fixture('vltpkg-a56616c7b'),
    [
      'vltpkg f274da884..e771c55ea',
      pair(
        'vltpkg-e771c55ea/before.json',
        'vltpkg-e771c55ea/after.json',
      ),
    ],
  ]
  for (const [name, result] of cases) {
    t.matchSnapshot(text(result), name)
    t.matchSnapshot(text(result, true), `${name}, all`)
  }
})

t.test('rows', async t => {
  const has = (
    result: LockfileDiff,
    expect: string[],
    all = false,
  ) => {
    const found = lines(result, all)
    for (const line of expect) t.ok(found.includes(line), line)
  }

  has(
    pair(
      'multi-version-two-to-three/before.json',
      'multi-version-two-to-three/after.json',
    ),
    [
      'ms 0.7.2 → 0.7.3  patch, prod, spec 0.7.2 → 0.7.3  packages/a',
      'ms 2.1.2 → 2.1.3  patch, prod, spec 2.1.2 → 2.1.3  packages/b',
      '+ ms 1.0.0  prod, spec 1.0.0  packages/c',
    ],
  )
  has(
    pair('downgrade-major/before.json', 'downgrade-major/after.json'),
    [
      'debug 4.3.7 → 3.2.7  major downgrade, prod, spec 4.3.7 → 3.2.7  root',
    ],
  )
  has(
    pair('remove-prod-dep/before.json', 'remove-prod-dep/after.json'),
    ['- chalk 4.1.2  prod, spec 4.1.2  root  -3 packages'],
  )
  has(pair('prod-to-dev/before.json', 'prod-to-dev/after.json'), [
    'chalk 4.1.2  prod → dev  root',
    '6 packages now dev-only (--all lists them)',
  ])
  has(pair('prod-to-dev/after.json', 'prod-to-dev/before.json'), [
    '6 packages no longer dev-only: ansi-styles@4.3.0, chalk@4.1.2, color-convert@2.0.1, color-name@1.1.4, has-flag@4.0.0, supports-color@7.2.0',
  ])
  has(
    pair('spec-range-only/before.json', 'spec-range-only/after.json'),
    ['ms 2.1.3  prod, spec ^2.1.3 → ~2.1.3  root'],
  )
  has(pair('npm-alias/before.json', 'npm-alias/alias-added.json'), [
    '+ foo (ms) 2.1.3  prod, spec npm:ms@2.1.3  root',
  ])
  has(
    pair(
      'npm-alias/alias-added.json',
      'npm-alias/alias-retargeted.json',
    ),
    [
      'foo  ms 2.1.3 → mri 1.2.0  prod, spec npm:ms@2.1.3 → npm:mri@1.2.0  root',
    ],
  )
  has(
    edited(
      'npm-alias/alias-added.json',
      'npm-alias/alias-retargeted.json',
      (_, nodes) => {
        nodes['~npm~mri@1.2.0']![8] = { mri: 'bin.js' }
      },
    ),
    [
      'foo  ms 2.1.3 → mri 1.2.0  prod, spec npm:ms@2.1.3 → npm:mri@1.2.0  root  adds bin mri',
    ],
  )
  has(tagMoved(), [
    'abbrev (git github:npm/abbrev-js) 1f98768 → 7dad0ef  other commit, prod, spec github:npm/abbrev-js#v4.0.0 → github:npm/abbrev-js#v5.0.0  root',
  ])
  has(commitMoved(), [
    'abbrev (git github:npm/abbrev-js) 1f98768 → 7dad0ef  other commit, prod  root',
  ])
  const promoted = 'transitive-promoted-to-direct'
  has(pair(`${promoted}/before.json`, `${promoted}/after.json`), [
    '+ supports-color 7.2.0 (already locked)  prod, spec ^7.1.0  root',
  ])
  has(pair(`${promoted}/after.json`, `${promoted}/before.json`), [
    '- supports-color 7.2.0 (stays locked)  prod, spec ^7.1.0  root',
  ])
  has(
    pair(
      'vltpkg-7b624ae1d/before.json',
      'vltpkg-7b624ae1d/after.json',
    ),
    [
      '@typescript-eslint/utils 8.67.0  dev, spec ^8.49.0 → ^8.56.0  root  +11 -25 packages',
    ],
  )
  has(
    pair(
      'peer-set-rekey-single/before.json',
      'peer-set-rekey-single/after.json',
    ),
    [
      'react 17.0.2 → 18.2.0  major, prod, spec 17.0.2 → 18.2.0  root  -1 package',
      'now the peer of use-sync-external-store 1.2.0',
    ],
  )
  has(
    pair(
      'vltpkg-e771c55ea/before.json',
      'vltpkg-e771c55ea/after.json',
    ),
    [
      '26 records stored differently and loading the same (types target) (--all lists them)',
    ],
  )
  has(pair('upgrade-major/after.json', 'upgrade-major/before.json'), [
    'glob 10.4.5 → 7.2.3  major downgrade, prod, spec 10.4.5 → 7.2.3  root  +7 -31 packages, drops bin glob',
  ])
  const esbuild = 'optional-platform-packages'
  has(
    pair(`${esbuild}/esbuild-added.json`, `${esbuild}/before.json`),
    [
      '- esbuild 0.21.5  prod, spec 0.21.5  root  -23 packages, drops bin esbuild',
    ],
  )
})

t.test('a dependency the lockfile does not resolve', async t => {
  const missing = (head: LockfileData) => {
    head.edges['file~_d chalk'] = 'prod 4.1.2 MISSING'
  }
  t.strictSame(
    lines(
      edited(
        'add-prod-dep/before.json',
        'add-prod-dep/after.json',
        missing,
      ),
    ),
    [
      '',
      'Direct dependencies',
      '+ chalk (unresolved)  prod, spec 4.1.2  root',
    ],
  )
  t.strictSame(
    lines(
      edited(
        'add-prod-dep/after.json',
        'add-prod-dep/after.json',
        missing,
      ),
    ),
    [
      '',
      'Direct dependencies',
      'chalk  chalk 4.1.2 → (unresolved)  prod  root',
    ],
  )
})

t.test('stored flags that the edges contradict', async t => {
  const result = edited(
    'prod-to-dev/before.json',
    'prod-to-dev/before.json',
    (_, nodes) => {
      nodes['~npm~chalk@4.1.2']![0] = 6
      nodes['~npm~supports-color@7.2.0']![0] = 5
    },
  )
  t.equal(
    text(result),
    '',
    'only with --all, and not called dev-only',
  )
  t.strictSame(lines(result, true), [
    '',
    'Also',
    'head lockfile: 1 package stored with the dev flag and reached without a dev dependency: chalk@4.1.2',
    'head lockfile: 1 package stored with the optional flag and reached without an optional dependency: supports-color@7.2.0',
  ])

  // chalk back to dependencies, its stored dev flags left as they were
  const stale = edited(
    'prod-to-dev/after.json',
    'prod-to-dev/after.json',
    head => {
      head.edges['file~_d chalk'] = 'prod 4.1.2 ~npm~chalk@4.1.2'
    },
  )
  const names =
    'ansi-styles@4.3.0, chalk@4.1.2, color-convert@2.0.1, color-name@1.1.4, has-flag@4.0.0, supports-color@7.2.0'
  t.strictSame(lines(stale), [
    '',
    'Direct dependencies',
    'chalk 4.1.2  dev → prod  root',
    '',
    'Also',
    `6 packages no longer dev-only: ${names}`,
  ])
  t.ok(
    lines(stale, true).includes(
      `head lockfile: 6 packages stored with the dev flag and reached without a dev dependency: ${names}`,
    ),
    'the stored flags under --all',
  )
})

t.test('rows of results the fixtures do not give', async t => {
  const result = structuredClone(
    pair(
      'peer-variants-regrouped/regrouped.json',
      'peer-variants-regrouped/merged.json',
    ),
  )
  const [removed, added] = result.dependencies
  // rows on one set of several workspaces, and one on all of them
  const some = result.sets.push([1, 3]) - 1
  const every = result.sets.push([0, 1, 2, 3]) - 1
  result.dependencies = [
    { ...removed!, importers: some },
    { ...added!, importers: some },
    {
      name: 'ms',
      from: {
        type: 'prod',
        spec: '^1.0.0',
        target: { name: 'ms', version: '1.0.0+a' },
      },
      to: {
        type: 'prod',
        spec: '^1.0.0',
        target: { name: 'ms', version: '1.0.0+b' },
      },
      movement: { direction: 'other' },
      importers: every,
      brings: { added: 1, removed: 0 },
    },
    {
      name: 'semver',
      from: {
        type: 'prod',
        spec: '^0.1.0',
        target: { name: 'semver', version: '0.1.0' },
      },
      to: {
        type: 'peer',
        spec: '^0.2.0',
        target: { name: 'semver', version: '0.2.1' },
      },
      movement: {
        direction: 'up',
        releaseType: 'minor',
        withinCaret: false,
      },
      importers: some,
      brings: { added: 0, removed: 0 },
    },
  ]
  // a move with slot changes of every shape, and more peers than a
  // row names
  result.packages.push({
    name: 'semver',
    moves: [
      {
        from: '0.1.0',
        to: '0.2.1',
        consumers: Array.from({ length: 12 }, (_, i) => ({
          name: `p${i}`,
          version: '1.0.0',
          peer: true as const,
        })),
        dependencies: [
          {
            name: 'a',
            from: { type: 'prod', spec: '^1', unresolved: true },
            to: {
              type: 'optional',
              spec: '^1',
              target: { name: 'a', version: '1.0.0' },
            },
          },
          {
            name: 'b',
            from: { type: 'prod', spec: '^1' },
            to: { type: 'dev', spec: '^1' },
          },
          {
            name: 'c',
            to: { type: 'peer', spec: '^1', unresolved: true },
          },
        ],
      },
      // workspaces that went to another instance of one version
      { from: '0.2.1', to: '0.2.1', importers: some },
    ],
  })
  // replacements that stop or start being dev-only
  const replaced = (name: string, devOnly: 'base' | 'head') => ({
    name,
    versions: [
      {
        version: '1.0.0',
        on: 'base' as const,
        ...(devOnly === 'base' ?
          { devOnly: { base: true as const } }
        : {}),
      },
      {
        version: '2.0.0',
        on: 'head' as const,
        ...(devOnly === 'head' ?
          { devOnly: { head: true as const } }
        : {}),
      },
    ],
    replacements: [
      {
        from: '1.0.0',
        to: '2.0.0',
        direction: 'up' as const,
        releaseType: 'major' as const,
        withinCaret: false,
        pairedBy: 'slot' as const,
      },
    ],
  })
  result.packages.push(replaced('r', 'base'), replaced('s', 'head'))
  // more names than a line holds
  result.devOnly = {
    base: Array.from({ length: 12 }, (_, i) => ({
      name: `d${i}`,
      version: '1.0.0',
    })),
  }
  t.matchSnapshot(text(result), 'folded')
  t.matchSnapshot(text(result, true), 'all')
})

t.test('text from a lockfile prints as data', async t => {
  const bad =
    '\u{0}\u{7}\u{1b}[2J\u{1b}]8;;https://x.example\u{7}\r\n\u{7f}'
  const odd = '\u{9b}\u{202e}\u{200b}'
  const result = structuredClone(
    edited(
      'add-prod-dep/before.json',
      'add-prod-dep/after.json',
      (head, nodes) => {
        delete head.edges['file~_d chalk']
        head.edges[`file~_d ch${odd}alk`] =
          `prod ^4${bad} ~npm~chalk@4.1.2`
        nodes['~npm~chalk@4.1.2']![8] = { [`ch${bad}alk`]: 'bin.js' }
      },
    ),
  )
  result.importers[0] = `packages/w${odd}`
  result.packages.push({
    name: `re${odd}keyed`,
    rekeyed: [`1${bad}`],
  })
  const all = text(result, true)
  const raw =
    /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{ad}\u{61c}\u{180e}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{feff}\u{fff9}-\u{fffb}\u{e0000}-\u{e0fff}]/u
  t.strictSame(
    all.split('\n').filter(line => raw.test(line)),
    [],
    'no raw control or format character',
  )
  t.matchSnapshot(all)
})

t.test('the outcome of a lookup of advisories', async t => {
  const result = pair(
    'upgrade-patch/before.json',
    'upgrade-patch/after.json',
  )
  type Advisories = LockfileDiffTypes.Advisories
  type Unchecked = Advisories['unchecked'][number]
  const none = { introduced: [], fixed: [], carried: 0 }
  const unchecked = (
    reason: Unchecked['reason'],
    specs: string[],
    side: Unchecked['side'] = 'head',
  ): Unchecked[] =>
    specs.map(spec => {
      const [name = '', version = ''] = spec.split('@')
      return { name, version, side, reason }
    })
  const line = (advisories: Advisories, all = false) => {
    const rows = alsoSection({ ...result, advisories }, { all }).rows
    t.equal(rows.length, 1)
    return [rows[0]?.cells.join(''), ...(rows[0]?.sub ?? [])].join(
      '\n',
    )
  }
  const many = Array.from({ length: 11 }, (_, i) => `p${i}@1.0.0`)
  const fixed = [
    { name: 'ms', version: '2.1.2', id: 'CVE-1', type: 'cve' },
    { name: 'ms', version: '2.1.2', type: 'malware' },
    // a version the diff does not replace
    { name: 'old', version: '1.0.0', id: 'CVE-2', type: 'cve' },
  ].map(a => ({ ...a, severity: 'high' as const }))

  const cases: [string, Advisories, boolean?][] = [
    [
      'complete',
      { status: 'complete', checked: 4, unchecked: [], ...none },
    ],
    [
      'complete, with counts',
      {
        status: 'complete',
        checked: 4,
        unchecked: [],
        introduced: [
          {
            name: 'debug',
            version: '4.3.7',
            type: 'malware',
            severity: 'critical',
          },
          {
            name: 'ms',
            version: '2.1.3',
            id: 'CVE-3',
            type: 'cve',
            severity: 'low',
          },
        ],
        fixed,
        carried: 2,
      },
    ],
    [
      'complete, with counts, --all',
      {
        status: 'complete',
        checked: 4,
        unchecked: [],
        ...none,
        fixed,
      },
      true,
    ],
    [
      'partial',
      {
        status: 'partial',
        checked: 3,
        unchecked: [
          ...unchecked('not-registry', ['a@1.0.0'], 'base'),
          ...unchecked('not-registry', ['a@1.0.0']),
          ...unchecked('unscanned', ['ms@2.1.3']),
        ],
        ...none,
      },
    ],
    [
      'timeout',
      {
        status: 'timeout',
        checked: 0,
        unchecked: [
          ...unchecked('registry', ['b@1.0.0']),
          ...unchecked('timeout', ['debug@4.3.7', 'ms@2.1.3']),
        ],
        ...none,
      },
    ],
    [
      'failed',
      {
        status: 'failed',
        checked: 0,
        unchecked: unchecked('failed', ['debug@4.3.7']),
        ...none,
      },
    ],
    [
      'timeout, some reports from the cache',
      {
        status: 'timeout',
        checked: 1,
        unchecked: unchecked('timeout', ['ms@2.1.3']),
        ...none,
      },
    ],
    [
      'more not checked than a line names',
      {
        status: 'complete',
        checked: 0,
        unchecked: unchecked('malformed', many),
        ...none,
      },
    ],
    [
      'more not checked than a line names, --all',
      {
        status: 'complete',
        checked: 0,
        unchecked: unchecked('malformed', many),
        ...none,
      },
      true,
    ],
  ]
  const lines = cases.map(([name, advisories, all]) => {
    const text = line(advisories, all)
    t.matchSnapshot(text, name)
    return text
  })
  t.strictSame(lines.slice(0, 2), [
    'advisories: 4 packages checked',
    'advisories: 4 packages checked, 2 introduced on 2 packages, 3 fixed, 2 carried (--all lists what was fixed)',
  ])
  t.equal(
    lines[2],
    [
      'advisories: 4 packages checked, 3 fixed',
      'fixed: ms@2.1.2 → 2.1.3 (high CVE-1, malware)',
      'fixed: old@1.0.0 (high CVE-2)',
    ].join('\n'),
  )
  t.equal(
    lines[4],
    'advisories were not looked up: the request timed out (2 packages not checked); not checked: 1 not from the public npm registry: b 1.0.0 (head)',
  )
  t.match(
    lines[7],
    /: 11 with an invalid name or version \(--all lists them\)$/,
  )

  t.strictSame(alsoSection(result).rows, [], 'no lookup, no line')
})
