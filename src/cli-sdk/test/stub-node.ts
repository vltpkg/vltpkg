import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import { Spec } from '@vltpkg/spec'
import {
  createStubNode,
  createStubVersion,
} from '../src/stub-node.ts'
import type { NodeLike } from '@vltpkg/types'

const options = {
  registry: 'https://registry.npmjs.org/',
  registries: { mirror: 'https://mirror.example/' },
}

t.test('createStubNode', async t => {
  const stub = createStubNode(
    Spec.parse('lodash', '^4.0.0', options),
    'lodash',
    '4.18.1',
    options,
  )
  t.match(stub, {
    id: /lodash@4\.18\.1$/,
    name: 'lodash',
    version: '4.18.1',
    importer: false,
    options,
  })
})

t.test(
  'createStubVersion keeps the registry of the node',
  async t => {
    const node = {
      id: joinDepIDTuple(['registry', 'mirror', '@scope/pkg@1.0.0']),
      name: '@scope/pkg',
      options,
    } as unknown as NodeLike & { name: string }
    const stub = createStubVersion(node, '1.2.3')
    t.equal(
      stub.id,
      joinDepIDTuple(['registry', 'mirror', '@scope/pkg@1.2.3']),
    )
    t.equal(stub.name, '@scope/pkg')
    t.equal(stub.version, '1.2.3')
    t.equal(stub.options, options)
  },
)
