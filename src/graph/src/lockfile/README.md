---
title: '@vltpkg/graph.lockfile'
---

# @vltpkg/graph.lockfile

Serialize and deserialize `@vltpkg/graph.Graph` to/from lockfiles.

## Files

- `vlt-lock.json` — Main lockfile (committed to source control)
- `node_modules/.vlt-lock.json` — Hidden lockfile with manifests and
  build state (performance cache)

## API

### Loading

```ts
import { lockfile } from '@vltpkg/graph'
import { PackageJson } from '@vltpkg/package-json'

const packageJson = new PackageJson()
const mainManifest = packageJson.read(projectRoot)

// Load from vlt-lock.json
const graph = lockfile.load({
  projectRoot,
  mainManifest,
  packageJson,
})

// Load from node_modules/.vlt-lock.json (faster, has manifests)
const graph = lockfile.loadHidden({
  projectRoot,
  mainManifest,
  packageJson,
})

// Load from in-memory data
const graph = lockfile.loadObject(
  { projectRoot, mainManifest },
  lockfileData,
)
```

Load from lockfile data alone, e.g. the lockfile of another revision
of the project. Nothing is read from `projectRoot`: importers and spec
options come from the lockfile, importer manifests from the callback,
and errors name the `side`.

```ts
const graph = lockfile.loadStandalone(lockfileData, {
  projectRoot,
  side: 'HEAD~1',
  // path relative to projectRoot, `.` for the root
  importerManifest: path => manifests.get(path),
})
```

### Saving

```ts
import { lockfile } from '@vltpkg/graph'

// Save to vlt-lock.json (no manifests, compact format)
lockfile.save({ graph, modifiers })

// Save to node_modules/.vlt-lock.json (includes manifests + build state)
lockfile.saveHidden({ graph, modifiers })

// Get lockfile data without writing
const data = lockfile.lockfileData({ graph, saveManifests: true })
```

## Lockfile Format

Node tuple index 10 stores the optional `typeTarget` package name. It
stays set when the target is removed and does not create a dependency
edge. For older lockfiles, the loader infers it from the `@types/*`
name.

Node tuple index 7 stores `platform` data (`engines`, `os`, `cpu`,
`libc`, `deprecated`) for optional nodes only, so an install from the
lockfile skips the same unsupported or deprecated optional deps.

```ts
type LockfileData = {
  lockfileVersion: number
  options: SpecOptions & { modifiers?: Record<string, string> }
  nodes: Record<DepID, LockfileNode>
  edges: LockfileEdges
}

// Node: [flags, name?, integrity?, resolved?, location?, manifest?, rawManifest?, platform?, bins?, buildState?]
// Edge key: "${fromId} ${specName}" → value: "${type} ${bareSpec} ${toId|MISSING}"
```

## Options

| Option         | Description                       |
| -------------- | --------------------------------- |
| `projectRoot`  | Project root directory            |
| `mainManifest` | Root package.json contents        |
| `packageJson`  | Shared PackageJson instance       |
| `monorepo`     | Shared Monorepo instance          |
| `scurry`       | Shared PathScurry instance        |
| `modifiers`    | GraphModifier instance            |
| `actual`       | Actual graph to hydrate data from |
