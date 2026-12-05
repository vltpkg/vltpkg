import t from 'tap'
import { Spec } from '@vltpkg/spec'
import { createStubNode } from '../src/stub-node.ts'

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
