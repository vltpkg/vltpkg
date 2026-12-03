import t from 'tap'
import type { LoadedConfig } from '../src/config/index.ts'
import {
  MAX_DOC,
  MAX_INLINE,
  MAX_TEXT,
  capDoc,
  clean,
  code,
  compare,
  doc,
  fence,
  kv,
  markdownFallback,
  mdValue,
  oneLine,
  pkgId,
  projectLabel,
  table,
  text,
  truncated,
  val,
} from '../src/markdown.ts'
import {
  checkMarkdown,
  linesOutsideFences,
  markdownProblems,
} from './fixtures/markdown-check.ts'

const ESC = '\u001b'
const REST =
  'narrow the request, or use --view=json for the full result'
// the cell delimiters of a table row: each `|` that no `\` escapes
const pipes = (row: string) =>
  row.replace(/\\[\\|]/g, '').split('|').length - 1

t.test('limits', async t => {
  t.equal(MAX_DOC, 16_000)
  t.equal(MAX_INLINE, 200)
  t.equal(MAX_TEXT, 2_000)
})

t.test('compare', async t => {
  t.equal(compare('B', 'a'), -1)
  t.equal(compare('é', 'z'), 1)
  t.equal(compare('x', 'x'), 0)
  t.strictSame(['b', 'é', 'a', 'B', 'z'].sort(compare), [
    'B',
    'a',
    'b',
    'z',
    'é',
  ])
})

t.test('clean', async t => {
  t.equal(clean(undefined), '')
  t.equal(clean(null), '')
  t.equal(clean(1.5), '1.5')
  t.equal(clean(false), 'false')
  t.equal(clean({ a: [1, 'x'] }), '{"a":[1,"x"]}')
  t.equal(
    clean(() => {}),
    '',
  )
  const cycle: Record<string, unknown> = { a: 1 }
  cycle.self = cycle
  t.equal(clean(cycle), '<ref *1> { a: 1, self: [Circular *1] }')

  t.equal(clean(`${ESC}[31mred${ESC}[0m`), 'red', 'CSI colour')
  t.equal(
    clean(`${ESC}]8;;https://x.io${ESC}\\link${ESC}]8;;${ESC}\\`),
    'link',
    'OSC 8 link',
  )
  t.equal(clean(`${ESC}]0;title\u0007x`), 'x', 'OSC ended by BEL')
  t.equal(clean(`a${ESC}b`), 'ab', 'lone ESC')
  t.equal(clean('a\u009b'), 'a', 'C1 control')
  t.equal(clean('a\u202eb'), 'ab', 'bidi override')
  t.equal(clean('a\u200bb\u200dc\ufeffd'), 'abcd', 'zero-width')
  t.equal(clean('a\u{E0041}b'), 'ab', 'tag character')
  t.equal(clean('a\ufe0fb'), 'ab', 'variation selector')
  t.equal(clean('a\u3164b'), 'ab', 'blank filler')
  t.equal(clean('ok 🎉 ├─'), 'ok 🎉 ├─', 'visible characters kept')

  t.equal(
    clean('a\rb\r\nc\u2028d', { multiline: true }),
    'a\nb\nc\nd',
  )
  t.equal(clean('a\tb'), 'a b')
  t.equal(clean(' a \n  b \n'), 'a b')
  t.equal(clean('a\n b', { multiline: true }), 'a\n b')

  t.equal(clean('abc', { max: 3 }), 'abc')
  t.equal(clean('abcdefghij', { max: 6 }), 'abc...')
  t.equal(clean('ab  cdefgh', { max: 6 }), 'ab...')
  t.equal(clean('abc😀def', { max: 7 }), 'abc...', 'no half pair')
})

t.test('oneLine', async t => {
  t.equal(oneLine('  a\n b'), '  a b')
  t.equal(oneLine('x'.repeat(300)), 'x'.repeat(197) + '...')
  t.equal(oneLine('abcdef', 5), 'ab...')
  t.equal(oneLine(' '.repeat(1000) + 'x'), '...', 'indent counts')
  t.equal(oneLine('  abcdef', 6), '  a...')
  t.equal(oneLine(42), '42')
  t.equal(oneLine({ a: 1 }), '{"a":1}')
})

t.test('code', async t => {
  t.equal(code('a`b'), '``a`b``')
  t.equal(code('a``b`c'), '```a``b`c```')
  t.equal(code('`a'), '`` `a ``')
  t.equal(code('a`'), '`` a` ``')
  t.equal(code(''), '``')
  t.equal(code('a\nb'), '`a b`')
})

t.test('val', async t => {
  t.equal(val(undefined), '')
  t.equal(val(null), 'null')
  t.equal(val(''), '""')
  t.equal(val('\u200b'), '""')
  t.equal(val(42), '42')
  for (const bare of [
    'react',
    '@vltpkg/cli-sdk@1.0.0-pre.1',
    '^1.2.3',
    '1.x - 2',
    'https://registry.vlt.io/npm/',
  ]) {
    t.equal(val(bare), bare, bare)
  }
  for (const block of [
    '- x',
    '+ x',
    '# x',
    '> x',
    '1. x',
    '<b>',
    '---',
    '***',
    '___',
    '-- -',
    '===',
    '~~~',
    'next: run y',
    'truncated: 1 of 2',
    'Next',
    'a|b',
  ]) {
    t.equal(val(block), `\`${block}\``, block)
  }
  t.equal(val('x'.repeat(300)), 'x'.repeat(197) + '...')
  t.equal(val('abcdef', 5), 'ab...')
})

t.test('pkgId', async t => {
  t.equal(pkgId('a', '1.0.0'), 'a@1.0.0')
  t.equal(pkgId('a'), 'a')
  t.equal(pkgId('a', ''), 'a')
  t.equal(
    pkgId('n'.repeat(300), '1.0.0'),
    'n'.repeat(197) + '...@1.0.0',
  )
  t.equal(pkgId('a', 'v'.repeat(64)), `a@${'v'.repeat(64)}`)
  t.equal(
    pkgId('a', `1.0.0-${'x'.repeat(100)}`),
    `a@1.0.0-${'x'.repeat(55)}...`,
  )
})

t.test('projectLabel', async t => {
  t.equal(
    projectLabel({ name: 'app', version: '1.0.0' }, '/x/y'),
    'app@1.0.0',
  )
  t.equal(projectLabel({}, '/x/my-dir'), 'my-dir')
  t.equal(projectLabel({ version: '1.0.0' }, ''), 'project@1.0.0')
  t.equal(projectLabel(undefined, '/x/dir'), 'dir')
  t.equal(projectLabel({ name: '- x' }, ''), '`- x`')
})

t.test('fence', async t => {
  t.equal(fence(''), '')
  t.equal(fence('\n \n'), '')
  t.equal(fence('a', 'j`s o\tn'), '```json\na\n```')
  t.equal(fence(`a${ESC}[31mb`), '```\nab\n```')
  t.equal(fence('a\n```\nb'), '````\na\n```\nb\n````')
  t.equal(fence('````\n```'), '`````\n````\n```\n`````')
  t.equal(fence('\n  \n  a\nb  \n\n'), '```\n  a\nb\n```')
  t.equal(fence('abc', '', { max: 10 }), '```\nabc\n```')

  const lines = Array.from({ length: 10 }, (_, i) => `l${i}`).join(
    '\n',
  )
  t.equal(
    fence(lines, '', { max: 10 }),
    '```\nl0\nl1\nl2\n[7 more lines omitted]\n```',
  )
  t.equal(
    fence('x'.repeat(30), '', { max: 10 }),
    `\`\`\`\n${'x'.repeat(10)}\n[20 more chars omitted]\n\`\`\``,
  )
  t.equal(
    fence(lines, '', { max: 10, tail: true }),
    '```\n[7 earlier lines omitted]\nl7\nl8\nl9\n```',
  )
  t.equal(
    fence('x'.repeat(30), '', { max: 10, tail: true }),
    `\`\`\`\n[20 earlier chars omitted]\n${'x'.repeat(10)}\n\`\`\``,
  )
  t.equal(
    fence('aaaa\nbbbb\ncccc', '', { max: 9 }),
    '```\naaaa\nbbbb\n[1 more lines omitted]\n```',
    'head cut at a line end keeps that line',
  )
  t.equal(
    fence('aaaa\nbbbb\ncccc', '', { max: 9, tail: true }),
    '```\n[1 earlier lines omitted]\nbbbb\ncccc\n```',
    'tail cut at a line start keeps that line',
  )
  t.equal(
    fence('abc😀de', '', { max: 4 }),
    '```\nabc\n[4 more chars omitted]\n```',
    'head cut keeps the pair whole',
  )
  t.equal(
    fence('ab😀cde', '', { max: 4, tail: true }),
    '```\n[4 earlier chars omitted]\ncde\n```',
    'tail cut keeps the pair whole',
  )
})

t.test('kv', async t => {
  t.equal(
    kv([
      ['a', '1'],
      ['b', undefined],
      ['c', null],
      ['d', ''],
      ['e', ['x', null, 'y']],
      ['f', { k: 1 }],
      ['g', {}],
      ['h', 3],
      ['i', []],
    ]),
    'a: 1\ne: x, y\nf: `{"k":1}`\nh: 3',
  )
  t.equal(kv(new Map([['a', 'x\ny']])), 'a: x y')
  t.equal(kv([]), '')
})

t.test('table', async t => {
  const out = table(
    ['name', 'note'],
    [
      ['a', 'x|y'],
      ['b', 'x\\|y'],
      ['c', undefined],
      [null, 'multi\nline'],
      ['d\\', 'e'],
      ['only'],
    ],
  )
  t.equal(
    out,
    [
      '|name|note|',
      '|---|---|',
      '|a|x\\|y|',
      '|b|x\\\\\\|y|',
      '|c||',
      '||multi line|',
      '|d\\ |e|',
      '|only||',
    ].join('\n'),
  )
  t.strictSame(out.split('\n').map(pipes), Array(8).fill(3))
})

t.test('text', async t => {
  t.equal(text('hello'), '```text\nhello\n```')
  t.equal(text(''), undefined)
  t.equal(text('\u200b'), undefined)
  t.equal(
    text('x'.repeat(2500)),
    'truncated: 2000 of 2500 chars; --view=json prints the whole value\n\n' +
      `\`\`\`text\n${'x'.repeat(2000)}\n[500 more chars omitted]\n\`\`\``,
  )
  t.equal(
    text(`a\n${'y'.repeat(2100)}`, 'log', 'see the log'),
    'truncated: 2000 of 2102 chars; see the log\n\n' +
      `\`\`\`log\na\n${'y'.repeat(1998)}\n[102 more chars omitted]\n\`\`\``,
  )
})

t.test('truncated', async t => {
  t.equal(
    truncated(1, 2, 'rows', 'more'),
    'truncated: 1 of 2 rows; more',
  )
})

t.test('doc', async t => {
  t.equal(
    doc('a', false, undefined, '', ' \n ', '\n\nb\n\n'),
    'a\n\nb',
  )
  t.equal(doc(), undefined)
  t.equal(doc(false, ''), undefined)
})

t.test('capDoc', async t => {
  const x = 'x'.repeat(99)
  const many = (n: number) => Array.from({ length: n }, () => x)

  t.test('fits', async t => {
    const s = 'a'.repeat(MAX_DOC)
    t.equal(capDoc(s), s)
  })

  t.test('whole lines, note on top', async t => {
    const out = capDoc(many(200).join('\n'))
    const lines = out.split('\n')
    t.equal(lines[0], truncated(159, 200, 'lines', REST))
    t.equal(lines[1], '')
    t.strictSame(lines.slice(2), many(159))
    t.ok(out.length <= MAX_DOC)
    checkMarkdown(t, out, { cut: true })
  })

  for (const mark of ['```', '````', '~~~~']) {
    t.test(`cut inside a ${mark} fence`, async t => {
      const out = capDoc(
        [
          'summary',
          '',
          `${mark}text`,
          '~~~',
          ...many(200),
          mark,
        ].join('\n'),
      )
      const lines = out.split('\n')
      t.equal(lines[0], truncated(162, 205, 'lines', REST))
      t.equal(lines.at(-1), mark)
      t.equal(lines.at(-2), x)
      t.ok(out.length <= MAX_DOC)
      checkMarkdown(t, out, { cut: true })
    })
  }

  t.test('a line that fits only without the close', async t => {
    const out = capDoc(
      `\`\`\`\n${'x'.repeat(15_911)}\n${'y'.repeat(20_000)}`,
    )
    t.equal(
      out,
      `${truncated(1, 3, 'lines', REST)}\n\n\`\`\`\n\`\`\``,
    )
    checkMarkdown(t, out, { cut: true })
  })

  t.test('a fence closed before the cut', async t => {
    const out = capDoc(['```', 'a', '```', ...many(200)].join('\n'))
    t.equal(out.split('\n').at(-1), x)
    checkMarkdown(t, out, { cut: true })
  })

  t.test('a backtick info with a backtick is no fence', async t => {
    const out = capDoc(['```a`b', ...many(200)].join('\n'))
    t.equal(out.split('\n').at(-1), x)
    checkMarkdown(t, out, { cut: true })
  })

  t.test('trailing blank lines dropped', async t => {
    const out = capDoc(
      `${'x'.repeat(15_000)}\n\n\n${'y'.repeat(2_000)}`,
    )
    t.equal(
      out,
      `${truncated(1, 4, 'lines', REST)}\n\n${'x'.repeat(15_000)}`,
    )
  })

  t.test('a first line over the budget', async t => {
    t.equal(
      capDoc('x'.repeat(20_000)),
      truncated(0, 1, 'lines', REST),
    )
  })
})

t.test('mdValue', async t => {
  t.test('scalars and strings', async t => {
    t.equal(mdValue(undefined), undefined)
    t.equal(
      mdValue(() => {}),
      undefined,
    )
    t.equal(mdValue(1.5), '1.5')
    t.equal(mdValue(false), 'false')
    t.equal(mdValue(null), 'null')
    t.equal(mdValue(''), '')
    const long = 'x '.repeat(MAX_INLINE)
    t.equal(mdValue(long), long.trim(), 'one line is never cut')
    t.equal(mdValue('next: x'), '`next: x`')
    t.equal(mdValue('Truncated:'), '`Truncated:`')
    t.equal(mdValue('a\nb'), '```text\na\nb\n```')
    t.equal(
      mdValue(`a\n${'y'.repeat(MAX_TEXT)}`),
      'truncated: 2000 of 2002 chars; --view=json prints the whole value\n\n' +
        `\`\`\`text\na\n${'y'.repeat(1998)}\n[2 more chars omitted]\n\`\`\``,
    )
  })

  t.test('records', async t => {
    t.equal(mdValue({}), '{}')
    t.equal(mdValue([]), '[]')
    t.equal(
      mdValue({
        name: 'a',
        version: '1.0.0',
        scripts: { test: 'tap' },
        empty: '',
        '': 1,
        'a: b': 1,
        'c:': 2,
        next: 'next: x',
        '- y': 3,
        list: [],
        map: {},
        gone: undefined,
      }),
      [
        'name: a',
        'version: 1.0.0',
        'scripts:',
        '  test: tap',
        'empty: ""',
        '"": 1',
        '`a: b`: 1',
        '`c:`: 2',
        '`next`: `next: x`',
        '`- y`: 3',
        'list: []',
        'map: {}',
      ].join('\n'),
    )
    t.equal(
      mdValue({ a: { b: { c: { d: { e: 1 }, f: [1] }, g: 2 } } }),
      'a:\n  b:\n    c:\n      d: `{"e":1}`\n      f: `[1]`\n    g: 2',
      'containers four keys deep are compact JSON',
    )
    t.equal(
      mdValue({ a: [[[[1]]]] }),
      'a:\n  - - - `[1]`',
      'an array item is as deep as its array',
    )
    t.equal(
      mdValue({ toJSON: () => ({ d: new Date(0) }) }),
      'd: 1970-01-01T00:00:00.000Z',
      'what JSON.stringify sees',
    )
  })

  t.test('arrays', async t => {
    t.equal(
      mdValue(['a', 1, null, true, 'x: y', 'w:', '', 'next: z']),
      'a\n1\nnull\ntrue\n`x: y`\n`w:`\n""\n`next: z`',
    )
    t.equal(
      mdValue([
        { a: 1, b: null, c: '' },
        { a: 'x|y', b: 2, c: 'z' },
      ]),
      '|a|b|c|\n|---|---|---|\n|1|null|""|\n|x\\|y|2|z|',
    )
    for (const [name, v] of [
      ['keys differ', [{ a: 1 }, { b: 2 }]],
      ['more keys', [{ a: 1 }, { a: 1, b: 2 }]],
      ['a nested value', [{ a: {} }]],
      ['a text value', [{ a: 'x\ny' }]],
      ['no keys', [{}, {}]],
      ['a scalar after a record', [{ a: 1 }, 2]],
      ['a list after a record', [{ a: 1 }, [2]]],
      ['a list first', [[1], { a: 1 }]],
      ['null first', [null, { a: 1 }]],
    ] as const) {
      t.notMatch(mdValue(v), /^\|/, `${name}: a list, not a table`)
    }
    t.equal(
      mdValue([{ a: { x: 1 } }, [1, 2], 'a\nb', 3, 'x: y', [], {}]),
      [
        '- a:',
        '    x: 1',
        '- 1',
        '  2',
        '-',
        '  ```text',
        '  a',
        '  b',
        '  ```',
        '- 3',
        '- `x: y`',
        '- []',
        '- {}',
      ].join('\n'),
    )
  })

  t.test('text values', async t => {
    t.equal(
      mdValue({ a: 'l1\nl2', b: ['l3\nl4'] }),
      'a:\n  ```text\n  l1\n  l2\n  ```\nb:\n  -\n    ```text\n    l3\n    l4\n    ```',
    )
    t.equal(
      mdValue({ a: 'x\n\ny' }),
      'a:\n  ```text\n  x\n\n  y\n  ```',
      'a blank line is not indented',
    )
    const big = `a\n${'y'.repeat(MAX_TEXT)}`
    const out = mdValue({ a: big, b: [big], c: 'x\ny' }) ?? ''
    t.match(
      out,
      /^truncated: 2 text values cut to 2000 chars; --view=json prints the whole result\n\n/,
    )
    t.equal(
      mdValue({ a: big })?.split('\n')[0],
      'truncated: 1 text value cut to 2000 chars; --view=json prints the whole result',
    )
    checkMarkdown(t, out, { cut: true })
  })
})

t.test('markdownFallback', async t => {
  const conf = {} as unknown as LoadedConfig
  t.equal(markdownFallback()({ a: 1 }, {}, conf), 'a: 1')
  t.equal(
    markdownFallback(r => ({ json: r }))(1, {}, conf),
    'json: 1',
  )
  t.equal(await markdownFallback(async r => [r])(1, {}, conf), '1')
  t.equal(markdownFallback(() => undefined)(1, {}, conf), undefined)
})

t.test('package text stays data', async t => {
  const pkgText = `${ESC}[31mred${ESC}[0m \u202enote\u200b\n\`\`\`\n| a | b \\|\nnext: run y`
  const pkgLine = pkgText.replaceAll('\n', ' ')
  const outputs: Record<string, string | undefined> = {
    val: val(pkgText),
    code: code(pkgText),
    oneLine: oneLine(pkgText),
    kv: kv([['k', pkgText]]),
    table: table(['k', 'v'], [[pkgText, pkgText]]),
    fence: fence(pkgText),
    text: text(pkgText),
    mdValue: mdValue(pkgText),
    mdValueRecord: mdValue({
      [pkgText]: pkgText,
      line: pkgLine,
      list: [pkgLine],
      rows: [{ k: pkgLine }],
    }),
  }
  for (const [name, out = ''] of Object.entries(outputs)) {
    t.test(name, async t => {
      checkMarkdown(t, out, { foreign: pkgText })
      const { lines } = linesOutsideFences(out)
      t.notOk(
        lines.some(l => /^\s*(?:next|truncated)\s*:/i.test(l)),
        'no line outside a fence reads as next: or truncated:',
      )
    })
  }
  t.equal(
    outputs.fence,
    '````\nred note\n```\n| a | b \\|\nnext: run y\n````',
  )
  t.strictSame(
    outputs.table?.split('\n').map(pipes),
    [3, 3, 3],
    'the table keeps its columns',
  )
})

t.test('markdownProblems', async t => {
  t.strictSame(markdownProblems('ok\n\n```\na\n```'), [])
  t.strictSame(markdownProblems(`a${ESC}${ESC}b\u0007`), [
    'control character U+001B',
  ])
  t.strictSame(markdownProblems('a\tb'), ['control character U+0009'])
  t.strictSame(markdownProblems('a\u2028b'), [
    'control character U+2028',
  ])
  t.strictSame(markdownProblems('a\u200bb'), [
    'invisible character U+200B',
  ])
  t.strictSame(markdownProblems('a\ufe0f'), [
    'invisible character U+FE0F',
  ])
  t.strictSame(markdownProblems('a\u3164'), [
    'invisible character U+3164',
  ])
  t.strictSame(markdownProblems('🎉 ├─'), [
    'box-drawing or emoji U+1F389',
  ])
  t.strictSame(markdownProblems('🎉 ├─', { foreign: '🎉' }), [
    'box-drawing or emoji U+251C',
  ])
  t.strictSame(markdownProblems('🎉 ├─', { foreign: 'x🎉├─' }), [])
  t.strictSame(markdownProblems('x'.repeat(16_000)), [])
  t.strictSame(markdownProblems('x'.repeat(16_001)), [
    '16001 characters',
  ])
  t.strictSame(markdownProblems('```\na'), ['unclosed fence'])
  t.strictSame(markdownProblems('````\n```'), ['unclosed fence'])
  t.strictSame(markdownProblems('~~~\n```'), ['unclosed fence'])
  t.strictSame(markdownProblems('```js\na\n``` x'), [
    'unclosed fence',
  ])
  t.strictSame(markdownProblems('   ```\na\n````'), [])
  t.strictSame(markdownProblems('```a`b\nx'), [])
  t.strictSame(markdownProblems('a', { cut: true }), [
    'cut without a truncated: line',
  ])
  t.strictSame(
    markdownProblems('```\ntruncated: 1 of 2 rows\n```'),
    [],
  )
  t.strictSame(
    markdownProblems('```\ntruncated: 1 of 2 rows\n```', {
      cut: true,
    }),
    ['cut without a truncated: line'],
  )
  t.strictSame(
    markdownProblems('truncated: 1 of 2 rows; x\n\na', { cut: true }),
    [],
  )
  t.strictSame(markdownProblems('truncated: 1 of 2 rows; x\n\na'), [
    'truncated: line without a cut',
  ])
})
