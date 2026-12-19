import { dirname } from 'node:path'
import {
  installEntry,
  installView,
  isUpToDate,
} from '@vltpkg/graph/up-to-date'
import { find } from '@vltpkg/vlt-json'

/**
 * Whether this is a `vlt install --view=silent` with nothing to do, so
 * the bin can exit before it loads the CLI. Every call takes the entry
 * an install records, before the CLI rewrites the env.
 */
export const installUpToDate = () => {
  installEntry()
  return (
    installView(process.argv.slice(2)) === 'silent' &&
    isUpToDate(dirname(find('project')))
  )
}
