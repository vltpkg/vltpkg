import { escapeUntrusted } from './escape.ts'
import type { Colour } from './theme.ts'

/**
 * A string from a lockfile, a ref, a path or an option, printed as
 * plain data: every string the viewer draws goes through it.
 */
export const safe = (text: string) => escapeUntrusted(text)

/** a run of text in one style */
export type Seg = {
  text: string
  colour?: Colour
  bold?: boolean
  dim?: boolean
  /** a chip of line 3: the colours swapped */
  inverse?: boolean
  /** a glyph keeps its colour on the cursor's bar */
  glyph?: boolean
}

export const seg = (
  text: string,
  more: Omit<Seg, 'text'> = {},
): Seg => ({
  text,
  ...more,
})

/** characters a terminal draws in no column of their own */
const zero = /[\p{Mn}\p{Me}\p{Cf}\p{Default_Ignorable_Code_Point}]/u

/** a regional indicator: two of them are a flag, in two columns */
const regional = /[\u{1f1e6}-\u{1f1ff}]/u

/** characters a terminal draws in two columns: wide or fullwidth, emoji */
const wide =
  /[\p{Emoji_Presentation}\u{1100}-\u{115f}\u{2329}\u{232a}\u{2630}-\u{2637}\u{268a}-\u{268f}\u{2e80}-\u{303e}\u{3041}-\u{3247}\u{3250}-\u{a4c6}\u{a960}-\u{a97c}\u{ac00}-\u{d7a3}\u{f900}-\u{faff}\u{fe10}-\u{fe19}\u{fe30}-\u{fe6b}\u{ff01}-\u{ff60}\u{ffe0}-\u{ffe6}\u{16fe0}-\u{1b2fb}\u{1d300}-\u{1d376}\u{1f200}-\u{1f265}\u{20000}-\u{3fffd}]/u

/** the columns a character takes on a terminal */
export const columnsOf = (char: string) =>
  zero.test(char) ? 0
  : wide.test(char) && !regional.test(char) ? 2
  : 1

/** the columns a text takes on a terminal */
export const lengthOf = (text: string) =>
  Array.from(text).reduce((n, char) => n + columnsOf(char), 0)

export const widthOf = (segs: Seg[]) =>
  segs.reduce((n, s) => n + lengthOf(s.text), 0)

/** `text` in `width` columns: cut to end in `…`, or padded */
export const cut = (text: string, width: number) => {
  const length = lengthOf(text)
  if (length <= width) return text + ' '.repeat(width - length)
  let kept = ''
  let left = width - 1
  for (const char of text) {
    const n = columnsOf(char)
    if (n > left) break
    kept += char
    left -= n
  }
  // a wide character that did not fit leaves a column
  return `${kept}…${' '.repeat(left)}`
}

/** a line in exactly `width` columns: cut to end in `…`, or padded */
export const fit = (segs: Seg[], width: number): Seg[] => {
  const out: Seg[] = []
  let left = Math.max(0, width)
  for (const s of segs) {
    const n = lengthOf(s.text)
    if (n > left) {
      // the run it cuts ends in `…`
      if (left) out.push({ ...s, text: cut(s.text, left) })
      return out
    }
    out.push(s)
    left -= n
  }
  return [...out, seg(' '.repeat(left))]
}
