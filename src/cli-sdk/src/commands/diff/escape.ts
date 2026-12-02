/**
 * Code points a lockfile diff never prints as they are: C0 controls,
 * DEL and C1 controls, the soft hyphen, the Arabic letter mark, the
 * Mongolian vowel separator, zero-width and directional marks, line
 * and paragraph separators, embeddings and overrides, the word joiner,
 * invisible operators and isolates, lone surrogates, the byte order
 * mark, interlinear annotations, tags and the variation selectors
 * supplement.
 */
const ranges: [number, number][] = [
  [0x0, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x61c, 0x61c],
  [0x180e, 0x180e],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0xd800, 0xdfff],
  [0xfeff, 0xfeff],
  [0xfff9, 0xfffb],
  [0xe0000, 0xe0fff],
]

const hex = (code: number) => code.toString(16)

const charClass = (list: [number, number][]) =>
  new RegExp(
    `[${list.map(([a, z]) => `\\u{${hex(a)}}-\\u{${hex(z)}}`).join('')}]`,
    'gu',
  )

const unsafe = charClass(ranges)

// `JSON.stringify` already escapes C0 controls and lone surrogates
const unsafeInJSON = charClass(
  ranges.filter(([a]) => a !== 0 && a !== 0xd800),
)

/**
 * A string from a lockfile, a path or an argument, with every control
 * or format character written as `\u{…}`: one value stays on one line
 * and cannot restyle, reorder or hide text on a terminal.
 */
export const escapeUntrusted = (value: string): string =>
  value.replace(
    unsafe,
    ch => `\\u{${hex(Number(ch.codePointAt(0)))}}`,
  )

/**
 * `JSON.stringify` with the same characters written as JSON escapes:
 * a parser reads the same values, and the text is as safe to print.
 */
export const jsonUntrusted = (value: unknown, indent = 2): string =>
  JSON.stringify(value, null, indent).replace(unsafeInJSON, ch =>
    ch
      .split('')
      .map(unit => `\\u${hex(unit.charCodeAt(0)).padStart(4, '0')}`)
      .join(''),
  )
