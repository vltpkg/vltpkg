import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, sep } from 'node:path'
import { isMainThread, parentPort } from 'node:worker_threads'
import { readStoreIndex, storeLinkInfo } from './store-index.ts'
import type { StoreIndexFile, StoreLinkInfo } from './store-index.ts'

/**
 * Linking a global store entry into place is one `link` (or, with
 * `copy`, a read and a write) per file. A `LinkPool` runs this script
 * as a worker thread so a large install links several packages at once,
 * and splits a package of more than {@link SPLIT_FILES} files across
 * its workers. It imports only builtins, so it boots in a few ms.
 *
 * It takes only the plain path of `linkFromStore` in `link-tree.ts`:
 * every file linked (or copied), package.json last, then the rename.
 * Anything else, such as a missing source, a name in the way, EXDEV or
 * EMLINK, replies `bail`, and the pool redoes the package with the
 * inline `linkFromStore`, which owns every downgrade, clash, damaged
 * entry and error.
 *
 * {@link __CODE_SPLIT_SCRIPT_NAME} is the path to spawn, as in
 * `placement-worker.ts`, and {@link handleJob} handles one message.
 */
export const __CODE_SPLIT_SCRIPT_NAME = import.meta.filename

/** A package with more files than this is split across the workers. */
const SPLIT_FILES = 500

const verify = process.env.VLT_STORE_VERIFY === '1'

/** What every job names: paths only, never a file list. */
export type LinkJobBase = {
  storeEntry: string
  target: string
  tmp: string
  copy: boolean
}

/**
 * - `link`: place the package, or with `parts > 1` and a large package
 *   only make its directories and reply `split`;
 * - `part`: place the files of the directories in that part;
 * - `finish`: place package.json, then rename `tmp` to `target`.
 */
export type LinkJob = LinkJobBase &
  (
    | { kind: 'link'; parts: number }
    | { kind: 'part'; part: number; parts: number }
    | { kind: 'finish'; pj?: StoreIndexFile }
  )

export type LinkReply =
  /** placed, or false on a store miss */
  | { result: StoreLinkInfo | false }
  /** directories made: run every part, then `finish` */
  | { split: { info: StoreLinkInfo; pj?: StoreIndexFile } }
  /** a part or a finish is done */
  | { done: true }
  /** redo the package inline */
  | { bail: true }

/** A port that takes a {@link LinkReply}; the real one is `parentPort`. */
export type ReplyPort = { postMessage: (reply: LinkReply) => void }

const native = (p: string) =>
  sep === '/' ? p : p.replaceAll('/', sep)

// as link-tree.ts `place`, with no fallback: a throw is a bail
const put = (
  { storeEntry, tmp, copy }: LinkJobBase,
  [p, , exec]: StoreIndexFile,
) => {
  const src = storeEntry + sep + native(p)
  const dst = tmp + sep + native(p)
  if (!copy) return linkSync(src, dst)
  writeFileSync(dst, readFileSync(src), {
    mode: exec ? 0o777 : 0o666,
    flag: 'wx',
  })
  if (exec) chmodSync(dst, statSync(src).mode & 0o777)
}

// package.json last, so an interrupted tmp dir never looks complete
const finish = (job: LinkJobBase, pj?: StoreIndexFile): LinkReply => {
  if (pj) {
    put(job, pj)
    if (verify && statSync(job.tmp + sep + pj[0]).size !== pj[1]) {
      return { bail: true }
    }
  }
  renameSync(job.tmp, job.target)
  return { done: true }
}

const link = (job: LinkJobBase & { parts: number }): LinkReply => {
  const index = readStoreIndex(job.storeEntry)
  if (!index) return { result: false }
  const parent = lstatSync(dirname(job.target), {
    throwIfNoEntry: false,
  })
  if (parent?.isSymbolicLink()) return { result: false }
  if (!parent) mkdirSync(dirname(job.target), { recursive: true })
  mkdirSync(job.tmp)
  for (const d of index.dirs) mkdirSync(job.tmp + sep + native(d))
  const info = storeLinkInfo(job.copy ? 'copy' : 'link', index)
  const pj = index.files.find(f => f[0] === 'package.json')
  if (job.parts > 1 && index.files.length > SPLIT_FILES) {
    return { split: { info, pj } }
  }
  for (const f of index.files) {
    if (f[0] !== 'package.json') put(job, f)
  }
  const done = finish(job, pj)
  return 'bail' in done ? done : { result: info }
}

// A directory belongs to the part its first file's position falls in,
// so each directory is filled by one thread.
const part = (
  job: LinkJobBase & { part: number; parts: number },
): LinkReply => {
  const index = readStoreIndex(job.storeEntry)
  if (!index) return { bail: true }
  const { files } = index
  const owner = new Map<string, number>()
  for (const [i, f] of files.entries()) {
    if (f[0] === 'package.json') continue
    const dir = f[0].slice(0, Math.max(0, f[0].lastIndexOf('/')))
    let p = owner.get(dir)
    if (p === undefined) {
      p = Math.floor((i * job.parts) / files.length)
      owner.set(dir, p)
    }
    if (p === job.part) put(job, f)
  }
  return { done: true }
}

/** Run one job and post its reply: any throw is a bail. */
export const handleJob = (port: ReplyPort, job: LinkJob): void => {
  let reply: LinkReply
  try {
    reply =
      job.kind === 'link' ? link(job)
      : job.kind === 'part' ? part(job)
      : finish(job, job.pj)
  } catch {
    reply = { bail: true }
  }
  port.postMessage(reply)
}

if (!isMainThread && parentPort) {
  const port = parentPort
  port.on('message', (job: LinkJob) => handleJob(port, job))
}
