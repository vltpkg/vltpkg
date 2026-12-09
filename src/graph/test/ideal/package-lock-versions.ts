import t from 'tap'
import { loadPackageLockVersions } from '../../src/ideal/package-lock-versions.ts'

const lock = (packages: Record<string, unknown>) =>
  JSON.stringify({ lockfileVersion: 3, packages })

const load = (dir: string) => {
  const versions = loadPackageLockVersions(dir)
  return versions && Object.fromEntries(versions)
}

t.test('the version each dependent resolves to', async t => {
  const dir = t.testdir({
    'package-lock.json': lock({
      '': { dependencies: { debug: '^3.2.6', ms: '^2.0.0' } },
      'node_modules/debug': {
        version: '3.2.6',
        dependencies: { ms: '^2.1.1' },
      },
      'node_modules/debug/node_modules/ms': { version: '2.1.1' },
      'node_modules/ms': { version: '2.0.0' },
    }),
  })
  t.strictSame(load(dir), {
    'debug@^3.2.6': '3.2.6',
    'ms@^2.0.0': '2.0.0',
    'ms@^2.1.1': '2.1.1',
  })
})

t.test('workspaces and every dependency type', async t => {
  const dir = t.testdir({
    'package-lock.json': lock({
      '': {
        workspaces: ['packages/*'],
        dependencies: { a: '^1.0.0', none: '^1.0.0', gone: '^1.0.0' },
        devDependencies: { d: '^1.0.0' },
      },
      'node_modules/a': { resolved: 'packages/a', link: true },
      'node_modules/d': { version: '1.0.3' },
      'node_modules/none': {},
      'node_modules/o': { version: '1.0.1' },
      'node_modules/p': { version: '1.0.2' },
      'node_modules/x': { version: '1.2.0' },
      'packages/a': {
        name: 'a',
        version: '1.0.0',
        dependencies: { x: '^1.0.0' },
        optionalDependencies: { o: '^1.0.0' },
        peerDependencies: { p: '^1.0.0' },
      },
    }),
  })
  t.strictSame(load(dir), {
    'd@^1.0.0': '1.0.3',
    'x@^1.0.0': '1.2.0',
    'o@^1.0.0': '1.0.1',
    'p@^1.0.0': '1.0.2',
  })
})

t.test('the first entry wins', async t => {
  const dir = t.testdir({
    'package-lock.json': lock({
      '': { dependencies: { b: '^1.0.0', ms: '^2.0.0' } },
      'node_modules/b': {
        version: '1.0.0',
        dependencies: { ms: '^2.0.0' },
      },
      'node_modules/b/node_modules/ms': { version: '2.1.1' },
      'node_modules/ms': { version: '2.0.0' },
    }),
  })
  t.strictSame(load(dir), {
    'b@^1.0.0': '1.0.0',
    'ms@^2.0.0': '2.0.0',
  })
})

t.test('nothing to read', async t => {
  for (const [name, files] of Object.entries<Record<string, string>>({
    'no file': {},
    'invalid JSON': { 'package-lock.json': '{"packages":' },
    'malformed entry': { 'package-lock.json': lock({ '': null }) },
    'lockfileVersion 1': {
      'package-lock.json': JSON.stringify({
        lockfileVersion: 1,
        dependencies: { ms: { version: '2.0.0' } },
      }),
    },
  })) {
    t.test(name, async t => {
      t.equal(loadPackageLockVersions(t.testdir(files)), undefined)
    })
  }
})
