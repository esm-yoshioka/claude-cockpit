// issue の本文・コメントの簡易 Markdown 整形。
import { expect, test } from 'claude-code/testing'
import { formatMarkdown } from '../hooks/core/markdown'

const texts = (source: string) => formatMarkdown(source).map(line => line.text)

test('見出し・チェック項目・箇条書き・引用・強調・コード・リンクを整える', () => {
  const lines = formatMarkdown('## 概要\n- [x] 済み\n  - [ ] 未\n* 項目\n> 引用\n**強い** `x` [文字](https://a)')
  expect(lines[0]).toEqual({ text: '概要', style: 'heading' })
  expect(lines.slice(1).map(line => line.text)).toEqual(['☑ 済み', '  ☐ 未', '・項目', '│ 引用', '強い x 文字'])
})

test('コードブロックは中身を書き換えずに code として出し、HTML コメントと区切り線は消す', () => {
  const lines = formatMarkdown('前\n```ts\n- [ ] x\n```\n<!-- 隠す\n- [ ] y -->\n---\n後')
  expect(lines).toEqual([
    { text: '前', style: 'text' },
    { text: '- [ ] x', style: 'code' },
    { text: '後', style: 'text' },
  ])
})

test('空行の連続は 1 行にまとめ、先頭と末尾の空行は消す', () => {
  expect(texts('\n\na\n\n\nb\n\n')).toEqual(['a', '', 'b'])
})
