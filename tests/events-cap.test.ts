// イベントの切り詰め（capJson）：大きな入力のあとでも、短い文字列（ファイルのパスなど）は残る。
import { expect, test } from 'claude-code/testing'
import { capJson, MAX_TEXT } from '../hooks/core/events'

test('合計の上限を使い切っても、短い文字列（パス）は切らない', () => {
  const big = 'x'.repeat(MAX_TEXT + 10)
  const input = { a: big, b: big, c: big, d: big, e: big, file_path: '/repo/src/app.ts' }
  const capped = capJson(input) as Record<string, string>

  expect(capped.file_path).toBe('/repo/src/app.ts')
  expect(capped.e).toBe('…')
  expect(capped.a?.length).toBe(MAX_TEXT + 1)
})

test('長い文字列は上限を使い切ると "…" だけになる', () => {
  const big = 'y'.repeat(1000)
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, big]))
  const capped = capJson(many) as Record<string, string>

  expect(capped.k0).toBe(big)
  expect(capped.k19).toBe('…')
})
