import { joinDepIDTuple, splitDepID } from '@vltpkg/dep-id'
import type { DepIDTuple } from '@vltpkg/dep-id'
import { redactUserinfo } from '../lockfile/format-options-change.ts'

/**
 * a url: a scheme, `://`, a userinfo that can hold any character but
 * a space, and what a url can hold, up to a space or the next url. A
 * scheme of at most 32 characters keeps the search linear.
 */
const URL_RUN =
  /[a-z][a-z0-9+.-]{0,31}:\/\/(?:[^\s/?#]*@)?[^\s"<>\\^`{|}]*?(?=[a-z][a-z0-9+.-]{0,31}:\/\/|[\s"<>\\^`{|}]|$)/gi
const QUERY_VALUE = /([?&][^=&#]*=)[^&#]*/g
const USERINFO = /^([^:]*:\/\/)[^/?#\\]*@/

/** a url without its userinfo and its query values */
const redactUrl = (url: string) => {
  const q = url.indexOf('?')
  const s =
    q < 0 ? url : (
      url.slice(0, q) + url.slice(q).replace(QUERY_VALUE, '$1***')
    )
  // a url that does not parse loses all it has before its host
  return URL.canParse(s) ?
      redactUserinfo(s)
    : s.replace(USERINFO, '$1***@')
}

const redactUrls = (s: string) => s.replace(URL_RUN, redactUrl)

/** an id holds its urls encoded, `://` as `_c++` */
const redactID = (word: string) => {
  let parts: DepIDTuple
  try {
    parts = splitDepID(word)
  } catch {
    return word
  }
  const clean = parts.map(p => p && redactUrls(p)) as DepIDTuple
  return clean.some((p, i) => p !== parts[i]) ?
      joinDepIDTuple(clean)
    : word
}

// an id never holds a `/`: one can sit in a path
const redactWord = (word: string) =>
  word.includes('://') ? redactUrls(word)
  : word.includes('_c++') ? word.split('/').map(redactID).join('/')
  : word

const redactString = (s: string) =>
  s.includes('://') || s.includes('_c++') ?
    s.replace(/\S+/g, redactWord)
  : s

/**
 * Removes the credentials of every url in the strings of a result,
 * in place, and returns it: the userinfo and the query values, also
 * in a url inside a word (a spec) or encoded in a dependency id. It
 * runs last, so that the comparison reads the values as the lockfiles
 * hold them.
 */
export const redactResult = <T>(value: T): T => {
  if (typeof value === 'string') return redactString(value) as T
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>
    for (const [k, v] of Object.entries(o)) o[k] = redactResult(v)
  }
  return value
}
