// /clear など会話の入れ替え（session.load）のあと（#29）。
// テストの環境では入れ替えを成功させられない（{ id } はエンジン本体だけが返せる）ので、ここでは見送られたときだけを確かめる。
// 入れ替えのあとに持ち越す値を書き戻して取り直すことは、実機で確かめる（docs/spec.md「/clear のあと」）。
import { expect, test } from 'claude-code/testing'

import { cockpit, engine, GITHUB } from './helpers'

const START = { cwd: '/work/repo', surface: 'terminal', isInteractive: true } as const

test('入れ替えが見送られたら、取り直さずにそのまま返す', { options: { openOnStart: false } }, async ($, on) => {
  const { calls, clock } = engine(on, GITHUB)
  on('session.load', () => ({ skip: 'no' }))
  await $.session.start(START)
  await cockpit($)
  const before = calls.length

  expect(await $.session.load({ messages: [] })).toEqual({ skip: 'no' })
  await clock.advance(1)

  expect(calls.length).toBe(before)
})
