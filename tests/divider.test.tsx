// まとまりの間の区切り線（#27）のテスト。作業中だけ部品（Client）で線を流し、それ以外は止まった線。
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import {
  FLOW_LINE,
  FLOW_LINE_STYLE,
  FLOW_MARK,
  FLOW_INTERVAL_MS,
  FLOW_MARK_STYLE,
  FLOW_SPACING,
  flowLine,
  flowPrefix,
  flowSegments,
  stillFrame,
  tickerText,
} from '../hooks/core/ticker'

const HEAD = '●'
import { isMotionOn, isWorking } from '../hooks/view/divider'
import { cockpit, engine, GITHUB, PANE } from './helpers'
import type { TestEngine } from './helpers'

/** 止まった見出しの行（「━━ STATUS ━━━━」）。 */
const STILL = /^━━ (STATUS|WORK|CODE) ━+$/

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

/** ペインの見出しの行：部品（Client）の key と、止まった線（見た目ごとに Text を並べた Box）の文字列。 */
async function dividers($: TestEngine, columns = 100, surface: 'terminal' | 'desktop' = 'terminal') {
  const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns } })
  const clients = (await ui.findAll({ type: 'Client' })).map(node => node.key ?? '').filter(key => key.startsWith('tick:divider-'))
  const still = (await ui.findAll({ type: 'Box' }))
    .filter(node => (node.key ?? '').startsWith('tick:divider-'))
    .map(node => node.text)
    .filter(text => STILL.test(text))

  return { ui, clients, still }
}

test('線の 1 行：止まった線は細い線だけ、流れる線は彗星が並んで 1 コマに 1 桁ずつ進む（長さは幅のまま）', () => {
  expect(flowLine(10, null)).toBe(FLOW_LINE.repeat(10))
  // 1 コマ目：左端に頭だけ、24 桁ごとに彗星が並ぶ
  const gap = FLOW_LINE.repeat(FLOW_SPACING - FLOW_MARK.length)
  expect(flowLine(30, FLOW_INTERVAL_MS * 0)).toBe(`●${gap}·•●${FLOW_LINE.repeat(5)}`)
  expect(flowLine(30, FLOW_INTERVAL_MS * 2)).toBe(`·•●${gap}·•●${FLOW_LINE.repeat(3)}`)
  const a = flowLine(100, FLOW_INTERVAL_MS * 10)
  const b = flowLine(100, FLOW_INTERVAL_MS * 11)
  expect(a).toHaveLength(100)
  // 頭は 10・34・58・82 桁目の 4 つ
  expect([...a].filter(char => char === '●')).toHaveLength(4)
  expect(b.indexOf('●')).toBe(a.indexOf('●') + 1)
  // 1 周（FLOW_SPACING コマ）で元の位置に戻る
  expect(flowLine(100, FLOW_INTERVAL_MS * (10 + FLOW_SPACING))).toBe(a)
  // 幅が狭くても、ずっと先の時刻でも幅を超えない
  for (let t = 0; t < 30; t++) expect(flowLine(3, FLOW_INTERVAL_MS * (1_000_000 + t))).toHaveLength(3)
  expect(flowLine(0, null)).toHaveLength(1)
})

test('線は薄く、彗星は濃い色で描き分ける', () => {
  expect(flowSegments(20, null)).toEqual([{ text: FLOW_LINE.repeat(20), style: FLOW_LINE_STYLE }])
  expect(flowSegments(20, FLOW_INTERVAL_MS * 10)).toEqual([
    { text: FLOW_LINE.repeat(8), style: FLOW_LINE_STYLE },
    { text: FLOW_MARK, style: FLOW_MARK_STYLE },
    { text: FLOW_LINE.repeat(9), style: FLOW_LINE_STYLE },
  ])
})

test('見出しの行：頭に「━━ 名前 」を置き、彗星は見出しに重ねず、見出しの無い線と同じ桁で流れる', () => {
  expect(flowPrefix('WORK')).toBe('━━ WORK ')
  expect(flowPrefix()).toBe('')
  expect(flowLine(20, null, 'WORK')).toBe(`━━ WORK ${FLOW_LINE.repeat(12)}`)
  const plain = flowLine(60, FLOW_INTERVAL_MS * 5)
  const labeled = flowLine(60, FLOW_INTERVAL_MS * 5, 'CODE')
  expect(labeled).toHaveLength(60)
  expect(labeled.startsWith('━━ CODE ')).toBe(true)
  // 見出しの後ろは、見出しの無い線と同じ（頭の 5 桁目の彗星は見出しに隠れる）
  expect(labeled.slice(8)).toBe(plain.slice(8))
  expect(labeled.slice(0, 8)).not.toContain(HEAD)
  // 幅より見出しが長ければ切る
  expect(flowLine(4, null, 'STATUS')).toBe('━━ S')
})

test('見出しの行の見た目：色を指定すると、線と見出しはその色（薄くしない）、彗星は太字の通常の文字色', () => {
  // dimColor はテーマの薄い色で描かれて色が消えるので、色つきの線には付けない。
  expect(flowSegments(14, null, 'WORK', 'planMode')).toEqual([
    { text: '━━ ', style: { color: 'planMode' } },
    { text: 'WORK', style: { color: 'planMode', bold: true } },
    { text: ` ${FLOW_LINE.repeat(6)}`, style: { color: 'planMode' } },
  ])
  expect(flowSegments(16, FLOW_INTERVAL_MS * 10, 'WORK', 'planMode').filter(segment => segment.text === FLOW_MARK)).toEqual([
    { text: FLOW_MARK, style: { bold: true } },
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

test('まとまり（今の状況・作業の中身・コード）の頭に 1 本ずつ見出しの行。作業中でなければ止まった線', async ($, on) => {
  setup(on)
  await start($)
  // まだターンが無い：作業の中身（ログ）が無いので、今の状況とコードの 2 本だけ
  const idle = await dividers($)
  expect(idle.clients).toEqual([])
  expect(idle.still.map(text => text.split(' ')[1])).toEqual(['STATUS', 'CODE'])
  await idle.ui.unmount()

  await $.turn.start({ turnId: 't1', text: 'やって' })
  await $.turn.complete(complete('t1'))
  const done = await dividers($)
  expect(done.clients).toEqual([])
  expect(done.still.map(text => text.split(' ')[1])).toEqual(['STATUS', 'WORK', 'CODE'])
  expect(done.still[0]).toHaveLength(100)
  await done.ui.unmount()
})

test('作業中は部品で線を流し、ペインを描き直さずに線だけが進む', async ($, on) => {
  setup(on)
  await start($)
  await $.turn.start({ turnId: 't1', text: 'やって' })

  for (const surface of ['terminal', 'desktop'] as const) {
    const { ui, clients, still } = await dividers($, 100, surface)
    expect(clients).toHaveLength(3)
    expect(still).toEqual([])
    const key = clients[0]!
    const line = async () => (await ui.findAll({ type: 'Text', in: key })).map(node => node.text).join('')
    await ui.advance(FLOW_INTERVAL_MS)
    const first = await line()
    expect(first).toHaveLength(100)
    expect(first).toContain(HEAD)
    await ui.advance(FLOW_INTERVAL_MS)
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
  expect(still).toHaveLength(3)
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
