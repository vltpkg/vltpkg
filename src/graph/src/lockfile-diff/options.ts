import { diffStoredOptions } from '../lockfile/load.ts'
import type {
  LockfileData,
  OptionsChange,
} from '../lockfile/types.ts'

/**
 * Every option entry that differs between two lockfiles, compared as
 * stored: a default or an unused registry is an entry like any other.
 * Only entries with text values: anything else that differs is left
 * to `unclassified`. Sorted by section, then entry.
 */
export const optionsDiff = (
  base: LockfileData,
  head: LockfileData,
): OptionsChange[] =>
  diffStoredOptions(readable(base.options), readable(head.options))
    .filter(({ from, to }) => isText(from) && isText(to))
    // a value one side does not have is left out, not `undefined`
    .map(({ section, key, from, to }) => ({
      section,
      ...(key === undefined ? undefined : { key }),
      ...(from === undefined ? undefined : { from }),
      ...(to === undefined ? undefined : { to }),
    }))

const isText = (v: unknown) =>
  v === undefined || typeof v === 'string'

const isRecord = (o: unknown): o is Record<string, unknown> =>
  !!o && typeof o === 'object' && !Array.isArray(o)

/**
 * The sections `diffStoredOptions` can read: a string, a record, or
 * for `catalogs` a record of records.
 */
const readable = (options: object) => {
  const res: Record<string, unknown> = {}
  for (const [section, value] of Object.entries(options)) {
    if (typeof value === 'string') res[section] = value
    else if (isRecord(value)) {
      res[section] =
        section === 'catalogs' ?
          Object.fromEntries(
            Object.entries(value).filter(([, c]) => isRecord(c)),
          )
        : value
    }
  }
  return res as LockfileData['options']
}
