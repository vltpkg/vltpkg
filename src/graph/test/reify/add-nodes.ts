import { joinDepIDTuple } from '@vltpkg/dep-id'
import type { PackageInfoClient } from '@vltpkg/package-info'
import type { RollbackRemove } from '@vltpkg/rollback-remove'
import { getOptions, Spec } from '@vltpkg/spec'
import { resolve } from 'node:path'
import { PathScurry } from 'path-scurry'
import t from 'tap'
import type { Diff } from '../../src/diff.ts'

import { addNodes } from '../../src/reify/add-nodes.ts'

const removed: string[] = []
const mockRemover = {
  rm: async (path: string) => removed.push(path),
} as unknown as RollbackRemove

const extracted: [Spec, string][] = []
const mockPackageInfo = {
  extract: async (spec: Spec, target: string) => {
    if (spec.name === 'failer') {
      throw new Error('failer fails to extract')
    }
    extracted.push([spec, target])
    return {
      integrity:
        'sha512-00000000000000000000000000000000000000000000000000000000000000000000000000000000000000==',
      resolved: 'https://example.com/remote-pkg-1.0.0.tgz',
    }
  },
} as unknown as PackageInfoClient

const inVltStoreFalse = () => false
const inVltStoreTrue = () => true

const isOptionalFalse = () => false
const isOptionalTrue = () => true

const node = (props: Record<string, any>) => ({
  edgesIn: new Set(),
  ...props,
  resolvedLocation: (scurry: PathScurry) =>
    scurry.cwd.resolve(props.location).fullpath(),
})

const configData = {
  registry: 'https://registry.npmjs.org/',
  // pin the `npm` alias to npmjs, not the built-in public mirror, so the
  // default registry DepID hydrates back to the `npm` alias name
  registries: { npm: 'https://registry.npmjs.org/' },
}

const specOptions = getOptions(configData)

const diff = {
  to: {
    removeNode: () => {},
  },
  nodes: {
    delete: new Set<any>([]),
    add: new Set([
      // not in vlt store
      {
        name: 'name',
        inVltStore: inVltStoreFalse,
        isOptional: isOptionalFalse,
      },
      // this one gets added
      node({
        id: joinDepIDTuple(['registry', '', 'foo@1.2.3']),
        inVltStore: inVltStoreTrue,
        location:
          './node_modules/.vlt/' +
          joinDepIDTuple(['registry', '', 'foo@1.2.3']) +
          '/node_modules/foo',
        name: 'foo',
        isOptional: isOptionalFalse,
      }),
      // this one too, but has a manifest
      node({
        id: joinDepIDTuple(['registry', '', 'bar@1.2.3']),
        inVltStore: inVltStoreTrue,
        location:
          './node_modules/.vlt/' +
          joinDepIDTuple(['registry', '', 'bar@1.2.3']) +
          '/node_modules/bar',
        name: 'bar',
        manifest: { name: 'bar', version: '1.2.3' },
        isOptional: isOptionalFalse,
      }),
      // this one fails, but it's optional, so it's fine
      node({
        id: joinDepIDTuple(['registry', '', 'failer@1.2.3']),
        inVltStore: inVltStoreTrue,
        location:
          './node_modules/.vlt/' +
          joinDepIDTuple(['registry', '', 'failer@1.2.3']) +
          '/node_modules/failer',
        name: 'failer',
        manifest: { name: 'failer', version: '1.2.3' },
        isOptional: isOptionalTrue,
        edgesIn: new Set(),
      }),
      // this one is incompatible and it's optional, so skip it
      node({
        id: joinDepIDTuple([
          'registry',
          '',
          'optional-incompatible@1.2.3',
        ]),
        inVltStore: inVltStoreTrue,
        location:
          './node_modules/.vlt/' +
          joinDepIDTuple([
            'registry',
            '',
            'optional-incompatible@1.2.3',
          ]) +
          '/node_modules/optional-incompatible',
        name: 'optional-incompatible',
        manifest: {
          name: 'optional-incompatible',
          version: '1.2.3',
          engines: { node: '1.x' },
        },
        isOptional: isOptionalTrue,
        edgesIn: new Set(),
      }),
      // this one is deprecated and it's optional, so skip it
      node({
        id: joinDepIDTuple([
          'registry',
          '',
          'optional-deprecated@1.2.3',
        ]),
        inVltStore: inVltStoreTrue,
        location:
          './node_modules/.vlt/' +
          joinDepIDTuple([
            'registry',
            '',
            'optional-deprecated@1.2.3',
          ]) +
          '/node_modules/optional-deprecated',
        name: 'optional-deprecated',
        manifest: {
          name: 'optional-deprecated',
          version: '1.2.3',
          deprecated: 'do not use this',
        },
        isOptional: isOptionalTrue,
        edgesIn: new Set(),
      }),
      // this one is already extracted, so skip it
      node({
        id: joinDepIDTuple([
          'registry',
          '',
          'already-extracted@1.2.3',
        ]),
        inVltStore: inVltStoreTrue,
        location:
          './node_modules/.vlt/' +
          joinDepIDTuple([
            'registry',
            '',
            'already-extracted@1.2.3',
          ]) +
          '/node_modules/already-extracted',
        name: 'already-extracted',
        manifest: {
          name: 'already-extracted',
          version: '1.2.3',
        },
        isOptional: isOptionalFalse,
        extracted: true,
      }),
    ]),
  },
} as unknown as Diff

// existing targets get moved away first
const target = (name: string) => ({
  [joinDepIDTuple(['registry', '', `${name}@1.2.3`])]: {
    node_modules: { [name]: {} },
  },
})
const scurry = new PathScurry(
  t.testdir({
    node_modules: {
      '.vlt': {
        ...target('foo'),
        ...target('bar'),
        ...target('failer'),
        ...target('already-extracted'),
      },
    },
  }),
)

await Promise.all(
  addNodes(
    diff,
    scurry,
    mockRemover,
    getOptions(configData),
    mockPackageInfo,
  ).map(x => x()),
)

t.notMatch(
  diff.nodes.add,
  new Set([{ id: joinDepIDTuple(['registry', '', 'failer@1.2.3']) }]),
  'failer was removed',
)
t.match(
  diff.nodes.delete,
  new Set([{ id: joinDepIDTuple(['registry', '', 'failer@1.2.3']) }]),
  'failer scheduled for deletion',
)

t.strictSame(removed, [
  resolve(
    t.testdirName,
    'node_modules/.vlt/' +
      joinDepIDTuple(['registry', '', 'foo@1.2.3']) +
      '/node_modules/foo',
  ),
  resolve(
    t.testdirName,
    'node_modules/.vlt/' +
      joinDepIDTuple(['registry', '', 'bar@1.2.3']) +
      '/node_modules/bar',
  ),
  resolve(
    t.testdirName,
    'node_modules/.vlt/' +
      joinDepIDTuple(['registry', '', 'failer@1.2.3']) +
      '/node_modules/failer',
  ),
])

// verify that already-extracted node was not removed or extracted
t.notMatch(
  removed,
  [
    resolve(
      t.testdirName,
      'node_modules/.vlt/' +
        joinDepIDTuple(['registry', '', 'already-extracted@1.2.3']) +
        '/node_modules/already-extracted',
    ),
  ],
  'already-extracted node should not be removed',
)

t.strictSame(
  extracted,
  [
    [
      Spec.parse('foo', '1.2.3', specOptions),
      resolve(
        t.testdirName,
        'node_modules/.vlt/' +
          joinDepIDTuple(['registry', '', 'foo@1.2.3']) +
          '/node_modules/foo',
      ),
    ],
    [
      Spec.parse('bar', '1.2.3', specOptions),
      resolve(
        t.testdirName,
        'node_modules/.vlt/' +
          joinDepIDTuple(['registry', '', 'bar@1.2.3']) +
          '/node_modules/bar',
      ),
    ],
  ],
  'already-extracted node should not be in extracted list',
)

t.test('fresh only without a store dir', async t => {
  const fresh: unknown[] = []
  const { addNodes } = await t.mockImport<
    typeof import('../../src/reify/add-nodes.ts')
  >('../../src/reify/add-nodes.ts', {
    '../../src/reify/extract-node.ts': {
      extractNode: async (...args: unknown[]) => {
        fresh.push(args.at(-1))
      },
    },
  })
  const dir = t.testdir({
    empty: {},
    store: { node_modules: { '.vlt': {} } },
  })
  for (const name of ['empty', 'store']) {
    const diff = {
      nodes: { add: new Set([{ inVltStore: inVltStoreTrue }]) },
    } as unknown as Diff
    await Promise.all(
      addNodes(
        diff,
        new PathScurry(resolve(dir, name)),
        mockRemover,
        specOptions,
        mockPackageInfo,
      ).map(x => x()),
    )
  }
  t.strictSame(fresh, [true, false])
})
