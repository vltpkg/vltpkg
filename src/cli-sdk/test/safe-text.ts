import t from 'tap'
import { maxTextLength, safeText, safeUrl } from '../src/safe-text.ts'

t.test('safeText', async t => {
  t.equal(safeText('lodash'), 'lodash', 'clean text is unchanged')
  const clean = 'Prototype Pollution in lodash'
  t.equal(safeText(clean), clean)

  t.equal(safeText(undefined), '')
  t.equal(safeText(null), '')
  t.equal(
    safeText({ toString: () => 'x' }),
    '',
    'objects render empty',
  )
  t.equal(safeText(['a']), '')
  t.equal(safeText(7.5), '7.5', 'numbers render as text')
  t.equal(safeText(10n), '10')

  t.equal(
    safeText(
      'a\x1b]8;;https://evil/\x07b\x1b[2Kc\r\nd\x00e\x7f\x9bf',
    ),
    'a]8;;https://evil/b[2Kcdef',
    'C0, C1 and DEL are removed',
  )

  // written as code points so the source holds no invisible text
  const invisible = [
    0xad, 0x34f, 0x61c, 0x115f, 0x17b4, 0x180e, 0x200b, 0x200e,
    0x2028, 0x2029, 0x202e, 0x2060, 0x2066, 0x2069, 0x3164, 0xfe0f,
    0xfeff, 0xfffb, 0xe0041, 0xe007f,
  ].map(c => String.fromCodePoint(c))
  for (const char of invisible) {
    const code = char.codePointAt(0)!.toString(16)
    t.equal(safeText(`a${char}b`), 'ab', `removes U+${code}`)
  }
  t.equal(safeText('ünïcødé ✓'), 'ünïcødé ✓', 'keeps visible text')

  t.equal(safeText('abcdef', 3), 'abc…', 'caps the length')
  t.equal(
    safeText('x'.repeat(maxTextLength + 10)).length,
    maxTextLength + 1,
    'default cap',
  )
  t.equal(
    safeText('\n'.repeat(10) + 'ab', 4),
    '…',
    'caps before scrub',
  )
})

t.test('safeUrl', async t => {
  t.equal(safeUrl(undefined), undefined)
  t.equal(safeUrl(42), undefined)
  t.equal(safeUrl('not a url'), undefined)
  t.equal(safeUrl('javascript:alert(1)'), undefined)
  t.equal(safeUrl('file:///etc/passwd'), undefined)
  t.equal(
    safeUrl('https://github.com/advisories/GHSA-xxxx'),
    'https://github.com/advisories/GHSA-xxxx',
  )
  t.equal(safeUrl('http://example.com'), 'http://example.com/')
  t.equal(
    safeUrl('https://example.com/a\x1b[2Kb\nc'),
    'https://example.com/a[2Kbc',
    'control bytes are removed before parsing',
  )
  const prefix = 'https://github.com/advisories/'
  const longest = prefix + 'a'.repeat(2048 - prefix.length)
  t.equal(safeUrl(longest), longest, 'a 2,048 character url is kept')
  t.equal(
    safeUrl(`${longest}b`),
    undefined,
    'a longer one is refused, not cut into another address',
  )
})
