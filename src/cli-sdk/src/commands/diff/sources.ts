import { error } from '@vltpkg/error-cause'
import { importerPath, lockfileImporterIDs } from '@vltpkg/graph'
import type { LockfileData, LockfileDiffTypes } from '@vltpkg/graph'
import type { NormalizedManifest } from '@vltpkg/types'
import { readFileSync, realpathSync, statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { escapeUntrusted } from './escape.ts'

const LOCKFILE = 'vlt-lock.json'

/** The largest lockfile read, checked before it is parsed. */
export const MAX_LOCKFILE_BYTES = 64 * 1024 * 1024

/** A `package.json` is read for its name and version only. */
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024

export type SideInfo = LockfileDiffTypes.Side

/** One side of a lockfile diff, as `lockfile.loadStandalone` takes it. */
export type Side = {
  info: SideInfo
  data: LockfileData
  /** the manifest of an importer, by its path in the project */
  importerManifest: (path: string) => NormalizedManifest | undefined
}

export type SourceOptions = {
  /** where the project's lockfile and its importers are */
  projectRoot: string
  /** what a file side is relative to */
  cwd: string
}

/** The lockfile at a path. `/dev/null` is an absent lockfile. */
export const fileSide = (
  arg: string,
  { cwd, projectRoot }: SourceOptions,
): Side => {
  const info: SideInfo = {
    kind: 'file',
    arg,
    path: arg,
    absent: arg === '/dev/null',
  }
  if (info.absent) return side(info)
  const path = resolve(cwd, arg)
  const text = readCapped(path, arg)
  if (text === undefined)
    throw sideError(`There is no file at ${arg}`)
  const data = parse(text, arg)
  // importers are known only for the project's own lockfile
  return side(
    info,
    data,
    path === resolve(projectRoot, LOCKFILE) ?
      diskManifests(projectRoot, data)
    : undefined,
  )
}

/** The project's lockfile, absent when the project has none. */
export const worktreeSide = ({
  projectRoot,
}: SourceOptions): Side => {
  const label = 'the working tree'
  const text = readCapped(resolve(projectRoot, LOCKFILE), label)
  if (text === undefined) {
    return side({ kind: 'worktree', arg: '', absent: true })
  }
  const data = parse(text, label)
  return side(
    { kind: 'worktree', arg: '', absent: false },
    data,
    diskManifests(projectRoot, data),
  )
}

const side = (
  info: SideInfo,
  data: LockfileData = {
    lockfileVersion: 1,
    options: {},
    nodes: {},
    edges: {},
  },
  manifests?: Map<string, NormalizedManifest>,
): Side => ({
  info,
  data,
  importerManifest: path => manifests?.get(path),
})

/** What a side error says can hold a path: it is escaped. */
const sideError = (message: string, found?: string | number) =>
  error(escapeUntrusted(message), {
    code: 'EDIFF',
    ...(found !== undefined && {
      found:
        typeof found === 'string' ? escapeUntrusted(found) : found,
    }),
  })

/** A regular file of at most the cap, or `undefined` when there is none. */
const readCapped = (path: string, label: string) => {
  let stats: Stats
  let text: string | undefined
  try {
    stats = statSync(path)
    if (stats.isFile() && stats.size <= MAX_LOCKFILE_BYTES) {
      text = readFileSync(path, 'utf8')
    }
  } catch (er) {
    const { code } = er as NodeJS.ErrnoException
    if (code === 'ENOENT') return undefined
    throw sideError(`Could not read the lockfile of ${label}`, code)
  }
  if (!stats.isFile()) {
    throw sideError(
      `The lockfile of ${label} is not a regular file: a side is a lockfile`,
    )
  }
  if (text === undefined) {
    throw sideError(
      `The lockfile of ${label} is larger than ${MAX_LOCKFILE_BYTES / 1024 / 1024} MiB and was not read`,
      stats.size,
    )
  }
  return text
}

const isRecord = (o: unknown): o is Record<string, unknown> =>
  !!o && typeof o === 'object' && !Array.isArray(o)

/**
 * The lockfile data of a side, if this command can compare it. The
 * errors name the side and never quote the file.
 */
const parse = (text: string, label: string): LockfileData => {
  let data: unknown
  try {
    // the parser's own message would quote the file
    data = JSON.parse(
      text.charCodeAt(0) === 0xfeff ? text.slice(1) : text,
    )
  } catch {
    throw sideError(`The lockfile of ${label} is not valid JSON`)
  }
  if (!isRecord(data)) {
    throw sideError(`The lockfile of ${label} is not a JSON object`)
  }
  const { lockfileVersion: version, nodes } = data
  if (version !== 1) {
    const has =
      typeof version === 'number' ? `lockfileVersion ${version}`
      : version === undefined ? 'no lockfileVersion'
      : 'a lockfileVersion that is not a number'
    throw sideError(
      `The lockfile of ${label} has ${has}: only version 1 can be compared`,
    )
  }
  // only the lockfile of what is installed stores manifests (slots 5
  // and 6) or build state (slot 9)
  if (
    isRecord(nodes) &&
    Object.values(nodes).some(
      n =>
        Array.isArray(n) && [n[5], n[6], n[9]].some(v => v != null),
    )
  ) {
    throw sideError(
      `The lockfile of ${label} records what is installed (manifests or build state), not what is locked: it cannot be compared`,
    )
  }
  return data as LockfileData
}

/**
 * The `name` and `version` of every importer of the lockfile whose
 * `package.json` is inside the project. Anything else is left out:
 * such an importer is named by its path.
 */
const diskManifests = (projectRoot: string, data: LockfileData) => {
  const manifests = new Map<string, NormalizedManifest>()
  let paths: string[]
  try {
    paths = lockfileImporterIDs(data).map(importerPath)
  } catch {
    // the loader refuses this lockfile and says why
    return manifests
  }
  const top = realpathSync(projectRoot)
  for (const path of paths) {
    if (
      path !== '.' &&
      (/^[a-z]:/i.test(path) ||
        path.split(/[\\/]/).some(part => !part || part === '..'))
    ) {
      continue
    }
    const manifest = readManifest(top, path)
    if (manifest) manifests.set(path, manifest)
  }
  return manifests
}

const readManifest = (
  top: string,
  path: string,
): NormalizedManifest | undefined => {
  try {
    const file = realpathSync(resolve(top, path, 'package.json'))
    const inside = relative(top, file)
    // a link out of the project is not followed
    if (inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
      return undefined
    }
    const stats = statSync(file)
    if (!stats.isFile() || stats.size > MAX_MANIFEST_BYTES) {
      return undefined
    }
    const { name, version } = JSON.parse(
      readFileSync(file, 'utf8'),
    ) as Record<string, unknown>
    return {
      ...(typeof name === 'string' && { name }),
      ...(typeof version === 'string' && { version }),
    }
  } catch {
    return undefined
  }
}
