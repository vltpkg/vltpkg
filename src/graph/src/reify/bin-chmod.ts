import {
  closeSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
} from 'node:fs'
import { chmod } from 'node:fs/promises'
import { join } from 'node:path'
import type { PathScurry } from 'path-scurry'
import type { Node } from '../node.ts'
import { replaceFile } from './unshare.ts'

/**
 * Make all the packages' bins executable.
 */
export const binChmodAll = async (
  nodes: Iterable<Node>,
  scurry: PathScurry,
): Promise<void> => {
  const chmods: Promise<void>[] = []
  for (const node of nodes) {
    chmods.push(binChmod(node, scurry))
  }
  await Promise.all(chmods)
}

// longer than any `#!` line a kernel reads
const head = Buffer.alloc(1024)

/**
 * The file's content with the CR removed from its `#!` line, if it
 * starts with one that ends in CRLF. The kernel takes the CR as part of
 * the line, so `#!/usr/bin/env node\r\n` looks for a `node\r` program.
 * As in npm, the rest of the file keeps its line endings.
 */
const fixShebang = (path: string): Buffer | undefined => {
  const fd = openSync(path, 'r')
  try {
    const start = head.subarray(
      0,
      readSync(fd, head, 0, head.length, 0),
    )
    const cr = start.indexOf('\n') - 1
    if (start.indexOf('#!') !== 0 || start[cr] !== 0x0d) return
    const body = readFileSync(path)
    return Buffer.concat([
      body.subarray(0, cr),
      body.subarray(cr + 1),
    ])
  } finally {
    closeSync(fd)
  }
}

/**
 * Make all the package's bins executable, and able to run if they were
 * published with CRLF line endings.
 */
export const binChmod = async (
  node: Node,
  scurry: PathScurry,
): Promise<void> => {
  const chmods: Promise<void>[] = []
  if (!node.bins) return
  // outside of the store it is the user's own source: keep the content
  const inStore = node.inVltStore()
  for (const bin of Object.values(node.bins)) {
    const path = join(node.resolvedLocation(scurry), bin)
    let mode: number
    let fixed: Buffer | undefined
    try {
      mode = statSync(path).mode
      fixed = inStore ? fixShebang(path) : undefined
    } catch {
      // missing or unreadable (ENOENT, ELOOP, EACCES): skip
      continue
    }
    // `| 0o111` keeps group-writable files at 0o775
    const exec = (mode & 0o777) | 0o111
    if (fixed) {
      chmods.push(replaceFile(path, exec, fixed))
      continue
    }
    // a file linked from the global store is executable already, and
    // chmod would change the store
    if ((mode & 0o111) === 0o111) continue
    chmods.push(chmod(path, exec))
  }
  await Promise.all(chmods)
}
