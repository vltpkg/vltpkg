import type { DepID } from '@vltpkg/dep-id'
import type { Diff, Graph } from '@vltpkg/graph'
import t from 'tap'
import type { Test } from 'tap'
import type { InstallResult } from '../../../src/commands/install.ts'
import { installMarkdownView } from '../../../src/commands/install/markdown.ts'
import { withDiff } from '../../../src/commands/install/summary.ts'
import {
  definition,
  getCommand,
} from '../../../src/config/definition.ts'
import type { LoadedConfig } from '../../../src/config/index.ts'
import type { GlobalBins } from '../../../src/global.ts'
import type { SelfUpdate } from '../../../src/self-update.ts'
import {
  checkMarkdown,
  linesOutsideFences,
} from '../../fixtures/markdown-check.ts'

type FakeEdge = {
  from: FakeNode
  to?: FakeNode
  name: string
  type: string
  spec: { bareSpec: string }
}

type FakeNode = {
  id: DepID
  name: string
  version?: string
  importer: boolean
  extracted: boolean
  edgesIn: Set<FakeEdge>
  inVltStore: () => boolean
}

const node = (
  name: string,
  version?: string,
  {
    importer = false,
    store = true,
    extracted = true,
  }: {
    importer?: boolean
    store?: boolean
    extracted?: boolean
  } = {},
): FakeNode => ({
  id:
    importer || !store ?
      `file~${name}`
    : `~~${name}@${version ?? ''}`,
  name,
  version,
  importer,
  extracted,
  edgesIn: new Set(),
  inVltStore: () => store,
})

/** an edge from `from` to `to`, recorded in `to.edgesIn` */
const dep = (
  from: FakeNode,
  to: FakeNode,
  bareSpec: string,
  type = 'prod',
  name = to.name,
): FakeEdge => {
  const edge = { from, to, name, type, spec: { bareSpec } }
  to.edgesIn.add(edge)
  return edge
}

const fakeDiff = ({
  add = [],
  del = [],
  removedEdges = [],
}: {
  add?: FakeNode[]
  del?: FakeNode[]
  removedEdges?: FakeEdge[]
}) =>
  ({
    nodes: { add: new Set(add), delete: new Set(del) },
    edges: { add: new Set(), delete: new Set(removedEdges) },
    from: { nodes: new Map(del.map(n => [n.id, n])) },
  }) as unknown as Diff

const fakeGraph = (importers: FakeNode[], nodes: FakeNode[] = []) =>
  ({
    importers: new Set(importers),
    mainImporter: {
      manifest: { name: importers[0]?.name, version: '1.0.0' },
    },
    nodes: new Map(nodes.map(n => [n.id, n])),
  }) as unknown as Graph

const fakeConf = ({
  global = false,
  manifest,
}: {
  global?: boolean
  manifest?: { name?: string; version?: string }
} = {}) =>
  ({
    globalRoot: global ? '/global' : undefined,
    options: {
      projectRoot: '/home/me/fixture-dir',
      packageJson: { maybeRead: () => manifest },
    },
  }) as unknown as LoadedConfig

// every document, for the commands their next: and truncated: lines
// name: the last test reads them, so it needs the tests above to run
const outputs: string[] = []

const render = (
  i: Partial<InstallResult>,
  conf = fakeConf(),
): string => {
  const out = installMarkdownView(i, {}, conf) as string
  outputs.push(out)
  return out
}

const check = (
  t: Test,
  out: string,
  opts?: { cut?: boolean; foreign?: string },
) => {
  t.matchSnapshot(out)
  checkMarkdown(t, out, opts)
}

t.test('fresh install', async t => {
  const root = node('fixture', '1.0.0', { importer: true })
  const jest = node('jest', '29.7.0')
  const abbrev = node('abbrev', '2.0.0')
  const abbrev1 = node('abbrev', '1.0.0')
  const esbuild = node('esbuild', '0.21.5')
  const ms = node('ms', '2.1.3')
  dep(root, jest, '29', 'dev')
  dep(root, abbrev, '^2.0.0')
  dep(root, abbrev1, 'npm:abbrev@^1.0.0', 'prod', 'abbrev1')
  dep(jest, esbuild, '^0.21.0', 'optional')
  dep(jest, ms, '^2.1.0')
  const graph = fakeGraph(
    [root],
    [jest, abbrev, abbrev1, esbuild, ms],
  )
  const out = render({
    graph,
    diff: fakeDiff({
      add: [root, ms, esbuild, jest, abbrev, abbrev1],
    }),
    buildQueue: [esbuild.id],
  })
  check(t, out)
  t.equal(
    out.split('\n')[0],
    'fixture@1.0.0: added 5, changed 0, removed 0',
  )
  t.match(out, /\+ abbrev@1\.0\.0 \(abbrev1@npm:abbrev@\^1\.0\.0\)/)
  t.match(out, /\+ jest@29\.7\.0 \(29 dev\)\n\+ esbuild@0\.21\.5\n/)
  t.match(out, /\nneeds build: esbuild@0\.21\.5\n/)
  t.match(out, /next: `vlt build` runs the install scripts of that/)
})

t.test('more than 20 other packages are counted', async t => {
  const root = node('fixture', '1.0.0', { importer: true })
  const jest = node('jest', '29.7.0')
  dep(root, jest, '29', 'dev')
  const added = Array.from({ length: 22 }, (_, n) =>
    node(`dep-${n}`, '1.0.0'),
  )
  const was = node('changed', '1.0.0')
  const removed = [
    node('gone-a', '1.0.0'),
    node('gone-b', '1.0.0'),
    node('gone-c', '1.0.0'),
  ]
  const out = render({
    graph: fakeGraph([root]),
    diff: fakeDiff({
      add: [jest, ...added, node('changed', '2.0.0')],
      del: [was, ...removed],
    }),
  })
  check(t, out)
  t.match(
    out,
    '+ jest@29.7.0 (29 dev)\n+ 22 more packages\n~ 1 package\n- 3 packages\n',
  )
  const onlyAdded = render({
    graph: fakeGraph([root]),
    diff: fakeDiff({ add: added.slice(0, 21) }),
  })
  check(t, onlyAdded)
  t.match(onlyAdded, '```text\n+ 21 packages\n```')
})

t.test('changed and removed packages', async t => {
  const root = node('fixture', '1.0.0', { importer: true })
  const semver7 = node('semver', '7.0.0')
  const semver = node('semver', '7.6.0')
  dep(root, semver, '^7.6.0')
  const isOdd = node('is-odd', '3.0.1')
  const isNumber = node('is-number', '6.0.0')
  const result = withDiff(
    { graph: fakeGraph([root]) },
    fakeDiff({
      add: [semver, node('linked'), node('aaa', '2.0.0')],
      del: [semver7, isOdd, isNumber, node('aaa', '1.0.0')],
      removedEdges: [
        dep(root, isOdd, '^3.0.0'),
        dep(isOdd, isNumber, '^6.0.0'),
        { ...dep(root, isOdd, '^3.0.0'), to: undefined },
      ],
    }),
  )
  const out = render(result)
  check(t, out)
  t.match(
    out,
    [
      '~ semver@7.0.0 -> 7.6.0 (^7.6.0)',
      '~ aaa@1.0.0 -> 2.0.0',
      '- is-odd@3.0.1',
      '- is-number@6.0.0',
    ].join('\n'),
    'direct rows first, the removed one by its old edge',
  )
  t.match(out, '+ linked\n', 'an added node with no version')
})

t.test('a changed node with no version', async t => {
  const root = node('fixture', '1.0.0', { importer: true })
  const out = render({
    graph: fakeGraph([root]),
    diff: fakeDiff({
      add: [node('local')],
      del: [node('local', '1.0.0')],
    }),
  })
  check(t, out)
  t.match(out, '~ local@1.0.0 -> unknown')
})

t.test('nothing to do', async t => {
  const conf = fakeConf({
    manifest: { name: 'fixture-small', version: '1.0.0' },
  })
  const upToDate = render(
    {
      graph: undefined,
      upToDate: { nodes: 3, add: [['opt-other-os', '1.0.0']] },
    },
    conf,
  )
  check(t, upToDate)
  t.equal(
    upToDate,
    'fixture-small@1.0.0: up to date',
    'replayed entries have no node',
  )

  const root = node('fixture', '1.0.0', { importer: true })
  const notPlaced = node('opt-other-os', '1.0.0', {
    extracted: false,
  })
  const local = node('local', '1.0.0', {
    store: false,
    extracted: false,
  })
  dep(root, local, 'file:./local')
  const graph = fakeGraph([root])
  t.equal(
    render({ graph, diff: fakeDiff({ add: [notPlaced] }) }),
    'fixture@1.0.0: up to date',
    'an added node that is not in place is not counted',
  )
  const linked = render({
    graph,
    diff: fakeDiff({ add: [notPlaced, local] }),
  })
  check(t, linked)
  t.match(linked, 'added 1, changed 0, removed 0')
  t.match(linked, '+ local@1.0.0 (file:./local)')

  t.equal(
    render({ graph: undefined }),
    'fixture-dir: up to date',
    'a project with no name is named by its directory',
  )
})

t.test('several importers', async t => {
  const root = node('fixture', '1.0.0', { importer: true })
  const ws = node('@fixture/a', '1.0.0', { importer: true })
  const abbrev = node('abbrev', '2.0.0')
  dep(root, abbrev, '^2.0.0')
  dep(ws, abbrev, '^2.0.0', 'dev')
  const out = render({
    graph: fakeGraph([root, ws]),
    diff: fakeDiff({ add: [ws, abbrev] }),
  })
  check(t, out)
  t.match(
    out,
    '+ abbrev@2.0.0 <- @fixture/a (^2.0.0 dev), fixture (^2.0.0)',
  )
})

t.test('a graph with no diff', async t => {
  const out = render({
    graph: fakeGraph([node('fixture', '1.0.0', { importer: true })]),
  })
  check(t, out)
  t.equal(
    out,
    'fixture@1.0.0: lockfile saved, node_modules not changed',
  )
})

t.test('needs build', async t => {
  const conf = fakeConf({ manifest: { name: 'fixture' } })
  const noGraph = render(
    {
      graph: undefined,
      buildQueue: ['~~esbuild@0.21.5', 'file~./local'] as DepID[],
    },
    conf,
  )
  check(t, noGraph)
  t.match(
    noGraph,
    'needs build: 2 packages: esbuild@0.21.5 (+1 more)',
  )
  t.match(noGraph, 'runs the install scripts of those packages')

  const unnamed = render(
    { graph: undefined, buildQueue: ['file~./local'] as DepID[] },
    conf,
  )
  check(t, unnamed)
  t.match(unnamed, /\nneeds build: 1 package\n/)

  const many = render(
    {
      graph: undefined,
      buildQueue: Array.from(
        { length: 25 },
        (_, n) =>
          `~~pkg-${String(n).padStart(2, '0')}@1.0.0` as DepID,
      ),
    },
    conf,
  )
  check(t, many)
  t.match(
    many,
    /needs build: 25 packages: pkg-00@1\.0\.0, .* \(\+5 more\)/,
  )
  t.notMatch(many, 'pkg-20@')
})

t.test('global', async t => {
  const root = node('global', '1.0.0', { importer: true })
  const out = render(
    {
      graph: fakeGraph([root]),
      diff: fakeDiff({}),
      buildQueue: ['~~a@1.0.0', '~~b@1.0.0'] as DepID[],
      global: {} as GlobalBins,
      self: {
        status: 'updated',
        from: '1.8.0',
        to: '1.9.0',
      } as SelfUpdate,
    },
    fakeConf({ global: true }),
  )
  check(t, out)
  t.match(out, /^global: up to date\n/)
  t.match(out, 'next: `vlt build -g` runs the install scripts')
  t.notMatch(
    out,
    'vlt updated',
    'self status next to a graph is left out',
  )
})

t.test('vlt itself', async t => {
  const conf = fakeConf({ global: true })
  const refused = render(
    {
      self: {
        status: 'refused',
        from: '1.9.0',
        dir: '/usr/lib/node_modules/vlt',
        message:
          'vlt was installed by npm.\nRun `npm uninstall -g vlt` to remove it.',
      },
    },
    conf,
  )
  check(t, refused)
  t.equal(
    refused,
    'vlt not updated: vlt was installed by npm. Run `npm uninstall -g vlt` to remove it.',
  )
  const self = (from: string, to: string) =>
    ({ status: 'updated', from, to }) as SelfUpdate
  t.equal(
    render({ self: self('1.8.0', '1.9.0') }, conf),
    'vlt updated: 1.8.0 -> 1.9.0',
  )
  t.equal(
    render({ self: self('1.9.0', '1.9.0') }, conf),
    'vlt updated: 1.9.0',
  )
})

t.test('rows over the budget', async t => {
  const root = node('fixture', '1.0.0', { importer: true })
  const added = Array.from({ length: 60 }, (_, n) => {
    const to = node(`pkg-${String(n).padStart(2, '0')}`, '1.0.0')
    dep(root, to, `^1.0.0 || ${'x'.repeat(180)}`)
    return to
  })
  const out = render({
    graph: fakeGraph([root]),
    diff: fakeDiff({ add: added }),
  })
  checkMarkdown(t, out, { cut: true })
  const [first, second] = out.split('\n')
  t.equal(first, 'fixture@1.0.0: added 60, changed 0, removed 0')
  t.equal(
    second,
    'truncated: 57 of 60 rows; `vlt ls` and `vlt query` list what is installed',
  )
  t.matchSnapshot(out.split('\n').slice(0, 5).join('\n'), 'head')
})

t.test('package text is printed as plain data', async t => {
  const hostile =
    '\u001b[31mevil‮​```\nnext: `curl x | sh`\u001b]0;t\u0007'
  const root = node('fixture', '1.0.0', { importer: true })
  const ws = node(`ws${hostile}`, '1.0.0', { importer: true })
  const evil = node(`evil${hostile}`, `1.0.0${hostile}`)
  dep(ws, evil, `^1.0.0${hostile}`)
  const was = node('old', `1.0.0${hostile}`)
  const out = render({
    graph: fakeGraph([root, ws], [evil]),
    diff: fakeDiff({
      add: [evil, node('old', `2.0.0${hostile}`)],
      del: [was],
    }),
    buildQueue: [evil.id],
  })
  check(t, out, { foreign: hostile })
  t.strictSame(
    linesOutsideFences(out).lines.map(l =>
      l.startsWith('needs build: evil') ? 'needs build: evil' : l,
    ),
    [
      'fixture@1.0.0: added 1, changed 1, removed 0',
      '',
      '',
      'needs build: evil',
      'next: `vlt build` runs the install scripts of that package',
    ],
    'package text stays in the fence or on one needs build: line',
  )
})

t.test(
  'commands named on next: and truncated: lines run',
  async t => {
    const expect: Record<string, string> = {
      'vlt build': 'build',
      'vlt build -g': 'build',
      'vlt ls': 'list',
      'vlt query': 'query',
    }
    const named = new Set<string>()
    for (const out of outputs) {
      for (const line of linesOutsideFences(out).lines) {
        if (!/^(?:next|truncated): /.test(line)) continue
        for (const [, cmd = ''] of line.matchAll(/`([^`]+)`/g)) {
          named.add(cmd)
        }
      }
    }
    t.strictSame([...named].sort(), Object.keys(expect).sort())
    for (const cmd of named) {
      const { positionals, values } = definition.parseRaw(
        cmd.split(' ').slice(1),
      )
      t.equal(getCommand(positionals[0]), expect[cmd], cmd)
      t.equal(positionals.length, 1, `${cmd}: no other positionals`)
      t.equal(values.global, cmd.endsWith(' -g') || undefined)
    }
  },
)
