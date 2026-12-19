// The parts of the up-to-date check that need nothing but node builtins
// and vlt.json lookup, so that the bin can run them before the CLI loads.
import { createHash } from 'node:crypto'
import {
  lstatSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { resolve } from 'node:path'
import type { DepID } from '@vltpkg/dep-id'
import { find } from '@vltpkg/vlt-json'
import pkg from '@vltpkg/graph/package.json' with { type: 'json' }

export const STATE_VERSION = 1
export const stateFile = 'node_modules/.vlt/state.json'
export const hiddenFile = 'node_modules/.vlt-lock.json'

// a file changed within this many ns of a capture may keep its mtime
const racyWindow = 2_000_000_000n

/** `[size, mtimeNs, ctimeNs, ino]` */
export type Stamp = [string, string, string, string]

/** `[path, stamp (null: absent), sha256, racy]` */
export type Input = [string, Stamp | null, string?, 1?]

/** What a full no-op install reports, for an up-to-date tree. */
export type UpToDate = {
  /** nodes in the ideal graph */
  nodes: number
  /** locked nodes that are not installed, as `[name, version]` */
  add: ([string] | [string, string])[]
}

export type StateData = UpToDate & {
  v: number
  vlt: string
  config: string
  workspaces: string[]
  inputs: Input[]
  hidden: Stamp
  /** importer links, as `[importer location, dependency name]` */
  tree: [string, string][]
  buildQueue: DepID[]
  /** the {@link installEntry} of the install that wrote it */
  entry?: string
}

export const ns = (ms: number) =>
  BigInt(Math.floor(ms * 1000)) * 1000n

export const stamp = (path: string): Stamp | null => {
  const st = statSync(path, { bigint: true, throwIfNoEntry: false })
  return st ?
      [
        String(st.size),
        String(st.mtimeNs),
        String(st.ctimeNs),
        String(st.ino),
      ]
    : null
}

export const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b)

export const isLink = (path: string) =>
  !!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()

export const isDir = (path: string) =>
  !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()

export const sha = (data: string | Buffer) =>
  createHash('sha256').update(data).digest('base64')

export const capture = (
  root: string,
  path: string,
  now: bigint,
): Input => {
  const abs = resolve(root, path)
  const st = stamp(abs)
  if (!st) return [path, null]
  const input: Input = [path, st, sha(readFileSync(abs))]
  if (now - BigInt(st[1]) < racyWindow) input[3] = 1
  return input
}

// the input to record if the file is as recorded, else undefined
const verify = (
  root: string,
  input: Input,
  now: bigint,
): Input | undefined => {
  const [path, st, hash, racy] = input
  const cur = stamp(resolve(root, path))
  if (!st || !cur) return st === cur ? input : undefined
  if (!racy && same(st, cur)) return input
  // same bytes w/ a new stamp (eg rewritten as is) still match
  const next = capture(root, path, now)
  return next[2] === hash ? next : undefined
}

export const writeState = (root: string, data: StateData) => {
  try {
    writeFileSync(resolve(root, stateFile), JSON.stringify(data))
  } catch {}
}

export const readState = (root: string) =>
  JSON.parse(
    readFileSync(resolve(root, stateFile), 'utf8'),
  ) as StateData

/**
 * Check a recorded state against the tree and the inputs, refreshing
 * the stamps of inputs rewritten as is. Whether the config it was
 * recorded with still applies is up to the caller.
 */
export const checkState = (root: string, data: StateData) => {
  const miss = { links: [] }
  if (
    data.v !== STATE_VERSION ||
    data.vlt !== pkg.version ||
    // never hashed: a rewrite always gets a new stamp
    !same(data.hidden, stamp(resolve(root, hiddenFile)))
  ) {
    return miss
  }
  const now = ns(Date.now())
  let refresh = false
  const inputs: Input[] = []
  for (const input of data.inputs) {
    const next = verify(root, input, now)
    if (!next) return miss
    refresh ||= !same(next, input)
    inputs.push(next)
  }
  if (
    !isDir(resolve(root, 'node_modules')) ||
    !isDir(resolve(root, 'node_modules/.vlt'))
  ) {
    return miss
  }
  const links = data.tree.filter(
    ([location, name]) =>
      !isLink(resolve(root, location, 'node_modules', name)),
  )
  if (links.length) return { links }
  if (refresh) writeState(root, { ...data, inputs })
  const { buildQueue, nodes, add } = data
  return {
    hit: {
      buildQueue: buildQueue.length ? buildQueue : undefined,
      upToDate: { nodes, add },
    },
    links,
  }
}

/**
 * The view of a bare `vlt install` / `vlt i [--view=<view>]` argv (`''`
 * without one), undefined for any other argv.
 */
export const installView = ([cmd, view, ...rest]: string[]) =>
  (cmd !== 'install' && cmd !== 'i') || rest.length ? undefined
  : view === undefined ? ''
  : view.startsWith('--view=') ? view.slice(7)
  : undefined

const takeEntry = () => {
  const { env } = process
  if (
    installView(process.argv.slice(2)) === undefined ||
    env.VLT_TRACE ||
    env.VLT_PHASES ||
    env.VLT_STORE_LINKER !== undefined
  ) {
    return
  }
  try {
    const user = find('user')
    return sha(
      JSON.stringify([
        process.cwd(),
        process.platform,
        process.arch,
        process.version,
        stamp(user) && sha(readFileSync(user)),
        Object.entries(env)
          .filter(([k]) =>
            /^(__)?vlt_|^npm_config_|^node_options$/i.test(k),
          )
          .sort(([a], [b]) => (a < b ? -1 : 1)),
      ]),
    )
  } catch {}
}

let entry: { value?: string } | undefined

/**
 * A fingerprint of what the config of a bare `vlt install` is made of,
 * besides the files the state checks: cwd, platform, node version, the
 * user vlt.json and the `VLT_*` / `npm_config_*` / `NODE_OPTIONS` env.
 * Undefined for any other argv. Taken once, on the first call, before
 * the CLI rewrites the env from the config it loads.
 */
export const installEntry = () =>
  (entry ??= { value: takeEntry() }).value

/**
 * Whether a bare `vlt install` in `root` has nothing to do: the state
 * was recorded by one with the same {@link installEntry}, and the tree
 * and the inputs are as recorded.
 */
export const isUpToDate = (root: string) => {
  try {
    const data = readState(root)
    return (
      !!data.entry &&
      data.entry === installEntry() &&
      !!checkState(root, data).hit
    )
  } catch {
    return false
  }
}
