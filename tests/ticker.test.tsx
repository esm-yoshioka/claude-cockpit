// 経過時間を時計の部分だけ描き直す（#22）のテスト。
import { expect, test } from 'claude-code/testing'
import type { AgentSpawnInput, On } from 'claude-code'

import Ticker from '../hooks/client/ticker'
import { isTickerRunning, stillFrame, tickerNow, tickerText } from '../hooks/core/ticker'
import type { TickerProps, TickerSpec } from '../hooks/core/ticker'
import { tickerKey } from '../hooks/view/ticker'
import { cockpit, engine, GITHUB, PANE, shownIn } from './helpers'
import type { TestEngine } from './helpers'

const MODEL = 'claude-haiku-4-5-20251001'
const TURN_CLOCK = tickerKey('turn')

function setup(on: On) {
  const base = engine(on, GITHUB)
  let seq = 0
  on('tool.check', () => ({ decision: 'allow' }))
  on('tool.call', () => ({ result: 'ok', text: 'ok' }))
  on('agent.spawn', () => {
    seq += 1

    return { model: MODEL, agentId: `a${seq}` }
  })
  on('agent.list', () => ({ value: [] }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))

  return base
}

function spawnInput(over: Partial<AgentSpawnInput> = {}): AgentSpawnInput {
  return {
    tool_use_id: 'toolu_1',
    prompt: '調べて報告して',
    description: '調査',
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
    ...over,
  }
}

function complete(turnId: string, durationMs: number, agentId?: string) {
  return { answer: 'できました', durationMs, isAborted: false, reason: 'answer', turnId, agentId } as const
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

function mountPane($: TestEngine, surface: 'terminal' | 'desktop') {
  return $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: 60 } })
}

test('実行中のターンの経過時間は部品（Client）で描き、その部分だけ 1 秒ごとに進む', async ($, on) => {
  const { clock } = setup(on)
  await start($)
  await $.turn.start({ text: 'やって', turnId: 't1' })
  await clock.advance(65_000)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await mountPane($, surface)
    const client = await ui.find({ type: 'Client', key: TURN_CLOCK })
    expect(client).toBeDefined()
    expect(client?.props.module).toBe('hooks/client/ticker.tsx')
    expect((await ui.find({ type: 'Text', in: TURN_CLOCK }))?.text).toBe('● 実行中 · 1分5秒')

    // 部品の時計だけが進み、ペイン側の値（描画したときの時刻）は変わらない（ペインは描き直していない）。
    const at = (client?.props.props as TickerProps).at
    await ui.advance(3_000)
    expect((await ui.find({ type: 'Text', in: TURN_CLOCK }))?.text).toBe('● 実行中 · 1分8秒')
    expect(((await ui.find({ type: 'Client', key: TURN_CLOCK }))?.props.props as TickerProps).at).toBe(at)
    // 時計の行のほかは部品の外の Text のまま。
    expect(await shownIn(ui)).toContain('エージェント 0 · 編集 0 · エラー 0')
    await ui.unmount()
  }
})

test('終わったターンは部品を置かず、止まった所要時間を出す', async ($, on) => {
  const { clock } = setup(on)
  await start($)
  await $.turn.start({ text: 'やって', turnId: 't1' })
  await $.turn.complete(complete('t1', 83_000))
  await clock.advance(10_000)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await mountPane($, surface)
    expect(await ui.find({ type: 'Client' })).toBeUndefined()
    expect(await shownIn(ui)).toContain('✓ 完了 · 1分23秒')
    await ui.unmount()
  }
})

test('Client の無い面（VS Code・モバイル）では、描画したときの値の Text を出す', async ($, on) => {
  const { clock } = setup(on)
  await start($)
  await $.turn.start({ text: 'やって', turnId: 't1' })
  await $.agent.spawn(spawnInput())
  await clock.advance(65_000)

  for (const surface of ['vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: 60 } })
    const shown = (await ui.findAll({ type: 'Text' })).map(node => node.text)
    expect(shown).toContain('● 実行中 · 1分5秒')
    expect(shown).toContain('1分5秒 · トークン — · 0 ステップ')
    expect(await ui.find({ type: 'Client' })).toBeUndefined()
    await ui.unmount()
  }
})

test('サブエージェント：実行中のカード・詳細は時計の行だけを部品で描き、終わったら止める', async ($, on) => {
  const { clock } = setup(on)
  await start($)
  await $.agent.spawn(spawnInput())
  await clock.advance(65_000)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await mountPane($, surface)
    const key = tickerKey('card:a1')
    expect((await ui.find({ type: 'Text', in: key }))?.text).toBe('1分5秒 · トークン — · 0 ステップ')
    await ui.advance(2_000)
    expect((await ui.find({ type: 'Text', in: key }))?.text).toBe('1分7秒 · トークン — · 0 ステップ')
    // カードの他の行（押せる部分）はペインの Text のまま。
    expect((await ui.findAll({ type: 'Text' })).map(node => node.text)).toContain('Explore · haiku-4-5')

    // 詳細を開くと、状態の行も部品で進む（カードとは別の key）。
    await ui.press({ key: 'agent:a1' })
    const detail = tickerKey('detail:a1')
    expect((await ui.find({ type: 'Text', in: detail }))?.text).toBe('実行中 · 1分5秒 · トークン — · 0 ステップ')
    await ui.press({ key: 'agents:close' })
    await ui.unmount()
  }

  await $.turn.complete(complete('t-a1', 70_000, 'a1'))
  await clock.advance(60_000)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await mountPane($, surface)
    expect(await ui.find({ type: 'Client' })).toBeUndefined()
    expect(await shownIn(ui)).toContain('1分5秒 · トークン — · 0 ステップ')
    await ui.unmount()
  }
})

test('中身：終わったもの（endedAt あり）は止まり、実行中は時刻で進む', () => {
  const running: TickerSpec = { kind: 'elapsed', startedAt: 0, endedAt: null, before: '● ', after: ' ·' }
  const ended: TickerSpec = { ...running, endedAt: 5_000 }
  expect(isTickerRunning(running)).toBe(true)
  expect(isTickerRunning(ended)).toBe(false)
  expect(tickerText(running, stillFrame(65_000, 40))).toBe('● 1分5秒 ·')
  expect(tickerText(ended, stillFrame(65_000, 40))).toBe('● 5秒 ·')
  // 経過は、タイマーの回数と実際の経過の大きいほう（時計が読めなければタイマーの分）。
  expect(tickerNow(1_000, 3, 1_000, 500)).toBe(4_000)
  expect(tickerNow(1_000, 3, 1_000, 7_200)).toBe(8_200)
  expect(tickerNow(1_000, 2, 1_000, Number.NaN)).toBe(3_000)
  expect(tickerNow(1_000, 0, 1_000, -50)).toBe(1_000)
})

// ---- 部品（ClientModule）を直接呼ぶ ----

type FakeState = { [key: string]: unknown } | undefined

/** 部品に渡す surface の代わり：Text は props をそのまま返し、every と setState を記録する。 */
function fakeSurface() {
  const timers: (() => void)[] = []
  let stopped = 0
  const surface = {
    elements: { Text: (props: Record<string, unknown>) => ({ type: 'Text', props }) },
    state: undefined as FakeState,
    setState(next: FakeState) {
      surface.state = next
    },
    columns: 40,
    rows: 1,
    beneath: [],
    isWindowFocused: true,
    isMotionReduced: false,
    every(_ms: number, fn: () => void) {
      timers.push(fn)

      return () => {
        stopped += 1
      }
    },
    onPointer: () => () => undefined,
    onKey: () => () => undefined,
    post: () => undefined,
  }

  return { surface, timers, stopped: () => stopped }
}

/** 部品が返した Text の文字列。 */
function textOf(element: unknown): string {
  const props = (element as { props?: { children?: unknown } }).props
  const children = props?.children
  if (Array.isArray(children)) return children.join('')

  return String(children)
}

function draw(props: TickerProps, surface: ReturnType<typeof fakeSurface>['surface']) {
  return (Ticker as unknown as (p: TickerProps, s: unknown) => unknown)(props, surface)
}

test('部品：タイマーは 1 回だけ始め、終わったものでは始めない', () => {
  const spec: TickerSpec = { kind: 'elapsed', startedAt: 0, endedAt: null, before: '', after: '' }
  const props: TickerProps = { spec, style: {}, at: 65_000, still: '1分5秒', columns: 40 }
  const fake = fakeSurface()
  draw(props, fake.surface)
  draw(props, fake.surface)
  expect(fake.timers.length).toBe(1)
  fake.timers[0]!()
  fake.timers[0]!()
  expect(textOf(draw(props, fake.surface))).toBe('1分7秒')

  // 終わったら（endedAt あり）時計は止まり、次のタイマーで止める。
  const ended = { ...props, spec: { ...spec, endedAt: 70_000 }, still: '1分10秒' }
  expect(textOf(draw(ended, fake.surface))).toBe('1分10秒')
  fake.timers[0]!()
  expect(fake.stopped()).toBe(1)

  const idle = fakeSurface()
  draw(ended, idle.surface)
  expect(idle.timers.length).toBe(0)
})

test('部品：失敗したら描画したときの値（still）に戻し、以後は描き直さない', () => {
  const broken = {
    spec: { kind: 'unknown' } as unknown as TickerSpec,
    style: { color: 'warning' },
    at: 65_000,
    still: '● 実行中 · 1分5秒',
    columns: 40,
  }
  const fake = fakeSurface()
  const element = draw(broken, fake.surface) as { props: { color?: string } }
  expect(textOf(element)).toBe('● 実行中 · 1分5秒')
  expect(element.props.color).toBe('warning')
  expect((fake.surface.state as { failed?: boolean } | undefined)?.failed).toBe(true)
  // 失敗のあとはタイマーで描き直さない（state は変わらない）。
  const before = fake.surface.state
  for (const tick of fake.timers) tick()
  expect(fake.surface.state).toBe(before)
})
