import type { Glyph, SectionKey, ViewerRow } from './sections.ts'
import { alsoText } from './text-direct.ts'
import { storedFlagText } from './text-transitive.ts'
import { plural } from './text.ts'

/**
 * The terminal colours the viewer draws with, by name: the user's
 * theme decides the shades.
 */
export type Colour =
  'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'gray'

/** A character the list draws, and its colour. */
export type Mark = { char: string; colour: Colour }

/** the colour of each section's label; none for `WORKSPACES` */
export const SECTION_COLOURS: Record<SectionKey, Colour | undefined> =
  {
    security: 'red',
    check: 'yellow',
    major: 'yellow',
    downgraded: 'magenta',
    removed: 'red',
    added: 'green',
    upgraded: 'cyan',
    're-resolved': 'blue',
    workspaces: undefined,
    hidden: 'gray',
  }

/** the glyph of each kind of row: its versions take its colour */
export const GLYPHS: Record<Glyph, Mark> = {
  major: { char: '▲', colour: 'yellow' },
  downgrade: { char: '↓', colour: 'magenta' },
  removed: { char: '-', colour: 'red' },
  added: { char: '+', colour: 'green' },
  upgrade: { char: '↑', colour: 'cyan' },
  outside: { char: '↑', colour: 'yellow' },
  're-resolved': { char: '→', colour: 'blue' },
  edited: { char: '~', colour: 'blue' },
  check: { char: '!', colour: 'yellow' },
  hidden: { char: '=', colour: 'gray' },
}

/** `▾ N more` lists the rest of a section, `▴ show fewer` folds it */
export const MORE: Mark = { char: '▾', colour: 'gray' }
export const FEWER: Mark = { char: '▴', colour: 'gray' }

/** a heading's count, the word of a key in the footer */
export const MUTED: Colour = 'gray'

/** the rule from a heading to the edge of the list */
export const RULE: Mark = { char: '─', colour: 'gray' }

/**
 * The cursor's row: a blue bar, its text white, a glyph in its own
 * colour unless that is the bar's. Without colour the row starts with
 * `>`.
 */
export const CURSOR = {
  colour: 'blue',
  background: 'bgBlue',
  text: 'white',
  marker: '>',
} as const

/**
 * The line between the list and the detail beside it: blue while the
 * detail has the keys.
 */
export const PANE = {
  char: '│',
  colour: 'gray',
  keys: 'blue',
} as const satisfies { char: string; colour: Colour; keys: Colour }

/** the heading of a block of the detail, bold */
export const HEADING: Colour = 'gray'

/** a route down from a workspace: its branch and the mark between hops */
export const ROUTE = {
  branch: '└─',
  join: '›',
  colour: 'gray',
} as const satisfies { branch: string; join: string; colour: Colour }

/** what the lockfile should hold and does not: no integrity */
export const MISSING: Colour = 'red'

/** the header's counts of packages */
export const COUNT_COLOURS = {
  added: 'green',
  removed: 'red',
  changed: 'cyan',
} as const satisfies Record<string, Colour>

/** the kinds of change the header's bar is made of, in its order */
export const BAR: readonly SectionKey[] = [
  'major',
  'downgraded',
  'removed',
  'added',
  'upgraded',
  're-resolved',
]

/** the character of the header's bar: a run of it per kind of change */
export const BAR_CHAR = '━'

/** a class of changes hidden by default */
type Hidden = Extract<ViewerRow, { count: number }>

/**
 * What the row of a class of changes hidden by default says: the
 * text's own words for the class, with its count.
 */
export const hiddenText = (row: Hidden) => {
  const n = row.count
  if (row.kind === 'follows') {
    return `${plural(n, 're-resolution')} that ${n === 1 ? 'follows' : 'follow'} a dependent's own update`
  }
  const f = row.row
  return f.kind === 'stored-flag' ?
      `${storedFlagText(f.content)}: ${plural(n, 'package')}`
    : alsoText(f, n)
}
