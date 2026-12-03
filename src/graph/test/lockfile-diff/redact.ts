import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import { redactResult } from '../../src/lockfile-diff/redact.ts'

const tarball = 'https://u:p@h.example/x.tgz'
const remote = joinDepIDTuple(['remote', tarball])
const git = joinDepIDTuple([
  'git',
  'git+https://u:p@github.com/a/b.git',
  'main',
])
const registry = joinDepIDTuple([
  'registry',
  'https://u:p@r.example/',
  'foo@1.0.0',
])

t.test('urls', async t => {
  t.equal(redactResult(tarball), 'https://***@h.example/x.tgz')
  t.equal(
    redactResult(`npm:foo@${tarball}`),
    'npm:foo@https://***@h.example/x.tgz',
    'inside a word',
  )
  t.equal(
    redactResult('https://h.example/x.tgz?token=abc&b=1#frag'),
    'https://h.example/x.tgz?token=***&b=***#frag',
  )
  t.equal(
    redactResult('["https://h.example/a&b=c?k=v","x"]'),
    '["https://h.example/a&b=c?k=***","x"]',
    'only the query, up to the end of the url',
  )
  t.equal(
    redactResult('https://u:p@h.example:99999/x'),
    'https://***@h.example:99999/x',
    'a url that does not parse',
  )
  t.equal(
    redactResult(
      'https://h.example/proxy/https://u:p@r.example/x.tgz',
    ),
    'https://h.example/proxy/https://***@r.example/x.tgz',
    'a url inside a url',
  )
  t.equal(
    redactResult('https://h1.example/x,https://u:p@h2.example/y'),
    'https://h1.example/x,https://***@h2.example/y',
    'a url right after another',
  )
  t.equal(
    redactResult('npm:foo@https://u:p^a"ss@h.example/x.tgz'),
    'npm:foo@https://***@h.example/x.tgz',
    'a password with characters that end a url',
  )
})

t.test('ids', async t => {
  t.equal(
    redactResult(remote),
    joinDepIDTuple(['remote', 'https://***@h.example/x.tgz']),
  )
  t.equal(
    redactResult(git),
    joinDepIDTuple([
      'git',
      'git+https://***@github.com/a/b.git',
      'main',
    ]),
  )
  t.equal(
    redactResult(`${registry} slot 3`),
    `${joinDepIDTuple(['registry', 'https://***@r.example/', 'foo@1.0.0'])} slot 3`,
  )
  t.equal(
    redactResult(`prod ${tarball} ${remote}`),
    `prod https://***@h.example/x.tgz ${joinDepIDTuple([
      'remote',
      'https://***@h.example/x.tgz',
    ])}`,
    'an edge value',
  )
  t.equal(
    redactResult(
      joinDepIDTuple([
        'remote',
        'https://h.example/proxy/https://u:p@r.example/x.tgz',
      ]),
    ),
    joinDepIDTuple([
      'remote',
      'https://h.example/proxy/https://***@r.example/x.tgz',
    ]),
    'a url inside a url',
  )
  t.equal(
    redactResult(`./node_modules/.vlt/${remote}/node_modules/x`),
    `./node_modules/.vlt/${joinDepIDTuple([
      'remote',
      'https://***@h.example/x.tgz',
    ])}/node_modules/x`,
    'inside a path',
  )
  t.equal(
    redactResult(
      joinDepIDTuple(['remote', 'https://u:p^a"ss@h.example/x.tgz']),
    ),
    joinDepIDTuple(['remote', 'https://***@h.example/x.tgz']),
    'a password with characters that end a url',
  )
})

t.test('unchanged', async t => {
  for (const s of [
    '@scope/pkg@1.0.0',
    'no url here',
    joinDepIDTuple(['registry', 'https://r.example/', 'foo@1.0.0']),
    'not_c++an id',
  ]) {
    t.equal(redactResult(s), s)
  }
})

t.test('in place, and twice', async t => {
  const value = {
    n: 1,
    none: null,
    list: [tarball, 2, [remote], { deep: `x ${tarball}` }],
  }
  const result = redactResult(value)
  t.equal(result, value)
  const expected = {
    n: 1,
    none: null,
    list: [
      'https://***@h.example/x.tgz',
      2,
      [joinDepIDTuple(['remote', 'https://***@h.example/x.tgz'])],
      { deep: 'x https://***@h.example/x.tgz' },
    ],
  }
  t.strictSame(value, expected)
  t.strictSame(redactResult(structuredClone(value)), expected)
})
