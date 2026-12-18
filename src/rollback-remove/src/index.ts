import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { rename } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { rimraf } from 'rimraf'
import { __CODE_SPLIT_SCRIPT_NAME } from './remove.ts'

const isDeno =
  (globalThis as typeof globalThis & { Deno?: any }).Deno != undefined

export class RollbackRemove {
  #key = String(Math.random()).substring(2)
  #paths = new Map<string, string>()

  async rm(path: string) {
    if (this.#paths.has(path)) return
    const target = `${dirname(path)}/.VLT.DELETE.${this.#key}.${basename(path)}`
    // rollback() trusts this map, so only record entries after rename succeeds.
    try {
      await rename(path, target)
    } catch (e: unknown) {
      if (
        e instanceof Error &&
        'code' in e &&
        /* c8 ignore start - very spurious weirdness on Windows */
        (e.code === 'ENOENT' || e.code === 'EPERM')
        /* c8 ignore stop */
      ) {
        return
      }
      throw e
    }
    this.#paths.set(path, target)
  }

  confirm() {
    // nothing to confirm!
    if (!this.#paths.size) return

    const env = { ...process.env }
    const args = []
    // Deno on Windows does not support detached processes
    // https://github.com/denoland/deno/issues/25867
    // TODO: figure out something better to do here?
    const detached = !(isDeno && process.platform === 'win32')
    // If we are running deno from source we need to add the
    // unstable flags we need. The '-A' flag does not need
    // to be passed in as Deno supplies that automatically.
    if (isDeno) {
      args.push(
        '--unstable-node-globals',
        '--unstable-bare-node-builtins',
      )
    }
    // The list goes in a file: writing it to the child's stdin keeps
    // this process alive until the child has started and read it all.
    // A folder inside a parked entry is longer than that entry's own
    // folder, so the shortest one is still on disk.
    let dir = ''
    for (const path of this.#paths.keys()) {
      const d = dirname(path)
      if (!dir || d.length < dir.length) dir = d
    }
    const list = `${dir}/.VLT.DELETE.${String(Math.random()).substring(2)}`
    writeFileSync(list, [...this.#paths.values()].join('\0'))
    args.push(__CODE_SPLIT_SCRIPT_NAME, list)
    const child = spawn(process.execPath, args, {
      stdio: 'ignore',
      detached,
      env,
    })
    if (detached) {
      child.unref()
    }
    this.#paths.clear()
  }

  async rollback() {
    const promises: Promise<unknown>[] = []
    for (const [original, moved] of this.#paths) {
      promises.push(
        rimraf(original)
          /* c8 ignore next */
          .catch(() => {})
          .then(() => rename(moved, original)),
      )
    }
    await Promise.all(promises)
    this.#paths.clear()
  }
}
