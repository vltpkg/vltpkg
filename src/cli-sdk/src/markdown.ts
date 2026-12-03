import { basename } from 'node:path'
import { inspect } from 'node:util'
import type { ViewFn } from './view.ts'

// Building blocks of the markdown view: bounded, plain Markdown with no
// colour, no control characters but `\n`, and no terminal dependence.

/** the most characters a markdown document prints */
export const MAX_DOC = 16_000
/** the most characters of one free-text value */
export const MAX_INLINE = 200
/** the most characters of one fenced block of foreign text */
export const MAX_TEXT = 2_000
const MAX_VERSION = 64

const REST =
  'narrow the request, or use --view=json for the full result'

// terminal escape sequences: CSI (colours, cursor), and OSC (titles,
// links) when it ends on the line where it starts
const ANSI =
  /(?:\u{1B}\[|\u{9B})[0-?]*[ -/]*[@-~]|\u{1B}\][^\u{7}\u{1B}\r\n]*(?:\u{7}|\u{1B}\\)/gu
// line breaks other than `\n`: CR, NEL, line and paragraph separators
const NEWLINE = /\r\n?|[\u{85}\u{2028}\u{2029}]/gu
const BLANK = /[\t\v\f]/g
// C0 (but `\n`) and C1 controls, format characters (zero-width, bidi),
// variation selectors, tags, and characters that print as a blank
const INVISIBLE =
  /[\u{0}-\u{9}\u{B}-\u{1F}\u{7F}-\u{9F}\u{115F}\u{1160}\u{2800}\u{3164}\u{FFA0}\u{E0000}-\u{E007F}]|\u{34F}|\p{Cf}|\p{Variation_Selector}/gu
// what prints without a code span: names, versions, ranges, urls
const BARE = /^[A-Za-z0-9@/._+:~^<>=*, -]+$/
// a start that Markdown reads as a block or an html tag
const MARKER =
  /^(?:[-+*](?: |$)|[>#]|=+$|[-*_ ]+$|~{3}|\d+\.(?: |$)|<[A-Za-z!/?])/
// what reads as a line this view writes itself
const OWN_LINE = /^(?:next|truncated)\s*(?::|$)/i

/** code-unit order, the same on every machine */
export const compare = (a: string, b: string): number =>
  a < b ? -1
  : a > b ? 1
  : 0

/**
 * Text that is safe to print: escape sequences, controls and characters
 * that do not show are removed, tabs become a space, and line breaks
 * become a space unless `multiline`. Cut to `max` with `...`.
 */
export const clean = (
  s: unknown,
  opts: { multiline?: boolean; max?: number } = {},
): string => {
  if (s === undefined || s === null) return ''
  const { multiline = false, max } = opts
  const str =
    typeof s === 'string' ? s
    : typeof s === 'number' || typeof s === 'boolean' ? String(s)
    : compactJson(s)
  const lines = str
    .replace(ANSI, '')
    .replace(NEWLINE, '\n')
    .replace(BLANK, ' ')
    .replace(INVISIBLE, '')
  const out =
    multiline ? lines : lines.replace(/\s*\n\s*/g, ' ').trim()
  return max === undefined ? out : cutHead(out, max, '...')
}

/** one line of foreign text, cut to `max`, its leading indent kept */
export const oneLine = (
  s: unknown,
  max: number = MAX_INLINE,
): string => {
  const str = typeof s === 'string' ? s : clean(s)
  return cutHead(
    str.slice(0, str.search(/[^ ]|$/)) + clean(str),
    max,
    '...',
  )
}

/** a code span whose delimiter is longer than any backtick run inside */
export const code = (s: string): string => {
  const c = clean(s)
  if (!c) return '``'
  const tick = '`'.repeat(longestTickRun(c) + 1)
  const pad = c.startsWith('`') || c.endsWith('`') ? ' ' : ''
  return `${tick}${pad}${c}${pad}${tick}`
}

/**
 * One value on one line, cut to `max`: bare when it is a plain name,
 * version, range or url, in a code span otherwise.
 */
export const val = (v: unknown, max: number = MAX_INLINE): string => {
  if (v === undefined) return ''
  const c = v === null ? 'null' : clean(v, { max })
  if (!c) return '""'
  return BARE.test(c) && !MARKER.test(c) && !OWN_LINE.test(c) ?
      c
    : code(c)
}

/** `name@version`, the name and the version each cut on their own */
export const pkgId = (name: unknown, version?: unknown): string => {
  const n = clean(name, { max: MAX_INLINE })
  const v = clean(version, { max: MAX_VERSION })
  return v ? `${n}@${v}` : n
}

/** the project as `name@version`, or its directory when it has no name */
export const projectLabel = (
  manifest: { name?: string; version?: string } | undefined,
  dir: string,
): string =>
  val(
    pkgId(
      manifest?.name || basename(dir) || 'project',
      manifest?.version,
    ),
    Infinity,
  )

/**
 * A fenced block of cleaned text, its fence longer than any backtick run
 * inside. Cut to `max`, it keeps the head (or the tail) and a bracketed
 * line says what was left out. Empty text gives an empty string.
 */
export const fence = (
  text: string,
  info = '',
  opts: { max?: number; tail?: boolean } = {},
): string => {
  const { max, tail = false } = opts
  const all = clean(text, { multiline: true })
    .replace(/^(?:[ ]*\n)+/, '')
    .trimEnd()
  if (!all) return ''
  const body = max === undefined ? all : cutText(all, max, tail)
  const tick = '`'.repeat(Math.max(3, longestTickRun(body) + 1))
  return `${tick}${clean(info).replace(/[`\s]/g, '')}\n${body}\n${tick}`
}

/**
 * `key: value` lines, skipping empty values. Strings are cleaned to one
 * line but not cut: wrap untrusted values in `val()`. Arrays are joined
 * with `, `, records printed as compact JSON.
 */
export const kv = (
  pairs: Iterable<readonly [string, unknown]>,
): string => {
  const lines: string[] = []
  for (const [k, v] of pairs) {
    const value = inline(v)
    if (value) lines.push(`${clean(k)}: ${value}`)
  }
  return lines.join('\n')
}

/** a compact GFM table, with no padding */
export const table = (head: string[], rows: unknown[][]): string => {
  const row = (cells: unknown[]) =>
    `|${head.map((_, i) => tableCell(cells[i])).join('|')}|`
  return [
    row(head),
    `|${head.map(() => '---').join('|')}|`,
    ...rows.map(row),
  ].join('\n')
}

/**
 * Foreign text in a fence cut to {@link MAX_TEXT}, with a `truncated:`
 * line above it when cut. Undefined when empty.
 */
export const text = (
  s: string,
  info = 'text',
  rest = '--view=json prints the whole value',
): string | undefined => {
  const all = fence(s, info)
  const cut = fence(s, info, { max: MAX_TEXT })
  if (cut === all) return all || undefined
  // the characters inside the fence, without the line that notes the cut
  const inner = (block: string, notes: number) =>
    block
      .split('\n')
      .slice(1, -1 - notes)
      .join('\n').length
  return doc(
    truncated(inner(cut, 1), inner(all, 0), 'chars', rest),
    cut,
  )
}

/** `truncated: <shown> of <total> <unit>; <rest>` */
export const truncated = (
  shown: number,
  total: number,
  unit: string,
  rest: string,
): string => `truncated: ${shown} of ${total} ${unit}; ${rest}`

/** parts joined by blank lines, empty ones dropped; undefined when empty */
export const doc = (
  ...parts: (string | false | undefined)[]
): string | undefined => {
  const kept = parts
    .map(p => (p ? p.replace(/^\n+|\n+$/g, '') : ''))
    .filter(p => p.trim())
  return kept.length ? kept.join('\n\n') : undefined
}

/**
 * The generic renderer: any value as the `json` view prints it (so
 * `toJSON` runs), in plain Markdown.
 *
 * - a scalar or a one-line string prints as is; a string of several
 *   lines is fenced and cut to {@link MAX_TEXT}
 * - a record is `key: value` lines, nested values indented two spaces,
 *   and containers {@link MAX_DEPTH} keys deep as compact JSON
 * - an array of scalars is one value per line, an array of flat records
 *   with the same keys a table, any other array a `- ` list
 * - a key or a value that reads as a line this view writes itself
 *   (`next:`, `truncated:`) is in a code span
 *
 * Nothing is masked by key name: a command that returns secrets has its
 * own markdown view.
 */
export const mdValue = (v: unknown): string | undefined => {
  const j = asJson(v)
  if (j === undefined) return undefined
  if (typeof j === 'string') {
    const s = clean(j, { multiline: true }).trim()
    if (s.includes('\n')) return text(s)
    return OWN_LINE.test(s) ? code(s) : s
  }
  if (isScalar(j)) return String(j)
  const short = empty(j)
  if (short) return short
  const cuts: Cuts = { count: 0 }
  const body = block(j, 0, cuts).join('\n')
  if (!cuts.count) return body
  const values = `text value${cuts.count === 1 ? '' : 's'}`
  return doc(
    `truncated: ${cuts.count} ${values} cut to ${MAX_TEXT} chars; --view=json prints the whole result`,
    body,
  )
}

/**
 * The markdown view of a command without one of its own: what its
 * `json` view returns, or the result itself, through {@link mdValue}.
 */
export const markdownFallback =
  <T>(json?: ViewFn<T>): ViewFn<T> =>
  (result, options, conf) => {
    const out = json ? json(result, options, conf) : result
    return out instanceof Promise ? out.then(mdValue) : mdValue(out)
  }

/**
 * Fit a document in {@link MAX_DOC}: whole lines from the top, a fence
 * cut through closed, and a `truncated:` line on top that ends with
 * `rest`, where to find the rest.
 */
export const capDoc = (s: string, rest = REST): string => {
  if (s.length <= MAX_DOC) return s
  const total = countLines(s)
  // the note, its newline and the blank line after it
  const room =
    MAX_DOC - truncated(total, total, 'lines', rest).length - 2
  // the last piece is cut short, or the empty one after a full line
  const lines = s.slice(0, room + 1).split('\n')
  lines.pop()
  let length = -1
  let open: string | undefined
  let kept = 0
  let keptOpen: string | undefined
  for (const line of lines) {
    length += line.length + 1
    open = fenceAfter(open, line)
    if (length + (open ? open.length + 1 : 0) > room) break
    kept++
    keptOpen = open
  }
  const body = lines.slice(0, kept)
  while (!keptOpen && body.at(-1) === '') body.pop()
  const note = truncated(body.length, total, 'lines', rest)
  if (!body.length) return note
  return [note, '', ...body, ...(keptOpen ? [keptOpen] : [])].join(
    '\n',
  )
}

const compactJson = (v: unknown): string => {
  try {
    // undefined for a function or a symbol
    const s = JSON.stringify(v) as string | undefined
    return s ?? ''
  } catch {
    return inspect(v, { depth: 2, colors: false })
  }
}

const longestTickRun = (s: string): number =>
  Math.max(0, ...(s.match(/`+/g) ?? []).map(run => run.length))

const countLines = (s: string): number => {
  let n = s.endsWith('\n') ? 0 : 1
  for (let i = s.indexOf('\n'); i !== -1; i = s.indexOf('\n', i + 1))
    n++
  return n
}

/** the first `max` characters, never half of a surrogate pair */
const cutHead = (s: string, max: number, mark: string): string => {
  if (s.length <= max) return s
  let end = Math.max(0, max - mark.length)
  const last = s.charCodeAt(end - 1)
  if (last >= 0xd800 && last <= 0xdbff) end--
  const head = s.slice(0, end)
  return (mark ? head.trimEnd() : head) + mark
}

/** fenced text cut to `max`, on a line boundary when one is near */
const cutText = (s: string, max: number, tail: boolean): string => {
  if (s.length <= max) return s
  if (tail) {
    let kept = s.slice(s.length - max)
    const first = kept.charCodeAt(0)
    if (first >= 0xdc00 && first <= 0xdfff) kept = kept.slice(1)
    const start = s.length - kept.length
    const nl = s.indexOf('\n', start - 1)
    const onLine = nl !== -1 && nl - start < kept.length / 2
    if (onLine) kept = s.slice(nl + 1)
    const omitted = s.slice(0, s.length - kept.length)
    return `[${
      onLine ?
        `${countLines(omitted)} earlier lines`
      : `${omitted.length} earlier chars`
    } omitted]\n${kept}`
  }
  let kept = cutHead(s, max, '')
  const nl = s.lastIndexOf('\n', kept.length)
  const onLine = nl > kept.length / 2
  if (onLine) kept = kept.slice(0, nl)
  const omitted = s.slice(kept.length + (onLine ? 1 : 0))
  return `${kept}\n[${
    onLine ?
      `${countLines(omitted)} more lines`
    : `${omitted.length} more chars`
  } omitted]`
}

/** a value inside a `key: value` line or a table cell */
const inline = (v: unknown): string => {
  if (v === undefined || v === null) return ''
  if (typeof v === 'string') return clean(v)
  if (Array.isArray(v))
    return v.map(inline).filter(Boolean).join(', ')
  if (typeof v === 'object') {
    return Object.keys(v).length ? code(compactJson(v)) : ''
  }
  return clean(v)
}

/**
 * `|` and the `\`s before it escaped, and a trailing `\` kept from
 * escaping the next `|`
 */
const tableCell = (v: unknown): string => {
  const c = inline(v).replace(/\\*\|/g, m =>
    m.replace(/[\\|]/g, '\\$&'),
  )
  return c.endsWith('\\') ? `${c} ` : c
}

/** the open fence's mark after one more line */
const fenceAfter = (
  open: string | undefined,
  line: string,
): string | undefined => {
  const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
  if (!m) return open
  const [, mark = '', rest = ''] = m
  if (!open) {
    // the info string of a backtick fence has no backtick
    return mark.startsWith('`') && rest.includes('`') ?
        undefined
      : mark
  }
  const closes =
    mark.startsWith(open.charAt(0)) &&
    mark.length >= open.length &&
    !rest.trim()
  return closes ? undefined : open
}

/** records and arrays this many keys deep print as compact JSON */
const MAX_DEPTH = 4

type Scalar = null | string | number | boolean
type Json = Scalar | Json[] | { [key: string]: Json }
type Container = Json[] | { [key: string]: Json }
/** counts the text values that were cut */
type Cuts = { count: number }

const isScalar = (v: Json): v is Scalar =>
  v === null || typeof v !== 'object'

/** the value as the json view prints it */
const asJson = (v: unknown): Json | undefined => {
  // undefined for a function or a symbol
  const s = JSON.stringify(v) as string | undefined
  return s === undefined ? undefined : (JSON.parse(s) as Json)
}

const empty = (v: Container): string | undefined =>
  Array.isArray(v) ?
    v.length ?
      undefined
    : '[]'
  : Object.keys(v).length ? undefined
  : '{}'

/** a string scalar inside a record or an array, on one line */
const scalar = (v: Scalar): string =>
  typeof v === 'string' ? val(v, Infinity) : String(v)

/** text that reads as a key on a line of its own */
const KEY_LIKE = /:(?: |$)/

const label = (k: string): string => {
  const c = clean(k)
  return KEY_LIKE.test(c) ? code(c) : val(c, Infinity)
}

const indent = (lines: string[]): string[] =>
  lines.map(l => (l ? `  ${l}` : l))

/** the table of an array of flat records that all have the same keys */
const flatTable = (v: Json[]): string[] | undefined => {
  const [first] = v
  if (!first || isScalar(first) || Array.isArray(first)) return
  const keys = Object.keys(first)
  if (!keys.length) return
  const rows: string[][] = []
  for (const x of v) {
    if (isScalar(x) || Array.isArray(x)) return
    if (Object.keys(x).length !== keys.length) return
    const row: string[] = []
    for (const k of keys) {
      const c = x[k]
      if (c === undefined || !isScalar(c) || isText(c)) return
      row.push(cell(c))
    }
    rows.push(row)
  }
  return table(keys, rows).split('\n')
}

/** a table cell: `null` and `""` stay visible */
const cell = (v: Scalar): string =>
  v === null ? 'null'
  : v === '' ? '""'
  : String(v)

/** a string of several lines: a fenced block, cut to MAX_TEXT */
const textBlock = (v: string, cuts: Cuts): string[] => {
  const cut = fence(v, 'text', { max: MAX_TEXT })
  if (cut !== fence(v, 'text')) cuts.count++
  return cut.split('\n')
}

const isText = (v: Json): v is string =>
  typeof v === 'string' &&
  /\n./.test(clean(v, { multiline: true }).trim())

/** a scalar that prints on one line */
const isLine = (v: Json): v is Scalar => isScalar(v) && !isText(v)

/** a scalar on a line of its own, in an array */
const item = (v: Scalar): string =>
  typeof v === 'string' && KEY_LIKE.test(clean(v)) ?
    code(v)
  : scalar(v)

/** the lines of a non-empty record or array */
const block = (v: Container, depth: number, cuts: Cuts): string[] => {
  if (!Array.isArray(v)) {
    return Object.entries(v).flatMap(([k, x]) =>
      entry(label(k), x, depth + 1, cuts),
    )
  }
  if (v.every(isLine)) return v.map(item)
  const rows = flatTable(v)
  if (rows) return rows
  // the items of an array are as deep as the array: depth counts keys
  return v.flatMap(x => {
    const [first = '', ...rest] = nested(
      x,
      Array.isArray(x) ? depth + 1 : depth,
      cuts,
    )
    return isText(x) ?
        ['-', ...indent([first, ...rest])]
      : [`- ${first}`, ...indent(rest)]
  })
}

/** `key: value`, the value at `depth` */
const entry = (
  key: string,
  v: Json,
  depth: number,
  cuts: Cuts,
): string[] => {
  if (isText(v)) return [`${key}:`, ...indent(textBlock(v, cuts))]
  if (isScalar(v)) return [`${key}: ${scalar(v)}`]
  const short =
    empty(v) ?? (depth >= MAX_DEPTH ? code(JSON.stringify(v)) : '')
  return short ?
      [`${key}: ${short}`]
    : [`${key}:`, ...indent(block(v, depth, cuts))]
}

/** an array item at `depth` */
const nested = (v: Json, depth: number, cuts: Cuts): string[] => {
  if (isText(v)) return textBlock(v, cuts)
  if (isScalar(v)) return [item(v)]
  const short =
    empty(v) ?? (depth >= MAX_DEPTH ? code(JSON.stringify(v)) : '')
  return short ? [short] : block(v, depth, cuts)
}
