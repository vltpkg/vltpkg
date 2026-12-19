import { error } from '@vltpkg/error-cause'
import { spawn } from '@vltpkg/git'
import { importerPath, lockfileImporterIDs } from '@vltpkg/graph'
import type { LockfileData, LockfileDiffTypes } from '@vltpkg/graph'
import type { NormalizedManifest } from '@vltpkg/types'
import {
  existsSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs'
import type { Stats } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { stderr } from '../../output.ts'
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

/**
 * The two sides the positionals of `vlt diff lockfile` name:
 *
 * - none: `HEAD` against the working tree
 * - `<a>`: `<a>` against the working tree
 * - `<a> <b>` or `<a>..<b>`: `<a>` against `<b>`, an empty end is `HEAD`
 * - `<a>...<b>`: the merge base of the two against `<b>`
 *
 * A side is a file only when written as a path, `:0` to `:3` are
 * stages of the project's lockfile in the index, and anything else is
 * a revision. A side is absent only when its commit, index or working
 * tree has no lockfile: every other failure is an error naming it.
 */
export const resolveSides = async (
  args: string[],
  options: SourceOptions,
): Promise<{ base: Side; head: Side }> => {
  const sides = await readSides(args, options)
  if (sides.base.info.absent && sides.head.info.absent) {
    throw sideError(
      `There is no ${LOCKFILE} on either side: ${sideLabel(sides.base.info)} and ${sideLabel(sides.head.info)}`,
    )
  }
  return sides
}

/**
 * The two sides as {@link resolveSides} reads them, without the error
 * for two absent sides. `:affected()` reads this, because it still has
 * file changes to go by when there is no lockfile.
 */
export const readSides = async (
  args: string[],
  options: SourceOptions,
): Promise<{ base: Side; head: Side }> => {
  const [first = '', second] = args
  const range = rangeOf(first)
  if (args.length > 2) {
    throw usageError(
      'Too many arguments: a lockfile diff has at most two sides',
      args,
    )
  }
  if (
    (range || rangeOf(second)) &&
    (!range ||
      second !== undefined ||
      range.to.startsWith('.') ||
      range.to.includes('..'))
  ) {
    throw usageError(
      'A range is the only argument and has two ends: <a>..<b> or <a>...<b>',
      args,
    )
  }
  let sides: { base: Side; head: Side }
  try {
    sides =
      !range ?
        {
          base: await resolveSide(first || 'HEAD', options, first),
          head:
            second === undefined ?
              await worktree(options)
            : await resolveSide(second, options),
        }
      : range.three ?
        await mergeBaseSides(range.from, range.to, first, options)
      : {
          base: await resolveSide(range.from, options),
          head: await resolveSide(range.to, options),
        }
  } catch (er) {
    if (!(er instanceof NoGit)) throw er
    const revisions = args.filter(arg => !isPath(arg))
    throw sideError(
      `git could not be run to read ${
        revisions.length ?
          revisions.map(arg => `'${arg}'`).join(' and ')
        : 'HEAD'
      }: write both sides as paths to compare files`,
      er.message,
    )
  }
  return sides
}

/** How a side is named in errors and text. */
export const sideLabel = (info: SideInfo): string => {
  const short = String(info.commit).slice(0, 12)
  switch (info.kind) {
    case 'revision':
      return (
        info.mergeBase ? `the merge base of ${info.arg} (${short})`
        : !info.arg || info.commit?.startsWith(info.arg) ? short
        : `${info.arg} (${short})`
      )
    case 'index':
      return `index stage ${info.stage}`
    case 'worktree':
      return 'the working tree'
    case 'file':
      return String(info.path)
  }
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

/** Written as a path: nothing else is read as a file. */
const isPath = (arg: string) =>
  /^(\.{1,2}[\\/]|[\\/]|[a-z]:[\\/])/i.test(arg)

/** The ends of `<a>..<b>` or `<a>...<b>`, an empty end is `HEAD`. */
const rangeOf = (arg = '') => {
  const at = isPath(arg) ? -1 : arg.indexOf('..')
  if (at < 0) return undefined
  const three = arg[at + 2] === '.'
  return {
    from: arg.slice(0, at) || 'HEAD',
    to: arg.slice(at + (three ? 3 : 2)) || 'HEAD',
    three,
  }
}

const resolveSide = async (
  arg: string,
  options: SourceOptions,
  typed = arg,
): Promise<Side> => {
  if (isPath(arg)) return fileSide(arg, options)
  const { projectRoot } = options
  const repo = await repoOf(projectRoot, arg)
  if (/^:[0-3]$/.test(arg)) {
    const stage = Number(arg[1])
    return indexSide(
      { kind: 'index', arg: typed, stage, absent: false },
      stage,
      projectRoot,
      repo.prefix,
    )
  }
  return revisionSide(
    {
      kind: 'revision',
      arg: typed,
      commit: await resolveCommit(arg, repo, options),
      absent: false,
    },
    projectRoot,
    repo.prefix,
  )
}

const mergeBaseSides = async (
  from: string,
  to: string,
  typed: string,
  options: SourceOptions,
) => {
  const { projectRoot } = options
  const repo = await repoOf(projectRoot, typed)
  const ends = [
    await resolveCommit(from, repo, options),
    await resolveCommit(to, repo, options),
  ]
  const res = await git(projectRoot, ['merge-base', ...ends])
  if (!res.ok) {
    throw sideError(
      `No merge base of '${from}' and '${to}'` +
        (repo.shallow ? SHALLOW : ''),
      lastLine(res.stderr),
    )
  }
  return {
    base: await revisionSide(
      {
        kind: 'revision',
        arg: typed,
        commit: res.stdout,
        mergeBase: true,
        absent: false,
      },
      projectRoot,
      repo.prefix,
    ),
    head: await revisionSide(
      { kind: 'revision', arg: to, commit: ends[1], absent: false },
      projectRoot,
      repo.prefix,
    ),
  }
}

/**
 * The working tree, read from the index when a sparse checkout left
 * its lockfile out. The working tree needs no repository or git.
 */
const worktree = async (options: SourceOptions) => {
  const absent = worktreeSide(options)
  if (!absent.info.absent) return absent
  const { projectRoot } = options
  const listed = await git(projectRoot, [
    'ls-files',
    '-t',
    '--',
    LOCKFILE,
  ]).catch(() => undefined)
  if (!listed?.stdout.startsWith('S ')) return absent
  const { prefix } = await repoOf(projectRoot, LOCKFILE)
  return indexSide(
    { kind: 'worktree', arg: '', absent: false },
    0,
    projectRoot,
    prefix,
  )
}

const indexSide = async (
  info: SideInfo,
  stage: number,
  projectRoot: string,
  prefix: string,
) => {
  const path = `${prefix}${LOCKFILE}`
  const read = await objectSide(
    info,
    projectRoot,
    `:${stage}:${path}`,
    `:${prefix}`,
  )
  if (read) return read
  const staged = await git(projectRoot, [
    'ls-files',
    '--stage',
    '--',
    LOCKFILE,
  ])
  if (stage === 0 && !staged.stdout) {
    return side({ ...info, absent: true })
  }
  throw sideError(
    `${path} has no stage ${stage} entry in the index` +
      (stage === 0 ? ' (it is unmerged: use :2 and :3)' : ''),
  )
}

const revisionSide = async (
  info: SideInfo,
  projectRoot: string,
  prefix: string,
) => {
  const read = await objectSide(
    info,
    projectRoot,
    `${info.commit}:${prefix}${LOCKFILE}`,
    `${info.commit}:${prefix}`,
  )
  if (read) return read
  // absent only when git reads the tree and finds no lockfile in it
  const listed = await git(projectRoot, [
    'ls-tree',
    String(info.commit),
    '--',
    LOCKFILE,
  ])
  if (listed.ok && !listed.stdout)
    return side({ ...info, absent: true })
  throw sideError(
    `git could not read the lockfile of ${sideLabel(info)}`,
    lastLine(listed.stderr),
  )
}

/**
 * The side of a lockfile in git (`object`), with the importer
 * manifests of `tree`; `undefined` when git quietly finds no such
 * path, as it does for a missing path and for a tree it cannot read.
 */
const objectSide = async (
  info: SideInfo,
  projectRoot: string,
  object: string,
  tree: string,
) => {
  const blob = await verify(projectRoot, object)
  if (!blob.ok && !blob.stderr) return undefined
  const label = sideLabel(info)
  const size =
    blob.ok ?
      await git(projectRoot, ['cat-file', '-s', blob.stdout])
    : blob
  if (size.ok && Number(size.stdout) > MAX_LOCKFILE_BYTES) {
    throw tooLarge(label, Number(size.stdout))
  }
  const text =
    size.ok ?
      await git(projectRoot, ['cat-file', 'blob', blob.stdout])
    : size
  if (!text.ok) {
    throw sideError(
      `git could not read the lockfile of ${label}`,
      lastLine(text.stderr),
    )
  }
  const data = parse(text.stdout, label)
  return side(info, data, await gitManifests(projectRoot, tree, data))
}

const SHALLOW =
  ' (this is a shallow clone: the history may not have been fetched)'

type Repo = { prefix: string; shallow: boolean }

/** Where the project is in its repository, to read `arg` from it. */
const repoOf = async (
  projectRoot: string,
  arg: string,
): Promise<Repo> => {
  const res = await git(projectRoot, [
    'rev-parse',
    '--is-shallow-repository',
    '--show-prefix',
  ])
  if (!res.ok) {
    if (/not a git repository/i.test(res.stderr)) {
      throw sideError(
        `Not in a git repository, so '${arg}' cannot be read: write both sides as paths to compare files`,
      )
    }
    throw sideError(
      `git could not open the repository of this project to read '${arg}'`,
      lines(res.stderr),
    )
  }
  // the prefix is empty at the top of the repository
  const [shallow, prefix = ''] = res.stdout.split('\n')
  return { prefix, shallow: shallow === 'true' }
}

/**
 * The commit `arg` names, in two steps: with `<arg>^{commit}` alone,
 * `:/<text>` would search for the suffix too.
 */
const resolveCommit = async (
  arg: string,
  { shallow }: Repo,
  { projectRoot, cwd }: SourceOptions,
) => {
  const object = await git(projectRoot, [
    'rev-parse',
    '--verify',
    '--end-of-options',
    arg,
  ])
  const commit =
    object.ok ?
      await verify(projectRoot, `${object.stdout}^{commit}`)
    : object
  if (commit.ok) {
    for (const line of lines(object.stderr)) {
      if (/^(warning|error):/.test(line))
        stderr(escapeUntrusted(line))
    }
    return commit.stdout
  }
  if (arg.includes(':') && !arg.startsWith(':/')) {
    throw usageError(
      `'${arg}' is not a commit: <revision>:<path> is not accepted, the lockfile of a revision is read from its commit`,
      arg,
    )
  }
  throw sideError(
    `'${arg}' is not ${object.ok ? 'a commit' : 'a revision of this repository'}` +
      (existsSync(resolve(cwd, arg)) ?
        `; to read the file, write it as a path: ./${arg}`
      : '') +
      (shallow ? SHALLOW : ''),
    lastLine(object.stderr),
  )
}

/**
 * The `name` and `version` of the importers' `package.json` in a git
 * tree (`<commit>:<prefix>`, or `:<prefix>` for the index): one
 * `cat-file --batch-check` says which are blobs of at most the cap, one
 * `cat-file --batch` reads those. A failure only loses names.
 */
const gitManifests = async (
  projectRoot: string,
  tree: string,
  data: LockfileData,
) => {
  const manifests = new Map<string, NormalizedManifest>()
  const wanted = importerPaths(data)
    .map(path => ({
      path,
      object: `${tree}${path === '.' ? '' : `${path}/`}package.json`,
    }))
    // one object per line
    .filter(({ object }) => !/[\r\n]/.test(object))
  const check = await git(
    projectRoot,
    ['cat-file', '--batch-check'],
    wanted.map(({ object }) => `${object}\n`).join(''),
  )
  const types = check.stdout.split('\n')
  const blobs = wanted.flatMap(({ path }, i) => {
    const [, id, size] =
      /^([0-9a-f]+) blob ([0-9]+)$/.exec(String(types[i])) ?? []
    return id && Number(size) <= MAX_MANIFEST_BYTES ?
        [{ path, id }]
      : []
  })
  if (!blobs.length) return manifests
  const res = await git(
    projectRoot,
    ['cat-file', '--batch'],
    blobs.map(({ id }) => `${id}\n`).join(''),
  )
  // sizes are in bytes
  const out = Buffer.from(res.stdout)
  let at = 0
  for (const { path, id } of blobs) {
    const eol = out.indexOf('\n', at)
    const [header, , size] = out.toString('utf8', at, eol).split(' ')
    // past text that is not UTF-8 the place is lost
    if (header !== id) break
    at = eol + 1 + Number(size)
    const manifest = nameAndVersion(out.toString('utf8', eol + 1, at))
    if (manifest) manifests.set(path, manifest)
    at++
  }
  return manifests
}

type GitResult = { ok: boolean; stdout: string; stderr: string }

/** git is missing, could not start or did not finish */
class NoGit extends Error {}

/**
 * git, with an argument list and a timeout. A non-zero exit is a
 * result: the caller says what it means for its side.
 */
const git = async (
  cwd: string,
  args: string[],
  input?: string,
): Promise<GitResult> => {
  try {
    const { stdout, stderr } = await spawn(args, {
      cwd,
      input,
      timeout: 30_000,
      // messages are read from git's stderr
      env: { ...process.env, LC_ALL: 'C', LANGUAGE: 'C' },
    })
    return { ok: true, stdout, stderr }
  } catch (er) {
    const result = (er as Error).cause as Partial<GitResult> & {
      status?: unknown
    }
    if (typeof result.status !== 'number') {
      throw new NoGit((er as Error).message)
    }
    return {
      ok: false,
      stdout: String(result.stdout),
      stderr: String(result.stderr),
    }
  }
}

const verify = (projectRoot: string, rev: string) =>
  git(projectRoot, [
    'rev-parse',
    '--verify',
    '--quiet',
    '--end-of-options',
    rev,
  ])

const lines = (text: string) =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean)

const lastLine = (text: string) => lines(text).at(-1)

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
const sideError = (
  message: string,
  found?: string | number | string[],
  code: 'EDIFF' | 'EUSAGE' = 'EDIFF',
) =>
  error(escapeUntrusted(message), {
    code,
    ...(found !== undefined && {
      found:
        typeof found === 'number' ? found
        : typeof found === 'string' ? escapeUntrusted(found)
        : found.map(escapeUntrusted),
    }),
  })

/** A mistake in the arguments: the command's usage is printed too. */
const usageError = (message: string, found: string | string[]) =>
  sideError(message, found, 'EUSAGE')

const tooLarge = (label: string, size: number) =>
  sideError(
    `The lockfile of ${label} is larger than ${MAX_LOCKFILE_BYTES / 1024 / 1024} MiB and was not read`,
    size,
  )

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
  if (text === undefined) throw tooLarge(label, stats.size)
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
 * The importers of a lockfile whose path stays inside the project.
 * Any other importer is named by its path.
 */
const importerPaths = (data: LockfileData) => {
  try {
    return lockfileImporterIDs(data)
      .map(importerPath)
      .filter(
        path =>
          path === '.' ||
          !(
            /^[a-z]:/i.test(path) ||
            path.split(/[\\/]/).some(part => !part || part === '..')
          ),
      )
  } catch {
    // the loader refuses this lockfile and says why
    return []
  }
}

/** The `name` and `version` of every importer's `package.json`. */
const diskManifests = (projectRoot: string, data: LockfileData) => {
  const manifests = new Map<string, NormalizedManifest>()
  const top = realpathSync(projectRoot)
  for (const path of importerPaths(data)) {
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
    return nameAndVersion(readFileSync(file, 'utf8'))
  } catch {
    return undefined
  }
}

const nameAndVersion = (
  text: string,
): NormalizedManifest | undefined => {
  try {
    const { name, version } = JSON.parse(text) as Record<
      string,
      unknown
    >
    return {
      ...(typeof name === 'string' && { name }),
      ...(typeof version === 'string' && { version }),
    }
  } catch {
    return undefined
  }
}
