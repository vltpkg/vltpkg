import type { Test } from 'tap'

// controls but `\n`, line and paragraph separators
const CONTROL =
  /[\u{0}-\u{9}\u{B}-\u{1F}\u{7F}-\u{9F}\u{2028}\u{2029}]/u
// format characters, variation selectors, characters that print as a blank
const INVISIBLE =
  /\p{Cf}|\p{Variation_Selector}|[\u{34F}\u{115F}\u{1160}\u{2800}\u{3164}\u{FFA0}]/u
// box-drawing and emoji: fine in foreign text, never in vlt's own
const DRAWN = /[\u{2500}-\u{257F}]|\p{Extended_Pictographic}/gu

const hex = (c: string) =>
  `U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`

/** the lines of a document that are not inside a CommonMark fence */
export const linesOutsideFences = (
  out: string,
): { lines: string[]; open: boolean } => {
  const lines: string[] = []
  let open: string | undefined
  for (const line of out.split('\n')) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!open) {
      if (m?.[1] && !(m[1].startsWith('`') && m[2]?.includes('`'))) {
        open = m[1]
      } else {
        lines.push(line)
      }
    } else if (
      m?.[1]?.startsWith(open.charAt(0)) &&
      m[1].length >= open.length &&
      !m[2]?.trim()
    ) {
      open = undefined
    }
  }
  return { lines, open: !!open }
}

/**
 * What a markdown view document breaks of the view's rules. `foreign`
 * holds the text the test fed in, whose visible characters may print;
 * `cut` says whether the document must announce a cut.
 */
export const markdownProblems = (
  out: string,
  {
    cut = false,
    foreign = '',
  }: { cut?: boolean; foreign?: string } = {},
): string[] => {
  const problems: string[] = []
  const control = CONTROL.exec(out)?.[0]
  if (control) problems.push(`control character ${hex(control)}`)
  const invisible = INVISIBLE.exec(out)?.[0]
  if (invisible)
    problems.push(`invisible character ${hex(invisible)}`)
  const drawn = out.match(DRAWN)?.find(c => !foreign.includes(c))
  if (drawn) problems.push(`box-drawing or emoji ${hex(drawn)}`)
  if (out.length > 16_000) problems.push(`${out.length} characters`)
  const { lines, open } = linesOutsideFences(out)
  if (open) problems.push('unclosed fence')
  const note = lines.some(l => /^ *truncated: /.test(l))
  if (cut && !note) problems.push('cut without a truncated: line')
  if (!cut && note) problems.push('truncated: line without a cut')
  return problems
}

export const checkMarkdown = (
  t: Test,
  out: string,
  opts?: { cut?: boolean; foreign?: string },
) => t.strictSame(markdownProblems(out, opts), [], 'markdown rules')
