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

/** A mark, and what the legend says it means. */
export type Meant = Mark & { means: string }

/** what Enter does on a row of `WORKSPACES` */
export const NARROWS = '⏎ narrows the list to it'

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

/**
 * The glyph of each kind of row: its versions take its colour. The
 * legend lists each, in this order.
 */
export const GLYPHS: Record<Glyph, Meant> = {
  major: { char: '▲', colour: 'yellow', means: 'major version' },
  downgrade: { char: '↓', colour: 'magenta', means: 'downgrade' },
  removed: {
    char: '-',
    colour: 'red',
    means: 'removed from the lockfile',
  },
  added: {
    char: '+',
    colour: 'green',
    means: 'added to the lockfile',
  },
  upgrade: {
    char: '↑',
    colour: 'cyan',
    means: 'minor or patch update, inside the caret range',
  },
  outside: {
    char: '↑',
    colour: 'yellow',
    means:
      'update outside the caret range (tagged outside), or not semver',
  },
  're-resolved': {
    char: '→',
    colour: 'blue',
    means: 'a dependent now resolves to another locked version',
  },
  edited: {
    char: '~',
    colour: 'blue',
    means: 'same version, its dependencies or spec changed',
  },
  check: {
    char: '!',
    colour: 'yellow',
    means: 'check first: the lockfile records something differently',
  },
  security: {
    char: '!',
    colour: 'red',
    means: 'an advisory this version brings; a number says how many',
  },
  workspace: {
    char: '·',
    colour: 'gray',
    means: `a workspace that changes land in: ${NARROWS}`,
  },
  'workspace-added': {
    char: '+',
    colour: 'green',
    means: 'a workspace added',
  },
  'workspace-removed': {
    char: '-',
    colour: 'red',
    means: 'a workspace removed',
  },
  'workspace-moved': {
    char: '→',
    colour: 'blue',
    means: 'a workspace moved to another path',
  },
  hidden: {
    char: '=',
    colour: 'gray',
    means:
      "hidden by default: bookkeeping, or a re-resolution that follows a dependent's update",
  },
}

/** `▾ N more` lists the rest of a section, `▴ show fewer` folds it */
export const MORE: Meant = {
  char: '▾',
  colour: 'gray',
  means: 'more rows in the section: ⏎ lists them',
}
export const FEWER: Meant = {
  char: '▴',
  colour: 'gray',
  means: 'the end of an open section: ⏎ folds it',
}

/**
 * The tags a row can end with, by their first words, and what each
 * means: the legend lists them in this order.
 */
export const TAGS: Record<string, string> = {
  direct: 'a workspace depends on it itself',
  dev: 'dev, or reached only through dev dependencies',
  optional: 'optional, or reached only through optional dependencies',
  peer: 'a peer dependency',
  outside: 'past the caret range of the version it replaces',
  'next to': 'a second version, beside one that stays',
  'already locked': 'the version was in the lockfile already',
  'stays locked': 'the version stays in the lockfile for others',
}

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

/**
 * The colour of a severity as the lookup says it: red for critical and
 * high, gray for low, yellow for any other word, or none
 */
export const severityColour = (severity: string): Colour =>
  severity === 'critical' || severity === 'high' ? 'red'
  : severity === 'low' ? 'gray'
  : 'yellow'

/**
 * What a lookup of advisories says: how many advisories versions bring
 * in (bold, and at a row's right edge), how many they fix, and that it
 * did not complete; in the footer, that the one `s` made did not
 */
export const ADVISORY_COLOURS = {
  advisories: 'red',
  fixed: 'green',
  lookup: 'yellow',
  failed: 'red',
} as const satisfies Record<string, Colour>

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
