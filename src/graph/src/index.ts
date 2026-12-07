export * from './build.ts'
export * from './edge.ts'
export * from './graph.ts'
export * from './node.ts'
export * from './dependencies.ts'
export * from './dependency-paths.ts'
export * from './fixup-added-names.ts'
export * from './lockfile/types.ts'
export * from './visualization/json-output.ts'
export * from './visualization/human-readable-output.ts'
export * from './visualization/mermaid-output.ts'
export * from './stringify-node.ts'
export * from './install.ts'
export * from './uninstall.ts'
export * from './update.ts'
export * from './diff.ts'
export * from './modifiers.ts'
export * from './virtual-root.ts'
// types only: the skills code loads when first used (installs with
// allow-skills unset never load it)
export type {
  DiscoveredSkills,
  LinkSkillsOptions,
  LinkSkillsResult,
  ListSkillsResult,
  MountResult,
  Skill,
  SkillFrontmatter,
  SkillMount,
  SkillRow,
  SkillsDir,
  SkillsOptions,
  UnmatchedPattern,
  UnscannedSkills,
} from './skills/index.ts'
export { hasSkills, linkSkills, listSkills } from './skills/lazy.ts'
export { assertQuery } from './filter-nodes-by-query.ts'

import { load as actualLoad } from './actual/load.ts'
import type { LoadOptions as ActualLoadOptions } from './actual/load.ts'
export const actual = { load: actualLoad }
export {
  assertVltInstalled,
  isVltInstalled,
} from './actual/is-vlt-installed.ts'

import {
  load as lockfileLoad,
  loadData as lockfileLoadData,
} from './lockfile/load.ts'
import type { LoadOptions as LockfileLoadOptions } from './lockfile/load.ts'
import { loadEdges } from './lockfile/load-edges.ts'
import { loadNodes } from './lockfile/load-nodes.ts'
import { loadStandalone } from './lockfile/load-standalone.ts'
import { save } from './lockfile/save.ts'
export const lockfile = {
  load: lockfileLoad,
  loadData: lockfileLoadData,
  loadEdges,
  loadNodes,
  loadStandalone,
  save,
}

export type { ActualLoadOptions, LockfileLoadOptions }
export type { LoadStandaloneOptions } from './lockfile/load-standalone.ts'
export {
  importerPath,
  lockfileImporterIDs,
} from './lockfile/load-standalone.ts'
export type { SaveOptions } from './lockfile/save.ts'

export { lockfileDiff } from './lockfile-diff/index.ts'
export type { LockfileDiff } from './lockfile-diff/types.ts'
export type * as LockfileDiffTypes from './lockfile-diff/types.ts'
export { narrowLockfileDiff } from './lockfile-diff/narrow.ts'
export { refOf } from './lockfile-diff/identity.ts'
export { routes } from './lockfile-diff/routes.ts'
export type { Route, RouteHop } from './lockfile-diff/routes.ts'

import { build } from './ideal/build.ts'
import type { BuildIdealOptions } from './ideal/build.ts'
export type { BuildIdealOptions }
export const ideal = { build }

export { reify } from './reify/index.ts'
export type { ReifyOptions } from './reify/index.ts'
export type { BuildResult } from './reify/build.ts'
