import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import { createStubVersion } from '../src/stub-version.ts'
import type { NodeLike } from '@vltpkg/types'

const options = {
  registry: 'https://registry.npmjs.org/',
  registries: { mirror: 'https://mirror.example/' },
}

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
