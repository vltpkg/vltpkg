import {
  inc,
  parse as parseVersion,
  versionIncrements,
} from '@vltpkg/semver'
import type { IncrementType } from '@vltpkg/semver'
import { is as isGit, spawn as spawn_, isClean } from '@vltpkg/git'
import type { GitOptions } from '@vltpkg/git'
import { error } from '@vltpkg/error-cause'
import { asError } from '@vltpkg/types'
import { commandUsage } from '../config/usage.ts'
import type { CommandFn, CommandUsage } from '../index.ts'
import type { ViewOptions, Views } from '../view.ts'
import type { ParsedConfig } from '../config/index.ts'
import { dirname, relative, resolve } from 'node:path'
import assert from 'node:assert'
import { styleText } from 'node:util'
import { actual } from '@vltpkg/graph'
import { Query } from '@vltpkg/query'
import { createHostContextsMap } from '../query-host-contexts.ts'
import { sortScopeLocations } from '../sort-scope-locations.ts'
import { minimatch } from 'minimatch'

export type VersionOptions = {
  prereleaseId?: string
  commit?: boolean
  tag?: boolean
  message?: string
  tagMessage?: string
  includeNameInCommit?: boolean
  includeNameInTag?: boolean
}

export type CommandResultSingle = {
  name: string
  oldVersion: string
  newVersion: string
  dir: string
  committed?: string[]
  tag?: string
}

export type CommandResult =
  CommandResultSingle | CommandResultSingle[]

/**
 * `--no-git-tag-version` skips the whole git dance, matching npm.
 * `--no-commit` only skips the commit, leaving the bump uncommitted.
 */
const gitOptions = (conf: ParsedConfig): VersionOptions => {
  const tag = conf.get('git-tag-version')
  return { tag, commit: tag && conf.get('commit') }
}

const isValidVersionIncrement = (
  value: string,
): value is IncrementType =>
  versionIncrements.includes(value as IncrementType)

const version = async (
  conf: ParsedConfig,
  increment: string | undefined,
  cwd: string,
  {
    prereleaseId = 'pre',
    commit = true,
    tag = true,
    message = 'v%s',
    tagMessage = 'v%s',
    includeNameInCommit = false,
    includeNameInTag = false,
  }: VersionOptions = {},
): Promise<CommandResultSingle> => {
  assert(
    increment,
    error('Version increment argument is required', {
      code: 'EUSAGE',
      validOptions: versionIncrements,
    }),
  )

  const manifestPath = conf.options.packageJson.find(cwd)
  assert(
    manifestPath,
    error('No package.json found', {
      code: 'ENOENT',
      path: cwd,
    }),
  )

  const spawn = (args: string[], opts?: GitOptions) =>
    spawn_(args, { cwd: manifestDir, ...opts })

  const manifestDir = dirname(manifestPath)
  const manifest = conf.options.packageJson.read(manifestDir)

  assert(
    manifest.name,
    error('No name field found in package.json', {
      path: manifestPath,
    }),
  )
  assert(
    manifest.version,
    error('No version field found in package.json', {
      path: manifestPath,
    }),
  )

  const oldVersion = manifest.version
  let newVersion: string

  // Check if increment is a valid semver version string
  const parsedIncrement = parseVersion(increment)
  if (parsedIncrement) {
    newVersion = parsedIncrement.toString()
  } else if (isValidVersionIncrement(increment)) {
    // Use semver increment
    const incrementType = increment
    try {
      const result = inc(oldVersion, incrementType, prereleaseId)
      newVersion = result.toString()
    } catch (err) {
      throw error(
        `Failed to increment version from ${oldVersion} with ${increment}`,
        { version: oldVersion, wanted: increment, cause: err },
      )
    }
  } else {
    throw error(
      `Invalid version increment: ${increment}. Must be a valid semver version or one of: major, minor, patch, premajor, preminor, prepatch, prerelease`,
      {
        found: increment,
        validOptions: versionIncrements,
      },
    )
  }

  // Update the manifest
  manifest.version = newVersion
  conf.options.packageJson.write(manifestDir, manifest)

  const result: CommandResultSingle = {
    name: manifest.name,
    oldVersion,
    newVersion,
    dir: manifestDir,
  }

  // Handle git operations if we're in a git repository
  if (
    (commit || tag) &&
    (await isGit({ cwd: conf.options.projectRoot }))
  ) {
    // Check for uncommitted changes (excluding package.json since we just modified it)
    if (!(await isClean({ cwd: conf.options.projectRoot }))) {
      try {
        // Check if there are changes other than package.json
        const gitResult = await spawn([
          'diff',
          '--name-only',
          'HEAD',
          '--',
          '.',
        ])
        const changedFiles = gitResult.stdout
          .trim()
          .split('\n')
          .filter(Boolean)
          .map(f => resolve(conf.options.projectRoot, f))
        const nonPackageJsonChanges = changedFiles.filter(
          file => file !== resolve(manifestDir, 'package.json'),
        )
        assert(
          nonPackageJsonChanges.length === 0,
          error(
            'Git working directory not clean. Please commit or stash your changes first.',
            { found: nonPackageJsonChanges },
          ),
        )
      } catch (err) {
        throw error(
          'Git working directory not clean. Please commit or stash your changes first.',
          asError(err),
        )
      }
    }

    if (commit) {
      try {
        // Stage package.json
        const files = ['package.json']
        await spawn(['add', ...files])
        await spawn([
          'commit',
          '-m',
          `${includeNameInCommit ? `${manifest.name}: ` : ''}${message.replace(
            '%s',
            newVersion,
          )}`,
        ])
        result.committed = files.map(f => resolve(manifestDir, f))
      } catch (err) {
        throw error('Failed to commit version changes', {
          version: newVersion,
          cause: err,
        })
      }
    }

    if (tag) {
      try {
        const tagName =
          (includeNameInTag ?
            `${manifest.name.replace('/', '-').replace('@', '')}-`
          : '') + `v${newVersion}`
        await spawn([
          'tag',
          tagName,
          '-m',
          (includeNameInTag ? `${manifest.name}: ` : '') +
            tagMessage.replace('%s', newVersion),
        ])
        result.tag = tagName
      } catch (err) {
        throw error('Failed to create git tag', {
          version: newVersion,
          cause: err,
        })
      }
    }
  }

  return result
}

export const usage: CommandUsage = () => {
  return commandUsage({
    command: 'version',
    usage:
      '[<newversion> | major | minor | patch | premajor | preminor | prepatch | prerelease]',
    description: `Bump a package's version.

    Run in a package directory to bump the version and write the new data back to package.json.

    The \`<newversion>\` argument should be a valid semver string or a valid increment type (one of patch, minor, major, prepatch, preminor, premajor, prerelease).

    If run in a git repository, it will also create a version commit and tag. Use \`--no-git-tag-version\` to skip both, or \`--no-commit\` to skip only the commit.`,
    options: {
      scope: {
        value: '<query>',
        description: 'Filter version bump targets using a DSS query.',
      },
      workspace: {
        value: '<path|glob>',
        description:
          'Limit version bump targets to matching workspaces.',
      },
      'workspace-group': {
        value: '<name>',
        description:
          'Limit version bump targets to workspace groups.',
      },
      recursive: {
        description:
          'Run version bump across all workspaces in the monorepo.',
      },
      'no-git-tag-version': {
        description:
          'Bump the version without creating a git commit or tag.',
      },
      'no-commit': {
        description:
          'Create the git tag, but leave the version bump uncommitted.',
      },
    },
  })
}

export const views = {
  json: result => result,
  human: (results, { colors }: ViewOptions = {}) => {
    const style = (format: 'bold' | 'yellow', s: string) =>
      colors ? styleText(format, s, { validateStream: false }) : s
    const lines = (r: CommandResultSingle) => [
      `🔖 ${style('bold', r.name)} ${r.oldVersion} → ${style('yellow', r.newVersion)}`,
      ...(r.committed ?
        [
          `📝 Committed ${r.committed.map(f => relative(process.cwd(), f)).join(', ')}`,
        ]
      : []),
      ...(r.tag ? [`🏷️ Tagged ${style('bold', r.tag)}`] : []),
    ]
    if (!Array.isArray(results)) return lines(results).join('\n')
    if (results.length === 1) return results.flatMap(lines).join('\n')
    return results
      .flatMap((r, i) => {
        const last = i === results.length - 1
        const [first, ...rest] = lines(r)
        return [
          `${last ? '└─' : '├─'} ${first}`,
          ...rest.map(line => `${last ? ' ' : '│'}    ${line}`),
        ]
      })
      .join('\n')
  },
} as const satisfies Views<CommandResult>

export const command: CommandFn<CommandResult> = async conf => {
  const { positionals, options, projectRoot } = conf
  const queryString = conf.get('scope')
  const paths = conf.get('workspace')
  const groups = conf.get('workspace-group')
  const recursive = conf.get('recursive')

  const locations: string[] = []

  if (queryString) {
    const mainManifest = options.packageJson.maybeRead(projectRoot)
    let graph
    if (mainManifest) {
      graph = actual.load({
        ...options,
        mainManifest,
        monorepo: options.monorepo,
        loadManifests: false,
      })
    }
    const hostContexts = await createHostContextsMap(conf)
    const query = new Query({
      /* c8 ignore next */
      nodes: graph ? new Set(graph.nodes.values()) : new Set(),
      edges: graph?.edges ?? new Set(),
      importers: graph?.importers ?? new Set(),
      securityArchive: undefined,
      hostContexts,
    })
    const { nodes } = await query.search(queryString, {
      signal: new AbortController().signal,
    })
    const found: string[] = []
    for (const node of nodes) {
      const location = node.location
      assert(
        location,
        error(`node ${node.id} has no location`, {
          found: node,
        }),
      )
      found.push(resolve(node.projectRoot, location))
    }
    locations.push(...sortScopeLocations(found, options.monorepo))
  } else if (paths?.length || groups?.length || recursive) {
    for (const workspace of options.monorepo ?? []) {
      if (paths?.length) {
        const matches = paths.some(
          (p: string) =>
            workspace.path === p ||
            workspace.name === p ||
            workspace.fullpath === p ||
            resolve(projectRoot, p) === workspace.fullpath ||
            minimatch(workspace.path, p),
        )
        if (!matches) continue
      }
      locations.push(workspace.fullpath)
    }
  } else {
    const cwd = options.packageJson.find(process.cwd()) ?? projectRoot
    return version(conf, positionals[0], cwd, gitOptions(conf))
  }

  assert(
    locations.length > 0,
    error('No workspaces or query results found'),
  )

  const results: CommandResultSingle[] = []
  for (const location of locations) {
    results.push(
      await version(conf, positionals[0], location, {
        ...gitOptions(conf),
        includeNameInCommit: true,
        includeNameInTag: true,
      }),
    )
  }
  return results
}
