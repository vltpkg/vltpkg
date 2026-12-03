import type { Diff } from '@vltpkg/graph'
import t from 'tap'
import { installSummary } from '../../../src/commands/install/summary.ts'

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
  t.strictSame(installSummary({}), {
    add: [],
    change: [],
    remove: [],
  })
})

t.test('upToDate entries come first', async t => {
  t.strictSame(
    installSummary({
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
    installSummary({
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
    installSummary({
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
    installSummary({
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
    installSummary({ diff: mockDiff([], [neverInstalled]) }),
    {
      add: [],
      change: [],
      remove: [{ name: 'never-installed', version: '1.0.0' }],
    },
    'without an actual graph, every removed node counts',
  )
})
