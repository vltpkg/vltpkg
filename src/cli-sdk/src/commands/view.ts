import * as dotProp from '@vltpkg/dot-prop'
import { error } from '@vltpkg/error-cause'
import { PackageInfoClient } from '@vltpkg/package-info'
import { SecurityArchive } from '@vltpkg/security-archive'
import { parse } from '@vltpkg/semver'
import { Spec } from '@vltpkg/spec'
import { commandUsage } from '../config/usage.ts'
import {
  code,
  compare,
  doc,
  kv,
  mdValue,
  pkgId,
  text,
  truncated,
  val,
} from '../markdown.ts'
import { createStubNode } from '../stub-node.ts'
import type { Manifest, Packument } from '@vltpkg/types'
import type {
  PackageReportData,
  PackageAlert,
} from '@vltpkg/security-archive'
import type { LoadedConfig } from '../config/index.ts'
import type { CommandFn, CommandUsage } from '../index.ts'
import type { ViewOptions, Views } from '../view.ts'

export const needsRegistry = 'read'

export const usage: CommandUsage = () =>
  commandUsage({
    command: 'view',
    usage: [
      '<pkg>[@<version>] [<field>]',
      '<pkg>[@<version>] [--view=human | json | markdown]',
    ],
    description: `View registry information about a package.

      Fetches and displays packument and manifest data for a given
      package from the registry.

      When a specific field is provided, only that field value is
      displayed. Use dot-prop syntax to access nested fields
      (e.g., \`dist-tags.latest\`, \`dependencies.lodash\`).

      Security data from the vlt security archive is shown when
      available, including scores and alerts.

      Use \`.\` (or no args) for the package in the current directory
      (nearest package.json), \`.@<version>\` to pick a version.
      Private packages show local package.json info.`,
    examples: {
      express: {
        description: 'View info about the latest version of express',
      },
      'express@4.18.2': {
        description: 'View info about a specific version',
      },
      'express versions': {
        description: 'List all published versions',
      },
      'express dist-tags': {
        description: 'Show all dist-tags',
      },
      'express dependencies': {
        description: 'Show dependencies of the latest version',
      },
      'express dist-tags.latest': {
        description: 'Show the latest dist-tag value',
      },
      '.': {
        description: 'View the package in the current directory',
      },
      '. version': {
        description:
          'Show the latest published version of the current package',
      },
    },
    options: {
      view: {
        value: '[human | json | markdown]',
        description:
          'Output format. Defaults to human-readable or json if no tty.',
      },
    },
  })

export type ViewResult = {
  /** The full packument data from the registry */
  packument: Packument
  /** The resolved manifest for the requested version */
  manifest: Manifest
  /** Security report data, if available */
  security?: PackageReportData
  /** The specific field value if a field was requested */
  fieldValue?: unknown
  /** The field path that was requested */
  fieldPath?: string
}

const formatScore = (score: number): string =>
  `${Math.round(score * 100)}/100`

const formatAlertSeverity = (
  severity: PackageAlert['severity'],
): string => {
  // widened: the feed spells medium `middle`, which the declared type
  // does not list, so it rendered as `[MIDDLE]`
  const level: unknown = severity
  switch (level) {
    case 'critical':
      return '[CRITICAL]'
    case 'high':
      return '[HIGH]'
    case 'middle':
    case 'medium':
      return '[MEDIUM]'
    case 'low':
      return '[LOW]'
    /* c8 ignore next 2 */
    default:
      return `[${String(level).toUpperCase()}]`
  }
}

const formatSecurity = (report: PackageReportData): string => {
  const lines: string[] = []

  const { score, alerts } = report
  lines.push('')
  lines.push('security:')
  lines.push(`  score: ${formatScore(score.overall)}`)
  lines.push(`    license: ${formatScore(score.license)}`)
  lines.push(`    maintenance: ${formatScore(score.maintenance)}`)
  lines.push(`    quality: ${formatScore(score.quality)}`)
  lines.push(`    supply chain: ${formatScore(score.supplyChain)}`)
  lines.push(`    vulnerability: ${formatScore(score.vulnerability)}`)

  if (alerts.length > 0) {
    lines.push(`  alerts: ${alerts.length}`)
    for (const alert of alerts) {
      lines.push(
        `    ${formatAlertSeverity(alert.severity)} ${alert.type}: ${alert.key} (${alert.category})`,
      )
    }
  } else {
    lines.push('  alerts: none')
  }

  return lines.join('\n')
}

const formatDependencyCount = (manifest: Manifest): string[] => {
  const lines: string[] = []
  const deps = Object.keys(manifest.dependencies ?? {}).length
  const devDeps = Object.keys(manifest.devDependencies ?? {}).length
  const optDeps = Object.keys(
    manifest.optionalDependencies ?? {},
  ).length
  const peerDeps = Object.keys(manifest.peerDependencies ?? {}).length

  const parts: string[] = []
  if (deps > 0) parts.push(`${deps} dependencies`)
  if (devDeps > 0) parts.push(`${devDeps} dev`)
  if (optDeps > 0) parts.push(`${optDeps} optional`)
  if (peerDeps > 0) parts.push(`${peerDeps} peer`)

  if (parts.length > 0) {
    lines.push(`deps: ${parts.join(', ')}`)
  }

  return lines
}

const formatHuman = (result: ViewResult): string => {
  const { packument, manifest, security } = result

  const lines: string[] = []

  // Name and version
  const name = manifest.name ?? packument.name
  const version = manifest.version ?? ''
  lines.push(version ? `${name}@${version}` : name)

  // Description
  if (manifest.description) {
    lines.push(manifest.description)
  }

  lines.push('')

  // License
  if (manifest.license) {
    lines.push(`license: ${manifest.license}`)
  }

  // Homepage
  if (manifest.homepage) {
    lines.push(`homepage: ${manifest.homepage}`)
  }

  // Repository
  if (manifest.repository) {
    const repo =
      typeof manifest.repository === 'string' ?
        manifest.repository
      : manifest.repository.url
    if (repo) {
      lines.push(`repository: ${repo}`)
    }
  }

  // Author
  if (manifest.author) {
    const author =
      typeof manifest.author === 'string' ?
        manifest.author
      : manifest.author.name
    if (author) {
      lines.push(`author: ${author}`)
    }
  }

  // Keywords
  if (manifest.keywords) {
    const kw =
      Array.isArray(manifest.keywords) ?
        manifest.keywords
      : [manifest.keywords]
    if (kw.length > 0) {
      lines.push(`keywords: ${kw.join(', ')}`)
    }
  }

  // Dist-tags
  const tagEntries = Object.entries(packument['dist-tags'])
  if (tagEntries.length > 0) {
    lines.push('')
    lines.push('dist-tags:')
    for (const [tag, ver] of tagEntries) {
      lines.push(`  ${tag}: ${ver}`)
    }
  }

  // Dependencies count
  const depLines = formatDependencyCount(manifest)
  if (depLines.length > 0) {
    lines.push('')
    lines.push(...depLines)
  }

  // Maintainers
  if (packument.maintainers && packument.maintainers.length > 0) {
    lines.push('')
    lines.push('maintainers:')
    for (const m of packument.maintainers) {
      const mName = typeof m === 'string' ? m : m.name
      lines.push(`  - ${mName}`)
    }
  }

  // Published time
  if (packument.time && version && packument.time[version]) {
    lines.push('')
    lines.push(`published: ${packument.time[version]}`)
  }

  // Security info
  if (security) {
    lines.push(formatSecurity(security))
  }

  // Versions count
  const versionCount = Object.keys(packument.versions).length
  if (versionCount > 0) {
    lines.push('')
    lines.push(`versions: ${versionCount} total`)
  }

  return lines.join('\n')
}

const MAX_LIST = 10
const MAX_DEPS = 30
const MAX_OPTIONAL_DEPS = 5
const MAX_VERSIONS = 1000
const MAX_VERSIONS_CHARS = 12_000

// a package name and a version that can go in a suggested command
const PACKAGE_NAME =
  /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/i
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/

const SEVERITIES: PackageAlert['severity'][] = [
  'low',
  'medium',
  'high',
  'critical',
]

const safeName = (name: string): string =>
  PACKAGE_NAME.test(name) ? name : '<pkg>'

/**
 * The package in a suggested `vlt view` command: `.` for the local
 * private package, `<pkg>` when the name can't be used, else the name
 * and the version.
 */
const fieldSpec = ({ packument, manifest }: ViewResult): string => {
  if (manifest.private) {
    return Object.keys(packument.versions).length ? '<pkg>' : '.'
  }
  const name = manifest.name ?? packument.name
  if (!PACKAGE_NAME.test(name)) return '<pkg>'
  const { version } = manifest
  return version && VERSION.test(version) ?
      `${name}@${version}`
    : name
}

/** the version numbers that are plain semver, newest first */
const sortVersions = (all: string[]) => {
  const parsed = all
    .flatMap(raw => {
      const version = VERSION.test(raw) ? parse(raw) : undefined
      return version ? [{ raw, version }] : []
    })
    .sort(
      (a, b) => b.version.compare(a.version) || compare(a.raw, b.raw),
    )
  return {
    stable: parsed.filter(p => !p.version.prerelease?.length),
    prerelease: parsed.filter(p => p.version.prerelease?.length),
  }
}

const sortedEntries = (record?: Record<string, string>) =>
  Object.entries(record ?? {}).sort(([a], [b]) => compare(a, b))

const asList = (v: string | string[] | undefined): string[] =>
  !v ? []
  : Array.isArray(v) ? v
  : [v]

/** `items` cut to `max`, the cut announced as `unit` of `field` */
type ListFn = (
  items: string[],
  max: number,
  unit: string,
  field?: string,
) => string

/**
 * The full markdown view: `name@version`, then one `key: value` line
 * per fact. A list over its cap is cut, and the cut is announced under
 * the first line with the command that prints the whole field.
 */
const formatMarkdown = (result: ViewResult): string | undefined => {
  const { packument, manifest, security } = result
  const name = manifest.name ?? packument.name
  const { version } = manifest
  const spec = fieldSpec(result)
  const cuts: string[] = []
  const list: ListFn = (items, max, unit, field = unit) => {
    if (items.length <= max) return items.join(', ')
    const cmd = code(`vlt view ${spec} ${field}`)
    cuts.push(
      truncated(max, items.length, unit, `${cmd} prints the field`),
    )
    return `${items.slice(0, max).join(', ')} (+${items.length - max} more)`
  }
  const pairs = (
    record: Record<string, string> | undefined,
    sep = ' ',
  ) => sortedEntries(record).map(([k, v]) => val(`${k}${sep}${v}`))
  const deps = (field: string, record?: Record<string, string>) =>
    list(pairs(record, '@'), MAX_DEPS, field)

  // a published manifest repeats its optional dependencies under
  // `dependencies`: they are listed once, as optional
  const optional = manifest.optionalDependencies ?? {}
  const required = Object.fromEntries(
    Object.entries(manifest.dependencies ?? {}).filter(
      ([dep]) => !Object.hasOwn(optional, dep),
    ),
  )
  const tags = sortedEntries(packument['dist-tags']).sort(
    ([a], [b]) => Number(b === 'latest') - Number(a === 'latest'),
  )
  const time = version ? packument.time?.[version] : undefined
  const { bin, repository, author } = manifest
  const bins =
    typeof bin === 'string' ?
      [name.replace(/^@[^/]*\//, '')]
    : Object.keys(bin ?? {}).sort(compare)

  const facts = kv([
    ['license', manifest.license && val(manifest.license)],
    [
      'published',
      time && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(time) ?
        time.slice(0, 10)
      : undefined,
    ],
    ['deprecated', manifest.deprecated && val(manifest.deprecated)],
    [
      'description',
      manifest.description && val(manifest.description),
    ],
    [
      'dist-tags',
      list(
        tags.map(([tag, v]) => val(`${tag} ${v}`)),
        MAX_LIST,
        'dist-tags',
      ),
    ],
    ['engines', list(pairs(manifest.engines), MAX_LIST, 'engines')],
    [
      'versions',
      versionsSummary(Object.keys(packument.versions), list),
    ],
    ['security', security && scoreSummary(security)],
    ['alerts', security && alertsSummary(security.alerts, list)],
    // the long lists come after the security lines, so a cut to the
    // document's size never drops them
    [
      'bin',
      list(
        bins.map(b => val(b)),
        MAX_LIST,
        'bin',
      ),
    ],
    ['dependencies', deps('dependencies', required)],
    [
      'peerDependencies',
      deps('peerDependencies', manifest.peerDependencies),
    ],
    [
      'optionalDependencies',
      list(
        pairs(optional, '@'),
        MAX_OPTIONAL_DEPS,
        'optionalDependencies',
      ),
    ],
    ['homepage', manifest.homepage && val(manifest.homepage)],
    [
      'repository',
      repository &&
        val(
          typeof repository === 'string' ? repository : (
            repository.url
          ),
        ),
    ],
    [
      'author',
      author &&
        val(typeof author === 'string' ? author : author.name),
    ],
    [
      'keywords',
      list(
        asList(manifest.keywords).map(k => val(k)),
        MAX_LIST,
        'keywords',
      ),
    ],
  ])
  return doc([val(pkgId(name, version)), ...cuts].join('\n'), facts)
}

/** `3027 (143 stable); newest per major: 19.3.1, 18.3.1, ...` */
const versionsSummary = (
  all: string[],
  list: ListFn,
): string | undefined => {
  if (!all.length) return undefined
  const { stable } = sortVersions(all)
  const newest = new Map<number, string>()
  for (const { raw, version } of stable) {
    if (!newest.has(version.major)) newest.set(version.major, raw)
  }
  const majors = list(
    [...newest.values()],
    MAX_LIST,
    'major versions',
    'versions',
  )
  return `${all.length} (${stable.length} stable)${
    majors ? `; newest per major: ${majors}` : ''
  }`
}

/** `96/100 (license 100, maintenance 97, ...)` */
const scoreSummary = ({ score }: PackageReportData): string => {
  const pct = (n: number) => Math.round(n * 100)
  return `${pct(score.overall)}/100 (license ${pct(score.license)}, maintenance ${pct(score.maintenance)}, quality ${pct(score.quality)}, supply chain ${pct(score.supplyChain)}, vulnerability ${pct(score.vulnerability)})`
}

/**
 * The alerts grouped by type, each with its count and its highest
 * severity, the most severe types first: `2 envVars (low), ...`
 */
const alertsSummary = (
  alerts: PackageAlert[],
  list: ListFn,
): string => {
  if (!alerts.length) return 'none'
  const groups = new Map<
    string,
    { count: number; severity: PackageAlert['severity'] }
  >()
  for (const { type, severity } of alerts) {
    const group = groups.get(type)
    if (!group) {
      groups.set(type, { count: 1, severity })
    } else {
      group.count++
      if (
        SEVERITIES.indexOf(severity) >
        SEVERITIES.indexOf(group.severity)
      ) {
        group.severity = severity
      }
    }
  }
  const sorted = [...groups].sort(
    ([a, x], [b, y]) =>
      SEVERITIES.indexOf(y.severity) -
        SEVERITIES.indexOf(x.severity) || compare(a, b),
  )
  return list(
    sorted.map(
      ([type, { count, severity }]) =>
        `${count} ${val(type)} (${val(severity)})`,
    ),
    MAX_LIST,
    'alert types',
    'security.alerts',
  )
}

/**
 * `vlt view <pkg> versions`: the version numbers rather than every
 * manifest. Stable versions are listed newest first, one line per
 * major, and prereleases are counted, unless there are only
 * prereleases.
 */
const markdownVersions = (
  name: string,
  all: string[],
): string | undefined => {
  const { stable, prerelease } = sortVersions(all)
  const invalid = all.length - stable.length - prerelease.length
  const listed = stable.length ? stable : prerelease
  const shown: typeof listed = []
  let chars = 0
  for (const v of listed) {
    chars += v.raw.length + 2
    if (shown.length === MAX_VERSIONS || chars > MAX_VERSIONS_CHARS) {
      break
    }
    shown.push(v)
  }
  const note = (n: number, isListed: boolean) =>
    !n ? ''
    : isListed ? ' (listed, newest first, a line per major)'
    : ' (not listed)'
  const summary = [
    `${val(name)}: ${all.length} version${all.length === 1 ? '' : 's'}`,
    `${stable.length} stable${note(stable.length, true)}`,
    `${prerelease.length} prerelease${note(prerelease.length, !stable.length)}`,
    ...(invalid ? [`${invalid} not semver (not listed)`] : []),
  ].join(', ')
  const oldest = shown.at(-1)
  const cut =
    oldest && shown.length < listed.length ?
      truncated(
        shown.length,
        listed.length,
        `${stable.length ? 'stable' : 'prerelease'} versions`,
        `${code(`vlt view '${safeName(name)}@<${oldest.raw}' version`)} picks a version older than the last one listed`,
      )
    : undefined
  const majors = new Map<number, string[]>()
  for (const { raw, version } of shown) {
    majors.set(version.major, [
      ...(majors.get(version.major) ?? []),
      raw,
    ])
  }
  return doc(
    [summary, cut].filter(Boolean).join('\n'),
    [...majors.values()].map(line => line.join(', ')).join('\n'),
  )
}

/**
 * The markdown view of one field: `versions` and `readme` have their
 * own form, any other value is printed by the generic renderer, and a
 * missing field prints nothing.
 */
const formatMarkdownField = ({
  fieldPath,
  fieldValue,
  packument,
}: ViewResult): string | undefined =>
  (
    fieldPath === 'versions' &&
    !!fieldValue &&
    typeof fieldValue === 'object'
  ) ?
    markdownVersions(packument.name, Object.keys(fieldValue))
  : fieldPath === 'readme' && typeof fieldValue === 'string' ?
    text(fieldValue, 'markdown')
  : mdValue(fieldValue)

export const views = {
  human: (result: ViewResult, _options: ViewOptions, _conf) => {
    // Field access mode: just return the value
    if (result.fieldPath !== undefined) {
      const val = result.fieldValue
      if (Array.isArray(val)) {
        return val.join('\n')
      }
      if (typeof val === 'object' && val !== null) {
        return JSON.stringify(val, null, 2)
      }
      if (val === undefined || val === null) return ''
      return typeof val === 'string' ? val : JSON.stringify(val)
    }

    // Full view mode
    return formatHuman(result)
  },
  json: (result: ViewResult, _options: ViewOptions, _conf) => {
    if (result.fieldPath !== undefined) {
      return result.fieldValue
    }
    return {
      ...result.manifest,
      'dist-tags': result.packument['dist-tags'],
      time: result.packument.time,
      maintainers: result.packument.maintainers,
      ...(result.security ? { security: result.security } : {}),
    }
  },
  // the facts a version is picked by; package text prints as plain data
  markdown: (result: ViewResult, _options: ViewOptions, _conf) =>
    result.fieldPath === undefined ?
      formatMarkdown(result)
    : formatMarkdownField(result),
} as const satisfies Views<ViewResult>

/**
 * Lookup fields from a combined packument+manifest view.
 *
 * The lookup searches in this order:
 * 1. Top-level packument fields (name, dist-tags, versions, time,
 *    readme, maintainers)
 * 2. Manifest fields for the resolved version
 * 3. Security data (security.score, security.alerts)
 */
const lookupField = (result: ViewResult, path: string): unknown => {
  // Special handling for packument-level fields
  const packumentFields = [
    'dist-tags',
    'versions',
    'time',
    'readme',
    'maintainers',
    'modified',
    'contributors',
  ]

  /* c8 ignore next - split always returns at least one element */
  const topLevel = path.split('.')[0] ?? path

  if (packumentFields.includes(topLevel)) {
    return dotProp.get(result.packument, path)
  }

  // Check security namespace
  if (topLevel === 'security' && result.security) {
    const subPath = path.slice('security.'.length)
    if (subPath === '' || path === 'security') {
      return result.security
    }
    return dotProp.get(result.security, subPath)
  }

  // Default: look up in manifest
  return dotProp.get(result.manifest, path)
}

const readLocalManifest = (conf: LoadedConfig) => {
  const file = conf.options.packageJson.find(process.cwd())
  if (!file) {
    throw error('No local package.json found', {
      code: 'EUSAGE',
      path: process.cwd(),
    })
  }
  const manifest = conf.options.packageJson.read(file) as Manifest
  const { name } = manifest
  if (!name) {
    throw error('No package name found in package.json', {
      code: 'EUSAGE',
      found: file,
    })
  }
  return { name, manifest }
}

// nothing published: no dist-tags or versions
const localView = (name: string, manifest: Manifest): ViewResult => ({
  manifest,
  packument: { name, 'dist-tags': {}, versions: {} },
})

const fetchView = async (
  spec: Spec,
  conf: LoadedConfig,
): Promise<ViewResult> => {
  const pic = new PackageInfoClient(conf.options)

  // Fetch the full packument (needs time, maintainers) and resolved manifest
  const [packument, resolvedManifest] = await Promise.all([
    pic.packument(spec, { full: true }),
    pic.manifest(spec),
  ])
  const manifest = resolvedManifest as Manifest

  // Try to get security data for this package
  let security: PackageReportData | undefined
  const name = manifest.name ?? packument.name
  const version = manifest.version

  if (name && version) {
    try {
      const node = createStubNode(spec, name, version, conf.options)
      const archive = await SecurityArchive.start({
        nodes: [node],
      })
      security = archive.get(node.id)
    } catch {
      // Security data is optional, don't fail the command
    }
  }

  return { packument, manifest, security }
}

export const command: CommandFn<ViewResult> = async conf => {
  // `.` (or no args) is the package in the current directory
  const specArg = conf.positionals[0] || '.'
  const fieldPath = conf.positionals[1]

  let result: ViewResult
  if (specArg === '.' || specArg.startsWith('.@')) {
    const { name, manifest } = readLocalManifest(conf)
    const rest = specArg.slice(1)
    if (manifest.private) {
      // never query the registry for private pkgs
      if (rest) {
        throw error('Cannot select a version of a private package', {
          code: 'EUSAGE',
          found: specArg,
        })
      }
      result = localView(name, manifest)
    } else {
      // keep name literal; rest is '' or '@<spec>'
      result = await fetchView(
        Spec.parse(name, rest.slice(1), conf.options),
        conf,
      )
    }
  } else {
    result = await fetchView(
      Spec.parseArgs(specArg, conf.options),
      conf,
    )
  }

  // If a field path is provided, resolve it
  if (fieldPath !== undefined) {
    result.fieldPath = fieldPath
    result.fieldValue = lookupField(result, fieldPath)
  }

  return result
}
