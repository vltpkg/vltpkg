import {
  actual,
  asNode,
  hasSkills,
  humanReadableOutput,
  jsonOutput,
  mermaidOutput,
  GraphModifier,
} from '@vltpkg/graph'
import { Query } from '@vltpkg/query'
import { SecurityArchive } from '@vltpkg/security-archive'
import { error } from '@vltpkg/error-cause'
import { commandUsage } from '../config/usage.ts'
import { createHostContextsMap } from '../query-host-contexts.ts'
import { createGetAuthHeader } from '../query-auth.ts'
import { assertVltInstalled } from '../is-vlt-installed.ts'
import type {
  HumanReadableOutputGraph,
  JSONOutputGraph,
  MermaidOutputGraph,
  Node,
  Graph,
} from '@vltpkg/graph'
import type { DepID } from '@vltpkg/dep-id'
import type { NodeLike } from '@vltpkg/types'
import { MermaidImageView } from '../mermaid-image-view.ts'
import { graphMarkdownView } from '../markdown-graph.ts'
import type { CommandFn, CommandUsage } from '../index.ts'
import type { Views } from '../view.ts'
import type { LoadedConfig } from '../config/index.ts'

export const needsRegistry = 'read'

export const usage: CommandUsage = () =>
  commandUsage({
    command: 'ls',
    usage: [
      '',
      '[package-names...] [--view=human | json | mermaid | svg | png | count | markdown]',
      '[--scope=<query>] [--target=<query>] [--view=human | json | mermaid | svg | png | count | markdown]',
    ],
    description: `List installed dependencies matching given package names or query selectors.

      Package names provided as positional arguments will be used to filter
      the results to show only dependencies with those names.

      The --scope and --target options accepts DSS query selectors to filter
      packages. Using --scope, you can specify which packages to treat as the
      top-level items in the output graph. The --target option allows you to
      filter what dependencies to include in the output. Using both options
      allows you to render subgraphs of the dependency graph.

      The listed graph is the one built by \`vlt install\`. In a project
      installed by another client there is no such graph and the command
      errors instead of reporting every dependency as missing. Queries
      using \`:host()\` load their graph from elsewhere and are exempt.

      Defaults to listing direct dependencies of a project and any configured
      workspace.`,
    examples: {
      '': {
        description:
          'List direct dependencies of the current project / workspace',
      },
      'foo bar baz': {
        description: `List all dependencies named 'foo', 'bar', or 'baz'`,
      },
      '--scope=":root > #dependency-name"': {
        description:
          'Defines a direct dependency as the output top-level scope',
      },
      '--target="*"': {
        description: 'List all dependencies using a query selector',
      },
      '--target=":workspace > *:peer"': {
        description: 'List all peer dependencies of all workspaces',
      },
    },
    options: {
      scope: {
        value: '<query>',
        description:
          'Query selector to select top-level packages using the DSS query language syntax.',
      },
      target: {
        value: '<query>',
        description:
          'Query selector to filter packages using the DSS query language syntax.',
      },
      view: {
        value:
          '[human | json | mermaid | svg | png | count | markdown]',
        description:
          'Output format. Defaults to human-readable or json if no tty. Use svg or png to render the dependency graph as an image and open it. Count outputs the number of dependency relationships in the result.',
      },
      global: {
        description: 'List globally installed packages.',
      },
    },
  })

export type ListResult = JSONOutputGraph &
  MermaidOutputGraph &
  HumanReadableOutputGraph & { queryString: string }

export const views = {
  json: jsonOutput,
  mermaid: mermaidOutput,
  human: humanReadableOutput,
  count: (result: ListResult) => result.edges.length,
  svg: MermaidImageView,
  png: MermaidImageView,
  // names the query only when the user gave one: package names or
  // --target, which is what highlightSelection records
  markdown: (result: ListResult, _, conf: LoadedConfig) =>
    graphMarkdownView(
      result,
      conf,
      result.highlightSelection ? result.queryString : undefined,
    ),
} as const satisfies Views<ListResult>

export const command: CommandFn<ListResult> = async conf => {
  const modifiers = GraphModifier.maybeLoad(conf.options)
  const monorepo = conf.options.monorepo
  const mainManifest = conf.options.packageJson.maybeRead(
    conf.options.projectRoot,
  )
  let graph: Graph | undefined
  let securityArchive: SecurityArchive | undefined

  // Validate positional arguments - only allow package names, not direct queries
  for (const arg of conf.positionals) {
    if (!/^[@\w-]/.test(arg)) {
      throw error(
        `Direct queries are not supported as positional arguments. Use package names only.`,
        {
          code: 'EUSAGE',
          cause: `Argument '${arg}' appears to be a query syntax. Only package names are allowed as positional arguments.`,
        },
      )
    }
  }

  // retrieve default values and set up host contexts
  const positionalQueryString = conf.positionals
    .map(k => `#${k.replace(/\//, '\\/')}`)
    .join(', ')
  const targetQueryString = conf.get('target')
  const scopeQueryString = conf.get('scope')
  const queryString = targetQueryString || positionalQueryString
  const projectQueryString = ':workspace, :project > *'

  // `:host()` swaps the graph for one loaded from somewhere else, so
  // those queries do not need this project to be installed.
  const usesHostContext = [queryString, scopeQueryString].some(q =>
    q?.includes(':host('),
  )

  // optionally load the cwd graph if we found a package.json file
  if (mainManifest) {
    // the global project is always vlt managed
    if (!usesHostContext && !conf.globalRoot) {
      assertVltInstalled(conf.options.projectRoot, 'ls')
    }
    graph = actual.load({
      ...conf.options,
      mainManifest,
      modifiers,
      monorepo,
      loadManifests: true,
    })
    securityArchive = await SecurityArchive.start({
      nodes: [...graph.nodes.values()],
    })
  }
  const selectImporters: string[] = []
  const hostContexts = await createHostContextsMap(conf)
  const getAuthHeader = createGetAuthHeader(conf)
  const importers = new Set<Node>()
  const scopeIDs: DepID[] = []

  // handle --scope option to add scope nodes as importers
  let scopeNodes
  if (scopeQueryString) {
    // run scope query to get all matching nodes
    /* c8 ignore start */
    const edges = graph?.edges ?? new Set()
    const nodes =
      graph?.nodes ?
        new Set<NodeLike>(graph.nodes.values())
      : new Set<NodeLike>()
    const importers = graph?.importers ?? new Set()
    /* c8 ignore stop */
    const scopeQuery = new Query({
      nodes,
      edges,
      importers,
      securityArchive,
      hostContexts,
      getAuthHeader,
      hasSkills,
    })
    const { nodes: resultNodes } = await scopeQuery.search(
      scopeQueryString,
      {
        signal: new AbortController().signal,
      },
    )
    scopeNodes = resultNodes
  }

  if (scopeQueryString && scopeNodes) {
    // Add all scope nodes to importers Set (treat them as top-level items)
    for (const queryNode of scopeNodes) {
      importers.add(asNode(queryNode))
    }
  } else if ('workspace' in conf.values) {
    // if in a workspace environment, select only the specified
    // workspaces as top-level items
    if (monorepo && graph) {
      for (const workspace of monorepo.filter(conf.values)) {
        const w: Node | undefined = graph.nodes.get(workspace.id)
        if (w) {
          importers.add(w)
          selectImporters.push(`[name="${w.name}"]`)
          selectImporters.push(`[name="${w.name}"] > *`)
          scopeIDs.push(workspace.id)
        }
      }
    }
  }

  // build a default query string to use in the target search
  const selectImportersQueryString = selectImporters.join(', ')
  const defaultProjectQueryString =
    (
      graph &&
      selectImporters.length &&
      selectImporters.length < graph.importers.size
    ) ?
      selectImportersQueryString
    : projectQueryString
  const defaultLocalScopeQueryString = ':host(local) :root > *'

  // retrieve the selected nodes and edges
  /* c8 ignore start */
  const edges_ = graph?.edges ?? new Set()
  const nodes_ =
    graph?.nodes ?
      new Set<NodeLike>(graph.nodes.values())
    : new Set<NodeLike>()
  const importers_ =
    importers.size === 0 && graph ?
      new Set([graph.mainImporter])
    : importers
  /* c8 ignore stop */
  const q = new Query({
    nodes: nodes_,
    edges: edges_,
    importers: importers_,
    securityArchive,
    hostContexts,
    getAuthHeader,
    hasSkills,
  })
  const query =
    queryString ||
    /* c8 ignore next */
    (graph ? defaultProjectQueryString : defaultLocalScopeQueryString)
  const {
    edges,
    nodes,
    importers: queryResultImporters,
  } = await q.search(query, {
    signal: new AbortController().signal,
    scopeIDs: scopeIDs.length > 0 ? scopeIDs : undefined,
  })

  return {
    importers:
      importers.size === 0 ?
        new Set(queryResultImporters)
      : importers,
    edges,
    nodes,
    highlightSelection: !!(
      targetQueryString || positionalQueryString
    ),
    queryString:
      queryString ||
      (graph ?
        /* c8 ignore next 2 */
        defaultProjectQueryString
      : defaultLocalScopeQueryString),
  }
}
