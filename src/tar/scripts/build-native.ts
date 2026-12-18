#!/usr/bin/env -S node --experimental-strip-types --no-warnings

// Build the native placement library for this machine and copy it to
// `native/prebuilds/<platform>-<arch>/`, where `src/native-pool.ts`
// and the CLI bundle look for it. A musl build goes in a directory
// with `-musl` appended.

import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const native = resolve(import.meta.dirname, '../native')
const run = (cmd: string, args: string[]) =>
  spawnSync(cmd, args, { cwd: native, encoding: 'utf8' })

const build = spawnSync('cargo', ['build', '--release', '--locked'], {
  cwd: native,
  stdio: 'inherit',
})
if (build.status !== 0) process.exit(build.status ?? 1)

const host = /^host: (.*)$/m.exec(run('rustc', ['-vV']).stdout)?.[1]
const libc = host?.includes('musl') ? '-musl' : ''
const file =
  process.platform === 'darwin' ?
    'libvlt_placement.dylib'
  : 'libvlt_placement.so'
const dir = join(
  native,
  'prebuilds',
  `${process.platform}-${process.arch}${libc}`,
)
mkdirSync(dir, { recursive: true })
cpSync(join(native, 'target', 'release', file), join(dir, file))
console.log(join(dir, file))
