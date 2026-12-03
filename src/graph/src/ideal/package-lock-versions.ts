import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const depFields = [
  'dependencies',
  'optionalDependencies',
  'devDependencies',
  'peerDependencies',
] as const

type PackageLockEntry = {
  version?: string
  link?: boolean
} & Partial<
  Record<(typeof depFields)[number], Record<string, string>>
>

/**
 * The versions an npm `package-lock.json` (lockfileVersion 2 or 3)
 * locked, keyed by the `name@spec` each dependent asked for, to seed a
 * first install that has no `vlt-lock.json` yet. Each spec maps to the
 * copy node would load for that dependent: the nearest
 * `node_modules/<name>` up from its folder. Undefined when there is
 * nothing to read.
 */
export const loadPackageLockVersions = (
  projectRoot: string,
): Map<string, string> | undefined => {
  let packages: Record<string, PackageLockEntry> | undefined
  try {
    packages = (
      JSON.parse(
        readFileSync(
          resolve(projectRoot, 'package-lock.json'),
          'utf8',
        ),
      ) as { packages?: Record<string, PackageLockEntry> }
    ).packages
  } catch {
    return
  }
  if (!packages) return
  const at = (dir: string, name: string) =>
    packages[`${dir && `${dir}/`}node_modules/${name}`]
  const versions = new Map<string, string>()
  for (const [path, entry] of Object.entries(packages)) {
    for (const field of depFields) {
      for (const [name, spec] of Object.entries(entry[field] ?? {})) {
        let dir = path
        let hit = at(dir, name)
        while (!hit && dir) {
          dir = dir.slice(0, Math.max(0, dir.lastIndexOf('/')))
          hit = at(dir, name)
        }
        const key = `${name}@${spec}`
        if (hit?.version && !hit.link && !versions.has(key)) {
          versions.set(key, hit.version)
        }
      }
    }
  }
  return versions
}
