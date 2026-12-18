import { error } from '@vltpkg/error-cause'
import {
  parse,
  Range,
  satisfies,
  Version,
  isRange,
} from '@vltpkg/semver'
import { Spec } from '@vltpkg/spec'
import { isSpec } from '@vltpkg/spec/browser'
import type {
  Manifest,
  Packument,
  RevDoc,
  RevDocEntry,
} from '@vltpkg/types'
import { readFileSync } from 'node:fs'

const parsedNodeVersion = Version.parse(process.version)

// Parsed versions by string, so each is parsed once across picks.
const versionCache = new Map<string, Version | undefined>()
const MAX_VERSION_CACHE = 32_768

const parsedVersion = (ver: string): Version | undefined => {
  const cached = versionCache.get(ver)
  if (cached !== undefined || versionCache.has(ver)) return cached
  const parsed = parse(ver)
  if (versionCache.size >= MAX_VERSION_CACHE) versionCache.clear()
  versionCache.set(ver, parsed)
  return parsed
}

// A packument's parseable versions, highest first, ranked once. Keyed
// weakly by its `versions` object, so the ranking lives and dies with it.
const rankCache = new WeakMap<object, [string, Version][]>()

const rankedVersions = (versions: object): [string, Version][] => {
  let ranked = rankCache.get(versions)
  if (ranked) return ranked
  ranked = []
  for (const ver of Object.keys(versions)) {
    const version = parsedVersion(ver)
    if (version) ranked.push([ver, version])
  }
  // stable: versions of equal precedence keep their key order
  ranked.sort(([, a], [, b]) => b.compare(a))
  rankCache.set(versions, ranked)
  return ranked
}

export type PickManifestOptions = {
  tag?: string
  before?: Date | number | string
  'node-version'?: string
  os?: string
  arch?: string
  libc?: string
}

export type Manifestish =
  | Pick<Manifest, 'engines' | 'os' | 'cpu' | 'libc'>
  | Pick<RevDocEntry, 'engines' | 'os' | 'cpu' | 'libc'>
export type Packumentish = Packument | RevDoc
export type PickManifestish<T extends Packumentish> =
  T extends RevDoc ? RevDocEntry : Manifest
export type ManiCheck<T extends Packumentish> = {
  version: Version
  deprecated: boolean
  platform: boolean
  prerelease: boolean
  mani: PickManifestish<T>
}

const isBefore = (
  version: string,
  before?: number,
  verTimes?: Record<string, string>,
): boolean => {
  if (!verTimes || !version || !before) return true
  const time = version && verTimes[version]
  return !!time && Date.parse(time) <= before
}

const checkList = (value: string, list?: string[] | string) => {
  if (typeof list === 'string') {
    list = [list]
  }
  // invalid list is equivalent to 'any'
  if (!Array.isArray(list)) return true
  if (list.length === 1 && list[0] === 'any') {
    return true
  }
  // match none of the negated values, and at least one of the
  // non-negated values, if any are present.
  let negated = 0
  let match = false
  for (const entry of list) {
    const negate = entry.startsWith('!')
    const test = negate ? entry.slice(1) : entry
    if (negate) {
      negated++
      if (value === test) {
        return false
      }
    } else {
      match = match || value === test
    }
  }
  return match || negated === list.length
}

/* c8 ignore start - Linux-only helper */
const isMusl = (file: string) =>
  file.includes('libc.musl-') || file.includes('ld-musl-')
/* c8 ignore stop */

/**
 * Path to the ldd binary used for filesystem-based libc detection.
 */
export const LDD_PATH = '/usr/bin/ldd'

/**
 * Detect libc family by reading the /usr/bin/ldd file.
 * Returns 'glibc', 'musl', null (detection ran but unknown)
 * or undefined (file not readable).
 */
export const getFamilyFromFilesystem = ():
  string | null | undefined => {
  /* c8 ignore start - Linux-only detection */
  try {
    const content = readFileSync(LDD_PATH, 'utf-8')
    if (content.includes('musl')) {
      return 'musl'
    }
    if (content.includes('GNU C Library')) {
      return 'glibc'
    }
    // File exists but content unrecognized
    return null
  } catch {
    // File not readable, return undefined to signal fallback needed
    return undefined
  }
  /* c8 ignore stop */
}

/**
 * Detect libc family by using process.report.getReport().
 * Returns 'glibc', 'musl', or null if detection fails.
 */
export const getFamilyFromReport = (): string | null => {
  /* c8 ignore start - Linux-only detection */
  try {
    const processReport = process.report as {
      excludeNetwork?: boolean
      getReport: () => unknown
    }
    const originalExclude = processReport.excludeNetwork === true
    processReport.excludeNetwork = true
    const report = processReport.getReport() as
      | {
          header?: { glibcRuntimeVersion?: string }
          sharedObjects?: string[]
        }
      | undefined
    processReport.excludeNetwork = originalExclude
    if (report?.header?.glibcRuntimeVersion) {
      return 'glibc'
    }
    if (
      Array.isArray(report?.sharedObjects) &&
      report.sharedObjects.some(isMusl)
    ) {
      return 'musl'
    }
  } catch {
    // detection failed
  }
  return null
  /* c8 ignore stop */
}

/**
 * Cached libc family detection result.
 * null means detection ran but couldn't determine, undefined means not cached yet.
 */
let cachedLibcFamily: string | null | undefined = undefined

/* c8 ignore start - test helper */
/** Reset the cached libc detection result. For testing only. */
export const resetLibcCache = (): void => {
  cachedLibcFamily = undefined
}
/* c8 ignore stop */

/**
 * Detect the libc family (glibc or musl) on Linux systems.
 * First tries filesystem-based detection (/usr/bin/ldd),
 * then falls back to process.report.
 * Returns undefined on non-Linux platforms or if detection fails.
 */
export const detectLibc = (): string | undefined => {
  /* c8 ignore start - Linux-only detection */
  // Return cached result if available (null means detection ran but failed)
  if (cachedLibcFamily !== undefined) {
    return cachedLibcFamily ?? undefined
  }

  // libc checks only work on linux
  if (process.platform !== 'linux') {
    cachedLibcFamily = null
    return undefined
  }

  // Try filesystem detection first
  let family = getFamilyFromFilesystem()

  // If filesystem detection didn't work, fall back to process.report
  if (!family) {
    family = getFamilyFromReport()
  }

  cachedLibcFamily = family
  return family ?? undefined
  /* c8 ignore stop */
}

/**
 * Call with a manifest and the node version and process platform/arch/libc
 * to check whether a version is suitable for the current platform.
 */
export const platformCheck = (
  mani: Manifestish,
  nodeVersion: Version | string,
  wantOs?: string,
  wantArch?: string,
  wantLibc?: string,
): boolean => {
  const { engines, os, cpu, libc } = mani
  if (engines) {
    const { node } = engines
    if (node && !satisfies(nodeVersion, node, true)) {
      return false
    }
  }
  if (wantOs && !checkList(wantOs, os)) return false
  if (wantArch && !checkList(wantArch, cpu)) return false
  // libc checks only apply when the package specifies libc requirements
  if (libc) {
    /* c8 ignore start - system specific */
    // if wantLibc is not provided, detect it
    const libcFamily = wantLibc ?? detectLibc()
    // if libc can't be determined, fail the check (can't install libc-specific packages)
    if (!libcFamily) return false
    if (!checkList(libcFamily, libc)) return false
    /* c8 ignore stop */
  }
  return true
}

const versionOk = (
  packument: Packumentish,
  version: string,
  nodeVersion: Version,
  os: string,
  arch: string,
  libc: string | undefined,
  before?: number,
) => {
  const mani = packument.versions[version]
  /* c8 ignore next */
  if (!mani) return false
  const { time } = packument
  return (
    isBefore(version, before, time) &&
    platformCheck(mani, nodeVersion, os, arch, libc)
  )
}

/**
 * Choose the most appropriate manifest from a packument.
 *
 * If `before` is set in the options, then the packument MUST
 * be a full non-minified Packument object. Otherwise, a minified packument
 * is fine.
 */
export function pickManifest<T extends Packumentish>(
  packument: T,
  wanted: Range | Spec | string,
  opts: PickManifestOptions = {},
): PickManifestish<T> | undefined {
  const {
    tag = 'latest',
    before,
    'node-version': nodeVersion,
    os = process.platform,
    arch = process.arch,
    libc,
  } = opts
  const nv =
    !nodeVersion ? parsedNodeVersion : Version.parse(nodeVersion)
  // detect libc if not provided
  const libcFamily = libc ?? detectLibc()

  // cast since 'time' might not be present on minified packuments
  const {
    name,
    time: verTimes,
    versions,
    'dist-tags': distTags,
  } = packument

  const time = before && verTimes ? +new Date(before) : Infinity
  let range: Range | undefined = undefined
  let spec: Spec | undefined = undefined
  if (typeof wanted === 'object') {
    if (isSpec(wanted)) {
      const f = wanted.final
      range = f.range
      spec = f
    } else if (isRange(wanted)) {
      range = wanted
    }
  } else {
    // no options here on purpose: only `range`/`distTag` are read, and
    // neither depends on the registry (the built-in default is used).
    spec = Spec.parse(`${name}@${wanted}`).final
    range = spec.range
  }

  if (!range) {
    if (!spec?.distTag) {
      throw error(
        'Only dist-tag or semver range specs are supported',
        { spec },
      )
    }
    // if there is an explicit dist tag, we must get that version.
    const ver = distTags[spec.distTag]
    if (!ver) return undefined
    // if the version in the dist-tags is before the before date, then
    // we use that.  Otherwise, we get the highest precedence version
    // prior to the dist-tag.
    const mani = versions[ver]
    if (
      mani &&
      versionOk(packument, ver, nv, os, arch, libcFamily, time)
    ) {
      return mani as PickManifestish<T>
    } else {
      range = new Range(`<=${ver}`)
    }
  }

  if (range.isAny) range = new Range('*', true)

  // if the range is *, then we prefer the 'latest' if available
  // but skip this if it should be avoided, in that case we have
  // to try a little harder.
  const defaultVer = distTags[tag]
  const defTagVersion =
    defaultVer ? Version.parse(defaultVer) : undefined
  if (
    defaultVer &&
    (range.isAny || defTagVersion?.satisfies(range)) &&
    versionOk(packument, defaultVer, nv, os, arch, libcFamily, time)
  ) {
    return versions[defaultVer] as PickManifestish<T>
  }

  // ok, actually have to scan the list, highest version first
  let found: ManiCheck<T> | undefined = undefined

  for (const [ver, version] of rankedVersions(versions)) {
    // nothing left can beat a non-deprecated, platform-matching
    // release, except an equal default-tag version (it wins ties)
    if (
      found?.platform &&
      !found.deprecated &&
      !found.prerelease &&
      (!defTagVersion || defTagVersion.greaterThan(version))
    ) {
      break
    }
    // skip versions the time map leaves out, and with a cutoff, those
    // published after it
    if (
      verTimes &&
      (before ? !isBefore(ver, time, verTimes) : !verTimes[ver])
    ) {
      continue
    }
    const mani = versions[ver] as PickManifestish<T>
    if (!version.satisfies(range)) {
      continue
    }
    const mc = {
      version,
      deprecated: !!mani.deprecated,
      platform: platformCheck(mani, nv, os, arch, libcFamily),
      prerelease: !!version.prerelease?.length,
      mani,
    }
    if (!found) {
      found = mc
      continue
    }

    const mok = !mc.deprecated && mc.platform
    const fok = !found.deprecated && found.platform

    if (mok !== fok) {
      if (mok) found = mc
    } else if (mc.platform !== found.platform) {
      if (mc.platform) found = mc
    } else if (mc.deprecated !== found.deprecated) {
      if (!mc.deprecated) found = mc
    } else if (found.prerelease !== mc.prerelease) {
      if (!mc.prerelease) found = mc
    } else if (defTagVersion?.equals(mc.version)) {
      found = mc
    }
  }
  return found?.mani
}
