import { expect, test } from 'claude-code/testing'

import { isOpenOnStart } from '../hooks/core/startup'
import { cockpit, engine, GITHUB, texts } from './helpers'

const START = { cwd: '/work/repo', surface: 'terminal', isInteractive: true } as const
const TWO_MINUTES = 2 * 60 * 1000

test('設定の値：false（文字列の "false" も）だけをオフとみなし、既定はオン', async () => {
  expect(isOpenOnStart({})).toBe(true)
  expect(isOpenOnStart({ openOnStart: false })).toBe(false)
  expect(isOpenOnStart({ openOnStart: 'false' })).toBe(false)
  expect(isOpenOnStart({ openOnStart: true })).toBe(true)
  expect(isOpenOnStart({ openOnStart: 'true' })).toBe(true)
})

test('openOnStart をオフにすると、セッションの開始時に開かない', { options: { openOnStart: false } }, async ($, on) => {
  const { open, calls, clock } = engine(on, GITHUB)
  await $.session.start(START)
  await clock.advance(1)

  expect(open.has('cockpit')).toBe(false)
  expect(calls.length).toBe(0)
})

test('既定（openOnStart オン）：開始を待たせずに後から開き、開いたら取得する', async ($, on) => {
  const { open, opens, calls, clock } = engine(on, GITHUB)
  await $.session.start(START)
  // セッションの開始は open を待たない（タイマーで後から開く）
  expect(open.has('cockpit')).toBe(false)

  await clock.advance(1)
  expect(open.has('cockpit')).toBe(true)
  // ターミナルの幅が分からないので dock の幅は求めない（エンジンの既定の割合）
  expect(opens.at(-1)?.columns).toBeUndefined()
  expect(calls).toContain('git rev-parse --show-toplevel')
  expect(await texts('terminal', $)).toContain('octo/hello')
})

test(
  'openOnStart：狭くて描かれないまま待つ間は取得せず、描かれたら取得する',
  { options: { openOnStart: true } },
  async ($, on) => {
    const { open, placed, calls, clock } = engine(on, GITHUB, { place: () => false })
    await $.session.start(START)
    await clock.advance(1)
    expect(open.has('cockpit')).toBe(true)
    expect(placed.has('cockpit')).toBe(false)
    expect(calls.length).toBe(0)

    // 2 分ごとの取得も走らない
    await clock.advance(TWO_MINUTES)
    expect(calls.length).toBe(0)

    // ターミナルが広がって描かれたら、1 回取得する
    placed.add('cockpit')
    await texts('terminal', $)
    await clock.advance(1)
    expect(calls).toContain('git rev-parse --show-toplevel')
    expect(await texts('terminal', $)).toContain('octo/hello')

    // 描かれたあとは 2 分ごとの取得も走る
    const afterPlaced = calls.length
    await clock.advance(TWO_MINUTES)
    expect(calls.length).toBeGreaterThan(afterPlaced)
  },
)

test(
  'openOnStart：描かれないまま待っているときの /cockpit は閉じずに開いて描かせる',
  { options: { openOnStart: true } },
  async ($, on) => {
    // 人の操作（/cockpit）からの open はどの幅でも描かれる
    let isAsked = false
    const { open, placed, calls, clock } = engine(on, GITHUB, { place: () => isAsked })
    await $.session.start(START)
    await clock.advance(1)
    expect(placed.has('cockpit')).toBe(false)

    isAsked = true
    const opened = await cockpit($)
    expect(opened.text).toBe('Cockpit を開きました。')
    expect(open.has('cockpit')).toBe(true)
    expect(placed.has('cockpit')).toBe(true)
    expect(calls).toContain('git rev-parse --show-toplevel')
  },
)

test(
  'openOnStart：再読み込みの session.start では開き直さない（人が閉じたペインを戻さない）',
  { options: { openOnStart: true } },
  async ($, on) => {
    const { open, clock } = engine(on, GITHUB)
    await $.session.start(START)
    await clock.advance(1)
    expect(open.has('cockpit')).toBe(true)

    await cockpit($)
    expect(open.has('cockpit')).toBe(false)

    await $.session.start(START)
    await clock.advance(1)
    expect(open.has('cockpit')).toBe(false)
  },
)
