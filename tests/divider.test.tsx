// まとまりの間の区切り線（#27）のテスト。作業中だけ部品（Client）で線を流し、それ以外は止まった線。
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { FLOW_LINE, FLOW_LINE_STYLE, FLOW_MARK, FLOW_MARK_STYLE, flowLine, flowSegments, stillFrame, tickerText } from '../hooks/core/ticker'

const HEAD = '●'
import { isMotionOn, isWorking } from '../hooks/view/divider'
import { cockpit, engine, GITHUB, PANE } from './helpers'
import type { TestEngine } from './helpers'

const STILL = /^─+$/

function setup(on: On) {
  const base = engine(on, GITHUB)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))

  return base
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

function complete(turnId: string) {
  return { answer: 'できました', durationMs: 1000, isAborted: false, reason: 'answer', turnId } as const
}

/** ペインの区切り線：部品（Client）の key と、止まった線の Text。 */
async function dividers($: TestEngine, columns = 100, surface: 'terminal' | 'desktop' = 'terminal') {
  const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns } })
  const clients = (await ui.findAll({ type: 'Client' })).map(node => node.key ?? '').filter(key => key.startsWith('tick:divider-'))
  const still = (await ui.findAll({ type: 'Text' })).map(node => node.text).filter(text => STILL.test(text))

  return { ui, clients, still }
}

test('線の 1 行：止まった線は細い線だけ、流れる線は彗星が 1 コマに 1 桁ずつ進む（長さは幅のまま）', () => {
  expect(flowLine(10, null)).toBe(FLOW_LINE.repeat(10))
  const a = flowLine(40, 80 * 10)
  const b = flowLine(40, 80 * 11)
  expect(a).toBe(`${FLOW_LINE.repeat(7)}${FLOW_MARK}${FLOW_LINE.repeat(30)}`)
  expect(b.indexOf(HEAD)).toBe(a.indexOf(HEAD) + 1)
  // 左の端からは頭だけが入り、右の端では尾だけが残る
  expect(flowLine(10, 80 * 1)).toBe(`${HEAD}${FLOW_LINE.repeat(9)}`)
  expect(flowLine(10, 80 * 12)).toBe(`${FLOW_LINE.repeat(9)}·`)
  // 幅が狭くても、ずっと先の時刻でも幅を超えない
  for (let t = 0; t < 20; t++) expect(flowLine(3, 80 * (1_000_000 + t))).toHaveLength(3)
  expect(flowLine(0, null)).toHaveLength(1)
})

test('線は薄く、彗星は濃い色で描き分ける', () => {
  expect(flowSegments(20, null)).toEqual([{ text: FLOW_LINE.repeat(20), style: FLOW_LINE_STYLE }])
  expect(flowSegments(20, 80 * 10)).toEqual([
    { text: FLOW_LINE.repeat(7), style: FLOW_LINE_STYLE },
    { text: FLOW_MARK, style: FLOW_MARK_STYLE },
    { text: FLOW_LINE.repeat(10), style: FLOW_LINE_STYLE },
  ])
})

test('止まった表示（描画したときの値）と、動きを減らす設定の面では止まった線', () => {
  const spec = { kind: 'flow', running: true } as const
  expect(tickerText(spec, stillFrame(5_000, 20))).toBe(FLOW_LINE.repeat(20))
  expect(tickerText(spec, { now: 5_000, columns: 20, isMotionReduced: true, ticks: 3 })).toBe(FLOW_LINE.repeat(20))
  expect(tickerText(spec, { now: 5_000, columns: 20, isMotionReduced: false, ticks: 3 })).toContain(HEAD)
})

test('設定 motion：false（文字列の "false" も）だけをオフとみなし、既定はオン', () => {
  expect(isMotionOn({})).toBe(true)
  expect(isMotionOn({ motion: false })).toBe(false)
  expect(isMotionOn({ motion: 'false' })).toBe(false)
  expect(isMotionOn({ motion: true })).toBe(true)
})

test('作業中：メインのターンが実行中か、実行中のサブエージェントがある', () => {
  expect(isWorking({})).toBe(false)
  expect(isWorking({ turn: { turnId: 't1', reason: null } })).toBe(true)
  expect(isWorking({ turn: { turnId: 't1', reason: 'answer' } })).toBe(false)
  expect(isWorking({ agents: { agents: [{ status: 'done' }, { status: 'running' }] } })).toBe(true)
  expect(isWorking({ agents: { agents: [{ status: 'failed' }] } })).toBe(false)
})

test('まとまり（今の状況・作業の中身・コード）の間に 1 本ずつ。作業中でなければ止まった線', async ($, on) => {
  setup(on)
  await start($)
  // まだターンが無い：作業の中身（ログ）が無いので、今の状況とコードの間の 1 本だけ
  const idle = await dividers($)
  expect(idle.clients).toEqual([])
  expect(idle.still).toHaveLength(1)
  await idle.ui.unmount()

  await $.turn.start({ turnId: 't1', text: 'やって' })
  await $.turn.complete(complete('t1'))
  const done = await dividers($)
  expect(done.clients).toEqual([])
  expect(done.still).toHaveLength(2)
  expect(done.still[0]).toHaveLength(100)
  await done.ui.unmount()
})

test('作業中は部品で線を流し、ペインを描き直さずに線だけが進む', async ($, on) => {
  setup(on)
  await start($)
  await $.turn.start({ turnId: 't1', text: 'やって' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const { ui, clients, still } = await dividers($, 100, surface)
    expect(clients).toHaveLength(2)
    expect(still).toEqual([])
    const key = clients[0]!
    const line = async () => (await ui.findAll({ type: 'Text', in: key })).map(node => node.text).join('')
    await ui.advance(80)
    const first = await line()
    expect(first).toHaveLength(100)
    expect(first).toContain(HEAD)
    await ui.advance(80)
    const second = await line()
    expect(second).toContain(HEAD)
    expect(second.indexOf(HEAD)).toBe(first.indexOf(HEAD) + 1)
    await ui.unmount()
  }
})

test('設定 motion をオフにすると、作業中でも止まった線', { options: { motion: false } }, async ($, on) => {
  setup(on)
  await start($)
  await $.turn.start({ turnId: 't1', text: 'やって' })
  const { ui, clients, still } = await dividers($)
  expect(clients).toEqual([])
  expect(still).toHaveLength(2)
  await ui.unmount()
})

test('40 桁未満のタブ表示では区切り線を引かない', async ($, on) => {
  setup(on)
  await start($)
  await $.turn.start({ turnId: 't1', text: 'やって' })
  const { ui, clients, still } = await dividers($, 30)
  expect(clients).toEqual([])
  expect(still).toEqual([])
  await ui.unmount()
})
