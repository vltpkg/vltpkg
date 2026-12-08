import t from 'tap'
import {
  columnsOf,
  cut,
  fit,
  lengthOf,
  safe,
  seg,
  widthOf,
} from '../../../src/commands/diff/segs.ts'

const accent = String.fromCodePoint(0x301)
const flag = String.fromCodePoint(0x1f1f3, 0x1f1f4)
const box = String.fromCodePoint(0x1f4e6)

t.test('safe', async t => {
  t.equal(
    safe(
      `a${String.fromCodePoint(0x1b)}[2J${String.fromCodePoint(0x202e)}b`,
    ),
    'a\\u{1b}[2J\\u{202e}b',
  )
  t.equal(safe('plain'), 'plain')
})

t.test('seg', async t => {
  t.strictSame(seg('a'), { text: 'a' })
  t.strictSame(seg('a', { bold: true, colour: 'red' }), {
    text: 'a',
    bold: true,
    colour: 'red',
  })
})

t.test('columns', async t => {
  t.equal(columnsOf('a'), 1)
  t.equal(columnsOf(accent), 0, 'a combining mark')
  t.equal(columnsOf('文'), 2, 'a wide character')
  t.equal(columnsOf(box), 2, 'an emoji')
  t.equal(
    columnsOf(String.fromCodePoint(0x1f1f3)),
    1,
    'a lone regional indicator',
  )
  t.equal(lengthOf(`e${accent}文${flag}${box}`), 1 + 2 + 2 + 2)
  t.equal(widthOf([seg('ab'), seg('文'), seg('')]), 4)
})

t.test('cut', async t => {
  t.equal(cut('abc', 5), 'abc  ', 'padded')
  t.equal(cut('abcdef', 4), 'abc…')
  t.equal(
    cut('ab文字', 4),
    'ab… ',
    'a wide character leaves a column',
  )
})

t.test('fit', async t => {
  t.strictSame(fit([seg('ab', { bold: true })], 4), [
    { text: 'ab', bold: true },
    { text: '  ' },
  ])
  t.strictSame(fit([seg('ab'), seg('cdef', { dim: true })], 4), [
    { text: 'ab' },
    { text: 'c…', dim: true },
  ])
  t.strictSame(fit([seg('ab'), seg('cd')], 2), [{ text: 'ab' }])
  t.strictSame(fit([seg('ab')], -1), [], 'no room')
})
