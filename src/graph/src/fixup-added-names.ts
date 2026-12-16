import { basename } from 'node:path'
import { error } from '@vltpkg/error-cause'
import { Spec } from '@vltpkg/spec'
import { addKey } from './dependencies.ts'
import type { Dependency } from './dependencies.ts'
import type { Manifest } from '@vltpkg/types'
import type { SpecOptions } from '@vltpkg/spec'
import { calculateSaveValue } from './reify/calculate-save-value.ts'

/**
 * When adding new dependencies, it's very common to not have a dependency
 * name directly available to reference, e.g: `file:local/folder` or
 * `remote:tarball-url.tgz`. In these cases, a placeholder `(unknown)` name
 * is used in the `Spec` object and the `add` Map structure that holds
 * references to added dependencies will use the stringified spec as a key.
 *
 * This helper function fixes unknown names in the `add` map by replacing
 * placeholder specs with the correct names from the provided manifest.
 * A directory (`dir`, its resolved path) whose manifest has no name is
 * named after its basename.
 *
 * It also fixes empty bareSpec values (from CLI args like `vlt install foo`)
 * by calculating the proper semver range from the resolved manifest version.
 */
export const fixupAddedNames = (
  add: Map<string, Dependency> | undefined,
  manifest: Pick<Manifest, 'name' | 'version'> | undefined,
  options: SpecOptions,
  spec: Spec,
  dir?: string,
): Spec => {
  // Handle nameless dependencies
  const name = manifest?.name ?? (manifest && dir && basename(dir))
  if (add && name && spec.name === '(unknown)') {
    const key = addKey(spec)
    const s: Dependency | undefined = add.get(key)
    if (s) {
      if (
        !manifest?.name &&
        !(/^[^._]/.test(name) && encodeURIComponent(name) === name)
      ) {
        throw error(
          `Directory name is not a valid package name, name it: <name>@${spec.bareSpec}`,
          { code: 'EUSAGE', found: name },
        )
      }
      // removes the previous, placeholder entry key
      add.delete(key)
      // replaces spec with a version with the correct name
      spec = Spec.parse(name, spec.bareSpec, options)
      // updates the add map with the fixed up spec
      const n = {
        type: s.type,
        spec,
      }
      add.set(name, n)
    }
  }

  // Fix empty bareSpec (usually from CLI args like `vlt install foo`)
  // by calculating the proper semver range from the resolved manifest version
  if (add && manifest?.version && !spec.bareSpec) {
    const addEntry = add.get(spec.name)
    if (addEntry) {
      const saveValue = calculateSaveValue(
        spec.final.type,
        spec,
        undefined,
        manifest.version,
      )
      if (saveValue && saveValue !== spec.bareSpec) {
        spec = Spec.parse(spec.name, saveValue, options)
        addEntry.spec = spec
      }
    }
  }

  return spec
}
