# @vltpkg/audit

The security audit behind `vlt audit`: which security alerts a package
is reported for and how severe they are, the search for a version that
fixes them, the remediation lines, the audit result, and its human and
JSON views.

**[Usage](#usage)**

## Usage

```js
import { baseDepID } from '@vltpkg/dep-id'
import { Query } from '@vltpkg/query'
import { SecurityArchive } from '@vltpkg/security-archive'
import {
  auditFails,
  auditQuery,
  buildAuditResult,
  formatAuditSummary,
} from '@vltpkg/audit'

// `graph` is a graph loaded with @vltpkg/graph, e.g. `actual.load()`
const nodes = [...graph.nodes.values()]
const archive = await SecurityArchive.start({ nodes })
const query = new Query({
  nodes: new Set(nodes),
  edges: graph.edges,
  importers: graph.importers,
  securityArchive: archive,
})
const { nodes: matched } = await query.search(auditQuery, {
  signal: new AbortController().signal,
})
const result = buildAuditResult({
  auditLevel: 'low',
  importers: graph.importers,
  nodes,
  flagged: new Set(matched.map(node => baseDepID(node.id))),
  archive,
})
console.log(formatAuditSummary(result))
if (auditFails(result)) process.exitCode = 1
```

For remediation lines, pass
`targets: await findFixTargets({ ...sameOptions, lookup })`, where
`lookup` is a `FixLookup` that answers from the registry and the
security feed.
