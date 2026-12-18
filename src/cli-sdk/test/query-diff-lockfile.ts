import type { LockfileData } from '@vltpkg/graph'
import { execFileSync } from 'node:child_process'
import { rmSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import type { Test } from 'tap'
import {
  changedLockfileIDs,
  createDiffLockfileProvider,
} from '../src/query-diff-lockfile.ts'

// git as these tests make it: no user or system config, one author
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_AUTHOR_NAME: 'a',
  GIT_AUTHOR_EMAIL: 'a@example.com',
  GIT_COMMITTER_NAME: 'a',
  GIT_COMMITTER_EMAIL: 'a@example.com',
})

const A = 'workspace~packages+a'
const B = 'workspace~packages+b'
const ROOT = 'file~.'

/** A lockfile where every edge target is also a node. */
const lock = (edges: Record<string, string> = {}): LockfileData => {
  const data = {
    lockfileVersion: 1,
    options: {},
    nodes: Object.fromEntries(
      Object.values(edges)
        .map(value => value.slice(value.lastIndexOf(' ') + 1))
        .filter(id => id !== 'MISSING')
        .map(id => [id, [0, id]]),
    ),
    edges,
  }
  return data as unknown as LockfileData
}

const base = lock({
  [`${A} foo`]: 'prod ^1.0.0 ~npm~foo@1.0.0',
  [`${A} gone`]: 'optional ^1.0.0 MISSING',
  [`${B} bar`]: 'dev ^1.0.0 ~npm~bar@1.0.0',
  '~npm~foo@1.0.0 baz': 'prod ^1.0.0 ~npm~baz@1.0.0',
})

t.test('changedLockfileIDs', async t => {
  const changed = (edges: Record<string, string>) =>
    [...changedLockfileIDs(base, lock({ ...base.edges, ...edges }))]
      .map(String)
      .sort()

  t.strictSame(changed({}), [], 'two equal lockfiles')
  t.strictSame(
    changed({ '~npm~foo@1.0.0 baz': 'prod ^1.0.0 ~npm~baz@1.1.0' }),
    ['~npm~baz@1.1.0', '~npm~foo@1.0.0'],
    'a new version, and the package that now depends on it',
  )
  t.strictSame(
    changed({ [`${B} bar`]: 'dev ^1.0.0 ~npm~baz@1.0.0' }),
    [B],
    'a dependency that moved to a package both lockfiles have',
  )
  t.strictSame(
    changed({ [`${B} bar`]: 'prod ^1.0.0 ~npm~bar@1.0.0' }),
    [B],
    'a dependency of another type',
  )
  t.strictSame(
    changed({ [`${ROOT} foo`]: 'prod ^1.0.0 ~npm~foo@1.0.0' }),
    [ROOT],
    'a dependency that was added',
  )
  t.strictSame(
    changed({ [`${A} gone`]: 'optional ^1.0.0 ~npm~gone@1.0.0' }),
    [A, '~npm~gone@1.0.0'].sort(),
    'a missing dependency that now resolves',
  )

  const { [`${A} foo`]: _, ...dropped } = base.edges as Record<
    string,
    string
  >
  t.strictSame(
    [...changedLockfileIDs(base, lock(dropped))],
    [A],
    'a dependency that was dropped',
  )
  t.strictSame(
    [...changedLockfileIDs(lock(), base)].map(String).sort(),
    [
      A,
      B,
      '~npm~bar@1.0.0',
      '~npm~baz@1.0.0',
      '~npm~foo@1.0.0',
    ].sort(),
    'everything is new next to an empty lockfile',
  )
})

const repo = (t: Test) => {
  const dir = t.testdir()
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  const write = (data: LockfileData | string) =>
    writeFileSync(
      resolve(dir, 'vlt-lock.json'),
      typeof data === 'string' ? data : JSON.stringify(data),
    )
  const commit = (message: string) => {
    git('add', '-A')
    git('commit', '-q', '--allow-empty', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q', '-b', 'main')
  return { dir, git, write, commit }
}

const ids = async (
  provider: ReturnType<typeof createDiffLockfileProvider>,
  commitish: string,
) => {
  const found = await provider(commitish)
  return found && [...found].map(String).sort()
}

t.test('createDiffLockfileProvider', async t => {
  const { dir, git, write, commit } = repo(t)
  write(base)
  commit('base')
  git('branch', 'base')
  write(
    lock({
      ...base.edges,
      [`${B} bar`]: 'dev ^1.0.0 ~npm~bar@1.1.0',
    }),
  )
  const bar = commit('bar')
  git('checkout', '-q', '-b', 'side', 'base')
  write(
    lock({
      ...base.edges,
      [`${A} foo`]: 'prod ^1.0.0 ~npm~foo@1.2.0',
    }),
  )
  commit('foo')

  const provider = createDiffLockfileProvider(dir)
  const fooChange = [A, '~npm~foo@1.2.0'].sort()
  const barChange = [B, '~npm~bar@1.1.0'].sort()

  t.strictSame(
    await ids(provider, 'HEAD'),
    [],
    'a clean working tree',
  )
  t.strictSame(
    await ids(provider, 'base'),
    fooChange,
    'a commit against the working tree',
  )
  t.strictSame(
    await ids(provider, `base..${bar}`),
    barChange,
    'two commits',
  )
  t.strictSame(
    await ids(provider, 'main...side'),
    fooChange,
    'the merge base against the second commit',
  )
  t.strictSame(
    await ids(provider, 'main'),
    [...fooChange, B, '~npm~bar@1.0.0'].sort(),
    'without a merge base, what main changed counts as well',
  )
  t.equal(
    provider('base'),
    provider('base'),
    'one read for each commitish',
  )

  await t.rejects(provider('nope'), {
    message: "'nope' is not a revision of this repository",
    cause: { code: 'EDIFF' },
  })

  write('not json')
  await t.rejects(createDiffLockfileProvider(dir)('base'), {
    message: 'The lockfile of the working tree is not valid JSON',
  })
})

t.test('a side without a lockfile', async t => {
  const { dir, write, commit } = repo(t)
  writeFileSync(resolve(dir, 'README'), 'no lockfile')
  const none = commit('none')
  write(base)
  const one = commit('one')

  t.equal(
    await createDiffLockfileProvider(dir)(none),
    undefined,
    'the commit has none',
  )
  rmSync(resolve(dir, 'vlt-lock.json'))
  t.equal(
    await createDiffLockfileProvider(dir)(one),
    undefined,
    'the working tree has none',
  )
  t.equal(
    await createDiffLockfileProvider(dir)(none),
    undefined,
    'neither has one',
  )
})
