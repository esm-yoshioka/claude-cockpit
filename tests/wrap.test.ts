// ターミナル向けの折り返し（全角 2 セル、英数字の語はなるべく切らない、行頭禁則）。
import { expect, test } from 'claude-code/testing'
import { fitter, textWidth, wrapCells } from '../hooks/core/wrap'

const rows = (text: string, width: number) => wrapCells(text, width).split('\n')

test('全角を 2 セルとして数える', () => {
  expect(textWidth('abc')).toBe(3)
  expect(textWidth('日本語')).toBe(6)
  expect(textWidth('ｶﾅ')).toBe(2)
})

test('スペースのない日本語は幅いっぱいまで詰め、英単語の後で行を変えない（「- gh」だけの行を作らない）', () => {
  const text = '- gh が「見つからない」以外で失敗したときは、番号を残したまま下にエラーを 1 行出す'
  const lines = rows(text, 20)
  for (const line of lines) expect(textWidth(line)).toBeLessThanOrEqual(20)
  expect(lines[0]!.startsWith('- gh が')).toBe(true)
  expect(textWidth(lines[0]!)).toBeGreaterThanOrEqual(18)
  expect(lines.join('').replace(/\s/g, '')).toBe(text.replace(/\s/g, ''))
})

test('英数字の語は途中で切らず、幅より長い語だけ文字ごとに切る', () => {
  expect(rows('hello world foo', 11)).toEqual(['hello world', 'foo'])
  expect(rows('abcdefghij', 4)).toEqual(['abcd', 'efgh', 'ij'])
})

test('行頭禁則：句読点・閉じ括弧を行頭に置かない', () => {
  const lines = rows('あいうえお。かきく', 10)
  expect(lines[0]).toBe('あいうえ')
  expect(lines[1]!.startsWith('お。')).toBe(true)
})

test('元の改行と字下げは残し、Desktop では何もしない', () => {
  expect(wrapCells('a\n  b', 10)).toBe('a\n  b')
  expect(fitter('desktop', 4)('あいうえおかき')).toBe('あいうえおかき')
  expect(fitter('terminal', 4)('あいうえ')).toBe('あい\nうえ')
})
