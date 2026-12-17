// ペイン全体の描画の失敗（#23）：セクションの外で例外が出ても、空のペインにせず理由つきの 1 行を出す。
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { PANE_ERROR_TEXT, paneErrorReason } from '../hooks/view/pane'
import { cockpit, engine, GITHUB, PANE, SURFACES, texts } from './helpers'

/**
 * 保存されたスナップショットを、broken の間だけ patch で壊して読ませる（壊れた値を読んだ場合を作る）。
 * sections を null にすると、セクションの描画（renderBody の try）より前、ペインの組み立ての途中で例外になる。
 */
function breakSnapshot(on: On, patch: Record<string, null>) {
  const state = { broken: false }
  on('state.get', { plugin: 'cockpit', key: 'snapshot' }, async (_, e, next) => {
    const answer = await next(e)
    // 答えは { value: { value: { shape, value: スナップショット }, version } }（atom が shape のタグで包む）。
    const stored = (answer as { value?: { value?: { value?: unknown } } }).value?.value
    if (!state.broken || typeof stored?.value !== 'object' || stored.value === null) return answer

    return {
      ...answer,
      value: { ...answer.value, value: { ...stored, value: { ...stored.value, ...patch } } },
    } as typeof answer
  })

  return state
}

test('描画の途中で例外が出たら、理由つきのエラーを 1 行だけ出す', async ($, on) => {
  engine(on, GITHUB)
  const snapshot = breakSnapshot(on, { sections: null })
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)

  snapshot.broken = true
  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown.length).toBe(1)
    expect(shown[0]?.startsWith(`${PANE_ERROR_TEXT}: `)).toBe(true)
    expect(shown[0]!.length).toBeGreaterThan(`${PANE_ERROR_TEXT}: `.length)
  }

  // 直れば元の表示に戻る。
  snapshot.broken = false
  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('octo/hello')
    expect(shown.some(text => text?.startsWith(PANE_ERROR_TEXT))).toBe(false)
  }
})

test('ウィジェット表示で失敗しても同じ 1 行を出す', async ($, on) => {
  engine(on, GITHUB)
  const snapshot = breakSnapshot(on, { repo: null })
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)

  snapshot.broken = true
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, placement: 'widget' } })
  const shown = (await ui.findAll({ type: 'Text' })).map(node => node.text)
  await ui.unmount()
  expect(shown.length).toBe(1)
  expect(shown[0]?.startsWith(`${PANE_ERROR_TEXT}: `)).toBe(true)
})

test('理由は最初の空でない行だけにする', () => {
  expect(paneErrorReason(new Error('\n  一行目  \n二行目'))).toBe('一行目')
  expect(paneErrorReason('文字列')).toBe('文字列')
  expect(paneErrorReason(new RangeError(''))).toBe('RangeError')
  expect(paneErrorReason(new Error('   '))).toBe('理由不明')
})
