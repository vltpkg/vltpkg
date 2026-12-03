import type { Diff } from '@vltpkg/graph'
import t from 'tap'
import {
  diffOf,
  installSummary,
  withDiff,
} from '../../../src/commands/install/summary.ts'

const mockNode = (
  name: string,
  version: string,
  importer = false,
) => ({
  id: `~~${name}@${version}`,
  name,
  version,
  importer,
})
type MockNode = ReturnType<typeof mockNode>

// the lists, as the json view prints them
const lists = (i: Parameters<typeof installSummary>[0]) => {
  const { add, change, remove } = installSummary(i)
  return { add, change, remove }
}

const mockFrom = (...ids: string[]) => ({
  nodes: new Map(ids.map(id => [id, true])),
})

const mockDiff = (
  add: MockNode[],
  del: MockNode[],
  from?: ReturnType<typeof mockFrom>,
) =>
  ({
    nodes: { add: new Set(add), delete: new Set(del) },
    ...(from ? { from } : null),
  }) as unknown as Diff

t.test('no diff and no upToDate', async t => {
  t.strictSame(lists({}), {
    add: [],
    change: [],
    remove: [],
  })
})

t.test('upToDate entries come first', async t => {
  t.strictSame(
    lists({
      upToDate: { nodes: 3, add: [['gone', '1.0.0'], ['git-opt']] },
      diff: mockDiff([mockNode('new', '2.0.0')], []),
    }),
    {
      add: [
        { name: 'gone', version: '1.0.0' },
        { name: 'git-opt', version: undefined },
        { name: 'new', version: '2.0.0' },
      ],
      change: [],
      remove: [],
    },
  )
})

t.test('add, change and remove', async t => {
  const oldDep = mockNode('dep', '1.0.0')
  const gone = mockNode('gone', '1.0.0')
  t.strictSame(
    lists({
      diff: mockDiff(
        [mockNode('added', '1.0.0'), mockNode('dep', '2.0.0')],
        [oldDep, gone],
        mockFrom(oldDep.id, gone.id),
      ),
    }),
    {
      add: [{ name: 'added', version: '1.0.0' }],
      change: [{ name: 'dep', from: '1.0.0', to: '2.0.0' }],
      remove: [{ name: 'gone', version: '1.0.0' }],
    },
  )
})

t.test('importers are skipped', async t => {
  const root = mockNode('root', '1.0.0', true)
  t.strictSame(
    lists({
      diff: mockDiff(
        [mockNode('root', '2.0.0', true)],
        [root],
        mockFrom(root.id),
      ),
    }),
    { add: [], change: [], remove: [] },
  )
})

t.test('removed nodes that were never on disk', async t => {
  const onDisk = mockNode('on-disk', '1.0.0')
  const neverInstalled = mockNode('never-installed', '1.0.0')
  t.strictSame(
    lists({
      diff: mockDiff(
        [],
        [onDisk, neverInstalled],
        mockFrom(onDisk.id),
      ),
    }),
    {
      add: [],
      change: [],
      remove: [{ name: 'on-disk', version: '1.0.0' }],
    },
    'a node missing from the actual graph is left out',
  )
  t.strictSame(
    lists({ diff: mockDiff([], [neverInstalled]) }),
    {
      add: [],
      change: [],
      remove: [{ name: 'never-installed', version: '1.0.0' }],
    },
    'without an actual graph, every removed node counts',
  )
})

t.test('nodes behind add and change entries', async t => {
  const added = mockNode('added', '1.0.0')
  const changed = mockNode('dep', '2.0.0')
  const oldDep = mockNode('dep', '1.0.0')
  const { add, change, nodes } = installSummary({
    upToDate: { nodes: 1, add: [['replayed', '1.0.0']] },
    diff: mockDiff([added, changed], [oldDep], mockFrom(oldDep.id)),
  })
  t.equal(nodes.get(add[0] as object), undefined, 'replayed: no node')
  t.equal(nodes.get(add[1] as object), added)
  t.equal(nodes.get(change[0] as object), changed)
  t.equal(nodes.size, 2)
})

t.test('withDiff and diffOf', async t => {
  const diff = mockDiff([], [])
  const result = { graph: undefined }
  t.equal(withDiff(result, diff), result, 'the same object')
  t.equal(diffOf(result), diff)
  t.strictSame(Object.keys(result), ['graph'], 'no key added')
  const none = {}
  t.equal(withDiff(none, undefined), none)
  t.equal(diffOf(none), undefined, 'nothing kept for no diff')
})
