import { availableParallelism } from 'node:os'
import { Worker } from 'node:worker_threads'
import { rimrafSync } from 'rimraf'
import { linkFromStore, linksDowngraded } from './link-tree.ts'
import { __CODE_SPLIT_SCRIPT_NAME } from './link-worker.ts'
import type {
  LinkJob,
  LinkJobBase,
  LinkReply,
} from './link-worker.ts'
import { markStoreEntryCopied } from './store-entry.ts'
import { storeLinkInfo } from './store-index.ts'
import type { StoreLinkInfo } from './store-index.ts'
import { tmpName } from './unpack.ts'

/**
 * How many link worker threads to run: one per spare core, at most 3.
 * Past that, the directory locks of the `link` and `mkdir` calls stop
 * paying for more threads. 0 (one core) links inline.
 */
export const linkThreads = (): number =>
  Math.min(3, availableParallelism() - 1)

type Held = {
  job: LinkJob
  resolve: (reply: LinkReply) => void
  reject: (er: unknown) => void
}

/**
 * Worker threads that link global store entries into place (see
 * `link-worker.ts`). `warm` starts them; until then, and with no worker
 * left, packages link inline. Each worker holds one job at a time and
 * is `ref`d only while it does, so an idle pool never keeps the process
 * alive. Jobs posted to a worker still booting wait in its port.
 *
 * A worker takes only the plain path. When it bails, or dies holding a
 * job, the package is redone by the inline `linkFromStore`, so misses,
 * clashes, damaged entries, the copy downgrade and every error are
 * exactly the inline ones.
 */
export class LinkPool {
  #size: number
  #workers: Worker[] = []
  #idle: Worker[] = []
  #held = new Map<Worker, Held>()
  #queue: Held[] = []
  #started = false
  #closed = false

  constructor(size = linkThreads()) {
    this.#size = size
  }

  /** Number of worker threads running (for tests). */
  get workerCount(): number {
    return this.#workers.length
  }

  /**
   * Start the workers, once, for an install that links `hits` packages
   * from the store. Their boot pays for itself from 150 links with
   * three workers and needs more with fewer: 450 with one, as on two
   * cores 405 links measured slower than inline. Nothing when inline or
   * closed.
   */
  warm(hits: number): void {
    if (this.#started || this.#closed || hits * this.#size < 450)
      return
    this.#started = true
    try {
      while (this.#workers.length < this.#size) this.#spawn()
    } catch {
      // `new Worker` can throw, for example when the system is out of
      // threads: keep the workers that did start
    }
  }

  #spawn(): void {
    const worker = new Worker(__CODE_SPLIT_SCRIPT_NAME)
    worker.on('message', (reply: LinkReply) =>
      this.#onReply(worker, reply),
    )
    worker.on('error', () => this.#onLost(worker))
    worker.on('exit', () => this.#onLost(worker))
    worker.unref()
    this.#workers.push(worker)
    this.#idle.push(worker)
  }

  /**
   * Hardlink (or with `copy`, or after a downgrade, copy) a global
   * store entry into `target`, as `linkFromStore` does. Resolves what
   * reify needs to know about it, or false on a store miss.
   */
  async link(
    storeEntry: string,
    target: string,
    copy = false,
  ): Promise<StoreLinkInfo | false> {
    const inline = () => {
      const r = linkFromStore(storeEntry, target, { copy })
      return r && storeLinkInfo(r.how, r.index)
    }
    if (!this.#workers.length) return inline()
    const job = {
      storeEntry,
      target,
      tmp: tmpName(target),
      copy: copy || linksDowngraded(),
    }
    const info = await this.#link(job, this.#workers.length)
    if (info === undefined) {
      // whatever fails here (a parent that is a file, say) fails the
      // inline call too, which reports it
      try {
        rimrafSync(job.tmp)
      } catch {}
      return inline()
    }
    // as linkFromStore: a copy or a package with install scripts
    // shares no inode with the store
    if (info && (info.how === 'copy' || info.scripts)) {
      markStoreEntryCopied(storeEntry)
    }
    return info
  }

  // undefined: a worker bailed, and every job of the package settled
  async #link(
    job: LinkJobBase,
    parts: number,
  ): Promise<StoreLinkInfo | false | undefined> {
    const reply = await this.#run({ ...job, kind: 'link', parts })
    if (!('split' in reply)) {
      return 'result' in reply ? reply.result : undefined
    }
    const done = await Promise.all(
      Array.from({ length: parts }, (_, part) =>
        this.#run({ ...job, kind: 'part', part, parts }),
      ),
    )
    if (done.some(r => 'bail' in r)) return undefined
    const { info, pj } = reply.split
    const last = await this.#run({ ...job, kind: 'finish', pj })
    return 'bail' in last ? undefined : info
  }

  // a worker's reply; a bail when there is no worker left to run it
  #run(job: LinkJob): Promise<LinkReply> {
    if (!this.#workers.length) return Promise.resolve({ bail: true })
    return new Promise((resolve, reject) => {
      const held = { job, resolve, reject }
      const worker = this.#idle.pop()
      if (worker) this.#assign(worker, held)
      else this.#queue.push(held)
    })
  }

  #assign(worker: Worker, held: Held): void {
    this.#held.set(worker, held)
    worker.ref()
    worker.postMessage(held.job)
  }

  #onReply(worker: Worker, reply: LinkReply): void {
    const held = this.#held.get(worker)
    // a late reply from a worker close() terminated
    if (!held) return
    this.#held.delete(worker)
    const next = this.#queue.shift()
    if (next) this.#assign(worker, next)
    else {
      worker.unref()
      this.#idle.push(worker)
    }
    held.resolve(reply)
  }

  // 'error' and 'exit' both land here; the second call returns. The
  // job the worker held is redone inline, and with no worker left, so
  // is everything queued.
  #onLost(worker: Worker): void {
    if (!this.#workers.includes(worker)) return
    this.#workers = this.#workers.filter(w => w !== worker)
    this.#idle = this.#idle.filter(w => w !== worker)
    this.#held.get(worker)?.resolve({ bail: true })
    this.#held.delete(worker)
    if (this.#workers.length) return
    for (const held of this.#queue.splice(0)) {
      held.resolve({ bail: true })
    }
  }

  /**
   * Terminate every worker. Safe to call more than once. Jobs still
   * held or queued are rejected, and later links run inline.
   */
  async close(): Promise<void> {
    this.#closed = true
    const workers = this.#workers
    this.#workers = []
    this.#idle = []
    const er = new Error('link pool closed')
    for (const held of [...this.#held.values(), ...this.#queue]) {
      held.reject(er)
    }
    this.#held.clear()
    this.#queue = []
    await Promise.all(workers.map(w => w.terminate()))
  }
}
