import { joinDepIDTuple } from '@vltpkg/dep-id'
import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type { LockfileData, LockfileDiffTypes } from '@vltpkg/graph'
import { readFileSync } from 'node:fs'
import { basename, resolve } from 'node:path'
import t from 'tap'
import type { Test } from 'tap'
import { inFullSection } from '../../../src/commands/diff/text-full.ts'
import { renderText } from '../../../src/commands/diff/text.ts'

type Nodes = Record<string, unknown[]>
type PackageChange = LockfileDiffTypes.PackageChange
type Side = LockfileDiffTypes.Side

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

/** the diff of two lockfiles, and their graphs */
const load = (base: LockfileData, head: LockfileData) => {
  const side = (data: LockfileData) => ({
    data,
    graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
  })
  const b = side(base)
  const h = side(head)
  return {
    diff: lockfileDiff(b, h, {
      base: file('base.json'),
      head: file('head.json'),
    }),
    graphs: { base: b.graph, head: h.graph },
  }
}

/** two fixture files, read in place */
const pair = (base: string, head: string) =>
  load(read(base), read(head))

/** a fixture against a copy of a fixture edited in code */
const edited = (
  base: string,
  path: string,
  edit: (head: LockfileData, nodes: Nodes) => void,
) => {
  const head = read(path)
  edit(head, head.nodes)
  return load(read(base), head)
}

/** every instance id an entry names, and the peer hashes in them */
const idsOf = (p: PackageChange) =>
  [
    ...(p.versions ?? []).flatMap(v => [
      ...(v.base ?? []),
      ...(v.head ?? []),
    ]),
    ...[...(p.moves ?? []), ...(p.retargets ?? [])].flatMap(m => [
      m.base,
      m.head,
    ]),
    ...(p.dependencies ?? []).map(d => d.id),
  ].flatMap(id =>
    id ? [id, ...(/~(peer\.[^~]+)/.exec(id)?.slice(1) ?? [])] : [],
  )

/**
 * The section for the entries of these names, in this order, as the
 * static text prints it. It never names an instance id.
 */
const inFull = (
  t: Test,
  { diff, graphs }: ReturnType<typeof load>,
  names: string[],
  { all = false, entries = [] as PackageChange[] } = {},
) => {
  const picked = [
    ...names.flatMap(name =>
      diff.packages.filter(p => p.name === name),
    ),
    ...entries,
  ]
  t.equal(picked.length, names.length + entries.length, 'entries')
  const text = renderText(
    {
      header: [],
      sections: [inFullSection(diff, picked, graphs, { all })],
    },
    { all },
  )
  t.strictSame(
    picked.flatMap(idsOf).filter(id => text.includes(id)),
    [],
    'no instance id prints',
  )
  return text
}

t.test('a replacement and a removal', async t => {
  t.matchSnapshot(
    inFull(
      t,
      pair(
        'vltpkg-f9956d13/before.json',
        'vltpkg-f9956d13/after.json',
      ),
      ['yargs', 'require-directory'],
    ),
  )
})

t.test('workspaces that take the same way', async t => {
  const result = pair(
    'multi-version-converge/before.json',
    'multi-version-converge/after.json',
  )
  t.matchSnapshot(inFull(t, result, ['ms']))
  t.matchSnapshot(
    inFull(t, result, ['ms'], { all: true }),
    'all names them',
  )
})

t.test('an added version', async t => {
  t.matchSnapshot(
    inFull(
      t,
      pair('add-prod-dep/before.json', 'add-prod-dep/after.json'),
      ['chalk'],
    ),
  )
})

t.test(
  'a version that adds a bin, and its optional dependency',
  async t => {
    t.matchSnapshot(
      inFull(
        t,
        pair(
          'optional-platform-packages/before.json',
          'optional-platform-packages/esbuild-added.json',
        ),
        ['esbuild', '@esbuild/linux-x64'],
      ),
    )
  },
)

t.test('a removed version', async t => {
  t.matchSnapshot(
    inFull(
      t,
      pair(
        'remove-prod-dep/before.json',
        'remove-prod-dep/after.json',
      ),
      ['chalk'],
    ),
  )
})

t.test('several versions across workspaces', async t => {
  t.matchSnapshot(
    inFull(
      t,
      pair(
        'multi-version-two-to-three/before.json',
        'multi-version-two-to-three/after.json',
      ),
      ['ms'],
    ),
  )
})

t.test('a git dependency moved to another tag', async t => {
  const result = edited(
    'gitdep/gitdep-added.json',
    'gitdep/gitdep-added.json',
    (head, nodes) => {
      delete nodes['git~github_cnpm+abbrev-js~v4.0.0']
      nodes['git~github_cnpm+abbrev-js~v5.0.0'] = [
        0,
        'abbrev',
        'sha512-C25dU/tOOQctivf9JwXqSUn/b7tulFyi3v675PzS731KlfEd3K/6V30kwkQCoihKb5NM6XyYoKzzyx2D4QM/Cw==',
        'https://codeload.github.com/npm/abbrev-js/legacy.tar.gz/7dad0ef8d3f10af8ebd462c3853b73247b5c00d5',
      ]
      head.edges['file~_d abbrev'] =
        'prod github:npm/abbrev-js#v5.0.0 git~github_cnpm+abbrev-js~v5.0.0'
    },
  )
  t.matchSnapshot(inFull(t, result, ['github:npm/abbrev-js']))
})

t.test('a directory dependency added', async t => {
  t.matchSnapshot(
    inFull(
      t,
      pair(
        'file-link-remote/before.json',
        'file-link-remote/file-added.json',
      ),
      ['local-a'],
    ),
  )
  const result = edited(
    'file-link-remote/file-added.json',
    'file-link-remote/file-added.json',
    head => {
      head.edges['file~local-a minimist'] =
        'prod 1.2.8 ~npm~minimist@1.2.8'
    },
  )
  t.matchSnapshot(
    inFull(t, result, ['local-a']),
    'its dependencies changed',
  )
})

t.test('peer variants regrouped', async t => {
  t.matchSnapshot(
    inFull(
      t,
      pair(
        'peer-variants-regrouped/before.json',
        'peer-variants-regrouped/after.json',
      ),
      ['zustand'],
    ),
  )
})

t.test('dependencies changed at one version', async t => {
  t.matchSnapshot(
    inFull(
      t,
      pair(
        'peer-variants-regrouped/after.json',
        'peer-variants-regrouped/regrouped.json',
      ),
      ['zustand'],
    ),
    'between two instances',
  )
  t.matchSnapshot(
    inFull(t, pair('modifiers/before.json', 'modifiers/after.json'), [
      'chalk',
    ]),
    'at one instance',
  )
})

t.test('an instance no graph holds', async t => {
  const result = pair(
    'upgrade-patch/before.json',
    'upgrade-patch/after.json',
  )
  const gone: PackageChange = {
    name: 'gone',
    versions: [
      {
        version: '1.0.0',
        on: 'base',
        base: [joinDepIDTuple(['registry', '', 'gone@1.0.0'])],
      },
    ],
  }
  t.matchSnapshot(inFull(t, result, [], { entries: [gone] }))
})

t.test('text from a lockfile prints as data', async t => {
  const bad =
    '\u{0}\u{7}\u{1b}[2J\u{1b}]8;;https://x.example\u{7}\r\n\u{7f}'
  // what a dependency id may hold
  const odd = '\u{9b}\u{202e}\u{200b}'
  const result = edited(
    'upgrade-patch/after.json',
    'upgrade-patch/after.json',
    (head, nodes) => {
      nodes[`~npm~ev${odd}il@1.0.0`] = [
        0,
        `ev${odd}il`,
        `sha512-${bad}`,
        `https://x.example/${bad}.tgz`,
        null,
        null,
        null,
        null,
        { [`b${bad}`]: `./${bad}` },
      ]
      head.edges[`workspace~packages+w${odd} ev${odd}il`] =
        `prod ^1${bad} ~npm~ev${odd}il@1.0.0`
    },
  )
  const text = inFull(t, result, [`ev${odd}il`])
  const raw =
    /[\u{0}-\u{1f}\u{7f}-\u{9f}\u{ad}\u{61c}\u{180e}\u{200b}-\u{200f}\u{2028}-\u{202e}\u{2060}-\u{206f}\u{feff}\u{fff9}-\u{fffb}\u{e0000}-\u{e0fff}]/u
  t.strictSame(
    text.split('\n').filter(line => raw.test(line)),
    [],
    'no raw control or format character',
  )
  t.matchSnapshot(text)
})
