import { lockfile, lockfileDiff } from '@vltpkg/graph'
import type { LockfileData, LockfileDiffTypes } from '@vltpkg/graph'
import { readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import t from 'tap'
import { foldedRows } from '../../../src/commands/diff/rows.ts'
import type { FoldedRow } from '../../../src/commands/diff/rows.ts'
import {
  SECTIONS,
  viewerRows,
} from '../../../src/commands/diff/sections.ts'
import type {
  Glyph,
  ViewerRow,
} from '../../../src/commands/diff/sections.ts'
import {
  ADVISORY_COLOURS,
  BAR,
  BAR_CHAR,
  CURSOR,
  FEWER,
  GLYPHS,
  HEADING,
  hiddenText,
  MISSING,
  MORE,
  MUTED,
  NARROWS,
  PANE,
  ROUTE,
  RULE,
  SECTION_COLOURS,
  severityColour,
  TAGS,
} from '../../../src/commands/diff/theme.ts'
import { alsoSection } from '../../../src/commands/diff/text-direct.ts'

type Hidden = Extract<ViewerRow, { count: number }>

/** a class of hidden changes, counting `count` */
const folded = (row: FoldedRow, count: number): Hidden => ({
  key: row.key,
  section: 'hidden',
  glyph: 'hidden',
  direct: false,
  workspaces: [],
  kind: 'folded',
  row,
  count,
  members: [],
})

const follows = (count: number): Hidden => ({
  key: 'follows',
  section: 'hidden',
  glyph: 'hidden',
  direct: false,
  workspaces: [],
  kind: 'follows',
  count,
  members: [],
})

t.test('every section and glyph has its colour', async t => {
  for (const { key } of SECTIONS) {
    if (key !== 'workspaces') t.ok(SECTION_COLOURS[key], key)
  }
  t.equal(
    SECTION_COLOURS.workspaces,
    undefined,
    'WORKSPACES has none',
  )
  const glyphs: Glyph[] = [
    'major',
    'downgrade',
    'removed',
    'added',
    'upgrade',
    'outside',
    're-resolved',
    'edited',
    'check',
    'security',
    'workspace',
    'workspace-added',
    'workspace-removed',
    'workspace-moved',
    'hidden',
  ]
  t.strictSame(
    glyphs.map(g => `${GLYPHS[g].char} ${GLYPHS[g].colour}`),
    [
      '▲ yellow',
      '↓ magenta',
      '- red',
      '+ green',
      '↑ cyan',
      '↑ yellow',
      '→ blue',
      '~ blue',
      '! yellow',
      '! red',
      '· gray',
      '+ green',
      '- red',
      '→ blue',
      '= gray',
    ],
  )
  t.equal(NARROWS, '⏎ narrows the list to it')
  t.strictSame(
    BAR.map(key => SECTION_COLOURS[key]),
    ['yellow', 'magenta', 'red', 'green', 'cyan', 'blue'],
  )
  t.strictSame(
    [MORE, FEWER, RULE].map(m => `${m.char} ${m.colour}`),
    ['▾ gray', '▴ gray', '─ gray'],
  )
  t.equal(BAR_CHAR, '━')
  t.equal(MUTED, 'gray')
  t.strictSame(CURSOR, {
    colour: 'blue',
    background: 'bgBlue',
    text: 'white',
    marker: '>',
  })
  t.strictSame(PANE, { char: '│', colour: 'gray', keys: 'blue' })
  t.equal(HEADING, 'gray')
  t.strictSame(ROUTE, { branch: '└─', join: '›', colour: 'gray' })
  t.equal(MISSING, 'red')
  t.strictSame(ADVISORY_COLOURS, {
    advisories: 'red',
    fixed: 'green',
    lookup: 'yellow',
    failed: 'red',
  })
})

t.test('the colour of a severity, as the lookup says it', async t => {
  t.strictSame(
    ['critical', 'high', 'medium', 'low', 'unrated', ''].map(
      severityColour,
    ),
    ['red', 'red', 'yellow', 'gray', 'yellow', 'yellow'],
    'red for critical and high, gray for low, yellow for any other',
  )
})

t.test('what each glyph and tag means', async t => {
  // the legend lists them in this order
  t.strictSame(Object.keys(GLYPHS), [
    'major',
    'downgrade',
    'removed',
    'added',
    'upgrade',
    'outside',
    're-resolved',
    'edited',
    'check',
    'security',
    'workspace',
    'workspace-added',
    'workspace-removed',
    'workspace-moved',
    'hidden',
  ])
  // the two `!` read apart without colour
  t.match(GLYPHS.check.means, /^check first: /)
  t.match(GLYPHS.security.means, /^an advisory /)
  const meanings = [...Object.values(GLYPHS), MORE, FEWER].map(
    m => m.means,
  )
  t.ok(meanings.every(Boolean), 'each says something')
  t.equal(new Set(meanings).size, meanings.length, 'each its own')
  t.strictSame(Object.keys(TAGS), [
    'direct',
    'dev',
    'optional',
    'peer',
    'outside',
    'next to',
    'already locked',
    'stays locked',
  ])
  t.ok(Object.values(TAGS).every(Boolean))
})

t.test('hiddenText', async t => {
  const content = (to?: unknown) => ({
    field: 'dev' as const,
    change: to ? ('added' as const) : ('removed' as const),
    to,
    members: [],
  })
  const cases: [Hidden, string][] = [
    [
      folded({ key: 'a', kind: 'rekeyed', members: [] }, 1),
      '1 package re-keyed: other instance ids, same version, artifact and dependencies',
    ],
    [
      folded({ key: 'b', kind: 'variants', members: [] }, 2),
      '2 packages with more or fewer peer variants',
    ],
    [
      folded({ key: 'c', kind: 'links', links: 70, members: [] }, 70),
      '70 dependency links moved between instances of one version',
    ],
    [
      folded(
        {
          key: 'd',
          kind: 'stored',
          field: 'integrity',
          members: [],
          changes: [],
        },
        3,
      ),
      '3 records stored differently and loading the same (integrity)',
    ],
    [
      folded(
        { key: 'e', kind: 'dev-only', side: 'head', members: [] },
        4,
      ),
      '4 packages now dev-only',
    ],
    [
      folded(
        { key: 'f', kind: 'dev-only', side: 'base', members: [] },
        1,
      ),
      '1 package no longer dev-only',
    ],
    [
      folded(
        {
          key: 'g',
          kind: 'flag',
          side: 'head',
          flag: 'dev',
          members: [],
          inconsistencies: [],
        },
        13,
      ),
      'head lockfile: 13 packages stored with the dev flag and reached without a dev dependency',
    ],
    [
      folded(
        {
          key: 'h',
          kind: 'flag',
          side: 'base',
          flag: 'optional',
          members: [],
          inconsistencies: [],
        },
        1,
      ),
      'base lockfile: 1 package stored with the optional flag and reached without an optional dependency',
    ],
    [
      folded(
        {
          key: 'i',
          kind: 'stored-flag',
          content: content(true),
          members: [],
        },
        2,
      ),
      'stored dev flag added: 2 packages',
    ],
    [
      folded(
        {
          key: 'j',
          kind: 'stored-flag',
          content: content(),
          members: [],
        },
        1,
      ),
      'stored dev flag removed: 1 package',
    ],
    [
      follows(6),
      "6 re-resolutions that follow a dependent's own update",
    ],
    [
      follows(1),
      "1 re-resolution that follows a dependent's own update",
    ],
  ]
  for (const [row, text] of cases) t.equal(hiddenText(row), text)
})

t.test('a class says what the text says of it', async t => {
  const fixtures = resolve(
    import.meta.dirname,
    '../../../../graph/test/fixtures/lockfile-diff',
  )
  const side = (dir: string, name: string) => {
    const data = JSON.parse(
      readFileSync(resolve(fixtures, dir, name), 'utf8'),
    ) as LockfileData
    return {
      data,
      graph: lockfile.loadStandalone(data, { projectRoot: fixtures }),
    }
  }
  const file: LockfileDiffTypes.Side = {
    kind: 'file',
    arg: 'x',
    path: 'x',
    absent: false,
  }
  let classes = 0
  for (const dir of readdirSync(fixtures)) {
    const files = readdirSync(resolve(fixtures, dir)).filter(f =>
      f.endsWith('.json'),
    )
    for (const a of files) {
      for (const b of files) {
        if (a === b) continue
        const diff = lockfileDiff(side(dir, a), side(dir, b), {
          base: file,
          head: file,
        })
        const said = new Map(
          viewerRows(diff)
            .sections.flatMap(s => s.rows)
            .flatMap(r =>
              'count' in r ? [[r.key, hiddenText(r)]] : [],
            ),
        )
        // the text's `Also` rows, one per class but stored flags
        const also = alsoSection(diff, { all: true }).rows
        const folded = foldedRows(diff).filter(
          f => f.kind !== 'stored-flag',
        )
        for (const [i, f] of folded.entries()) {
          classes++
          t.ok(
            String(also[i]?.cells[0]).startsWith(
              String(said.get(f.key)),
            ),
            `${dir} ${a} ${b}: ${f.kind}`,
          )
        }
      }
    }
  }
  t.ok(classes, 'some pairs have classes')
})
