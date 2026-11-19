import { error } from '@vltpkg/error-cause'
import { isErrorWithCause, isObject } from '@vltpkg/types'
import {
  defaultRegistries,
  defaultRegistryName,
  Spec,
} from '@vltpkg/spec'
import type { SpecOptions } from '@vltpkg/spec'
import { readCliState, setCliState } from './cli-state.ts'
import { selectRegistry } from './select-registry.ts'
import type { RegistryCandidate } from './select-registry.ts'
import type { LoadedConfig } from './config/index.ts'

/**
 * A write or account command has no registry the user configured. The
 * built-in `npm` alias is a read-only public mirror, so it never
 * satisfies these commands.
 */
export const missingRegistryError = (): Error =>
  error(
    [
      'Missing registry configuration.',
      '',
      "vlt's built-in `npm` registry is a read-only public mirror, so this",
      'command needs a registry you configure. Run `vlt setup` to use your',
      'vlt.io account, pass `--registry=<url>`, or, to publish, set',
      '`publishConfig.registry` in package.json.',
      '',
      'See https://docs.vlt.sh/cli for other ways to set a registry.',
    ].join('\n'),
    { code: 'ECONFIG' },
  )

/** Ensure a registry URL ends with a single trailing slash. */
export const normalizeRegistryURL = (url: string): string =>
  url.replace(/\/*$/, '/')

/**
 * A spec used a `name:` prefix that no registry alias or git host
 * defines.
 */
export const unknownSpecPrefixError = (
  prefix: string,
  spec: string,
  validOptions?: unknown[],
): Error =>
  error(
    [
      `Unknown spec prefix "${prefix}:" in "${spec}".`,
      '',
      `Define it with \`--registries ${prefix}=<url>\` or`,
      `\`--git-hosts ${prefix}=<template>\` (add \`--save-config\` to keep`,
      `it in vlt.json), or run \`vlt config set registries.${prefix}=<url>\`.`,
    ].join('\n'),
    { code: 'ECONFIG', found: `${prefix}:`, validOptions },
  )

/**
 * Turn a spec parse error about an unknown `name:` prefix into
 * {@link unknownSpecPrefixError}. Other values are returned as is.
 */
export const asUnknownSpecPrefix = (er: unknown): unknown => {
  const { found, spec, validOptions } = (
    isErrorWithCause(er) && isObject(er.cause) ?
      er.cause
    : {}) as {
    found?: unknown
    spec?: unknown
    validOptions?: unknown[]
  }
  return (
      typeof found === 'string' &&
        /^[^:]+:$/.test(found) &&
        typeof spec === 'string' &&
        (er as Error).message.startsWith('Protocol ')
    ) ?
      unknownSpecPrefixError(found.slice(0, -1), spec, validOptions)
    : er
}

/**
 * Parse a positional arg, turning an unknown `name:` prefix into an
 * `ECONFIG` that says how to define it.
 */
export const parseSpecArg = (
  item: string,
  options: SpecOptions,
): Spec => {
  try {
    return Spec.parseArgs(item, options)
  } catch (er) {
    throw asUnknownSpecPrefix(er)
  }
}

/**
 * Install-related commands need the alias that bare specs resolve
 * through (not merely some other configured registry) so packages and
 * transitive deps get stable, alias-keyed DepIDs. That alias is
 * `registries.npm` (built in: vlt's public npm mirror) unless
 * `default-registry-alias` points elsewhere, so this is only reachable
 * when that alias has no URL.
 */
export const missingNpmRegistryError = (
  alias: string = defaultRegistryName,
): Error =>
  error(
    [
      `Missing ${alias} registry configuration.`,
      '',
      `Bare specs resolve through the \`registries.${alias}\` alias`,
      '(`default-registry-alias`), which has no URL. Set it with',
      `\`vlt config set registries.${alias}=<url>\`, or point`,
      '`default-registry-alias` at a configured alias.',
      '',
      'See https://docs.vlt.sh/cli for other ways to set a registry.',
    ].join('\n'),
    { code: 'ECONFIG' },
  )

/**
 * Multiple registries are configured and none was selected. Used in
 * non-interactive contexts where we cannot prompt and there is no
 * `default-registry-alias` to fall back to.
 */
export const ambiguousRegistryError = (
  candidates: RegistryCandidate[],
): Error =>
  error(
    [
      'Multiple registries are configured; specify which one to use.',
      '',
      'Run `vlt registry <alias> <command>` with one of:',
      ...candidates.map(c => `  ${c.alias} -> ${c.url}`),
    ].join('\n'),
    {
      code: 'ECONFIG',
      validOptions: candidates.map(c => c.alias),
    },
  )

/**
 * Resolve a named registry alias to its URL, throwing an `ECONFIG`
 * error (listing the known aliases) when the alias is not configured.
 */
export const resolveRegistryAlias = (
  conf: LoadedConfig,
  alias: string,
): string => {
  const url = conf.options.registries[alias]
  if (!url) {
    throw error(`Unknown registry alias: ${alias}`, {
      code: 'ECONFIG',
      found: alias,
      validOptions: Object.keys(conf.options.registries),
    })
  }
  return url
}

/**
 * Whether `alias` resolves to vlt's built-in, read-only npm mirror.
 * A user-configured `npm` alias (any other URL) is not it.
 */
export const isBuiltinMirror = (
  alias: string,
  url: string,
): boolean =>
  alias === defaultRegistryName && url === defaultRegistries.npm

/**
 * The registries the user has actually configured, when no explicit
 * `--registry` URL is set. Order follows the `registries` config (which
 * preserves insertion order).
 *
 * Built-in defaults (`gh`, and the read-only `npm` mirror) are excluded
 * so they don't implicitly satisfy "a registry is configured" for
 * account/auth commands. A built-in alias the user has overridden to a
 * different URL counts as configured. The built-in `gh` alias can still
 * be targeted explicitly via `vlt registry gh <cmd>`; the built-in
 * `npm` mirror cannot, since it is read-only.
 */
const gatherCandidates = (
  conf: LoadedConfig,
): RegistryCandidate[] => {
  const builtins = defaultRegistries as Record<string, string>
  return Object.entries(conf.options.registries)
    .filter(([alias, url]) => builtins[alias] !== url)
    .map(([alias, url]) => ({ alias, url }))
}

/**
 * Whether the config provides a registry a `needsRegistry: 'write'`
 * command could act against without prompting for setup. True when an
 * explicit `--registry` URL is set or the user has configured at least
 * one non-default registry alias. Kept consistent with
 * {@link resolveRegistry} so the pre-command gate never rejects a config
 * the resolver would otherwise accept or prompt for.
 */
export const hasConfiguredRegistry = (conf: LoadedConfig): boolean =>
  !!conf.get('registry') || gatherCandidates(conf).length > 0

/**
 * Whether the alias bare specs resolve through has a URL (the built-in
 * `npm` mirror counts): `registries.npm` by default, or whatever
 * `default-registry-alias` points at. A scalar `--registry` or some
 * unrelated alias is not enough: install-related commands need the
 * default alias itself.
 * Kept next to {@link hasConfiguredRegistry} so both pre-command
 * gates share the same config surface.
 */
export const hasNpmRegistry = (conf: LoadedConfig): boolean =>
  !!conf.options.registries[conf.options['default-registry-alias']]

/**
 * Whether a read-only command (`needsRegistry: 'read'`) has a registry
 * to fetch from: anything {@link hasConfiguredRegistry} accepts, or the
 * default alias (the built-in `npm` mirror unless configured).
 */
export const hasReadableRegistry = (conf: LoadedConfig): boolean =>
  hasConfiguredRegistry(conf) || hasNpmRegistry(conf)

/**
 * Synchronous, non-interactive registry resolution used by
 * programmatic callers. Precedence: explicit alias > `--registry`
 * scalar > single configured alias > `default-registry-alias`. Throws
 * when nothing is configured or the choice is ambiguous.
 */
export const requireRegistry = (
  conf: LoadedConfig,
  alias?: string,
): string => {
  if (alias !== undefined) return resolveWriteAlias(conf, alias)
  const registry = conf.get('registry')
  if (registry) return registry
  const candidates = gatherCandidates(conf)
  const [first, second] = candidates
  if (!first) throw missingRegistryError()
  if (!second) return first.url
  const defaultUrl = configuredDefaultUrl(conf)
  if (defaultUrl) return defaultUrl
  throw ambiguousRegistryError(candidates)
}

/** `cli-state.json` key of the registry picked in the prompt */
const lastPickKey = 'registry-select-default-value'

/**
 * Resolve the registry a command should act against.
 *
 * Precedence: explicit `alias` (from `vlt registry <alias> <cmd>`) >
 * `--registry` URL scalar > the single configured alias. When multiple
 * aliases are configured and none was chosen, prompt interactively on a
 * TTY (pre-selecting the registry picked last time in the project),
 * otherwise fall back to `default-registry-alias`, else error.
 */
export const resolveRegistry = async (
  conf: LoadedConfig,
  {
    alias,
    interactive = process.stdin.isTTY,
    input,
    output,
  }: {
    alias?: string
    interactive?: boolean
    input?: NodeJS.ReadableStream
    output?: NodeJS.WritableStream
  } = {},
): Promise<string> => {
  if (alias !== undefined) return resolveWriteAlias(conf, alias)
  const registry = conf.get('registry')
  if (registry) return registry
  const candidates = gatherCandidates(conf)
  const [first, second] = candidates
  if (!first) throw missingRegistryError()
  if (!second) return first.url

  const defaultAlias = conf.options['default-registry-alias']
  if (interactive) {
    const state = await readCliState(conf.projectRoot)
    const last = candidates.find(c => c.url === state[lastPickKey])
    const url = await selectRegistry(candidates, {
      defaultAlias: last?.alias ?? defaultAlias,
      input,
      output,
    })
    await setCliState(conf.projectRoot, lastPickKey, url)
    return url
  }
  const defaultUrl = configuredDefaultUrl(conf)
  if (defaultUrl) return defaultUrl
  throw ambiguousRegistryError(candidates)
}

/**
 * {@link resolveRegistryAlias} for account/auth commands: the built-in
 * `npm` mirror is read-only, so naming it is a missing registry.
 */
const resolveWriteAlias = (
  conf: LoadedConfig,
  alias: string,
): string => {
  const url = resolveRegistryAlias(conf, alias)
  if (isBuiltinMirror(alias, url)) throw missingRegistryError()
  return url
}

/**
 * The `default-registry-alias` URL used as the non-interactive
 * fallback, unless it is the built-in, read-only `npm` mirror.
 */
const configuredDefaultUrl = (
  conf: LoadedConfig,
): string | undefined => {
  const alias = conf.options['default-registry-alias']
  const url = conf.options.registries[alias]
  return url && !isBuiltinMirror(alias, url) ? url : undefined
}
