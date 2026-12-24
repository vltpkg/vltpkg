import type { ErrorCauseOptions } from '@vltpkg/error-cause'
import { error, typeError } from '@vltpkg/error-cause'
import type { Range } from '@vltpkg/semver'
import { parseRange } from '@vltpkg/semver'
import type {
  GitSelectorParsed,
  Scope,
  SpecLike,
  SpecOptions,
  SpecOptionsFilled,
  SpecType,
} from './types.ts'
import { assertPathSafeName } from './valid-name.ts'
export * from './types.ts'
export * from './valid-name.ts'

export const kCustomInspect = Symbol.for('nodejs.util.inspect.custom')

export const defaultRegistryName = 'npm'

export const defaultRegistries = {
  gh: 'https://npm.pkg.github.com/',
  npm: 'https://registry.vlt.io/upstream/npm/',
}

export const defaultJsrRegistries = { jsr: 'https://npm.jsr.io/' }

export const defaultGitHosts = {
  github: 'git+ssh://git@github.com:$1/$2.git',
  bitbucket: 'git+ssh://git@bitbucket.org:$1/$2.git',
  gitlab: 'git+ssh://git@gitlab.com:$1/$2.git',
  gist: 'git+ssh://git@gist.github.com/$1.git',
}

export const defaultGitHostArchives = {
  github:
    'https://codeload.github.com/$1/$2/legacy.tar.gz/$committish',
  bitbucket: 'https://bitbucket.org/$1/$2/get/$committish.tar.gz',
  gist: 'https://codeload.github.com/gist/$1/tar.gz/$committish',
  gitlab:
    'https://gitlab.com/api/v4/projects/$1%2F$2/repository/archive.tar.gz?sha=$committish',
}

/**
 * These are just for legacy support of urls that are supported by npm
 * and observed in the wild.
 *
 * Not configurable, because no more will be added. If you wish to define
 * custom git hosts, use it with the `'git-hosts'` and `'git-host-archives'`
 * options.
 */
export const gitHostWebsites = {
  github: 'https://github.com/',
  bitbucket: 'https://bitbucket.org/',
  gist: 'https://gist.github.com/',
  gitlab: 'https://gitlab.com/',
}

/**
 * Paths under a project on those sites that do not stand for the project
 * itself, eg an archive or a release asset.
 */
const gitHostFiles = {
  github: /^(?!tree(\/|$))./,
  bitbucket: /^(get|downloads|raw)\//,
  gist: /^raw(\/|$)/,
  gitlab: /(^|\/)(-\/|archive\.tar\.gz$)/,
}

export const defaultScopeRegistries = {
  '@jsr': 'https://npm.jsr.io/',
}

const fillOptions = (options?: SpecOptions): SpecOptionsFilled => ({
  catalogs: {},
  ...options,
  // after spread: explicit `catalog: undefined` gets default too
  catalog: options?.catalog ?? {},
  // built-in aliases are user/service-overridable: user config wins
  'jsr-registries': {
    ...defaultJsrRegistries,
    ...(options?.['jsr-registries'] ?? {}),
  },
  registry: options?.registry,
  'default-registry-alias':
    options?.['default-registry-alias'] ?? defaultRegistryName,
  // JSR packages name their JSR deps `@jsr/*`: send that scope to the
  // jsr alias unless the user maps it
  'scoped-registries': {
    '@jsr':
      options?.['jsr-registries']?.jsr ??
      defaultScopeRegistries['@jsr'],
    ...options?.['scoped-registries'],
  },
  'git-hosts':
    options?.['git-hosts'] ?
      {
        ...defaultGitHosts,
        ...options['git-hosts'],
      }
    : defaultGitHosts,
  registries: {
    ...defaultRegistries,
    ...(options?.registries ?? {}),
  },
  'git-host-archives':
    options?.['git-host-archives'] ?
      {
        ...defaultGitHostArchives,
        ...options['git-host-archives'],
      }
    : defaultGitHostArchives,
})

// every field fillOptions reads: a reassigned one refills the memo entry
const filledFrom = [
  'registry',
  'registries',
  'scoped-registries',
  'jsr-registries',
  'git-hosts',
  'git-host-archives',
  'default-registry-alias',
  'catalog',
  'catalogs',
] as const satisfies readonly (keyof SpecOptions)[]

const filled = new WeakMap<
  SpecOptions,
  { from: unknown[]; options: SpecOptionsFilled }
>()

const sameFields = (options: SpecOptions, from: unknown[]) => {
  let i = 0
  for (const k of filledFrom) {
    if (options[k] !== from[i++]) return false
  }
  return true
}

/**
 * Fill in the defaults for a set of spec options.
 *
 * Memoized per options object: the same object comes back until one of
 * the fields read here is reassigned. The result is shared, so treat it
 * (and `spec.options`) as read-only.
 */
export const getOptions = (
  options?: SpecOptions,
): SpecOptionsFilled => {
  if (!options) return fillOptions(options)
  const hit = filled.get(options)
  if (hit && sameFields(options, hit.from)) return hit.options
  const res = fillOptions(options)
  filled.set(options, {
    from: filledFrom.map(k => options[k]),
    options: res,
  })
  return res
}

const registryOptions = new WeakMap<
  SpecOptionsFilled,
  Map<string, SpecOptions>
>()

/** `{ ...options, registry }`, one object per options object and url */
const withRegistry = (
  options: SpecOptionsFilled,
  registry: string,
): SpecOptions => {
  let byUrl = registryOptions.get(options)
  if (!byUrl) {
    byUrl = new Map<string, SpecOptions>()
    registryOptions.set(options, byUrl)
  }
  let res = byUrl.get(registry)
  if (!res) byUrl.set(registry, (res = { ...options, registry }))
  return res
}

// RFC3986 scheme chars minus `.`, min 2 chars. Excludes windows drive
// letters (`C:/x`) and hostnames (`notgithub.com:user/repo`).
const protocolRE = /^([a-zA-Z][a-zA-Z0-9+-]+):/

/** Spec prefixes handled natively, not usable as alias names. */
export const builtinProtocols: ReadonlySet<string> = new Set([
  'catalog',
  'workspace',
  'registry',
  'file',
  'link',
  'http',
  'https',
  'git',
  'git+ssh',
  'git+http',
  'git+https',
  'git+file',
])

/**
 * Return the scheme if `str` starts with a protocol that is neither
 * built-in nor configured, otherwise `undefined`.
 */
const unknownProtocol = (
  str: string,
  options: SpecOptionsFilled,
): string | undefined => {
  const p = protocolRE.exec(str)?.[1]
  return (
      p === undefined ||
        builtinProtocols.has(p) ||
        p === options['default-registry-alias'] ||
        options.registries[p] !== undefined ||
        options['git-hosts'][p] !== undefined ||
        options['jsr-registries'][p] !== undefined
    ) ?
      undefined
    : p
}

/**
 * Various nameless scenarios that are handled in the
 * standard spec parsing and should return an unknown name.
 *
 * Returns `true` if the name can not be inferred, `false` otherwise.
 */
const startsWithSpecIdentifier = (
  spec: string,
  options: SpecOptionsFilled,
): boolean =>
  spec.startsWith('/') ||
  spec.startsWith('./') ||
  spec.startsWith('../') ||
  spec.startsWith('file:') ||
  spec.startsWith('link:') ||
  spec.startsWith('http:') ||
  spec.startsWith('https:') ||
  spec.startsWith('workspace:') ||
  spec.startsWith('catalog:') ||
  spec.startsWith('git@') ||
  spec.startsWith('git://') ||
  spec.startsWith('git+ssh://') ||
  spec.startsWith('git+http://') ||
  spec.startsWith('git+https://') ||
  spec.startsWith('git+file://') ||
  spec.startsWith('git@github.com') ||
  spec.startsWith('registry:') ||
  spec.startsWith('npm:') ||
  spec.startsWith('jsr:') ||
  spec.startsWith('gh:') ||
  // anything that starts with a known git host key, or a
  // custom registered registry protocol e.g: `github:`, `custom:`
  [
    ...Object.keys(options['git-hosts']),
    ...Object.keys(options.registries),
    ...Object.keys(options['jsr-registries']),
  ].some(key => spec.startsWith(`${key}:`)) ||
  unknownProtocol(spec, options) !== undefined

/**
 * Returns the location in which the first `@` value is found in a given
 * string, also takes into account that a string starting with @ is
 * using a scoped-name.
 */
const findFirstAt = (spec: string, hasScope: boolean) =>
  spec.indexOf('@', hasScope ? 1 : 0)

/**
 * Return `true` if a given spec string is likely to be a git spec.
 */
const findGitIdentifier = (spec: string): boolean =>
  spec.indexOf('#') > 2

/**
 * Return `true` if a given spec string is likely to be a file spec.
 */
const findFileIdentifier = (spec: string): boolean =>
  spec.includes('/')

/**
 * Injects the Node.js dependencies into the Spec class.
 */
export type NodeJSDependenciesOptions = {
  homedir: typeof import('os').homedir
  isAbsolute: typeof import('node:path').isAbsolute
  join: typeof import('node:path').join
  resolve: typeof import('node:path').resolve
  winPath: typeof import('node:path').win32
}

export const isSpec = (spec: unknown): spec is Spec =>
  typeof spec === 'object' &&
  spec !== null &&
  'spec' in spec &&
  'bareSpec' in spec &&
  'name' in spec &&
  'type' in spec &&
  'options' in spec &&
  typeof (spec as Spec).spec === 'string' &&
  typeof (spec as Spec).bareSpec === 'string' &&
  typeof (spec as Spec).name === 'string'

/**
 * Retrieves the short configured name of the default registry if one
 * is available.
 */
export const currentDefaultRegistryName = (
  registry: string,
  options: SpecOptions,
): string | undefined => {
  for (const [name, url] of Object.entries(
    options.registries /* c8 ignore next */ ?? {},
  )) {
    const specRegURL =
      registry.endsWith('/') ? registry : registry + '/'
    const knownRegURL = url.endsWith('/') ? url : url + '/'
    if (specRegURL === knownRegURL) {
      return name
    }
  }
}

/**
 * The base, isomorphic Spec implementation.
 */
export class Spec implements SpecLike<Spec> {
  /**
   * Create a Spec object from a full spec, name+bareSpec, or Spec object
   *
   * Note: If a Spec object is provided, it is returned as-is, without
   * investigating whether the options match.
   */
  static parse(
    name: string,
    bareSpec: string,
    options?: SpecOptions,
  ): Spec
  static parse(spec: string, options?: SpecOptions): Spec
  static parse(spec: Spec, options?: SpecOptions): Spec
  static parse(
    spec: Spec | string,
    bareOrOptions?: SpecOptions | string,
    options?: SpecOptions,
  ): Spec {
    return typeof spec === 'object' ? spec : (
        new this(spec, bareOrOptions, options)
      )
  }

  static parseArgs(specOrBareSpec: string, opts?: SpecOptions): Spec {
    const options = getOptions(opts ?? {})

    if (startsWithSpecIdentifier(specOrBareSpec, options)) {
      const parsed = this.parse('(unknown)', specOrBareSpec, options)
      // try to look into a potential parsed subspec for a name
      if (parsed.subspec) {
        const { namedJsrRegistry: jsrHost } = parsed
        if (!jsrHost) {
          parsed.name = parsed.subspec.name
        }
        parsed.spec = `${parsed.name}@${parsed.bareSpec}`
        assertPathSafeName(parsed.name, parsed.spec)
      }
      return parsed
    } else {
      const hasScope = specOrBareSpec.startsWith('@')
      const at = findFirstAt(specOrBareSpec, hasScope)
      if (at > -1) {
        return this.parse(
          specOrBareSpec.substring(0, at),
          specOrBareSpec.substring(at + 1),
          options,
        )
      } else if (
        findGitIdentifier(specOrBareSpec) ||
        (!hasScope && findFileIdentifier(specOrBareSpec))
      ) {
        return this.parse('(unknown)', specOrBareSpec, options)
      } else {
        // doesn't have an @, so it's just a name with no version
        return this.parse(`${specOrBareSpec}@`, options)
      }
    }
  }

  static nodejsDependencies?: NodeJSDependenciesOptions

  type: SpecType
  spec: string
  options: SpecOptionsFilled
  name: string
  scope?: Scope
  scopeRegistry?: string
  bareSpec: string
  gitRemote?: string
  gitSelector?: string
  gitSelectorParsed?: GitSelectorParsed
  gitCommittish?: string
  namedGitHost?: string
  namedGitHostPath?: string
  workspaceSpec?: string
  workspace?: string
  namedRegistry?: string
  namedJsrRegistry?: string
  registry?: string
  registrySpec?: string
  conventionalRegistryTarball?: string
  semver?: string
  range?: Range
  distTag?: string
  remoteURL?: string
  file?: string
  catalog?: string
  subspec?: Spec
  overridden = false
  #final?: Spec & { type: Exclude<SpecType, 'catalog'> }
  #toString?: string

  /**
   * Return the final entry in the chain of subspecs
   * When deciding which thing to actually fetch, spec.final is the thing
   * to look at.
   */
  get final(): Spec & { type: Exclude<SpecType, 'catalog'> } {
    if (this.#final) return this.#final
    const final = this.subspec ? this.subspec.final : this
    /* c8 ignore start - impossible */
    if (final.type === 'catalog') {
      throw error('invalid Spec.final value, type is "catalog"')
    }
    /* c8 ignore stop */
    return (this.#final = final as this & {
      type: Exclude<SpecType, 'catalog'>
    })
  }

  /**
   * Normally, the string value of a Spec is just the string passed in to
   * be parsed. However, in the case of a chain of subspecs, like
   * `foo@npm:bar@npm:baz@npm:quux@latest`, this simplifies out the middle
   * parts of the chain, returning just `foo@npm:quux@latest`
   */
  toString() {
    if (this.#toString !== undefined) return this.#toString
    let sub: Spec = this
    // we want the SECOND from the last in the chain
    while (sub.subspec?.subspec) sub = sub.subspec
    if (sub.subspec && sub.subspec.type !== 'registry')
      sub = sub.subspec
    return (this.#toString = this.name + '@' + sub.bareSpec)
  }

  declare ['constructor']: typeof Spec

  constructor(name: string, bareSpec: string, options?: SpecOptions)
  constructor(spec: string, options?: SpecOptions)
  constructor(
    spec: Spec | string,
    bareOrOptions?: SpecOptions | string,
    options?: SpecOptions,
  )
  constructor(
    spec: string,
    bareOrOptions?: SpecOptions | string,
    options: SpecOptions = {},
  ) {
    if (bareOrOptions && typeof bareOrOptions === 'object') {
      options = bareOrOptions
      bareOrOptions = undefined
    }
    this.options = getOptions(options)

    if (typeof bareOrOptions === 'string') {
      this.name = spec
      this.#parseScope(spec)
      this.bareSpec = bareOrOptions
      this.spec = `${this.name}@${bareOrOptions}`
      // the dependency alias becomes a path segment
      assertPathSafeName(this.name, this.spec)
    } else {
      this.spec = spec
      this.#assertKnownProtocol(spec)
      // Check if this spec starts with a known registry identifier
      // but exclude git specs like 'git@github:a/b'
      if (
        !spec.startsWith('git@') &&
        startsWithSpecIdentifier(spec, this.options) &&
        spec.includes(':') &&
        [
          ...Object.keys(this.options.registries),
          ...Object.keys(defaultRegistries),
        ].some(key => spec.startsWith(`${key}:`))
      ) {
        // For specs like 'gh:@octocat/hello-world@1.0.0', don't split at the @
        // Instead, set a temporary name and let the registry logic handle it
        this.name = spec
        this.bareSpec = spec
      } else {
        const hasScope = spec.startsWith('@')
        let at = findFirstAt(spec, hasScope)
        if (at === -1) {
          // assume that an unadorned spec is just a name at the default
          // registry
          at = spec.length
          spec += '@'
        }
        this.name = spec.substring(0, at)
        assertPathSafeName(this.name, spec)
        if (hasScope) this.#parseScope(this.name)
        this.bareSpec = spec.substring(at + 1)
      }
    }

    if (this.bareSpec.startsWith('catalog:')) {
      this.catalog = this.bareSpec.substring('catalog:'.length)
      const { catalog: defaultCatalog, catalogs = {} } = this.options
      const catalog =
        this.catalog ?
          Object.hasOwn(catalogs, this.catalog) ?
            catalogs[this.catalog]
          : undefined
        : Object.keys(defaultCatalog).length ? defaultCatalog
        : undefined
      if (!catalog) {
        throw this.#catalogError(
          this.catalog ?
            `Catalog "${this.catalog}" not found for ${this.spec}`
          : `Default catalog not found for ${this.spec}`,
        )
      }
      const catalogName =
        this.catalog ? `catalog "${this.catalog}"` : 'default catalog'
      const sub =
        Object.hasOwn(catalog, this.name) ?
          catalog[this.name]
        : undefined
      if (!sub) {
        throw this.#catalogError(
          `Package "${this.name}" not found in ${catalogName}`,
        )
      }
      // would recurse or resolve against another catalog
      if (sub.startsWith('catalog:')) {
        throw this.#error(
          `Catalog entry "${this.name}" in ${catalogName} cannot be a catalog: spec`,
          { code: 'ECONFIG', found: sub },
        )
      }
      this.subspec = Spec.parse(this.name, sub, this.options)
      this.type = 'catalog'
      this.registry = this.subspec.final.registry
      return
    }

    // legacy affordance: allow project urls like
    // 'https://github.com/user/project#commitish' because npm suports it and
    // this pattern is observed in the wild.
    if (this.bareSpec.startsWith('https://')) {
      for (const [name, origin] of Object.entries(gitHostWebsites)) {
        if (this.bareSpec.startsWith(origin)) {
          const parsed = new URL(this.bareSpec)
          const [user, project, ...rest] = parsed.pathname
            .replace(/\.git$/, '')
            .replace(/\/+/g, ' ')
            .trim()
            .split(' ')
          if (user && project) {
            const path = rest.join('/')
            // not the project itself: leave it to be fetched as is
            if (
              gitHostFiles[name as keyof typeof gitHostFiles].test(
                path,
              )
            )
              break
            // https://github.com/user/project/tree/ref
            const hash =
              name === 'github' && rest.length > 1 ?
                `#${rest.slice(1).join('/')}`
              : parsed.hash
            this.bareSpec = `${name}:${user}/${project}${hash}`
            this.spec = `${this.name}@${this.bareSpec}`
            break
          }
        }
      }
    }

    if (this.bareSpec.startsWith('workspace:')) {
      this.type = 'workspace'
      const ws = this.bareSpec.substring('workspace:'.length).trim()
      const w = ws.lastIndexOf('@')
      if (w === -1) {
        this.workspace = this.name
      } else {
        const wsName = ws.substring(0, w)
        if (
          !wsName ||
          wsName === '*' ||
          wsName === '~' ||
          wsName === '^' ||
          (wsName.startsWith('@') ?
            wsName.split('/').length !== 2 ||
            wsName.substring(1).includes('@')
          : wsName.includes('@'))
        ) {
          throw this.#error(
            'workspace: name must be a path or valid package name',
            { found: wsName },
          )
        }
        this.workspace = wsName
      }
      // workspace: is the same as workspace:*
      const wss = w === -1 ? ws : ws.substring(w + 1) || '*'
      const range = wss === '*' ? undefined : parseRange(wss)
      if (wss !== '*' && wss !== '~' && wss !== '^' && !range) {
        throw this.#error(
          'workspace: spec must be one of *, ~, or ^, or a valid semver range',
          {
            found: wss,
            wanted: `'*'|'~'|'^'|SemverRange`,
          },
        )
      }
      this.workspaceSpec = wss
      if (range) {
        this.semver = wss
        this.range = range
      }
      return
    }

    if (
      this.bareSpec.startsWith('git://') ||
      this.bareSpec.startsWith('git+ssh://') ||
      this.bareSpec.startsWith('git+http://') ||
      this.bareSpec.startsWith('git+https://') ||
      this.bareSpec.startsWith('git+file://') ||
      // legacy affordance
      this.bareSpec.startsWith('git@github.com')
    ) {
      if (this.bareSpec.startsWith('git@')) {
        this.bareSpec = `git+ssh://${this.bareSpec}`
        this.spec = `${this.name}@${this.bareSpec}`
      }
      this.type = 'git'
      // see if it's one of the known named hosts, and if so, prefer
      // the shorter syntax.
      for (const [name, host] of Object.entries(
        this.options['git-hosts'],
      )) {
        const s = host.indexOf('$')
        if (s > 0 && this.bareSpec.startsWith(host.substring(0, s))) {
          const p = this.bareSpec
            .substring(s)
            .replace(/\.git(#.*)?$/, '$1')
          this.bareSpec = `${name}:${p}`
          this.spec = `${this.name}@${this.bareSpec}`
          this.#parseHostedGit(name, host)
          this.type = 'git'
          return
        }
      }
      this.#parseGitSelector(this.bareSpec)
      return
    }

    // Check registries before git hosts to avoid conflicts
    const regs = Object.entries(this.options.registries)
    if (this.bareSpec.startsWith('registry:')) {
      const reg = this.bareSpec.substring('registry:'.length)
      const h = reg.indexOf('#')
      if (h === -1) {
        throw this.#error('registry: must include name/version')
      }
      this.type = 'registry'
      let url = reg.substring(0, h)
      if (!url.endsWith('/')) url += '/'
      const regSpec = reg.substring(h + 1)
      // filled options are shared: normalize into a copy
      let registries: Record<string, string> | undefined
      for (let [name, u] of regs) {
        if (!u.endsWith('/')) {
          u += '/'
          ;(registries ??= { ...this.options.registries })[name] = u
        }
        if (u === url) this.namedRegistry = name
      }
      if (registries) this.options = { ...this.options, registries }
      this.#parseRegistrySpec(regSpec, url)
      this.#guessRegistryTarball()
      return
    }

    for (const [host, url] of regs) {
      const h = `${host}:`
      if (this.bareSpec.startsWith(h)) {
        this.type = 'registry'
        this.namedRegistry = host
        this.#parseRegistrySpec(
          this.bareSpec.substring(h.length),
          url,
        ).namedRegistry ??= host

        // If we parsed a spec identifier, update the name and spec format
        if (this.subspec && this.name === this.bareSpec) {
          this.name = this.subspec.name
          this.spec = `${this.name}@${this.bareSpec}`
          // name derived from the bareSpec, eg `npm:../../x@1`
          assertPathSafeName(this.name, this.spec)
        }

        this.#guessRegistryTarball()
        return
      }
    }

    // spooky
    const ghosts = Object.entries(this.options['git-hosts'])
    for (const [name, template] of ghosts) {
      if (this.#parseHostedGit(name, template)) {
        this.type = 'git'
        return
      }
    }

    const jsrs = Object.entries(this.options['jsr-registries'])
    for (const [host, url] of jsrs) {
      const h = `${host}:`
      if (this.bareSpec.startsWith(h)) {
        this.type = 'registry'
        this.namedJsrRegistry = host
        this.#parseJsrRegistrySpec(
          this.bareSpec.substring(h.length),
          url,
        ).namedJsrRegistry ??= host
        return
      }
    }

    if (
      this.bareSpec.startsWith('https://') ||
      this.bareSpec.startsWith('http://')
    ) {
      this.remoteURL = this.bareSpec
      this.type = 'remote'
      return
    }

    // explicit file: url, or link: (a directory vlt does not manage)
    const prefix = this.bareSpec.substring(0, 5)
    if (prefix === 'file:' || prefix === 'link:') {
      this.type = 'file'
      const [path, uri] = getNormalizeFile(
        this.constructor.nodejsDependencies,
      )(`file:${this.bareSpec.substring(5)}`, this)
      this.file = path
      this.bareSpec = prefix + uri.replace(/\/+$/, '').substring(5)
      this.spec = `${this.name}@${this.bareSpec}`
      return
    }

    this.#assertKnownProtocol(this.bareSpec)

    // legacy! once upon a time, `user/project` was a shorthand for pulling
    // packages from github, instead of the more verbose and explicit
    // `github:user/project`.
    if (
      !this.bareSpec.startsWith('./') &&
      !this.bareSpec.startsWith('../') &&
      this.options['git-hosts'].github
    ) {
      const hash = this.bareSpec.indexOf('#')
      const up =
        hash === -1 ? this.bareSpec : this.bareSpec.substring(0, hash)
      if (up.split('/').length === 2) {
        this.bareSpec = `github:${this.bareSpec}`
        this.spec = `${this.name}@${this.bareSpec}`
        this.#parseHostedGit(
          'github',
          this.options['git-hosts'].github,
        )
        this.type = 'git'
        return
      }
    }

    // if it contains a / and isn't picked up in the github shorthand,
    // then convert to file: specifier
    if (
      this.bareSpec.includes('/') ||
      this.bareSpec === '.' ||
      this.bareSpec === '..'
    ) {
      this.type = 'file'
      const [file, uri] = getNormalizeFile(
        this.constructor.nodejsDependencies,
      )(`file:${this.bareSpec}`, this)
      this.bareSpec = uri
      this.spec = `${this.name}@${this.bareSpec}`
      this.file = file
      return
    }

    // at this point, must be either semver range or dist-tag
    this.type = 'registry'
    const range = parseRange(this.bareSpec)
    if (range) {
      this.semver = this.bareSpec.trim()
      this.range = range
    } else {
      this.distTag = this.bareSpec
    }
    this.registrySpec = this.bareSpec
    const {
      'scoped-registries': scopeRegs,
      registry,
      registries,
      'default-registry-alias': defaultAlias,
    } = this.options
    const scopeReg = this.scope && scopeRegs[this.scope]
    this.registry = scopeReg ?? registry ?? registries[defaultAlias]
    // no guessing the tarball for JSR registries
    for (const r of Object.values(this.options['jsr-registries'])) {
      if (this.registry === r) return
    }
    this.#guessRegistryTarball()
  }

  #parseScope(name: string) {
    if (!name.startsWith('@')) return
    const s = name.indexOf('/')
    if (s > 1 && s < name.length - 1) {
      const scope = name.substring(0, s) as Scope
      this.registry = this.scopeRegistry =
        this.options['scoped-registries'][scope]
      this.scope = scope
    }
  }

  #parseHostedGit(name: string, template: string) {
    if (this.bareSpec.startsWith(`${name}:`)) {
      const h = this.bareSpec.indexOf('#')
      const bare =
        h === -1 ? this.bareSpec : this.bareSpec.substring(0, h)
      const hash = h === -1 ? '' : this.bareSpec.substring(h)
      const hostPath = bare.substring(name.length + 1)
      if (!hostPath) {
        throw this.#error('invalid named git host specifier')
      }
      const split = hostPath.split('/')
      let t = template
      for (let i = 0; i < split.length; i++) {
        t = t.split(`$${i + 1}`).join(split[i])
      }
      t += hash
      this.namedGitHost = name
      this.namedGitHostPath = hostPath
      this.#parseGitSelector(t)
      const archiveHost = this.options['git-host-archives'][name]
      // no ref: the default branch, if the archive url can name it
      const head =
        !this.gitCommittish &&
        !this.range &&
        this.gitSelectorParsed?.path === undefined &&
        !!archiveHost?.includes('$committish')
      if (
        (this.gitCommittish || head) &&
        !this.gitSelectorParsed?.path
      ) {
        if (
          name === 'github' &&
          this.gitCommittish?.startsWith('pull/') &&
          this.gitCommittish.match(/\//g)?.length === 1
        ) {
          this.gitCommittish += '/head'
        }
        if (archiveHost) {
          this.type = 'remote'
          let t = archiveHost
          t = t
            .split('$committish')
            .join(this.gitCommittish || 'HEAD')
          for (let i = 0; i < split.length; i++) {
            t = t.split(`$${i + 1}`).join(split[i])
          }
          this.remoteURL = t
        }
      }
      return true
    }
    return false
  }

  /* c8 ignore start */
  [kCustomInspect](): string {
    return `@vltpkg/spec.Spec ${String(this)}`
  }
  /* c8 ignore stop */

  #guessRegistryTarball() {
    // only try to guess if it's a single comparator for a single version
    const { name, registry, range } = this.final
    if (!registry || !range?.isSingle) return
    const stripScope = /^@[^/]+\//
    // resolve relative to the registry URL so that any path component
    // (e.g. https://registry.example.com/npm/) is preserved. Using a
    // leading `/` would make the path absolute and discard that prefix.
    const base = registry.endsWith('/') ? registry : registry + '/'
    this.conventionalRegistryTarball = String(
      new URL(
        `${name}/-/${name.replace(stripScope, '')}-${range}.tgz`,
        base,
      ),
    )
  }

  #parseRegistrySpec(s: string, url: string) {
    // note: this takes priority over the scoped registry, if set
    this.registry = url
    this.subspec = this.constructor.parse(
      s,
      withRegistry(this.options, url),
    )
    return this.subspec
  }

  #parseJsrRegistrySpec(s: string, url: string) {
    this.registry = url
    // @luca/cases@jsr:1.x
    if (!s.startsWith('@')) s = `${this.name}@${s}`
    // If the name already starts with @jsr/, it's already in JSR npm
    // format and should be used as-is (e.g. from lockfile hydration)
    const name =
      s.startsWith('@jsr/') ? s : (
        `@jsr/${s.replace(/^@/, '').replace(/\//, '__')}`
      )
    this.subspec = this.constructor.parse(name, {
      ...this.options,
      'scoped-registries': {
        ...this.options['scoped-registries'],
        '@jsr': url,
      },
    })
    if (this.name === '(unknown)') {
      const nextAt = s.indexOf('@', 1)
      if (nextAt === -1) {
        this.name = s
      } else {
        this.name = s.substring(0, s.indexOf('@', 1))
      }
      // name derived from the bareSpec, eg `jsr:../../x@1`
      assertPathSafeName(this.name, s)
    }
    const reg = `${this.namedJsrRegistry}:`
    const n = `${reg}${this.name}`
    if (this.bareSpec.startsWith(n + '@')) {
      this.bareSpec = reg + this.bareSpec.substring(n.length + 1)
    } else if (this.bareSpec === n) {
      this.bareSpec = reg
    }
    this.spec = this.name + '@' + this.bareSpec
    return this.subspec
  }

  #assertKnownProtocol(str: string) {
    const proto = unknownProtocol(str, this.options)
    if (proto === undefined) return
    throw this.#error(`Protocol ${proto}: is not defined`, {
      found: `${proto}:`,
      validOptions: [
        ...new Set([
          ...builtinProtocols,
          this.options['default-registry-alias'],
          ...Object.keys(this.options.registries),
          ...Object.keys(this.options['git-hosts']),
          ...Object.keys(this.options['jsr-registries']),
        ]),
      ].map(p => `${p}:`),
    })
  }

  /** ECONFIG error listing defined catalogs & ones defining this dep */
  #catalogError(message: string) {
    const { catalog, catalogs = {} } = this.options
    const defined: [string, Record<string, string>][] = [
      ...(Object.keys(catalog).length ?
        [['', catalog] as [string, Record<string, string>]]
      : []),
      ...Object.entries(catalogs),
    ]
    const validOptions = defined.map(([n]) => `catalog:${n}`)
    const wanted = defined
      .filter(
        ([, c]) => Object.hasOwn(c, this.name) && !!c[this.name],
      )
      .map(([n]) => `catalog:${n}`)
    return this.#error(message, {
      code: 'ECONFIG',
      ...(validOptions.length ? { validOptions } : {}),
      ...(wanted.length ? { wanted } : {}),
    })
  }

  #error(message: string, extra: ErrorCauseOptions = {}) {
    return error(message, { spec: this.spec, ...extra }, this.#error)
  }

  #parseGitSelector(s: string) {
    const h = s.indexOf('#')
    if (h === -1) {
      this.gitRemote = s
      return
    }
    this.gitRemote = s.substring(0, h)
    this.gitSelector = s.substring(h + 1)
    const [selectorParsed, committish, range] =
      this.constructor.parseGitSelector(this.gitSelector, this)
    this.range = range
    this.gitCommittish = committish
    this.gitSelectorParsed = selectorParsed
  }

  /**
   * Should only ever be called with the bit that comes AFTER the #
   * in the git remote url.
   */
  static parseGitSelector(
    selector: string,
    spec?: Spec,
  ): [parsed: GitSelectorParsed, committish?: string, range?: Range] {
    if (!selector) return [{}]
    const split = selector.split('::')
    const first = split[0]
    let committish: string | undefined = undefined
    let range: Range | undefined = undefined
    const parsed: GitSelectorParsed = {}

    /* c8 ignore start - for TS's benefit */
    if (typeof first !== 'string') {
      throw typeError('impossible', {
        found: first,
        wanted: String,
      })
    }
    /* c8 ignore stop */
    if (!first.includes(':')) {
      committish = first
      split.shift()
    }
    for (const kv of split) {
      const c = kv.indexOf(':')
      /* c8 ignore next */
      if (c === -1) continue
      const k = kv.substring(0, c)
      const v = kv.substring(c + 1)
      if (k === 'semver') {
        if (committish) {
          throw error(
            'Cannot specify a semver range and committish value',
            { spec },
          )
        }
        range = parseRange(v)
        if (!range) {
          throw error(`Invalid git tag semver range: ${v}`, { spec })
        }
      }
      if (k === 'semver' || k === 'path') {
        if (k === 'path') {
          if (
            /* c8 ignore next */ this.nodejsDependencies?.isAbsolute(
              v,
            ) ||
            /(^|\/|\\)\.\.($|\\|\/)/.test(v)
          ) {
            throw error('Invalid path in git selector', { spec })
          }
          // normalize
          /* c8 ignore start */
          parsed.path = (
            this.nodejsDependencies ?
              this.nodejsDependencies.join('/', v).substring(1)
            : v).replace(/\\/g, '/')
          /* c8 ignore stop */
        } else {
          parsed[k] = v
        }
      }
    }
    return [parsed, committish, range]
  }
}

// normalize our kinda-sorta spec compliant `file:` specifiers
//
// For historical reasons, we need to support a lot of non-spec-compliant
// behaviors, but this massages the result into a *slightly* less offensive
// shape.
//
// The result will be either a fully compliant `file://` with an absolute path,
// or a `file:` with a relative path starting with `~`, `./`, or `../`.
export const getNormalizeFile =
  (opts?: NodeJSDependenciesOptions) =>
  (bareSpec: string, spec: Spec): [path: string, uri: string] => {
    const slashes = bareSpec.substring(
      'file:'.length,
      'file://'.length,
    )
    const pref = `file:${slashes === '//' ? slashes : ''}`
    const rest = bareSpec.substring(pref.length)

    // default to '/' because eol == '/' for parsing purposes
    const [a = '', b = '/', c = '/', d = '/'] = rest.split('', 4)

    if (!a) {
      // file:// => file:.
      // file: => file:.
      return ['.', 'file:.']
    }

    if (
      (a === '/' && b === '~' && c !== '/') ||
      (a === '~' && b !== '/')
    ) {
      throw error(
        `invalid file: specifier. '~username' not supported`,
        { spec },
      )
    }

    if (a === '~') {
      // file://~ => file:~
      // file://~/x => file:~/x
      return /* c8 ignore start */ opts ?
          [
            opts.resolve(opts.homedir(), rest.substring(2)),
            `file:${rest}`,
          ]
        : [rest, `file:${rest}`]
    }

    if (a === '/' && b === '~') {
      // file:///~ => file:~
      // file:/~/x => file:~/x
      /* c8 ignore start - tested in test/index.ts */
      return opts ?
          [
            opts.resolve(opts.homedir(), rest.substring(3)),
            `file:${rest.substring(1)}`,
          ]
        : /* c8 ignore stop */
          [rest.substring(1), `file:${rest.substring(1)}`]
    }

    if (
      a === '/' &&
      b === '.' &&
      (c === '/' || (c === '.' && d === '/'))
    ) {
      // file:/./x => file:./x
      // file:///./x => file:./x
      // file:/../x => file:../x
      // file://../x => file:../x
      return [rest.substring(1), `file:${rest.substring(1)}`]
    }

    if (a === '.' && (b === '/' || (b === '.' && c === '/'))) {
      // file://. => file:.
      // file://./x => file:./x
      // file://../x => file:../x
      return [rest, `file:${rest}`]
    }

    if (slashes === '//') {
      // must be valid URI, since we ruled out relative and homedir above

      // not relative, but note that file://host/share is
      // windows-specific and does not work on darwin, so disallow it.
      try {
        const parsed = new URL(bareSpec)
        if (parsed.host) {
          if (parsed.host !== 'localhost') {
            throw error(
              `invalid file:// specifier. host must be empty or 'localhost'`,
              {
                spec,
                found: parsed.host,
                validOptions: ['', 'localhost'],
              },
            )
          }
        }
        // normalize blank authority
        // file://X:/foo => file:///X:/foo
        // file://localhost/x => file:///x
        // interpret a `file:///D:/x` as `D:/x` though
        return [
          parsed.pathname.replace(/^\/([a-zA-Z]:\/)/, '$1'),
          `file://${parsed.pathname}`,
        ]
      } catch (er) {
        // invalid URI for other reasons, eg file://x\u0000y/z
        throw error('invalid file:// specifier', {
          spec,
          cause: er,
        })
      }
    }

    // no //, no authority, be ungovernable

    /* c8 ignore start */
    if (opts?.winPath.isAbsolute(rest)) {
      // file:/absolute => file:///absolute
      // file:/D:/foo => file:///D:/foo
      return [rest, `file://${rest}`]
    }
    /* c8 ignore stop */

    // file:x => file:./x
    return [`./${rest}`, `file:./${rest}`]
  }
