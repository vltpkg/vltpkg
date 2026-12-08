import { joinDepIDTuple } from '@vltpkg/dep-id'
import {
  lockfile,
  lockfileDiff,
  narrowLockfileDiff,
} from '@vltpkg/graph'
import type {
  Graph,
  LockfileData,
  LockfileDiff,
  LockfileDiffTypes,
} from '@vltpkg/graph'
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import { stripVTControlCharacters, styleText } from 'node:util'
import t from 'tap'
import {
  checkFirstRows,
  cmp,
  lockfileDiffDocument,
  lockfileDiffText,
} from '../../../src/commands/diff/text.ts'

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

const empty = (): LockfileData => ({
  lockfileVersion: 1,
  options: {},
  nodes: {},
  edges: {},
})

const file = (path: string): Side => ({
  kind: 'file',
  arg: `./${basename(path)}`,
  path: `./${basename(path)}`,
  absent: false,
})

const revision = (arg: string, commit: string): Side => ({
  kind: 'revision',
  arg,
  commit,
  absent: false,
})

const diff = (
  base: LockfileData | undefined,
  head: LockfileData | undefined,
  sides: { base: Side; head: Side },
) => {
  const side = (data = empty()) => ({
    data,
    graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
  })
  return lockfileDiff(side(base), side(head), sides)
}

/** two fixture files, read in place */
const pair = (base: string, head: string) =>
  diff(read(base), read(head), { base: file(base), head: file(head) })

/** a fixture against a copy of a fixture edited in code */
const edited = (
  base: string,
  path: string,
  edit: (head: LockfileData, nodes: Nodes) => void,
) => {
  const head = read(path)
  edit(head, head.nodes)
  return diff(read(base), head, {
    base: file(base),
    head: file(path),
  })
}

/** two commits of the vltpkg repository */
const vltpkg = (name: string, base: Side, head: Side) =>
  diff(
    read(`vltpkg-${name}/before.json`),
    read(`vltpkg-${name}/after.json`),
    { base, head },
  )

const registry = (spec: string) =>
  joinDepIDTuple(['registry', '', spec])

const ws = (path: string): LockfileDiffTypes.WorkspaceChange => ({
  change: 'added',
  path,
  slots: [],
})

t.test('fixtures', async t => {
  const cases: [string, LockfileDiff, boolean?][] = [
    [
      'nothing changed',
      pair(
        'reinstall-no-change/lockfile.json',
        'reinstall-no-change/lockfile.json',
      ),
    ],
    [
      'a first lockfile',
      diff(undefined, read('lockfile-added/first-lockfile.json'), {
        base: {
          kind: 'file',
          arg: '/dev/null',
          path: '/dev/null',
          absent: true,
        },
        head: file('first-lockfile.json'),
      }),
    ],
    [
      'a workspace added',
      pair('workspaces/before.json', 'workspaces/ws-added.json'),
    ],
    [
      'a workspace moved',
      pair('workspaces/ws-renamed.json', 'workspaces/ws-moved.json'),
    ],
    [
      'a workspace removed',
      pair('workspaces/ws-moved.json', 'workspaces/ws-removed.json'),
    ],
    [
      'a workspace added on locked dependencies',
      pair(
        'workspaces/before.json',
        'workspaces/ws-added-existing-deps.json',
      ),
    ],
    [
      'vltpkg a56616c7b: a workspace added',
      vltpkg(
        'a56616c7b',
        revision(
          'a56616c7b~1',
          '1fed73c1b5d93ed4306bbccf0906f505476113cf',
        ),
        revision(
          'a56616c7b',
          'a56616c7b418faa7c5ce4ad96032eb3e13f01b11',
        ),
      ),
    ],
    [
      'vltpkg 5a05caac1: nine workspaces removed',
      vltpkg(
        '5a05caac1',
        revision(
          '5a05caac1~1',
          '1ff29f9137e216c6ee7074d733c41e9a424e50dd',
        ),
        revision(
          '5a05caac1',
          '5a05caac1194aa86ab46272a894a7c2102ad332f',
        ),
      ),
    ],
    [
      'vltpkg 5efc8dbac: a registry migration',
      vltpkg(
        '5efc8dbac',
        revision(
          '5efc8dbac~1',
          '31c46e3fb7cc8afa45c59bd0dff9f1df7ac412b0',
        ),
        revision(
          '5efc8dbac',
          '5efc8dbacfb5319e35e3d694e0bde3762cb552b2',
        ),
      ),
    ],
    [
      'a registry moved',
      pair(
        'registry-moved/before.json',
        'registry-moved/after-relock.json',
      ),
      true,
    ],
    [
      'a scoped registry added',
      pair(
        'scoped-registry-added/before.json',
        'scoped-registry-added/after-relock.json',
      ),
      true,
    ],
    [
      'a modifier added',
      pair('modifiers/before.json', 'modifiers/after.json'),
    ],
    [
      'catalog entries added and changed',
      pair('catalog/before.json', 'catalog/unused-entry-added.json'),
    ],
    [
      'file and remote packages added',
      pair('url-userinfo/before.json', 'url-userinfo/after.json'),
    ],
    [
      'a git dependency locked to another commit',
      edited(
        'gitdep/gitdep-added.json',
        'gitdep/gitdep-added.json',
        (_, nodes) => {
          const git = nodes['git~github_cnpm+abbrev-js~v4.0.0']!
          git[2] =
            'sha512-C25dU/tOOQctivf9JwXqSUn/b7tulFyi3v675PzS731KlfEd3K/6V30kwkQCoihKb5NM6XyYoKzzyx2D4QM/Cw=='
          git[3] =
            'https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/7dad0ef8d3f10af8ebd462c3853b73247b5c00d5'
        },
      ),
    ],
    [
      'an integrity replaced by hand',
      edited(
        'upgrade-patch/after.json',
        'upgrade-patch/after.json',
        (_, nodes) => {
          nodes['~npm~debug@4.3.7']![2] = `sha512-${'A'.repeat(86)}==`
        },
      ),
    ],
    [
      'vltpkg f274da884..e771c55ea: stored-only',
      vltpkg(
        'e771c55ea',
        revision(
          'f274da884',
          'f274da8840c93a90f7a61e3663106e5348d5f1c9',
        ),
        revision(
          'e771c55ea',
          'e771c55eae090009016fd3369dd52e619c4b7129',
        ),
      ),
    ],
    [
      'vltpkg f9956d13',
      vltpkg(
        'f9956d13',
        revision(
          'f9956d13~1',
          '18d8636ffdf042f632dd85b33f32c7453ef3bd3f',
        ),
        revision(
          'f9956d13',
          'f9956d13c6e9b5c85e1da0265e5ba2b6a3194b52',
        ),
      ),
    ],
  ]
  for (const [name, result, all] of cases) {
    t.matchSnapshot(lockfileDiffText(result), name)
    if (all) {
      t.matchSnapshot(
        lockfileDiffText(result, { all }),
        `${name}, all`,
      )
    }
  }
})

t.test('versions new on head that need a look', async t => {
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
      nodes['~npm~color-convert@2.0.1']![1] = 'colour-convert'
      // a git package stores no integrity and no registry url
      nodes['git~github_cnpm+abbrev-js~v4.0.0'] = [8, 'abbrev']
      head.edges['file~_d abbrev'] =
        'prod github:npm/abbrev-js#v4.0.0 git~github_cnpm+abbrev-js~v4.0.0'
    },
  )
  t.matchSnapshot(lockfileDiffText(result))
})

t.test('the peer variants of a version print once', async t => {
  const path = 'peer-variants-regrouped/after.json'
  const result = edited(path, path, (_, nodes) => {
    for (const [id, node] of Object.entries(nodes)) {
      if (!id.startsWith('~npm~zustand@')) continue
      node[1] = 'zustand-x'
      node[2] = `sha512-${'A'.repeat(86)}==`
      node[8] = { zustand: 'bin/zustand.js' }
      if (!id.endsWith('c0063485d4681f35')) node[0] = 4
    }
  })
  t.matchSnapshot(lockfileDiffText(result, { all: true }))
})

t.test(
  'text from a lockfile, a ref or a path prints as data',
  async t => {
    const bad =
      '\u{0}\u{7}\u{1b}[2J\u{1b}]8;;https://x.example\u{7}\r\n\u{7f}'
    // what a dependency id may hold
    const odd = '\u{9b}\u{202e}\u{200b}'
    const result = edited(
      'upgrade-patch/after.json',
      'upgrade-patch/after.json',
      (head, nodes) => {
        head.options = { catalog: { [`ms${bad}`]: `^2${bad}` } }
        nodes['~npm~debug@4.3.7']![1] = `debug${bad}`
        nodes['~npm~debug@4.3.7']![2] = `sha512-${bad}`
        nodes[`~npm~ev${odd}il@1.0.0`] = [
          0,
          `ev${odd}il`,
          'sha512-x==',
        ]
        head.edges[`workspace~packages+w${odd} ev${odd}il`] =
          `prod 1.0.0 ~npm~ev${odd}il@1.0.0`
      },
    )
    result.base = {
      kind: 'file',
      arg: `./a${bad}.json`,
      path: `./a${bad}.json`,
      absent: false,
    }
    result.head = revision(`topic${bad}`, 'f'.repeat(40))
    result.unclassified.push({
      kind: 'tuple',
      key: `~npm~ms@2.1.3 slot 11`,
      base: bad,
    })
    const text = lockfileDiffText(result, { all: true })
    const raw =
      /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{ad}\u{61c}\u{180e}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{feff}\u{fff9}-\u{fffb}\u{e0000}-\u{e0fff}]/u
    t.strictSame(
      text.split('\n').filter(line => raw.test(line)),
      [],
      'no raw control or format character',
    )
    t.matchSnapshot(text)
  },
)

t.test('two values that print alike print once', async t => {
  const result = structuredClone(
    pair('upgrade-patch/before.json', 'upgrade-patch/after.json'),
  )
  const ms = { name: 'ms', version: '2.1.3' }
  // a control character, and the text of its escape
  for (const found of [`ms${String.fromCodePoint(7)}`, 'ms\\u{7}']) {
    result.inconsistencies.push({
      side: 'head',
      id: registry('ms@2.1.3'),
      package: ms,
      kind: 'name',
      found,
    })
  }
  const ids = (name: string) => ({
    name,
    version: '1.0.0',
    id: registry(`${name}@1.0.0`),
  })
  result.content.push({
    field: 'location',
    change: 'changed',
    members: [
      {
        ...ids('a'),
        from: './a',
        to: `./b${String.fromCodePoint(7)}`,
      },
      { ...ids('b'), from: './a', to: './b\\u{7}' },
    ],
  })
  t.strictSame(
    lockfileDiffText(result)
      .split('\n')
      .filter(line => /stored under the name|location/.test(line))
      .map(line => line.trim()),
    [
      'location  ./a → ./b\\u{7}  2 of 2 lockfile entries: a@1.0.0, b@1.0.0',
      'head lockfile: ms@2.1.3 is stored under the name "ms\\u{7}"',
    ],
    'one row, one bucket',
  )
  const rows = checkFirstRows(result)
  t.strictSame(
    rows.map(r => r.text),
    lockfileDiffDocument(result).sections.find(
      s => s.title === 'Check first',
    )?.rows,
    'the rows of Check first',
  )
  t.strictSame(
    rows.map(r => r.row.kind),
    ['content', 'name'],
    'with their values',
  )
})

t.test('buckets of other packages that print alike', async t => {
  const result = structuredClone(
    pair('upgrade-patch/before.json', 'upgrade-patch/after.json'),
  )
  const members = (...names: string[]) =>
    names.map(name => ({
      name,
      version: '1.0.0',
      id: registry(`${name}@1.0.0`),
    }))
  const many = (prefix: string) =>
    members(...Array.from({ length: 11 }, (_, i) => `${prefix}${i}`))
  // a number and a string
  for (const [from, to, list] of [
    [0, 8, members('a', 'b')],
    ['0', '8', members('c', 'd')],
    [1, 9, many('p')],
    ['1', '9', many('q')],
  ] as const) {
    result.content.push({
      field: 'flags',
      change: 'changed',
      from,
      to,
      members: [...list],
    })
  }
  t.strictSame(
    checkFirstRows(result, true).map(r => r.text.cells),
    [
      ['flags  0 → 8  2 of 2 lockfile entries: a@1.0.0, b@1.0.0'],
      ['flags  0 → 8  2 of 2 lockfile entries: c@1.0.0, d@1.0.0'],
      ['flags  1 → 9  11 of 2 lockfile entries'],
    ],
    'a row names its packages, and a sentence prints once',
  )
})

t.test('rows of results the fixtures do not give', async t => {
  const result = structuredClone(
    pair('upgrade-patch/before.json', 'upgrade-patch/after.json'),
  )
  result.totals.entries.head = 40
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
  const many = Array.from({ length: 11 }, (_, i) => ({
    name: `p${i}`,
    version: '1.0.0',
    id: registry(`p${i}@1.0.0`),
  }))
  const one = many[0]!
  const two = many[1]!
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
      members: many,
    },
    {
      field: 'integrity',
      change: 'removed',
      members: [{ ...one, from: 'sha512-one==' }],
    },
    {
      field: 'location',
      change: 'changed',
      members: [
        { ...one, from: './a', to: './b' },
        { ...two, from: './c', to: './d' },
      ],
    },
    {
      field: 'optional',
      change: 'changed',
      from: false,
      to: true,
      members: [one],
    },
    {
      field: 'typeTarget',
      change: 'added',
      members: many.map((m, i) => ({
        ...m,
        to: i % 2 ? 'browser' : 'node',
      })),
    },
  )
  result.workspaces.push(
    { ...ws('packages/none'), name: '@x/none' },
    {
      change: 'removed',
      path: 'packages/old',
      slots: [
        { name: 'a', type: 'peer', spec: '^1', unresolved: true },
        {
          name: 'b',
          type: 'prod',
          spec: 'npm:c@^1',
          target: { name: 'c', version: '1.0.0' },
        },
        {
          name: 'd',
          type: 'optional',
          spec: 'github:x/d',
          target: {
            kind: 'git',
            name: 'github:x/d',
            version: 'a'.repeat(40),
          },
        },
      ],
    },
    {
      change: 'moved',
      from: 'packages/from',
      to: 'packages/to',
      inferred: true,
      name: '@x/to',
      slots: [],
    },
  )
  t.matchSnapshot(lockfileDiffText(result), 'folded')
  t.matchSnapshot(lockfileDiffText(result, { all: true }), 'all')
})

t.test('advisories a version brings in', async t => {
  const result = structuredClone(
    pair('upgrade-patch/before.json', 'upgrade-patch/after.json'),
  )
  // severities as the lookup returns them: any word, or none
  const advisory = (
    ref: string,
    severity: string | undefined,
    id: string | undefined,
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
  result.advisories = {
    status: 'complete',
    checked: 6,
    unchecked: [],
    introduced: [
      advisory('debug@4.3.7', undefined, undefined, 'obfuscatedFile'),
      advisory('debug@4.3.7', 'critical', undefined, 'malware'),
      advisory('debug@4.3.7', 'high', 'CVE-1'),
      advisory('debug@4.3.7', 'low', 'CVE-2'),
      advisory('debug@4.3.7', 'grave', 'CVE-3'),
      advisory('debug@4.3.7', 'awful', 'CVE-4'),
      advisory('debug@4.3.7', 'high', 'CVE-5'),
      advisory('debug@4.3.7', 'medium', 'GHSA-1'),
      advisory('ev\u{1b}[2Jil@1.0.0', 'high\u{7}', 'CVE-\u{202e}6'),
      advisory('ms@2.1.3', 'high', 'CVE-7'),
      advisory('new@1.0.0', 'low', 'CVE-8'),
      advisory('new@1.0.0', 'low', 'CVE-9'),
      advisory('one@1.0.0', 'medium', undefined, 'malware\u{0}'),
    ],
    fixed: [],
    carried: 0,
  }
  result.unclassified.push({
    kind: 'lockfile',
    key: 'extra',
    head: '1',
  })
  const text = lockfileDiffText(result)
  const [, rows = ''] = /Check first\n(.*?)\n\n/s.exec(text) ?? []
  t.strictSame(
    rows.split('\n').map(line => line.trim()),
    [
      'unclassified lockfile extra  (none) → 1',
      'debug 4.3.7  8 advisories that 4.3.4 does not have: critical malware; high CVE-1, CVE-5; medium GHSA-1; low CVE-2; awful CVE-4; grave CVE-3; obfuscatedFile',
      'ev\\u{1b}[2Jil 1.0.0  1 advisory comes with it: high\\u{7} CVE-\\u{202e}6',
      'ms 2.1.3  1 advisory that 2.1.2 does not have: high CVE-7',
      'new 1.0.0  2 advisories come with it: low CVE-8, CVE-9',
      'one 1.0.0  1 advisory comes with it: medium malware\\u{0}',
    ],
    'one row per package, after the other rows',
  )
  t.matchSnapshot(text)
})

t.test('header', async t => {
  const result = pair(
    'upgrade-patch/before.json',
    'upgrade-patch/after.json',
  )
  const sha = 'a56616c7b418faa7c5ce4ad96032eb3e13f01b11'
  const line1 = (base: Side, head: Side) =>
    lockfileDiffDocument({ ...result, base, head }).header[0]
  t.equal(
    line1(revision('main', sha), revision('', sha)),
    'vlt-lock.json  main (a56616c) → a56616c',
  )
  t.equal(
    line1(revision('a56616c7b', sha), {
      kind: 'worktree',
      arg: '',
      absent: false,
    }),
    'vlt-lock.json  a56616c → working tree',
  )
  t.equal(
    line1(
      { ...revision('main...topic', sha), mergeBase: true },
      { kind: 'index', arg: ':2', stage: 2, absent: false },
    ),
    'vlt-lock.json  merge base of main...topic (a56616c) → index stage 2',
  )
  t.equal(
    line1(
      { kind: 'worktree', arg: '', absent: true },
      { ...revision('HEAD', sha), absent: true },
    ),
    'vlt-lock.json  working tree (no lockfile) → HEAD (a56616c) (no lockfile)',
  )
  t.equal(
    line1(file('before.json'), file('../x/after.json')),
    'vlt-lock.json  ./before.json → ./after.json',
  )

  const line2 = (added: number, removed: number, changed: number) =>
    lockfileDiffDocument({
      ...result,
      totals: { ...result.totals, added, removed, changed },
    }).header[1]
  t.strictSame(
    [
      [1, 0, 0],
      [2, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 1, 0],
      [1, 0, 2],
      [0, 2, 1],
      [1, 1, 1],
      [2, 3, 4],
      [0, 0, 0],
    ].map(([a = 0, r = 0, c = 0]) => line2(a, r, c)),
    [
      'added 1 package',
      'added 2 packages',
      'removed 1 package',
      'changed 1 package',
      'added 1 package, and removed 1 package',
      'added 1 package, and changed 2 packages',
      'removed 2 packages, and changed 1 package',
      'added 1 package, removed 1 package, and changed 1 package',
      'added 2 packages, removed 3 packages, and changed 4 packages',
      'no packages added, removed or changed',
    ],
  )
  t.strictSame(
    lockfileDiffDocument({ ...result, differs: false }).header,
    [line1(result.base, result.head), 'No changes.'],
  )

  const line3 = (changed: number, importers = { base: 1, head: 1 }) =>
    lockfileDiffDocument({
      ...result,
      totals: { ...result.totals, changed, importers },
    }).header[2]
  t.equal(line3(2), '2 → 2 lockfile entries, 1 workspace')
  t.equal(
    line3(5, { base: 2, head: 2 }),
    '2 → 2 lockfile entries, 2 workspaces, changed: 2 to another version, 3 at the same version',
  )
  t.equal(
    line3(2, { base: 0, head: 1 }),
    '2 → 2 lockfile entries, 0 → 1 workspaces',
  )
  const variants = (base: string, head: string) =>
    lockfileDiffDocument(
      pair(
        `peer-variants-regrouped/${base}.json`,
        `peer-variants-regrouped/${head}.json`,
      ),
    ).header[2]
  t.equal(
    variants('before', 'after'),
    '8 → 12 lockfile entries, 4 workspaces, 1 more peer variant',
  )
  t.equal(
    variants('after', 'regrouped'),
    '12 → 11 lockfile entries, 4 workspaces, 1 fewer peer variant',
  )
})

t.test('document', async t => {
  const removed = vltpkg(
    '5a05caac1',
    revision('a', 'a'.repeat(40)),
    revision('b', 'b'.repeat(40)),
  )
  t.strictSame(
    lockfileDiffDocument(removed).sections.map(s => s.title),
    ['Check first', 'Workspaces', 'Direct dependencies'],
  )
  t.strictSame(
    lockfileDiffDocument({
      ...removed,
      content: [],
      dependencies: [],
    }).sections.map(s => s.title),
    ['Workspaces'],
    'an empty section is left out',
  )
  t.strictSame(
    lockfileDiffDocument({ ...removed, workspaces: [] }).sections.map(
      s => s.title,
    ),
    ['Check first', 'Direct dependencies', 'Transitive'],
    'what a workspace row no longer says is a transitive row',
  )
})

t.test('--all lists a set of workspaces once', async t => {
  const lock = (version: string) => {
    const data = empty()
    const top = registry(`top@${version}`)
    const x = registry(`x@${version}`)
    data.nodes[top] = [0, 'top']
    data.nodes[x] = [0, 'x']
    for (const path of ['packages/a', 'packages/b']) {
      data.edges[`${joinDepIDTuple(['workspace', path])} top`] =
        `prod ^${version} ${top}`
    }
    data.edges[`${top} x`] = `prod * ${x}`
    return data
  }
  const text = lockfileDiffText(
    diff(lock('1.0.0'), lock('2.0.0'), {
      base: file('a.json'),
      head: file('b.json'),
    }),
    { all: true },
  )
  t.match(text, /Direct dependencies\n.* packages\/a, packages\/b\n/)
  t.equal(text.split('packages/a, packages/b').length, 2)
})

t.test('layout', async t => {
  const result = structuredClone(
    pair('upgrade-patch/before.json', 'upgrade-patch/after.json'),
  )
  const long = `packages/${'x'.repeat(48)}`
  result.workspaces = [ws('a'), ws(long), ws('bb')]
  result.dependencies = []
  result.packages = []
  t.strictSame(
    lockfileDiffText(result).split('\n').slice(4),
    [
      'Workspaces',
      '  + a   no dependencies',
      `  + ${long}  no dependencies`,
      '  + bb  no dependencies',
    ],
    'padded per section; a long cell does not widen its column',
  )

  const replaced = edited(
    'upgrade-patch/after.json',
    'upgrade-patch/after.json',
    (_, nodes) => {
      nodes['~npm~debug@4.3.7']![2] = `sha512-${'A'.repeat(86)}==`
    },
  )
  const plain = lockfileDiffText(replaced)
  t.ok(
    plain.split('\n').some(line => line.length > 100),
    'nothing wraps without columns',
  )
  const wrapped = lockfileDiffText(replaced, { columns: 40 })
  t.equal(
    wrapped.replace(/\s+/g, ' '),
    plain.replace(/\s+/g, ' '),
    'the same words in the same order',
  )
  for (const line of wrapped.split('\n')) {
    if (line.length > 40) {
      t.notMatch(
        line.trim(),
        / /,
        `only a long word runs over: ${line}`,
      )
    }
  }
  t.matchSnapshot(wrapped, 'wrapped to 40 columns')
  t.matchSnapshot(
    lockfileDiffText(
      { ...result, workspaces: [ws('a'), ws(long)] },
      { columns: 40 },
    ),
    'a cell wraps with a hanging indent',
  )
})

t.test('colour', async t => {
  const result = vltpkg(
    '5a05caac1',
    revision('a', 'a'.repeat(40)),
    revision('b', 'b'.repeat(40)),
  )
  result.workspaces.push(ws('packages/new'))
  const plain = lockfileDiffText(result)
  const color = lockfileDiffText(result, { color: true })
  const paint = (format: 'bold' | 'green' | 'red', text: string) =>
    styleText(format, text, { validateStream: false })
  t.equal(
    stripVTControlCharacters(color),
    plain,
    'only colour differs',
  )
  t.ok(color.includes(`\n${paint('bold', 'Workspaces')}\n`))
  t.ok(color.includes(`\n  ${paint('red', '-')} infra/cli-compiled `))
  t.ok(color.includes(`\n  ${paint('green', '+')} packages/new `))
})

t.test('code-unit order', async t => {
  t.strictSame(['b', 'a', 'B', 'a'].sort(cmp), ['B', 'a', 'a', 'b'])
})

t.test('under a filter', async t => {
  const load = (base: string, head: string) => {
    const side = (path: string) => {
      const data = read(path)
      return {
        data,
        graph: lockfile.loadStandalone(data, {
          projectRoot: fixtures,
        }),
      }
    }
    const b = side(base)
    const h = side(head)
    return {
      diff: lockfileDiff(b, h, {
        base: file(base),
        head: file(head),
      }),
      graphs: { base: b.graph, head: h.graph },
    }
  }
  const showcase = load(
    'vltpkg-f9956d13/before.json',
    'vltpkg-f9956d13/after.json',
  )
  // what a filter selecting the packages of these names keeps
  const narrowed = (
    names: string[],
    filter: { scope?: string; target?: string } = { target: '#x' },
    { diff, graphs } = showcase,
  ) => {
    const pick = (g: Graph) =>
      new Set(
        [...g.nodes.values()]
          .filter(n => names.includes(n.name))
          .map(n => n.id),
      )
    return narrowLockfileDiff(diff, graphs, {
      ...filter,
      selected: { base: pick(graphs.base), head: pick(graphs.head) },
    })
  }
  const header = (d: LockfileDiff) => lockfileDiffDocument(d).header

  t.matchSnapshot(
    [
      { scope: ':workspace#docs' },
      { target: '#yargs' },
      { scope: ':root', target: ':prod' },
      { target: '#\u{202e}yargs' },
    ]
      .map(f => header(narrowed(['yargs'], f))[0])
      .join('\n'),
    'line 1 names the filter',
  )
  t.matchSnapshot(
    header(narrowed(['yargs']))
      .slice(1)
      .join('\n'),
    'lines 2 and 3, something kept',
  )
  t.matchSnapshot(
    header(narrowed([])).slice(1).join('\n'),
    'lines 2 and 3, nothing kept',
  )

  // line 3 counts records: what it says of the package entries is cut
  const variants = load(
    'peer-variants-regrouped/before.json',
    'peer-variants-regrouped/after.json',
  )
  const every = narrowed(
    [...variants.graphs.head.nodes.values()].map(n => n.name),
    { target: '*' },
    variants,
  )
  t.equal(every.packages.length, variants.diff.packages.length)
  t.equal(
    header(every)[2],
    '8 → 12 lockfile entries, 4 workspaces',
    'no peer variant counts',
  )
  t.equal(
    header({
      ...every,
      totals: { ...every.totals, changed: every.totals.changed + 3 },
    })[2],
    '8 → 12 lockfile entries, 4 workspaces',
    'no split of changed',
  )

  const inFull = (d: LockfileDiff, graphs?: typeof showcase.graphs) =>
    lockfileDiffDocument(d, { graphs }).sections.find(
      s => s.title === 'In full',
    )?.rows.length
  const { graphs } = showcase
  const names = showcase.diff.packages.map(p => p.name)
  t.matchSnapshot(
    lockfileDiffText(narrowed(['yargs'], { target: '#yargs' }), {
      graphs,
    }),
    'one package kept prints in full',
  )
  const five = narrowed(names.slice(0, 5))
  t.equal(five.packages.length, 5)
  t.equal(inFull(five, graphs), 5)
  const six = narrowed(names.slice(0, 6))
  t.equal(six.packages.length, 6)
  t.equal(inFull(six, graphs), undefined, 'six are too many')
  t.equal(inFull(five), undefined, 'routes need the graphs')
  t.equal(inFull(narrowed([]), graphs), undefined, 'nothing kept')
  t.equal(
    inFull(showcase.diff, graphs),
    undefined,
    'only under a filter',
  )
})
