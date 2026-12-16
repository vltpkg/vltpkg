import { splitDepID } from '@vltpkg/dep-id'
import { error } from '@vltpkg/error-cause'
import { PackageJson } from '@vltpkg/package-json'
import {
  defaultGitHostArchives,
  defaultGitHosts,
  defaultJsrRegistries,
  defaultRegistries,
  defaultRegistryName,
} from '@vltpkg/spec'
import { isRecordStringString } from '@vltpkg/types'
import { Monorepo } from '@vltpkg/workspaces'
import { readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadEdges } from './load-edges.ts'
import { loadNodes } from './load-nodes.ts'
import { Graph } from '../graph.ts'
import {
  LOCKFILE_VERSION,
  lockfileRegistry,
  lockfileRegistryAliases,
  scopeRegistryDefaults,
  usedRegistries,
} from './types.ts'
import type { PathScurry } from 'path-scurry'
import type { NormalizedManifest } from '@vltpkg/types'
import type { SpecOptions } from '@vltpkg/spec'
import type {
  LockfileData,
  OptionsChange,
  SpecCache,
} from './types.ts'
import type { GraphModifier } from '../modifiers.ts'

export type LoadOptions = SpecOptions & {
  /**
   * Whether `registry` is a default the caller filled in (the CLI config
   * does this), not a value the user configured. Lockfiles store and
   * compare the user's `registry` only.
   */
  registryIsDefault?: boolean

  /**
   * An optional {@link Graph} object to hydrate extra data from.
   */
  actual?: Graph
  /**
   * The project root dirname.
   */
  projectRoot: string
  /**
   * The project root manifest.
   */
  mainManifest: NormalizedManifest
  /**
   * The graph modifiers helper object.
   */
  modifiers?: GraphModifier
  /**
   * A {@link Monorepo} object, for managing workspaces
   */
  monorepo?: Monorepo
  /**
   * A {@link PackageJson} object, for sharing manifest caches
   */
  packageJson?: PackageJson
  /**
   * A {@link PathScurry} object, for use in globs
   */
  scurry?: PathScurry
  /**
   * Whether to throw an error if a manifest is missing when loading nodes.
   */
  throwOnMissingManifest?: boolean
  /**
   * Shared intern cache for parsed lockfile specs.
   */
  specCache?: SpecCache
  /**
   * Already-parsed lockfile data. When set, skips the filesystem read.
   */
  lockfileData?: LockfileData
}

const loadLockfile = (projectRoot: string, lockfilePath: string) =>
  JSON.parse(
    readFileSync(resolve(projectRoot, lockfilePath), {
      encoding: 'utf8',
    }),
  ) as LockfileData

export const loadData = (
  projectRoot: string,
  lockfilePath = 'vlt-lock.json',
) => loadLockfile(projectRoot, lockfilePath)

export const load = (options: LoadOptions): Graph => {
  const { projectRoot } = options
  return loadObject(
    options,
    options.lockfileData ??
      loadLockfile(projectRoot, 'vlt-lock.json'),
  )
}

export const loadHidden = (options: LoadOptions): Graph => {
  const { projectRoot } = options
  // Ensure that missing manifests throw an error when loading hidden lockfiles
  options.throwOnMissingManifest = true
  return loadObject(
    options,
    loadLockfile(projectRoot, 'node_modules/.vlt-lock.json'),
  )
}

/**
 * Removes entries from `items` that match the corresponding
 * entry in `defaultItems`, returning only non-default values.
 */
const removeDefaultItems = (
  defaultItems: Record<string, string>,
  items: Record<string, string>,
) => {
  const res: Record<string, string> = {}
  for (const [key, value] of Object.entries(items)) {
    if (!defaultItems[key] || defaultItems[key] !== value) {
      res[key] = value
    }
  }
  return res
}

const hasItems = (o: Record<string, unknown> | undefined) =>
  !!o && Object.keys(o).length > 0

/**
 * Builds a normalized options object from the current runtime config
 * using the same cleaning logic as `lockfile/save.ts` so that it can
 * be compared directly against the options stored in a lockfile.
 */
const buildCurrentOptions = (
  options: LoadOptions,
): LockfileData['options'] => {
  const cleanModifiers =
    (
      options.modifiers &&
      isRecordStringString(options.modifiers.config)
    ) ?
      options.modifiers.config
    : undefined

  const cleanRegistries =
    isRecordStringString(options.registries) ?
      removeDefaultItems(defaultRegistries, options.registries)
    : undefined

  const cleanScopeRegistries =
    isRecordStringString(options['scoped-registries']) ?
      removeDefaultItems(
        scopeRegistryDefaults(options['jsr-registries']),
        options['scoped-registries'],
      )
    : undefined

  const cleanJsrRegistries =
    isRecordStringString(options['jsr-registries']) ?
      removeDefaultItems(
        defaultJsrRegistries,
        options['jsr-registries'],
      )
    : undefined

  const cleanGitHosts =
    isRecordStringString(options['git-hosts']) ?
      removeDefaultItems(defaultGitHosts, options['git-hosts'])
    : undefined

  const cleanGitHostArchives =
    isRecordStringString(options['git-host-archives']) ?
      removeDefaultItems(
        defaultGitHostArchives,
        options['git-host-archives'],
      )
    : undefined

  const registry = lockfileRegistry(options)

  return {
    ...(hasItems(cleanModifiers) ?
      { modifiers: cleanModifiers }
    : {}),
    ...(hasItems(options.catalog) ?
      { catalog: options.catalog }
    : {}),
    ...(hasItems(options.catalogs) ?
      { catalogs: options.catalogs }
    : {}),
    ...(hasItems(cleanScopeRegistries) ?
      { 'scoped-registries': cleanScopeRegistries }
    : undefined),
    ...(hasItems(cleanJsrRegistries) ?
      { 'jsr-registries': cleanJsrRegistries }
    : undefined),
    ...(registry !== undefined ? { registry } : undefined),
    ...((
      options['default-registry-alias'] !== undefined &&
      options['default-registry-alias'] !== defaultRegistryName
    ) ?
      { 'default-registry-alias': options['default-registry-alias'] }
    : undefined),
    ...(hasItems(cleanRegistries) ?
      { registries: cleanRegistries }
    : undefined),
    ...(hasItems(cleanGitHosts) ?
      { 'git-hosts': cleanGitHosts }
    : undefined),
    ...(hasItems(cleanGitHostArchives) ?
      { 'git-host-archives': cleanGitHostArchives }
    : undefined),
  }
}

type OptionsValue =
  | string
  | Record<string, string>
  | Record<string, Record<string, string>>
  | undefined

// stored entry equal to a current default (e.g. a workaround that
// became the default) = no entry
const sectionDefaults: Record<string, Record<string, string>> = {
  registries: defaultRegistries,
  'jsr-registries': defaultJsrRegistries,
  'git-hosts': defaultGitHosts,
  'git-host-archives': defaultGitHostArchives,
}

const asRecord = (o: LockfileData['options']) =>
  o as Record<string, OptionsValue>

/** {@link scopeRegistryDefaults} under the lockfile's own `jsr-registries` */
const storedScopeRegistryDefaults = (
  stored: Record<string, OptionsValue>,
) => {
  const jsr = stored['jsr-registries']
  return scopeRegistryDefaults(
    isRecordStringString(jsr) ? jsr : undefined,
  )
}

const unionKeys = (
  a: Record<string, unknown> = {},
  b: Record<string, unknown> = {},
) => [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()

const diffRecords = (
  section: string,
  from: Record<string, string> = {},
  to: Record<string, string> = {},
  changes: OptionsChange[],
  prefix?: string,
) => {
  for (const key of unionKeys(from, to)) {
    if (from[key] !== to[key]) {
      changes.push({
        section,
        key: prefix === undefined ? key : `${prefix} ${key}`,
        from: from[key],
        to: to[key],
      })
    }
  }
}

/**
 * A lockfile that left `registries.npm` at the built-in default (vlt's
 * public npm mirror) did not pin it, so the current `registries.npm`
 * (e.g. an account mirror set by `vlt setup`) is not an options change.
 */
const withoutUnpinnedNpm = (
  to: Record<string, string> | undefined,
  stored: Record<string, string> | undefined,
) =>
  to && stored?.[defaultRegistryName] === undefined ?
    Object.fromEntries(
      Object.entries(to).filter(
        ([key]) => key !== defaultRegistryName,
      ),
    )
  : to

/**
 * The configured `registries.npm` when the stored lockfile left it at
 * the built-in default, else undefined.
 */
const unpinnedNpm = (
  current: Record<string, string> | undefined,
  stored: Record<string, string> | undefined,
) => {
  const url = current?.[defaultRegistryName]
  if (!url || url === defaultRegistries.npm) return undefined
  const pinned = stored?.[defaultRegistryName]
  return pinned === undefined || pinned === defaultRegistries.npm ?
      url
    : undefined
}

/**
 * Compares the current config against the `options` block of a lockfile
 * and returns the entries that differ. The comparison is per entry, so
 * reordering keys in `vlt.json` is not a change.
 *
 * When `aliases` is given (see {@link lockfileRegistryAliases}), the
 * `registries` entries that none of the lockfile's nodes and edges use
 * are left out of the comparison.
 */
export const diffLockfileOptions = (
  options: LoadOptions,
  lockfileOptions: LockfileData['options'] = {},
  aliases?: Set<string>,
): OptionsChange[] =>
  diffStoredOptions(lockfileOptions, buildCurrentOptions(options), {
    defaults: true,
    unpinnedNpm: true,
    aliases,
    defaultRegistryAlias: options['default-registry-alias'],
  })

/**
 * Compares two lockfile `options` blocks entry by entry, so key order
 * is not a change. Without `rules`, every entry is compared as stored.
 *
 * - `defaults`: a `from` entry equal to a built-in default is no entry.
 * - `unpinnedNpm`: see {@link withoutUnpinnedNpm}.
 * - `aliases`: only the `registries` entries in use (plus `npm` and
 *   `defaultRegistryAlias`) are compared.
 */
export const diffStoredOptions = (
  fromOptions: LockfileData['options'],
  toOptions: LockfileData['options'],
  rules: {
    defaults?: boolean
    unpinnedNpm?: boolean
    aliases?: Set<string>
    defaultRegistryAlias?: string
  } = {},
): OptionsChange[] => {
  const current = asRecord(toOptions)
  const stored = asRecord(fromOptions)
  const changes: OptionsChange[] = []
  for (const section of unionKeys(stored, current)) {
    const from = stored[section]
    const to = current[section]
    if (typeof from === 'string' || typeof to === 'string') {
      if (from !== to) {
        changes.push({
          section,
          from: from as string | undefined,
          to: to as string | undefined,
        })
      }
    } else if (section === 'catalogs') {
      for (const name of unionKeys(from, to)) {
        diffRecords(
          section,
          (
            from as Record<string, Record<string, string>> | undefined
          )?.[name],
          (
            to as Record<string, Record<string, string>> | undefined
          )?.[name],
          changes,
          name,
        )
      }
    } else {
      const defaults =
        section === 'scoped-registries' ?
          storedScopeRegistryDefaults(stored)
        : sectionDefaults[section]
      const storedRecord =
        rules.defaults && defaults && isRecordStringString(from) ?
          removeDefaultItems(defaults, from)
        : (from as Record<string, string> | undefined)
      if (section === 'registries') {
        // an alias nothing in the lockfile uses changes nothing, on
        // either side (a lockfile may still store one from before)
        const used = (record: Record<string, string> | undefined) =>
          record && rules.aliases ?
            usedRegistries(
              record,
              rules.aliases,
              rules.defaultRegistryAlias,
            )
          : record
        diffRecords(
          section,
          used(storedRecord),
          used(
            rules.unpinnedNpm ?
              withoutUnpinnedNpm(
                to as Record<string, string> | undefined,
                storedRecord,
              )
            : (to as Record<string, string> | undefined),
          ),
          changes,
        )
      } else {
        diffRecords(
          section,
          storedRecord,
          to as Record<string, string>,
          changes,
        )
      }
    }
  }
  return changes
}

export const loadObject = (
  options: LoadOptions,
  lockfileData: Omit<LockfileData, 'options' | 'lockfileVersion'> &
    Partial<Pick<LockfileData, 'options' | 'lockfileVersion'>>,
) => {
  const version = lockfileData.lockfileVersion
  // Lockfile version is required, likely a corrupted lockfile if missing
  if (version == null) {
    throw error('Missing lockfile version', {
      code: 'ELOCKFILEVERSION',
      found: version,
      wanted: LOCKFILE_VERSION,
    })
  }
  // Lockfile version must match current version
  if (version !== LOCKFILE_VERSION) {
    throw error(
      `Unsupported lockfile version.

  Run: \`vlt update\` to start a new, supported lockfile.`,
      {
        code: 'ELOCKFILEVERSION',
        found: version,
        wanted: LOCKFILE_VERSION,
      },
    )
  }

  const { mainManifest, scurry } = options
  const packageJson = options.packageJson ?? new PackageJson()
  const monorepo =
    options.monorepo ??
    Monorepo.maybeLoad(options.projectRoot, { packageJson, scurry })
  const {
    catalog = {},
    catalogs = {},
    'scoped-registries': scopedRegistriesOption,
    registry,
    registries,
    'default-registry-alias': defaultRegistryAlias,
    'git-hosts': gitHosts,
    'git-host-archives': gitHostArchives,
    /* c8 ignore next */
  } = lockfileData.options ?? {}
  // backwards-compat: legacy lockfiles wrote this field as `scope-registries`
  const scopeRegistries =
    scopedRegistriesOption ??
    (
      lockfileData.options as {
        'scope-registries'?: Record<string, string>
      }
    )['scope-registries']

  // the current config options are diffed against these once the
  // edges are loaded; when they differ the ideal builder must reset
  // edges and rebuild the graph.
  /* c8 ignore next */
  const lockfileOptions = lockfileData.options ?? {}

  // Optimize options merging - only create new objects when needed
  // the `registry` merged below is the lockfile's or the user's own,
  // never a default, so the flag does not carry over to the graph
  const { registryIsDefault: _, ...configOptions } = options
  const mergedOptions = {
    ...configOptions,
    // catalog entries are indirections resolved at parse time: prefer
    // the current config so loading a lockfile (e.g. the hidden
    // lockfile cache) yields the same edge specs as a fresh scan of
    // the project; fall back to the stored values so a standalone
    // lockfile still parses when the config no longer defines them
    catalog: hasItems(options.catalog) ? options.catalog : catalog,
    catalogs:
      hasItems(options.catalogs) ? options.catalogs : catalogs,
    'scoped-registries':
      scopeRegistries ?
        { ...options['scoped-registries'], ...scopeRegistries }
      : options['scoped-registries'],
    registry: registry ?? lockfileRegistry(options),
    'default-registry-alias':
      defaultRegistryAlias ?? options['default-registry-alias'],
    registries:
      registries ?
        { ...options.registries, ...registries }
      : options.registries,
    'git-hosts':
      gitHosts ?
        { ...options['git-hosts'], ...gitHosts }
      : options['git-hosts'],
    'git-host-archives':
      gitHostArchives ?
        { ...options['git-host-archives'], ...gitHostArchives }
      : options['git-host-archives'],
  }
  const graph = new Graph({
    ...mergedOptions,
    mainManifest,
    monorepo,
  })
  graph.unpinnedNpmRegistry = unpinnedNpm(
    options.registries,
    registries,
  )
  loadNodes(
    graph,
    lockfileData.nodes,
    mergedOptions,
    options.actual,
    options.throwOnMissingManifest,
  )
  // a `file:` tarball is extracted into the store, only a directory is
  // linked in place. the lockfile does not say which one a node is.
  for (const node of graph.nodes.values()) {
    if (!node.id.startsWith('file')) continue
    const [, path] = splitDepID(node.id)
    const st = statSync(resolve(options.projectRoot, path), {
      throwIfNoEntry: false,
    })
    // a missing path is a tarball by its extension, as in npm
    if (st ? st.isFile() : /\.(?:tgz|tar\.gz|tar)$/i.test(path)) {
      node.location = `./node_modules/.vlt/${node.id}/node_modules/${node.name}`
    }
  }
  // Skip interning when modifiers are active — they mutate Spec.overridden
  const specCache =
    options.modifiers || !options.specCache ?
      undefined
    : {
        specCache: options.specCache,
        prefix: JSON.stringify([
          lockfileOptions,
          mergedOptions.catalog,
          mergedOptions.catalogs,
        ]),
      }
  loadEdges(graph, lockfileData.edges, mergedOptions, specCache)

  // compared after the edges load: the aliases in use come from their
  // parsed specs, which resolve catalogs and nested registry specs
  const optionsChanges = diffLockfileOptions(
    options,
    lockfileOptions,
    lockfileRegistryAliases(
      Object.keys(lockfileData.nodes),
      [...graph.edges].map(edge => edge.spec),
    ),
  )
  graph.optionsChanges = optionsChanges
  graph.optionsChanged = optionsChanges.length > 0

  graph.sortNodes()
  return graph
}
