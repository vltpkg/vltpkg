import { Range } from '@vltpkg/semver'
import type { InspectOptions } from 'node:util'
import { inspect } from 'node:util'
import t from 'tap'
import type { Scope, SpecOptions } from '../src/browser.ts'
import {
  kCustomInspect,
  getOptions,
  Spec,
  isSpec,
  currentDefaultRegistryName,
  builtinProtocols,
} from '../src/browser.ts'

// the built-in `npm` alias is vlt's public npm mirror; most of these
// cases predate that, so keep exercising them against the npm registry
// by configuring both the scalar registry and the `npm` alias.
const defaultOptions = {
  registry: 'https://registry.npmjs.org/',
  registries: { npm: 'https://registry.npmjs.org/' },
}

Object.assign(Spec.prototype, {
  [kCustomInspect](
    _depth?: number,
    options?: InspectOptions,
  ): string {
    const str = inspect(
      Object.fromEntries(
        Object.entries(this).filter(([k, v]) => {
          return k !== 'options' && v !== undefined
        }),
      ),
      options,
    )
    return `@vltpkg/spec.Spec ${str}`
  },
})

t.strictSame(Spec.parseGitSelector(''), [{}])

t.compareOptions = { sort: false }
const formatSnapshot = (obj: any): any =>
  !obj ? obj
  : obj instanceof Range ? `SemVer Range '${obj}'`
  : Array.isArray(obj) ? obj.map(o => formatSnapshot(o))
  : typeof obj === 'object' ?
    Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [k, formatSnapshot(v)]),
    )
  : obj
t.formatSnapshot = formatSnapshot

t.test('basic parsing tests', t => {
  // make sure we're in non-TTY mode, in case this test is run directly
  t.intercept(process.stdout, 'isTTY', { value: false })
  t.intercept(process.stderr, 'isTTY', { value: false })
  const specs = [
    'foo',
    'foo@1.2',
    'foo@~1.2',
    '@foo/bar@*',
    '@foo/bar@',
    '@foo/bar@baz',
    'x@f fo o al/ a d s ;f',
    'foo@1.2.3',
    'foo@=v1.2.3',
    'foo@npm:bar@',
    'x@git+ssh://git@notgithub.com/user/foo#1.2.3',
    'x@git+ssh://git@notgithub.com/user/foo',
    'x@git+ssh://git@notgithub.com:user/foo',
    'x@git+ssh://mydomain.com:foo',
    'x@git+ssh://git@notgithub.com:user/foo#1.2.3',
    'x@git+ssh://mydomain.com:foo#1.2.3',
    'x@git+ssh://mydomain.com:foo/bar#1.2.3',
    'x@git+ssh://mydomain.com:1234#1.2.3',
    'x@git+ssh://mydomain.com:1234/hey#1.2.3',
    'x@git+ssh://mydomain.com:1234/hey',
    'x@git+ssh://username:password@mydomain.com:1234/hey#1.2.3',
    'x@git+ssh://git@github.com/user/foo#1.2.3',
    'x@git+ssh://git@notgithub.com/user/foo#semver:^1.2.3',
    'x@git+ssh://git@notgithub.com:user/foo#semver:^1.2.3',
    'x@git+ssh://git@github.com/user/foo#semver:^1.2.3',
    'x@git+ssh://git@github.com:user/foo#semver:^1.2.3',
    'x@user/foo#semver:^1.2.3',
    'x@user/foo#path:dist',
    'x@user/foo#1234::path:dist',
    'x@user/foo#notimplemented:value',
    'x@git+file://path/to/repo#1.2.3',
    'x@git://notgithub.com/user/foo',
    '@foo/bar@git+ssh://notgithub.com/user/foo',
    'x@git@npm:not-git',
    'x@not-git@hostname.com:some/repo',
    'x@./foo',
    'x@foo/bar/baz',
    'x@/path/to/foo',
    'x@/path/to/foo.tar',
    'x@/path/to/foo.tgz',
    'x@file:path/to/foo',
    'x@file:path/to/foo.tar.gz',
    'x@file:~/path/to/foo',
    'x@file:/~/path/to/foo',
    'x@file://~/path/to/foo',
    'x@file:///~/path/to/foo',
    'x@file:/.path/to/foo',
    'x@file:./path/to/foo',
    'x@file:/./path/to/foo',
    'x@file://./path/to/foo',
    'x@file:../path/to/foo',
    'x@file:/../path/to/foo',
    'x@file://../path/to/foo',
    'x@file:///path/to/foo',
    'x@file:/path/to/foo',
    'x@file:////path/to/foo',
    'x@file:',
    'x@file:/.',
    'x@file://',
    'x@file://.',
    'x@file:/..',
    'x@file://..',
    'x@http://insecure.com/foo.tgz',
    'x@https://server.com/foo.tgz',
    'foo@latest',
    'foo@',
    'foo@ 1.2 ',
    'foo@ 1.2.3 ',
    'foo@1.2.3 ',
    'foo@ 1.2.3',
    'x@user/foo-js',
    'x@user/foo-js#bar/baz',
    'x@user..blerg--/..foo-js# . . . . . some . tags / / /',
    'x@user/foo-js#bar/baz/bin',
    'foo@user/foo-js',
    'x@github:user/foo-js',
    'x@git+ssh://git@github.com:user/foo#1.2.3',
    'x@git://github.com/user/foo',
    'x@https://github.com/user/foo.git',
    '@foo/bar@git+ssh://github.com/user/foo',
    'foo@bar/foo',
    'x@git@github.com:12345/foo',
    'x@bitbucket:user/foo-js',
    'x@bitbucket:user/foo-js#bar/baz',
    'x@bitbucket:user..blerg--/..foo-js# . . . . . some . tags / / /',
    'x@bitbucket:user/foo-js#bar/baz/bin',
    'foo@bitbucket:user/foo-js',
    'x@git+ssh://git@bitbucket.org/user/foo#1.2.3',
    'x@https://bitbucket.org/user/foo.git',
    '@foo/bar@git+ssh://bitbucket.org/user/foo',
    'x@gitlab:user/foo-js',
    'x@gitlab:user/foo-js#bar/baz',
    'x@gitlab:user..blerg--/..foo-js# . . . . . some . tags / / /',
    'x@gitlab:user/foo-js#bar/baz/bin',
    'foo@gitlab:user/foo-js',
    'x@git+ssh://git@gitlab.com/user/foo#1.2.3',
    'x@https://gitlab.com/user/foo.git',
    '@foo/bar@git+ssh://gitlab.com/user/foo',
    'x@npm:y@npm:z@github:a/x#branch',
    'x@registry:https://example.com/npm#@org/pkg@latest',
    'x@npm:foo@npm:bar@npm:baz@1',
    'x@workspace:',
    'x@workspace:*',
    'x@workspace:~',
    'x@workspace:^',
    'x@workspace:1.x',
    'x@workspace:y@',
    'x@workspace:y@*',
    'x@workspace:y@~',
    'x@workspace:y@^',
    'x@workspace:y@1.x',
    'x@workspace:@a/b@',
    '@x/y@workspace:@a/b@',
    'x@https://github.com/user/project',
    'foo@https://bitbucket.org/user/project/a/s/d/f/#semver:1.x::path:src/foo',
    '@a/b@npm:@y/z@1.2.3',
    '@luca/cases@jsr:@luca/cases@1',
    '@luca/cases@jsr:1',
    '@luca/cases@jsr:@luca/cases',
    '@luca/cases@jsr:',
    'cases@jsr:@luca/cases',
    'cases@jsr:@luca/cases@1',
    '@other/xyz@jsr:@luca/cases',
    '@other/xyz@jsr:@luca/cases@1',
    // little bit confusing, but worth testing
    'foo@npm:@luca/cases@jsr:1',
    // GitHub registry support
    'gh:@octocat/hello-world@1.0.0',
    'foo@gh:@org/bar@1.0.0',
  ]

  t.plan(specs.length)
  for (const v of specs) {
    t.test(v, t => {
      const s = Spec.parse(v, defaultOptions)
      t.matchSnapshot(inspect(s), 'inspect default')
      t.matchSnapshot(
        inspect(s, { colors: true }),
        'inspect with color',
      )
      t.matchSnapshot(inspect(s, { depth: Infinity }), 'inspect deep')
      t.matchSnapshot(String(s), 'toString')
      t.end()
    })
  }
})

t.test('parse args', t => {
  // make sure we're in non-TTY mode, in case this test is run directly
  t.intercept(process.stdout, 'isTTY', { value: false })
  t.intercept(process.stderr, 'isTTY', { value: false })
  const specs = [
    'foo',
    'foo@1.2',
    'foo@~1.2',
    '@foo/bar',
    '@foo/bar@*',
    '@foo/bar@',
    '@foo/bar@baz',
    'x@f fo o al/ a d s ;f',
    'foo@1.2.3',
    'foo@=v1.2.3',
    'foo@npm:bar@',
    'npm:foo',
    'custom:foo',
    'custom:foo@1',
    'github:a/b',
    'github:a/b#pull/123',
    'github:a/b#pull/123/head',
    'github:a/b#pull/123/merge',
    '@a/b@bitbucket:a/b',
    'x@git+ssh://git@notgithub.com/user/foo#1.2.3',
    'x@git+ssh://git@notgithub.com/user/foo',
    'x@git+ssh://git@notgithub.com:user/foo',
    'x@git+ssh://mydomain.com:foo',
    'x@git+ssh://git@notgithub.com:user/foo#1.2.3',
    'x@git+ssh://mydomain.com:foo#1.2.3',
    'x@git+ssh://mydomain.com:foo/bar#1.2.3',
    'x@git+ssh://mydomain.com:1234#1.2.3',
    'x@git+ssh://mydomain.com:1234/hey#1.2.3',
    'x@git+ssh://mydomain.com:1234/hey',
    'x@git+ssh://username:password@mydomain.com:1234/hey#1.2.3',
    'x@git+ssh://git@github.com/user/foo#1.2.3',
    'x@git+ssh://git@notgithub.com/user/foo#semver:^1.2.3',
    'x@git+ssh://git@notgithub.com:user/foo#semver:^1.2.3',
    'x@git+ssh://git@github.com/user/foo#semver:^1.2.3',
    'x@git+ssh://git@github.com:user/foo#semver:^1.2.3',
    'git+ssh://git@notgithub.com/user/foo#1.2.3',
    'git+ssh://git@notgithub.com/user/foo',
    'git+ssh://git@notgithub.com:user/foo',
    'git+ssh://mydomain.com:foo',
    'git+ssh://git@notgithub.com:user/foo#1.2.3',
    'git+ssh://mydomain.com:foo#1.2.3',
    'git+ssh://mydomain.com:foo/bar#1.2.3',
    'git+ssh://mydomain.com:1234#1.2.3',
    'git+ssh://mydomain.com:1234/hey#1.2.3',
    'git+ssh://mydomain.com:1234/hey',
    'git+ssh://username:password@mydomain.com:1234/hey#1.2.3',
    'git+ssh://git@github.com/user/foo#1.2.3',
    'git+ssh://git@notgithub.com/user/foo#semver:^1.2.3',
    'git+ssh://git@notgithub.com:user/foo#semver:^1.2.3',
    'git+ssh://git@github.com/user/foo#semver:^1.2.3',
    'git+ssh://git@github.com:user/foo#semver:^1.2.3',
    'x@user/foo#semver:^1.2.3',
    'x@user/foo#path:dist',
    'x@user/foo#1234::path:dist',
    'x@user/foo#notimplemented:value',
    'x@git+file://path/to/repo#1.2.3',
    'x@git://notgithub.com/user/foo',
    'user/foo#semver:^1.2.3',
    'user/foo#path:dist',
    'user/foo#1234::path:dist',
    'user/foo#notimplemented:value',
    'git+file://path/to/repo#1.2.3',
    'git://notgithub.com/user/foo',
    '@foo/bar@git+ssh://notgithub.com/user/foo',
    'x@git@npm:not-git',
    'x@not-git@hostname.com:some/repo',
    'x@./foo',
    'x@foo/bar/baz',
    'x@/path/to/foo',
    'x@/path/to/foo.tar',
    'x@/path/to/foo.tgz',
    'x@file:path/to/foo',
    'x@file:path/to/foo.tar.gz',
    'x@file:~/path/to/foo',
    'x@file:/~/path/to/foo',
    'x@file://~/path/to/foo',
    'x@file:///~/path/to/foo',
    'x@file:/.path/to/foo',
    'x@file:./path/to/foo',
    'x@file:/./path/to/foo',
    'x@file://./path/to/foo',
    'x@file:../path/to/foo',
    'x@file:/../path/to/foo',
    'x@file://../path/to/foo',
    'x@file:///path/to/foo',
    'x@file:/path/to/foo',
    'x@file:////path/to/foo',
    'x@file:',
    'x@file:/.',
    'x@file://',
    'x@file://.',
    'x@file:/..',
    'x@file://..',
    './foo',
    'foo/bar/baz',
    '/path/to/foo',
    '/path/to/foo.tar',
    '/path/to/foo.tgz',
    'file:path/to/foo',
    'file:path/to/foo.tar.gz',
    'file:~/path/to/foo',
    'file:/~/path/to/foo',
    'file://~/path/to/foo',
    'file:///~/path/to/foo',
    'file:/.path/to/foo',
    'file:./path/to/foo',
    'file:/./path/to/foo',
    'file://./path/to/foo',
    'file:../path/to/foo',
    'file:/../path/to/foo',
    'file://../path/to/foo',
    'file:///path/to/foo',
    'file:/path/to/foo',
    'file:////path/to/foo',
    'file:',
    'file:/.',
    'file://',
    'file://.',
    'file:/..',
    'file://..',
    'x@http://insecure.com/foo.tgz',
    'x@https://server.com/foo.tgz',
    'foo@latest',
    'foo@',
    'foo@ 1.2 ',
    'foo@ 1.2.3 ',
    'foo@1.2.3 ',
    'foo@ 1.2.3',
    'x@user/foo-js',
    'x@user/foo-js#bar/baz',
    'x@user..blerg--/..foo-js# . . . . . some . tags / / /',
    'x@user/foo-js#bar/baz/bin',
    'foo@user/foo-js',
    'x@github:user/foo-js',
    'x@git+ssh://git@github.com:user/foo#1.2.3',
    'x@git://github.com/user/foo',
    'x@https://github.com/user/foo.git',
    '@foo/bar@git+ssh://github.com/user/foo',
    'foo@bar/foo',
    'x@git@github.com:12345/foo',
    'x@bitbucket:user/foo-js',
    'x@bitbucket:user/foo-js#bar/baz',
    'x@bitbucket:user..blerg--/..foo-js# . . . . . some . tags / / /',
    'x@bitbucket:user/foo-js#bar/baz/bin',
    'foo@bitbucket:user/foo-js',
    'x@git+ssh://git@bitbucket.org/user/foo#1.2.3',
    'x@https://bitbucket.org/user/foo.git',
    '@foo/bar@git+ssh://bitbucket.org/user/foo',
    'x@gitlab:user/foo-js',
    'x@gitlab:user/foo-js#bar/baz',
    'x@gitlab:user..blerg--/..foo-js# . . . . . some . tags / / /',
    'x@gitlab:user/foo-js#bar/baz/bin',
    'foo@gitlab:user/foo-js',
    'x@git+ssh://git@gitlab.com/user/foo#1.2.3',
    'x@https://gitlab.com/user/foo.git',
    '@foo/bar@git+ssh://gitlab.com/user/foo',
    'x@npm:y@npm:z@github:a/x#branch',
    'x@registry:https://example.com/npm#@org/pkg@latest',
    'x@npm:foo@npm:bar@npm:baz@1',
    'x@workspace:',
    'x@workspace:*',
    'x@workspace:~',
    'x@workspace:^',
    'x@workspace:1.x',
    'x@workspace:y@',
    'x@workspace:y@*',
    'x@workspace:y@~',
    'x@workspace:y@^',
    'x@workspace:y@1.x',
    'x@workspace:@a/b@',
    '@x/y@workspace:@a/b@',
    'workspace:',
    'workspace:*',
    'workspace:~',
    'workspace:^',
    'workspace:1.x',
    'workspace:y@',
    'workspace:y@*',
    'workspace:y@~',
    'workspace:y@^',
    'workspace:y@1.x',
    'workspace:@a/b@',
    'workspace:@a/b@',
    'x@https://github.com/user/project',
    'foo@https://bitbucket.org/user/project/a/s/d/f/#semver:1.x::path:src/foo',
    '@a/b@npm:@y/z@1.2.3',
    'jsr:@luca/cases@1',
    'jsr:@luca/cases',
    '@luca/cases@jsr:1',
    '@luca/cases@jsr:',
    'cases@jsr:@luca/cases@1',
    'cases@jsr:@luca/cases',
    'foo@npm:@luca/cases@jsr:1',
    // little bit confusing, but worth testing
    'npm:@luca/cases@jsr:1',
    'jsr:@luca/cases@1',
    '@luca/cases@jsr:@luca/cases@1',
    '@luca/cases@jsr:1',
    '@luca/cases@jsr:@a/b@jsr:1',
    '@luca/cases@jsr:@luca/cases@jsr:@x/y@1',
    'npm:abbrev',
    'npm:abbrev@1',
    // GitHub registry support
    'gh:@octocat/hello-world@1.0.0',
    'foo@gh:@org/bar@1.0.0',
  ]

  const specOptions: SpecOptions = {
    registry: 'https://registry.npmjs.org/',
    registries: {
      npm: 'https://registry.npmjs.org/',
      custom: 'http://example.com',
    },
  } satisfies SpecOptions

  t.plan(specs.length + 1)
  for (const v of specs) {
    t.test(v, t => {
      const s = Spec.parseArgs(v, specOptions)
      t.matchSnapshot(inspect(s), 'inspect default')
      t.end()
    })
  }

  t.test('no options', t => {
    const s = Spec.parseArgs('foo@^1.0.0')
    t.matchSnapshot(inspect(s), 'no options')
    t.end()
  })
})

t.test('default git host archives', t => {
  for (const [spec, url] of [
    [
      'github:a/b#main',
      'https://codeload.github.com/a/b/legacy.tar.gz/main',
    ],
    [
      'github:a/b#pull/1',
      'https://codeload.github.com/a/b/legacy.tar.gz/pull/1/head',
    ],
    [
      'gitlab:a/b#feat/x',
      'https://gitlab.com/api/v4/projects/a%2Fb/repository/archive.tar.gz?sha=feat/x',
    ],
    // no ref: the default branch
    [
      'github:a/b',
      'https://codeload.github.com/a/b/legacy.tar.gz/HEAD',
    ],
    ['a/b', 'https://codeload.github.com/a/b/legacy.tar.gz/HEAD'],
    [
      'gitlab:a/b',
      'https://gitlab.com/api/v4/projects/a%2Fb/repository/archive.tar.gz?sha=HEAD',
    ],
    ['bitbucket:a/b', 'https://bitbucket.org/a/b/get/HEAD.tar.gz'],
    ['gist:a', 'https://codeload.github.com/gist/a/tar.gz/HEAD'],
    // empty committish: still HEAD
    [
      'github:a/b#::foo:bar',
      'https://codeload.github.com/a/b/legacy.tar.gz/HEAD',
    ],
    ['github:a/b#::path:', undefined],
    ['github:a/b#semver:1', undefined],
    ['github:a/b#path:x', undefined],
  ] as const) {
    t.equal(Spec.parse('x', spec).remoteURL, url, spec)
  }
  const s = Spec.parse('x', 'github:a/b', {
    'git-host-archives': { github: 'https://x/$1/$2/main.tgz' },
  })
  t.equal(s.remoteURL, undefined, 'no ref, url w/o $committish')
  t.equal(s.gitCommittish, undefined, 'no committish')
  t.end()
})

t.test('git host website urls', t => {
  // a file on the host is fetched as is, not swapped for the project
  for (const url of [
    'https://github.com/a/b/archive/v1.0.0.tar.gz',
    'https://github.com/a/b/archive/refs/tags/v1.0.0.tar.gz',
    'https://github.com/a/b/tarball/v1.0.0',
    'https://github.com/a/b/releases/download/v1.0.0/b-1.0.0.tgz',
    'https://github.com/a/b/raw/main/b.tgz',
    'https://bitbucket.org/a/b/get/v1.0.0.tar.gz',
    'https://bitbucket.org/a/b/downloads/b-1.0.0.tgz',
    'https://gitlab.com/a/b/-/archive/v1.0.0/b-v1.0.0.tar.gz',
    'https://gitlab.com/a/b/c/-/archive/v1.0.0/c-v1.0.0.tar.gz',
    'https://gitlab.com/a/b/repository/archive.tar.gz?ref=v1.0.0',
    'https://gist.github.com/a/b/raw/c/b.tgz',
  ]) {
    const s = Spec.parse('x', url)
    t.equal(s.type, 'remote', url)
    t.equal(s.remoteURL, url)
    t.equal(s.bareSpec, url)
  }

  for (const [url, bareSpec] of [
    ['https://github.com/a/b/', 'github:a/b'],
    ['https://github.com/a/b#v1', 'github:a/b#v1'],
    ['https://github.com/a/b/tree', 'github:a/b'],
    ['https://github.com/a/b/tree/v1', 'github:a/b#v1'],
    ['https://github.com/a/b/tree/v1/#readme', 'github:a/b#v1'],
    ['https://github.com/a/b/tree/feat/x', 'github:a/b#feat/x'],
    // only the project loses its .git
    ['https://github.com/a/b/tree/v1.git', 'github:a/b#v1.git'],
    ['https://github.com/a/b/tree/v1.git/', 'github:a/b#v1.git'],
    ['https://github.com/a/b.git/tree/v1', 'github:a/b#v1'],
    ['https://bitbucket.org/a/b/src/main/', 'bitbucket:a/b'],
    ['https://gitlab.com/a/b.git#v1', 'gitlab:a/b#v1'],
  ] as const) {
    const s = Spec.parse('x', url)
    t.equal(s.type, 'git', url)
    t.equal(s.bareSpec, bareSpec)
  }
  t.end()
})

t.test('getOptions', t => {
  t.matchSnapshot(getOptions({}), 'should get default options')
  t.strictSame(
    getOptions({ catalog: undefined }).catalog,
    {},
    'explicit undefined catalog gets the default',
  )
  t.end()
})

t.test('getOptions memoized per options object', t => {
  const o: SpecOptions = { registries: { x: 'https://x/' } }
  t.equal(getOptions(o), getOptions(o), 'same filled object')
  t.equal(
    Spec.parse('a@1', o).options,
    Spec.parse('b@2', o).options,
    'specs share the filled options',
  )
  t.not(getOptions({}), getOptions({}), 'keyed by identity')
  t.strictSame(getOptions({}), getOptions({}))
  t.strictSame(getOptions(), getOptions({}), 'no options')
  t.not(getOptions(), getOptions(), 'no options: filled fresh')
  t.end()
})

t.test('getOptions refills a reassigned field', t => {
  const o: SpecOptions = {}
  let prev = getOptions(o)
  const fields: Required<SpecOptions> = {
    registry: 'https://r/',
    registries: { x: 'https://x/' },
    'scoped-registries': { '@s': 'https://s/' },
    'jsr-registries': { j: 'https://j/' },
    'git-hosts': { h: 'git+ssh://git@h.com:$1/$2.git' },
    'git-host-archives': { h: 'https://h.com/$1/$2/$committish' },
    'default-registry-alias': 'x',
    catalog: { a: '1' },
    catalogs: { c: { a: '2' } },
  }
  for (const [k, v] of Object.entries(fields)) {
    Object.assign(o, { [k]: v })
    const next = getOptions(o)
    t.not(next, prev, `refilled after ${k}`)
    t.match(next, { [k]: v }, `reflects ${k}`)
    t.equal(getOptions(o), next, `memoized again after ${k}`)
    prev = next
  }

  const r: SpecOptions = { registry: 'https://a/' }
  t.equal(Spec.parse('foo@1', r).registry, 'https://a/')
  r.registry = 'https://b/'
  t.equal(Spec.parse('foo@1', r).registry, 'https://b/')
  r.registry = 'https://a/'
  t.equal(Spec.parse('foo@1', r).registry, 'https://a/')
  t.end()
})

t.test('built-in npm registry', t => {
  const mirror = 'https://registry.vlt.io/upstream/npm/'
  t.equal(
    getOptions({}).registry,
    undefined,
    'getOptions does not fill in a scalar registry',
  )
  t.equal(
    getOptions({ registry: 'https://a.com/' }).registry,
    'https://a.com/',
    'an explicit registry is preserved',
  )
  t.strictSame(
    getOptions({}).registries,
    {
      gh: 'https://npm.pkg.github.com/',
      npm: mirror,
    },
    'built-in aliases: gh and the public npm mirror',
  )

  const s = Spec.parse('foo@latest', {})
  t.equal(s.type, 'registry')
  t.equal(s.registry, mirror, 'bare specs use the public mirror')

  const single = Spec.parse('foo@1.2.3', {})
  t.equal(
    single.conventionalRegistryTarball,
    `${mirror}foo/-/foo-1.2.3.tgz`,
    'tarball url guessed at the public mirror',
  )

  t.equal(
    Spec.parse('foo@npm:foo@1.2.3', {}).final.registry,
    mirror,
    'the npm: alias resolves with no configuration',
  )

  t.equal(
    Spec.parse('foo@npm:foo@1.2.3', {
      registries: { npm: 'https://registry.npmjs.org/' },
    }).final.registry,
    'https://registry.npmjs.org/',
    'a configured npm alias overrides the built-in',
  )

  t.equal(
    Spec.parse('foo@1.2.3', {
      registries: { npm: 'https://registry.npmjs.org/' },
    }).registry,
    'https://registry.npmjs.org/',
    'bare specs follow a configured npm alias',
  )

  t.equal(
    Spec.parse('foo@1.2.3', { registry: 'https://a.com/' }).registry,
    'https://a.com/',
    'a scalar registry still wins for bare specs',
  )

  t.equal(
    Spec.parse('@acme/foo@1.2.3', {
      'scoped-registries': { '@acme': 'https://acme.example.com/' },
    }).registry,
    'https://acme.example.com/',
    'scoped registries still win',
  )

  const unset = Spec.parse('foo@latest', { registries: { npm: '' } })
  t.equal(unset.registry, '', 'an emptied npm alias has no registry')
  t.equal(unset.conventionalRegistryTarball, undefined)
  t.end()
})

t.test('@jsr scope default', t => {
  const bare = Spec.parse('@jsr/std__path', '^1', {})
  t.equal(bare.registry, 'https://npm.jsr.io/', 'routed to jsr')
  t.equal(bare.scopeRegistry, 'https://npm.jsr.io/')
  t.equal(
    bare.conventionalRegistryTarball,
    undefined,
    'no tarball guess for a jsr registry',
  )

  t.equal(
    Spec.parse('@jsr/std__path', '^1', {
      'jsr-registries': { jsr: 'https://jsr.local/' },
    }).registry,
    'https://jsr.local/',
    'follows the jsr alias',
  )

  t.equal(
    Spec.parse('@jsr/std__path', '^1', {
      'jsr-registries': { jsr: 'https://jsr.local/' },
      'scoped-registries': { '@jsr': 'https://mine.local/' },
    }).registry,
    'https://mine.local/',
    'a scoped-registries entry wins',
  )

  t.equal(
    Spec.parse('@luca/cases', 'jsr:1', {}).final.registry,
    'https://npm.jsr.io/',
    'jsr: specs unchanged',
  )
  t.equal(
    Spec.parse('foo', '^1', {}).registry,
    'https://registry.vlt.io/upstream/npm/',
    'other names unaffected',
  )
  t.end()
})

t.test(
  'setting default registry does not configure the npm: alias',
  async t => {
    // with only --registry set, `npm:` still resolves through the
    // built-in public mirror, not the scalar registry.
    const s = Spec.parse('a@npm:a@1', { registry: 'https://a.com/' })
    t.matchStrict(s, {
      type: 'registry',
      spec: 'a@npm:a@1',
      name: 'a',
      bareSpec: 'npm:a@1',
      namedRegistry: 'npm',
      registry: 'https://registry.vlt.io/upstream/npm/',
    })

    // configuring the alias explicitly makes it resolve there.
    const configured = Spec.parse('a@npm:a@1', {
      registry: 'https://a.com/',
      registries: { npm: 'https://registry.npmjs.org/' },
    })
    t.matchStrict(configured, {
      type: 'registry',
      spec: 'a@npm:a@1',
      name: 'a',
      bareSpec: 'npm:a@1',
      namedRegistry: 'npm',
      registry: 'https://registry.npmjs.org/',
      subspec: {
        type: 'registry',
        spec: 'a@1',
        name: 'a',
        bareSpec: '1',
        namedRegistry: 'npm',
        registry: 'https://registry.npmjs.org/',
        registrySpec: '1',
        semver: '1',
        range: { raw: '1' },
      },
    })
  },
)

t.test(
  'currentDefaultRegistryName retrieves short name if available',
  t => {
    const options: SpecOptions = {
      registry: 'https://custom-registry.com/',
      registries: {
        npm: 'https://registry.npmjs.org',
        custom: 'https://custom-registry.com/',
      },
    }
    t.strictSame(
      currentDefaultRegistryName(
        'https://custom-registry.com/',
        options,
      ),
      'custom',
      'should find default (even when custom) registry name',
    )
    t.strictSame(
      currentDefaultRegistryName(
        'https://registry.npmjs.org',
        options,
      ),
      'npm',
      'should find any registry name',
    )
    t.notOk(
      currentDefaultRegistryName(
        'https://not-configured.example.com',
        options,
      ),
      'should return undefined for unknown registries',
    )
    t.end()
  },
)

t.test('mixing scopes and names', t => {
  const spec = '@a/b@x:@y/z@i:@j/k@1.2.3'
  const scopeRegs: [Scope, string][] = [
    ['@a', 'https://a.com/'],
    ['@y', 'https://y.com/'],
    ['@j', 'https://j.com/'],
  ]

  const scopeRegistries: Record<Scope, string> = {}

  const options: SpecOptions = {
    registries: {
      x: 'https://x.com/',
      i: 'https://i.com/',
    },
    'scoped-registries': scopeRegistries,
  }
  for (const [scope, reg] of scopeRegs) {
    scopeRegistries[scope] = reg
    // filled options are memoized per object: reassign, not mutate
    options['scoped-registries'] = { ...scopeRegistries }
    t.matchSnapshot(
      Spec.parse(spec, options)[kCustomInspect](),
      `scopes: ${Object.keys(scopeRegistries).join(', ')}`,
    )
  }

  t.end()
})

t.throws(() => Spec.parse('x@github:a/b#dead::semver:1.x'))
t.throws(() => Spec.parse('x@registry:https://a.com'))
t.throws(() => Spec.parse('x@workspace:wat'))
t.throws(() => Spec.parse('x@github:a/b#semver:invalid'))

t.test('invalid workspace specs', t => {
  const badSpecs = [
    'x@workspace:@',
    'x@workspace:@*',
    'x@workspace:@~',
    'x@workspace:@^',
    'x@workspace:*@',
    'x@workspace:~@',
    'x@workspace:^@',
    'x@workspace:@1.x',
    'x@workspace:@y',
    'x@workspace:@y@*',
    'x@workspace:@y@~',
    'x@workspace:@y@^',
    'x@workspace:@y@1.x',
    'x@workspace:@a/b',
    '@x/y@workspace:@a/b',
  ]
  for (const s of badSpecs) {
    t.throws(() => Spec.parse(s), s)
  }
  t.end()
})

t.test('get final subspec in chain', t => {
  const subby = Spec.parse('x@npm:y@npm:z@latest', defaultOptions)
  const final = subby.final
  t.not(subby, final, 'final is not the alias spec')
  t.not(subby.subspec, final, 'final is not the first alias value')
  t.equal(subby.subspec?.subspec, final, 'final is 2 levels deep')
  t.equal(final, final.final, 'final is its own finality')
  t.end()
})

t.test('simplify in the toString result', t => {
  const spec = Spec.parse(
    'x@npm:y@npm:z@npm:a@npm:b@latest',
    defaultOptions,
  )
  t.equal(spec.toString(), 'x@npm:b@latest')
  // test the memoization
  t.equal(spec.toString(), 'x@npm:b@latest')
  t.end()
})

t.test('parse argument options', t => {
  const nameAndBare = Spec.parse('foo', 'latest')
  const full = Spec.parse('foo@latest')
  t.matchOnly(full, nameAndBare)
  t.equal(full, Spec.parse(full, { registry: 'https://vlt.sh' }))
  t.end()
})

t.test('constructor argument options', t => {
  const nameAndBare = new Spec('foo', 'latest')
  const full = new Spec('foo@latest')
  t.matchOnly(full, nameAndBare)
  t.end()
})

t.test('reverse-lookup registry: specifiers if named', t => {
  // verify that it works regardless of slashiness
  const specs = [
    'x@registry:http://vlt.sh#x@latest',
    'x@registry:http://vlt.sh/#x@latest',
  ]
  const urls = ['http://vlt.sh', 'http://vlt.sh/']
  const found: Spec[] = []
  for (const s of specs) {
    for (const vlt of urls) {
      found.push(Spec.parse(s, { registries: { vlt } }))
    }
  }
  for (const spec of found) {
    t.equal(spec.namedRegistry, 'vlt')
    t.equal(spec.registry, 'http://vlt.sh/')
    t.equal(spec.options.registries.vlt, 'http://vlt.sh/')
  }
  t.matchSnapshot(found.map(s => String(s)))
  t.end()
})

t.test('registry: lookup leaves shared options alone', t => {
  const o: SpecOptions = { registries: { vlt: 'http://vlt.sh' } }
  const spec = Spec.parse('x@registry:http://vlt.sh#x@latest', o)
  t.equal(spec.namedRegistry, 'vlt')
  t.equal(spec.options.registries.vlt, 'http://vlt.sh/')
  t.equal(Spec.parse('y@vlt:y@1', o).registry, 'http://vlt.sh')
  t.equal(getOptions(o).registries.vlt, 'http://vlt.sh')
  t.end()
})

t.test('alias subspecs share options', t => {
  const o: SpecOptions = {
    registries: { npm: 'https://registry.npmjs.org/' },
  }
  const a = Spec.parse('a@npm:b@1', o)
  const c = Spec.parse('c@npm:d@2', o)
  t.equal(a.subspec?.options, c.subspec?.options)
  t.equal(a.subspec?.registry, 'https://registry.npmjs.org/')
  const gh = Spec.parse('e@gh:@x/y@1', o)
  t.equal(gh.subspec?.options.registry, 'https://npm.pkg.github.com/')
  t.not(gh.subspec?.options, a.subspec?.options)
  t.end()
})

t.test('named git host must have something after the name', t => {
  t.throws(() => Spec.parse('x', 'github:'))
  t.end()
})

t.test('invalid file: URIs', t => {
  const nogood = [
    'file://x\0y/',
    // npm incorrectly treats this as `file:///host/share`
    // `file://host/share` is `/share` on the server `host`, not
    // `/host/share` on `localhost`. Do not allow.
    'file://host/share',
    'file://~user/home',
    'file:/~user/home',
    'file:~user/home',
  ]
  for (const s of nogood) {
    t.throws(() => {
      const spec = Spec.parse('x', s)
      t.equal(spec, undefined, 'should not parse properly')
    }, `${s} should throw`)
  }

  t.end()
})

t.test('try to guess the conventional tarball URL', t => {
  const guesses: [spec: string, path?: string, r?: boolean][] = [
    ['x@1.2.3', '/x/-/x-1.2.3.tgz'],
    ['x@=1.2.3', '/x/-/x-1.2.3.tgz'],
    ['x@npm:y@2.4.5', '/y/-/y-2.4.5.tgz'],
    ['x@npm:y@=2.4.5', '/y/-/y-2.4.5.tgz'],
    ['x@npm:y@v2.4.5', '/y/-/y-2.4.5.tgz'],
    ['x@vlt:z@6.5.4', '/z/-/z-6.5.4.tgz', true],
    ['@scope/pkg@1.2.3', '/@scope/pkg/-/pkg-1.2.3.tgz'],
    ['@scope/pkg@npm:x@1.2.3', '/x/-/x-1.2.3.tgz'],
    ['@scope/pkg@vlt:x@1.2.3', '/x/-/x-1.2.3.tgz', true],

    [
      'x@registry:https://registry.npmjs.org#x@1.2.3',
      '/x/-/x-1.2.3.tgz',
    ],
    [
      'x@registry:https://registry.npmjs.org#x@=1.2.3',
      '/x/-/x-1.2.3.tgz',
    ],
    [
      'x@registry:https://registry.npmjs.org#x@npm:y@2.4.5',
      '/y/-/y-2.4.5.tgz',
    ],
    [
      'x@registry:https://registry.npmjs.org#x@npm:y@=2.4.5',
      '/y/-/y-2.4.5.tgz',
    ],
    [
      'x@registry:https://registry.npmjs.org#x@npm:y@v2.4.5',
      '/y/-/y-2.4.5.tgz',
    ],
    [
      'x@registry:https://registry.npmjs.org#x@vlt:z@6.5.4',
      '/z/-/z-6.5.4.tgz',
      true,
    ],
    [
      'x@registry:https://registry.npmjs.org#@scope/pkg@1.2.3',
      '/@scope/pkg/-/pkg-1.2.3.tgz',
    ],
    [
      'x@registry:https://registry.npmjs.org#@scope/pkg@npm:x@1.2.3',
      '/x/-/x-1.2.3.tgz',
    ],
    [
      'x@registry:https://registry.npmjs.org#@scope/pkg@vlt:x@1.2.3',
      '/x/-/x-1.2.3.tgz',
      true,
    ],

    // not guessable
    ['x@1.x'],
    ['x@>1.2.3'],
    ['x@npm:y@3.4'],
    ['x@npm:z@latest'],
  ]
  const options = {
    ...defaultOptions,
    registries: {
      npm: 'https://registry.npmjs.org/',
      vlt: 'https://registry.vlt.sh',
    },
  }
  for (const [spec, path, r] of guesses) {
    const s = Spec.parse(spec, options)
    if (path === undefined) {
      t.equal(
        s.conventionalRegistryTarball,
        undefined,
        'should not try to guess',
      )
    } else {
      const host =
        r ? 'https://registry.vlt.sh' : 'https://registry.npmjs.org'
      const expect = String(new URL(path, host))
      t.equal(s.conventionalRegistryTarball, expect)
    }
  }
  t.end()
})

t.test(
  'conventionalRegistryTarball preserves registry URL path',
  async t => {
    // when the configured registry URL includes a path component
    // (e.g. https://registry.example.com/npm/), the conventional tarball
    // URL must keep that path prefix rather than resolving against the
    // host root.
    const cases: [string, string, string][] = [
      [
        'https://registry.example.com/npm/',
        'foo',
        'https://registry.example.com/npm/foo/-/foo-1.0.0.tgz',
      ],
      [
        // missing trailing slash should still work
        'https://registry.example.com/npm',
        'foo',
        'https://registry.example.com/npm/foo/-/foo-1.0.0.tgz',
      ],
      [
        'https://registry.example.com/npm/',
        '@scope/foo',
        'https://registry.example.com/npm/@scope/foo/-/foo-1.0.0.tgz',
      ],
      [
        // root-path registry behaves the same as before
        'https://registry.npmjs.org/',
        'foo',
        'https://registry.npmjs.org/foo/-/foo-1.0.0.tgz',
      ],
    ]
    for (const [registry, name, expected] of cases) {
      const s = Spec.parse(name, '1.0.0', { registry })
      t.equal(
        s.conventionalRegistryTarball,
        expected,
        `${registry} + ${name}`,
      )
    }
    t.end()
  },
)

t.test('git path selector must be relative', async t => {
  const nogood = [
    //can't clean up absolute in browser 'git+ssh://user@host/repo#main::path:/x',
    'git+ssh://user@host/repo#main::path:../x',
    'git+ssh://user@host/repo#main::path:x/../x',
    'git+ssh://user@host/repo#main::path:x/..',
    'git+ssh://user@host/repo#main::path:..\\x',
    'git+ssh://user@host/repo#main::path:x\\..\\x',
    'git+ssh://user@host/repo#main::path:x\\..',
  ]
  for (const bad of nogood) {
    t.throws(
      // named form, since a bare URL is not a valid package name
      () => Spec.parse('x', bad),
      {
        message: 'Invalid path in git selector',
        cause: { spec: Spec },
      },
      bad,
    )
  }
})

t.test(
  'spec with registry:undefined uses the built-in npm',
  async t => {
    const s = Spec.parse('foo@1.x', { registry: undefined })
    t.equal(s.registry, 'https://registry.vlt.io/upstream/npm/')
  },
)

t.test('gh: registry support (basic functionality)', async t => {
  // Test that gh: registry is properly configured
  const spec1 = Spec.parse('test', 'gh:@octocat/hello-world@1.0.0')
  t.equal(spec1.type, 'registry', 'should be registry type')
  t.equal(spec1.namedRegistry, 'gh', 'should use gh registry')
  t.equal(
    spec1.registry,
    'https://npm.pkg.github.com/',
    'should map to GitHub registry URL',
  )
  t.equal(spec1.name, 'test', 'should preserve package name')

  const spec2 = Spec.parse(
    'hello-world',
    'gh:@octocat/hello-world@1.0.0',
  )
  t.equal(spec2.type, 'registry', 'should be registry type')
  t.equal(spec2.namedRegistry, 'gh', 'should use gh registry')
  t.equal(
    spec2.registry,
    'https://npm.pkg.github.com/',
    'should map to GitHub registry URL',
  )
  t.equal(spec2.name, 'hello-world', 'should be useable as an alias')

  // Test that it works with user-provided registries too
  const spec3 = Spec.parse('test', 'gh:@octocat/hello-world@1.0.0', {
    registries: { custom: 'https://custom.registry.com/' },
  })
  t.equal(
    spec3.registry,
    'https://npm.pkg.github.com/',
    'should still use default gh registry',
  )

  t.end()
})

t.test('gh: registry support (additional test cases)', async t => {
  // Test multiple subspecs
  const spec1 = Spec.parse(
    'test',
    'npm:foo@gh:@octocat/bar@1.0.0',
    defaultOptions,
  )
  t.equal(spec1.type, 'registry', 'should be registry type')
  t.equal(spec1.namedRegistry, 'npm', 'should use npm registry')
  t.equal(spec1.name, 'test', 'should preserve package name')

  // Add assertions on spec1.final properties
  t.equal(
    spec1.final.type,
    'registry',
    'final should be registry type',
  )
  t.equal(
    spec1.final.namedRegistry,
    'gh',
    'final should use gh registry',
  )
  t.equal(
    spec1.final.name,
    '@octocat/bar',
    'final should have correct package name',
  )
  t.equal(
    spec1.final.bareSpec,
    '1.0.0',
    'final should have correct version',
  )

  // Test parseArgs
  const spec2 = Spec.parseArgs('gh:@octocat/hello-world@1.0.0')
  t.equal(spec2.type, 'registry', 'should be registry type')
  t.equal(spec2.namedRegistry, 'gh', 'should use gh registry')
  t.equal(
    spec2.registry,
    'https://npm.pkg.github.com/',
    'should map to GitHub registry URL',
  )
  t.equal(
    spec2.name,
    '@octocat/hello-world',
    'should infer package name from subspec',
  )

  t.end()
})

t.test('catalogs', async t => {
  const catalog = { a: '1.2.3' }
  const catalogs = { x: { a: '1.2.3' }, y: { a: '2.3.4' } }
  const opts = {
    catalog,
    catalogs,
    registries: { npm: 'https://registry.npmjs.org/' },
  }

  t.match(Spec.parse('a@catalog:', opts), {
    name: 'a',
    type: 'catalog',
    catalog: '',
    subspec: {
      name: 'a',
      bareSpec: '1.2.3',
    },
  })

  t.match(Spec.parse('a@catalog:x', opts), {
    name: 'a',
    type: 'catalog',
    catalog: 'x',
    subspec: {
      name: 'a',
      bareSpec: '1.2.3',
    },
  })

  t.match(Spec.parse('b@npm:a@catalog:x', opts), {
    name: 'b',
    namedRegistry: 'npm',
    subspec: {
      name: 'a',
      type: 'catalog',
      catalog: 'x',
      subspec: {
        name: 'a',
        bareSpec: '1.2.3',
      },
    },
  })

  t.throws(() => Spec.parse('b@catalog:', opts), {
    message: 'Package "b" not found in default catalog',
    cause: {
      code: 'ECONFIG',
      spec: 'b@catalog:',
      validOptions: ['catalog:', 'catalog:x', 'catalog:y'],
      wanted: undefined,
    },
  })
  t.throws(
    () =>
      Spec.parse('a', 'catalog:', {
        catalog: undefined,
        catalogs: { x: { a: '1.2.3' } },
      }),
    {
      message: 'Default catalog not found for a@catalog:',
      cause: {
        code: 'ECONFIG',
        spec: 'a@catalog:',
        validOptions: ['catalog:x'],
        wanted: ['catalog:x'],
      },
    },
    'undefined default catalog suggests named catalogs',
  )
  t.throws(
    () =>
      Spec.parse('a', 'catalog:', {
        catalog: {},
        catalogs: { x: { a: '1.2.3' } },
      }),
    {
      message: 'Default catalog not found for a@catalog:',
      cause: {
        code: 'ECONFIG',
        spec: 'a@catalog:',
        validOptions: ['catalog:x'],
        wanted: ['catalog:x'],
      },
    },
    'empty default catalog is treated as undefined',
  )
  t.throws(
    () =>
      Spec.parse('b', 'catalog:', {
        catalog: undefined,
        catalogs: undefined,
      }),
    {
      message: 'Default catalog not found for b@catalog:',
      cause: {
        code: 'ECONFIG',
        spec: 'b@catalog:',
        validOptions: undefined,
        wanted: undefined,
      },
      name: 'Error',
    },
    'should throw proper catalog missing when no catalogs provided',
  )
  t.throws(() => Spec.parse('b@catalog:z', opts), {
    message: 'Catalog "z" not found for b@catalog:z',
    cause: {
      code: 'ECONFIG',
      spec: 'b@catalog:z',
      validOptions: ['catalog:', 'catalog:x', 'catalog:y'],
      wanted: undefined,
    },
  })
  t.throws(() => Spec.parse('a@catalog:z', opts), {
    message: 'Catalog "z" not found for a@catalog:z',
    cause: {
      code: 'ECONFIG',
      spec: 'a@catalog:z',
      validOptions: ['catalog:', 'catalog:x', 'catalog:y'],
      wanted: ['catalog:', 'catalog:x', 'catalog:y'],
    },
  })
  t.throws(
    () =>
      Spec.parse('b@catalog:x', {
        catalogs: { x: { a: '1.2.3' }, y: { b: '1' } },
      }),
    {
      message: 'Package "b" not found in catalog "x"',
      cause: {
        code: 'ECONFIG',
        spec: 'b@catalog:x',
        validOptions: ['catalog:x', 'catalog:y'],
        wanted: ['catalog:y'],
      },
    },
    'suggests catalogs defining the missing dep',
  )
  t.throws(
    () =>
      Spec.parse('a@catalog:x', {
        catalog: { a: '' },
        catalogs: { x: { b: '1' } },
      }),
    {
      message: 'Package "a" not found in catalog "x"',
      cause: {
        code: 'ECONFIG',
        spec: 'a@catalog:x',
        validOptions: ['catalog:', 'catalog:x'],
        wanted: undefined,
      },
    },
    'empty catalog entries are not suggested',
  )
  t.throws(
    () => Spec.parse('a@catalog:', { catalog: { a: '' } }),
    {
      message: 'Package "a" not found in default catalog',
      cause: {
        code: 'ECONFIG',
        spec: 'a@catalog:',
        validOptions: ['catalog:'],
        wanted: undefined,
      },
    },
    'empty catalog entry is not found',
  )
  t.throws(
    () => Spec.parse('a@catalog:constructor', { catalogs: {} }),
    {
      message:
        'Catalog "constructor" not found for a@catalog:constructor',
      cause: {
        code: 'ECONFIG',
        validOptions: undefined,
        wanted: undefined,
      },
    },
    'prototype keys are not catalog names',
  )
  t.throws(
    () => Spec.parse('constructor@catalog:', { catalog }),
    {
      message: 'Package "constructor" not found in default catalog',
      cause: {
        code: 'ECONFIG',
        validOptions: ['catalog:'],
        wanted: undefined,
      },
    },
    'prototype keys are not catalog entries',
  )
  t.throws(
    () => Spec.parse('a@catalog:', { catalog: { a: 'catalog:' } }),
    {
      message:
        'Catalog entry "a" in default catalog cannot be a catalog: spec',
      cause: {
        code: 'ECONFIG',
        spec: 'a@catalog:',
        found: 'catalog:',
      },
    },
    'catalog entries cannot point at the default catalog',
  )
  t.throws(
    () =>
      Spec.parse('a@catalog:x', {
        catalogs: { x: { a: 'catalog:y' }, y: { a: '1' } },
      }),
    {
      message:
        'Catalog entry "a" in catalog "x" cannot be a catalog: spec',
      cause: {
        code: 'ECONFIG',
        spec: 'a@catalog:x',
        found: 'catalog:y',
      },
    },
    'catalog entries cannot point at other catalogs',
  )

  t.test(
    'propagates configured registry to catalog subspec',
    async t => {
      const registry = 'https://registry.example.com/'
      const parsed = Spec.parse('a@catalog:', { ...opts, registry })
      t.equal(parsed.type, 'catalog')
      t.equal(
        parsed.subspec?.registry,
        registry,
        'subspec inherits configured registry',
      )
      t.equal(
        parsed.registry,
        registry,
        'catalog spec exposes registry from its subspec',
      )
    },
  )
})

t.test('undefined protocols', t => {
  const protocolError = (proto: string, spec: string) => ({
    message: `Protocol ${proto}: is not defined`,
    cause: { spec, found: `${proto}:` },
  })

  t.throws(
    () => Spec.parse('x', 'custom:1.x'),
    protocolError('custom', 'x@custom:1.x'),
  )
  t.throws(
    () => Spec.parseArgs('custom:foo'),
    protocolError('custom', '(unknown)@custom:foo'),
  )
  t.throws(
    () => Spec.parse('x@vlt:1.x'),
    protocolError('vlt', 'x@vlt:1.x'),
  )
  t.throws(
    () => Spec.parse('vlt:foo@1'),
    protocolError('vlt', 'vlt:foo@1'),
  )
  t.throws(
    () => Spec.parse('x', 'portal:../x'),
    protocolError('portal', 'x@portal:../x'),
  )
  t.throws(
    () => Spec.parse('x', 'patch:foo@1'),
    protocolError('patch', 'x@patch:foo@1'),
  )

  t.equal(Spec.parse('x', 'C:/x/y').type, 'file')
  t.equal(Spec.parse('x', 'C:\\x\\y').distTag, 'C:\\x\\y')
  t.equal(Spec.parse('x', 'notgithub.com:user/foo').type, 'git')
  t.equal(Spec.parse('x', 'user/foo#semver:^1').type, 'git')
  t.equal(Spec.parse('x@not-git@hostname.com:some/repo').type, 'git')
  t.equal(Spec.parse('x', 'next-9').distTag, 'next-9')
  t.equal(Spec.parse('x', 'latest').distTag, 'latest')
  t.equal(Spec.parse('x', 'git@github.com:u/r').type, 'git')
  t.equal(Spec.parse('npm:foo@1').type, 'registry')

  t.equal(
    Spec.parse('x', 'custom:foo@1', {
      registries: { custom: 'https://example.com/' },
    }).namedRegistry,
    'custom',
  )
  t.equal(
    Spec.parse('x', 'myhost:a/b', {
      'git-hosts': {
        myhost: 'git+ssh://git@myhost.com:$1/$2.git',
      },
    }).namedGitHost,
    'myhost',
  )
  t.equal(
    Spec.parse('x', 'deno:@a/b@1', {
      'jsr-registries': { deno: 'https://jsr.example.com/' },
    }).namedJsrRegistry,
    'deno',
  )

  t.match(
    Spec.parse('gh:@octocat/hello-world@1.0.0', defaultOptions),
    { namedRegistry: 'gh' },
  )
  t.throws(() => Spec.parse('github:user/foo'), {
    message: 'Invalid package name: not usable as a path segment',
  })
  t.throws(() => Spec.parse('https://server.com/foo.tgz'), {
    message: 'Invalid package name: not usable as a path segment',
  })

  t.end()
})

t.test('link: specs', async t => {
  t.ok(builtinProtocols.has('link'))
  const link = Spec.parse('x', 'link:../x')
  t.match(link, { type: 'file', file: '../x', bareSpec: 'link:../x' })
  t.equal(String(link), 'x@link:../x')
  t.equal(String(Spec.parse('x@link:x')), 'x@link:./x')
  t.equal(String(Spec.parse('x', 'link:./x/')), 'x@link:./x')
  t.match(Spec.parseArgs('link:../x'), {
    name: '(unknown)',
    type: 'file',
    bareSpec: 'link:../x',
  })
})

t.test('isSpec', async t => {
  // Valid Spec instance
  const validSpec = Spec.parse('foo@1.2.3')
  t.equal(
    isSpec(validSpec),
    true,
    'should identify a valid Spec instance',
  )

  // Invalid values
  t.equal(isSpec(null), false, 'null is not a Spec')
  t.equal(isSpec(undefined), false, 'undefined is not a Spec')
  t.equal(isSpec('foo@1.2.3'), false, 'string is not a Spec')
  t.equal(isSpec(123), false, 'number is not a Spec')
  t.equal(isSpec([]), false, 'array is not a Spec')
  t.equal(isSpec({}), false, 'empty object is not a Spec')

  // Object with missing properties
  t.equal(
    isSpec({ spec: 'foo@1.2.3', bareSpec: '1.2.3', name: 'foo' }),
    false,
    'missing type and options',
  )

  // Object with incorrect property types
  t.equal(
    isSpec({
      spec: 123,
      bareSpec: '1.2.3',
      name: 'foo',
      type: 'registry',
      options: {},
    }),
    false,
    'spec property is not a string',
  )

  t.equal(
    isSpec({
      spec: 'foo@1.2.3',
      bareSpec: 123,
      name: 'foo',
      type: 'registry',
      options: {},
    }),
    false,
    'bareSpec property is not a string',
  )

  t.equal(
    isSpec({
      spec: 'foo@1.2.3',
      bareSpec: '1.2.3',
      name: 123,
      type: 'registry',
      options: {},
    }),
    false,
    'name property is not a string',
  )

  // An object that looks and behaves like a Spec
  t.equal(
    isSpec({
      spec: 'foo@1.2.3',
      bareSpec: '1.2.3',
      name: 'foo',
      type: 'registry',
      options: {},
    }),
    true,
    'object with all required properties should pass the type guard',
  )
})
