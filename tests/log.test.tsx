// セッションのログ（#26）のテスト。
import { expect, test } from 'claude-code/testing'
import type { AgentSpawnInput, On } from 'claude-code'

import { runReducers } from '../hooks/core/feature'
import type { CockpitAgentEnd, CockpitAgentStart, CockpitEvents, CockpitToolCall, CockpitToolCheck } from '../hooks/core/feature'
import { MASK } from '../hooks/core/mask'
import { CLOSE_KEY } from '../hooks/features/agents'
import { parseSections } from '../hooks/features'
import {
  formatTime,
  LOG_TITLE,
  logFeature,
  MAX_ENTRIES,
  MAX_PROMPT,
  MORE_KEY,
  PREVIEW_LINES,
} from '../hooks/features/log'
import type { LogLocal } from '../hooks/features/log'
import { ROWS, TABS } from '../hooks/view/layout'
import { cockpit, engine, GITHUB, PANE, SURFACES } from './helpers'
import type { TestEngine } from './helpers'

const GH_TOKEN = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'
const MODEL = 'claude-haiku-4-5-20251001'
const ESC = '\x1b'

// ---- reducer（純関数） ----

type Step = { [K in keyof CockpitEvents]: [K, CockpitEvents[K]] }[keyof CockpitEvents]

function play(steps: Step[], start = 1000): LogLocal {
  let state = {}
  steps.forEach(([name, e], i) => {
    state = runReducers([logFeature], state, name, e as never, start + i * 1000)
  })

  return ((state as { log?: unknown }).log ?? { entries: [], agents: {}, deniedIds: [] }) as LogLocal
}

function call(over: Partial<CockpitToolCall> = {}): CockpitToolCall {
  return {
    tool: 'Bash',
    toolUseId: 'toolu_1',
    agentId: null,
    input: { command: 'npm test' },
    outcome: 'ok',
    text: '',
    result: null,
    ...over,
  }
}

function check(over: Partial<CockpitToolCheck> = {}): CockpitToolCheck {
  return {
    tool: 'Bash',
    toolUseId: 'toolu_1',
    agentId: null,
    input: { command: 'rm -rf build' },
    decision: 'deny',
    reason: 'ルールで拒否',
    rule: 'Bash(rm:*)',
    ...over,
  }
}

function agentStart(agentId: string, over: Partial<CockpitAgentStart> = {}): CockpitAgentStart {
  return {
    agentId,
    toolUseId: null,
    parentAgentId: null,
    subagentType: 'Explore',
    description: `調査 ${agentId}`,
    prompt: '調べて',
    model: MODEL,
    name: null,
    background: true,
    fork: false,
    isResume: false,
    ...over,
  }
}

function agentEnd(agentId: string, over: Partial<CockpitAgentEnd> = {}): CockpitAgentEnd {
  return { agentId, turnId: `t-${agentId}`, ok: true, reason: 'answer', answer: '', durationMs: 65_000, ...over }
}

const turnComplete = (over: Record<string, unknown> = {}) =>
  ({ turnId: 't1', answer: '', durationMs: 3000, isAborted: false, reason: 'answer', ...over }) as CockpitEvents['turn.complete']

test('出来事ごとに 1 行：プロンプト・起動・編集・エラー・完了・ターン終了（成功した編集以外のツールは出さない）', () => {
  const log = play([
    ['turn.start', { turnId: 't1', agentId: null, text: 'テストを直して' }],
    ['agent.start', agentStart('a1')],
    ['tool.call', call({ agentId: 'a1', tool: 'Read', input: { file_path: '/work/repo/a.ts' } })],
    ['tool.call', call({ agentId: 'a1', tool: 'Edit', input: { file_path: '/work/repo/a.ts' } })],
    ['tool.call', call({ outcome: 'error', text: 'Exit code 1\n詳細' })],
    // サブエージェントのターンの始まり・終わりは agent.start / agent.end の行で出す
    ['turn.start', { turnId: 't-a1', agentId: 'a1', text: '調べて' }],
    ['turn.complete', turnComplete({ agentId: 'a1', turnId: 't-a1' })],
    ['agent.end', agentEnd('a1')],
    ['agent.start', agentStart('a2', { description: '' })],
    ['agent.end', agentEnd('a2', { ok: false, reason: 'error' })],
    ['turn.complete', turnComplete()],
  ])
  expect(log.entries.map(entry => [entry.kind, entry.agentId, entry.text])).toEqual([
    ['prompt', null, 'テストを直して'],
    ['agent-start', 'a1', '起動 調査 a1（Explore）'],
    ['edit', 'a1', 'Edit /work/repo/a.ts'],
    ['error', null, 'エラー Bash npm test — Exit code 1'],
    ['agent-end', 'a1', '完了 調査 a1 · 1分5秒'],
    ['agent-start', 'a2', '起動 Explore'],
    ['agent-end', 'a2', '失敗（エラー） Explore · 1分5秒'],
    ['turn-end', null, 'ターン終了 · 完了 · 3秒'],
  ])
  expect(log.entries.map(entry => entry.at)).toEqual([1000, 2000, 4000, 5000, 8000, 9000, 10000, 11000])
  // 続きのターンなど本文の無いプロンプトは出さない
  expect(play([['turn.start', { turnId: 't2', agentId: null, text: '  ' }]]).entries).toEqual([])
})

test('拒否：権限チェックの deny と同じ呼び出しの tool.call は 1 行。人が承認しなかったものも拒否の行', () => {
  const log = play([
    ['tool.check', check()],
    ['tool.call', call({ outcome: 'denied', text: 'ルールで拒否', input: { command: 'rm -rf build' } })],
    ['tool.check', check({ toolUseId: 'toolu_2', decision: 'ask' })],
    ['tool.call', call({ toolUseId: 'toolu_2', outcome: 'error', text: 'Permission to use Bash has been denied.' })],
  ])
  expect(log.entries.map(entry => [entry.kind, entry.text])).toEqual([
    ['denied', '拒否 Bash rm -rf build — ルールで拒否'],
    ['denied', '拒否 Bash npm test — Permission to use Bash has been denied.'],
  ])
})

test('マスク：プロンプト・エラー文・拒否の内容の資格情報は *** にしてから残す。プロンプトは冒頭だけ', () => {
  const log = play([
    ['turn.start', { turnId: 't1', agentId: null, text: `GH_TOKEN=${GH_TOKEN} で push して` }],
    ['tool.call', call({ outcome: 'error', input: { command: `curl -H 'Authorization: ` + `Bearer ${GH_TOKEN}' x` }, text: `bad token ${GH_TOKEN}` })],
    ['tool.check', check({ toolUseId: 'toolu_3', input: { command: `gh auth login --with-token ${GH_TOKEN}` }, reason: `token=${GH_TOKEN}` })],
    ['turn.start', { turnId: 't2', agentId: null, text: `${'あ'.repeat(MAX_PROMPT + 20)}\n${GH_TOKEN}` }],
  ])
  const all = JSON.stringify(log)
  expect(all).not.toContain('a1B2c3')
  expect(log.entries[0]!.text).toBe(`GH_TOKEN=${MASK} で push して`)
  expect(log.entries[1]!.text).toContain(MASK)
  expect(log.entries[2]!.text).toContain(MASK)
  expect(log.entries[3]!.text).toBe(`${'あ'.repeat(MAX_PROMPT)}…`)
})

test('制御文字：ESC シーケンスなどを取り除き、改行は空白にして 1 行にする', () => {
  const log = play([
    ['turn.start', { turnId: 't1', agentId: null, text: `${ESC}[31m赤い${ESC}[0m\r\nプロンプト${ESC}]0;title\x07` }],
    ['tool.call', call({ outcome: 'error', text: `\n${ESC}[2Jfailed\x00 here\nnext` })],
    ['tool.call', call({ tool: 'Write', input: { file_path: `/work/${ESC}[1mx.ts` } })],
  ])
  expect(log.entries.map(entry => entry.text)).toEqual([
    '赤い プロンプト',
    'エラー Bash npm test — failed here',
    'Write /work/x.ts',
  ])
  expect(JSON.stringify(log)).not.toContain('\\u001b')
})

test(`行数の上限：残すのは直近 ${MAX_ENTRIES} 行`, () => {
  const steps: Step[] = Array.from({ length: MAX_ENTRIES + 15 }, (_, i) => [
    'turn.start',
    { turnId: `t${i}`, agentId: null, text: `依頼 ${i}` },
  ])
  const log = play(steps)
  expect(log.entries).toHaveLength(MAX_ENTRIES)
  expect(log.entries[0]!.text).toBe('依頼 15')
  expect(log.entries.at(-1)!.text).toBe(`依頼 ${MAX_ENTRIES + 14}`)
})

test('設定 sections・配置：log は id として使え、サブエージェントの下の全幅とログのタブに出る', () => {
  expect(parseSections('agents, log')).toEqual(['agents', 'log'])
  const index = ROWS.findIndex(row => row.kind === 'full' && row.ids.includes('agents'))
  expect(ROWS[index + 1]).toEqual({ kind: 'full', ids: ['log'] })
  expect(TABS.find(tab => tab.features.includes('log'))).toEqual({ id: 'log', label: 'LOG', features: ['log'] })
})

// ---- ペインの表示 ----

function setup(on: On) {
  const base = engine(on, GITHUB)
  let seq = 0
  on('tool.check', () => ({ decision: 'allow' }))
  on('tool.call', (_, e) => {
    if (e.tool === 'Bash' && 'command' in e && e.command === 'false') {
      return { isError: true, result: 'Exit code 1', text: 'Exit code 1' }
    }

    return { result: null, text: 'ok' }
  })
  on('agent.spawn', () => {
    seq += 1

    return { model: MODEL, agentId: `a${seq}` }
  })
  on('agent.list', () => ({ value: [] }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))

  return base
}

function spawnInput(description: string): AgentSpawnInput {
  return {
    tool_use_id: `toolu_${description}`,
    prompt: '調べて報告して',
    description,
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
  }
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

/** ペインを描画して、ログの行（時刻で始まる Text の次の Text）を返す。press があれば先に押す。 */
async function logLines($: TestEngine, surface: (typeof SURFACES)[number], press: string[] = []) {
  const ui = await $.ui.mount({ ...PANE, surface })
  for (const key of press) await ui.press({ key })
  const found = (await ui.findAll({ type: 'Text' })).map(node => node.text)
  const buttons = (await ui.findAll({ type: 'Button' })).map(node => node.key)
  await ui.unmount()
  const at = found.indexOf(LOG_TITLE)
  const lines: string[] = []
  if (at >= 0) {
    for (let i = at + 1; i < found.length - 1; i++) {
      if (/^\d\d:\d\d:\d\d$/.test(found[i]!)) lines.push(found[i + 1]!)
    }
  }

  return { found, lines, buttons, hasLog: at >= 0 }
}

test('イベントがまだ無ければログは出さない', async ($, on) => {
  setup(on)
  await start($)
  for (const surface of SURFACES) expect((await logLines($, surface)).hasLog).toBe(false)
})

test(`表示は直近 ${PREVIEW_LINES} 行、残りはボタンで開く（時刻つき）`, async ($, on) => {
  const { clock } = setup(on)
  await start($)
  for (let i = 0; i < 8; i++) await $.turn.start({ turnId: `t${i}`, text: `依頼 ${i}` })

  for (const surface of SURFACES) {
    const folded = await logLines($, surface)
    expect(folded.lines).toEqual([7, 6, 5, 4, 3].map(i => `› 依頼 ${i}`))
    expect(folded.buttons).toContain(MORE_KEY)
    expect(folded.found).toContain(formatTime(await clock.now()))

    // 開くと全部（開いた状態は覚える）、もう一度押すと折りたたむ
    expect((await logLines($, surface, [MORE_KEY])).lines).toHaveLength(8)
    expect((await logLines($, surface)).lines).toHaveLength(8)
    expect((await logLines($, surface, [MORE_KEY])).lines).toHaveLength(PREVIEW_LINES)
  }
})

test('サブエージェントのカードを選んでいる間は、そのエージェントの行だけに絞る', async ($, on) => {
  setup(on)
  await start($)
  await $.turn.start({ turnId: 't1', text: 'まとめて調べて' })
  await $.agent.spawn(spawnInput('前半を調査'))
  await $.agent.spawn(spawnInput('後半を調査'))
  await $.tool.call({ tool: 'Write', file_path: '/work/repo/a.md', content: 'x', agentId: 'a1' })
  await $.tool.call({ tool: 'Bash', command: 'false', agentId: 'a2' })

  for (const surface of SURFACES) {
    const all = await logLines($, surface)
    expect(all.lines).toEqual([
      '✗ [後半を調査] エラー Bash false — Exit code 1',
      '✎ [前半を調査] Write /work/repo/a.md',
      '▶ 起動 後半を調査（Explore）',
      '▶ 起動 前半を調査（Explore）',
      '› まとめて調べて',
    ])

    const picked = await logLines($, surface, ['agent:a1'])
    expect(picked.lines).toEqual(['✎ Write /work/repo/a.md', '▶ 起動 前半を調査（Explore）'])
    expect(picked.found).toContain('「前半を調査」の行だけ（カードの選択を外すと全部）')

    // 閉じると全部に戻る
    expect((await logLines($, surface, [CLOSE_KEY])).lines).toHaveLength(5)
  }
})

// テストの環境では /clear（会話の入れ替え）を起こせないので、ログが「会話とともに残す」値
// （lasts: 'transcript'。再開・巻き戻しで戻り、/clear で消える）として書かれることを確かめる。
test('/clear で消える：ほかのイベント由来の状態と同じく、会話とともに残す値（lasts: transcript）に書く', async ($, on) => {
  setup(on)
  const writes: { lasts: string | undefined; log: unknown }[] = []
  on('state.set', { plugin: 'cockpit', key: 'featureState' }, async (_, e, next) => {
    // 形を持つ値（shape）は { shape, value } で届く。
    const shaped = e.value as unknown as { value: Record<string, unknown> }
    writes.push({ lasts: e.lasts, log: shaped.value.log })

    return next(e as never)
  })
  await start($)
  await $.turn.start({ turnId: 't1', text: '最初の依頼' })

  const withLog = writes.filter(write => write.log !== undefined)
  expect(withLog.length).toBeGreaterThan(0)
  expect(withLog.every(write => write.lasts === 'transcript')).toBe(true)
  expect((await logLines($, 'terminal')).lines).toEqual(['› 最初の依頼'])
})
