import { joinDepIDTuple, splitDepID } from '@vltpkg/dep-id'
import type { DepID } from '@vltpkg/dep-id'
import type { SpecOptions } from '@vltpkg/spec'
import type { NodeLike } from '@vltpkg/types'

const stubNode = (
  id: DepID,
  name: string,
  version: string,
  options: SpecOptions,
): NodeLike =>
  ({
    id,
    name,
    version,
    confused: false,
    edgesIn: new Set(),
    edgesOut: new Map(),
    workspaces: undefined,
    importer: false,
    mainImporter: false,
    projectRoot: '',
    dev: false,
    optional: false,
    graph: {} as NodeLike['graph'],
    options,
    /* c8 ignore next 5 - stub methods for NodeLike interface */
    toJSON: () => ({}),
    toString: () => `${name}@${version}`,
    setResolved: () => {},
    setConfusedManifest: () => {},
    maybeSetConfusedManifest: () => {},
  }) as unknown as NodeLike

/**
 * A stand-in for another version of a registry package in the graph:
 * the same registry, so the security archive treats it the same way.
 */
export const createStubVersion = (
  node: NodeLike & { name: string },
  version: string,
): NodeLike => {
  const [, registry] = splitDepID(node.id)
  return stubNode(
    joinDepIDTuple(['registry', registry, `${node.name}@${version}`]),
    node.name,
    version,
    node.options,
  )
}
