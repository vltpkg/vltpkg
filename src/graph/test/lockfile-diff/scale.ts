import { resolve } from 'node:path'
import t from 'tap'
import { joinDepIDTuple } from '@vltpkg/dep-id'
import { lockfileDiff } from '../../src/lockfile-diff/index.ts'
import { loadStandalone } from '../../src/lockfile/load-standalone.ts'
import type { LockfileData } from '../../src/lockfile/types.ts'

// only used to build paths: nothing is read from it
const projectRoot = resolve(
  import.meta.dirname,
  '../fixtures/lockfile-diff',
)

/** a small seeded generator (mulberry32) */
const rng = (seed: number) => {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let r = s
    r = Math.imul(r ^ (r >>> 15), r | 1)
    r ^= r + Math.imul(r ^ (r >>> 7), r | 61)
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * A pair of lockfiles: a DAG of registry packages (each depends only on
 * higher numbers, and every package past the top ones has a parent),
 * workspaces that depend on 8 to 30 of the top packages, and a head
 * where 5% of the packages have another version, their slots moved.
 */
const generate = (packages: number, workspaces: number) => {
  const rnd = rng(1)
  const int = (n: number) => Math.floor(rnd() * n)
  const top = Math.floor(packages / 10)
  const deps = Array.from(
    { length: packages },
    () => new Set<number>(),
  )
  for (let i = top; i < packages; i++) deps[int(i)]?.add(i)
  for (let i = 0; i < packages - 1; i++) {
    for (let n = int(4); n > 0; n--) {
      deps[i]?.add(i + 1 + int(packages - i - 1))
    }
  }
  const bumped = new Set<number>()
  while (bumped.size < packages / 20) bumped.add(int(packages))
  const users = Array.from({ length: workspaces }, () => {
    const own = new Set<number>()
    for (let n = 8 + int(23); n > 0; n--) own.add(int(top))
    return own
  })

  const side = (head: boolean): LockfileData => {
    const id = (i: number) =>
      `~npm~pkg-${i}@1.0.${head && bumped.has(i) ? 1 : 0}`
    const nodes: Record<string, unknown[]> = {}
    const edges: Record<string, string> = {}
    deps.forEach((to, i) => {
      nodes[id(i)] = [0, `pkg-${i}`, `sha512-${i}-${id(i)}==`]
      for (const j of to) {
        edges[`${id(i)} pkg-${j}`] = `prod ^1.0.0 ${id(j)}`
      }
    })
    users.forEach((own, w) => {
      const from = joinDepIDTuple(['workspace', `packages/w${w}`])
      for (const j of own) {
        edges[`${from} pkg-${j}`] = `prod ^1.0.0 ${id(j)}`
      }
    })
    return {
      lockfileVersion: 1,
      options: {},
      nodes,
      edges,
    } as unknown as LockfileData
  }
  return { base: side(false), head: side(true), bumped: bumped.size }
}

t.test('10,000 packages, 500 workspaces, 5% bumped', async t => {
  const { base, head, bumped } = generate(10_000, 500)
  // the CPU time of this thread: what other test files running at the
  // same time take is not counted
  const start = process.threadCpuUsage()
  const result = lockfileDiff(
    { data: base, graph: loadStandalone(base, { projectRoot }) },
    { data: head, graph: loadStandalone(head, { projectRoot }) },
    {
      base: { kind: 'file', arg: 'a', absent: false },
      head: { kind: 'file', arg: 'b', absent: false },
    },
  )
  JSON.stringify(result)
  const { user, system } = process.threadCpuUsage(start)
  const ms = (user + system) / 1000
  t.strictSame(result.unclassified, [])
  t.equal(result.totals.changed, bumped)
  t.ok(ms < 3000, `took ${Math.round(ms)} ms`)
})
