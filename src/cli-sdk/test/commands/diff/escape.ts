import t from 'tap'
import {
  escapeUntrusted,
  jsonUntrusted,
} from '../../../src/commands/diff/escape.ts'

// code points of every range that is escaped (a low surrogate first,
// so the two lone ones do not make a pair)
const unsafe = [
  0x0, 0x9, 0xa, 0xd, 0x1b, 0x1f, 0x7f, 0x85, 0x9f, 0xad, 0x61c,
  0x180e, 0x200b, 0x200f, 0x2028, 0x202e, 0x2060, 0x206f, 0xfeff,
  0xfff9, 0xfffb, 0xdfff, 0xd800, 0xe0001, 0xe0fff,
]

t.test('escapeUntrusted', async t => {
  const ascii = 'abc@1.2.3 ~!#$%^&*()[]{}<>?/\\|`\'" 09AZaz'
  t.equal(escapeUntrusted(ascii), ascii, 'printable ASCII')
  const text = 'caf\u{e9} \u{6f22}\u{5b57} \u{1f600} \u{a0}'
  t.equal(escapeUntrusted(text), text, 'printable non-ASCII')
  for (const code of unsafe) {
    t.equal(
      escapeUntrusted(`a${String.fromCodePoint(code)}b`),
      `a\\u{${code.toString(16)}}b`,
      `U+${code.toString(16)}`,
    )
  }
  t.equal(
    escapeUntrusted('\u{1b}[31mred\u{202e}'),
    '\\u{1b}[31mred\\u{202e}',
    'every character of a string',
  )
})

t.test('jsonUntrusted', async t => {
  const value = {
    [`key${String.fromCodePoint(...unsafe)}`]: [
      'caf\u{e9} \u{1f600}',
      String.fromCodePoint(...unsafe),
      { nested: `x${String.fromCodePoint(0x202e)}y` },
    ],
  }
  const json = jsonUntrusted(value)
  t.strictSame(JSON.parse(json), value, 'parses to the same value')
  // the line breaks of the indentation are the only raw ones
  const raw = Array.from(json, ch => ch.codePointAt(0)!).filter(
    code => code !== 0xa && unsafe.includes(code),
  )
  t.strictSame(raw, [], 'no raw character of the set')
  t.equal(jsonUntrusted({ a: 1 }), '{\n  "a": 1\n}', 'indented')
  t.equal(jsonUntrusted({ a: 1 }, 0), '{"a":1}', 'indent given')
  t.match(json, '\\u202e', 'a format character as a JSON escape')
  t.match(json, '\\udb40\\udc01', 'one escape per UTF-16 unit')
})
