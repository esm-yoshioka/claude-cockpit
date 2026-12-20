// サブエージェント（#9）とイベント配線のテスト。
import { tabKey } from '../hooks/view/pane'
import { isWide } from '../hooks/view/layout'
import { expect, test } from 'claude-code/testing'
import type { AgentInfo, AgentSpawnInput, On, ToolCallInput } from 'claude-code'

import { runReducers } from '../hooks/core/feature'
import type { Feature } from '../hooks/core/feature'
import { MASK } from '../hooks/core/mask'
import {
  capJson,
  MAX_TEXT,
  toAgentEnd,
  toAgentStart,
  toToolCall,
  toToolCheck,
  toTurnStart,
  toVcsIsolate,
} from '../hooks/core/events'
import {
  agentsFeature,
  AGENTS_TITLE,
  CLOSE_KEY,
  type AgentRecord,
  isFromEarlierTurn,
  OLD_KEY,
  laneLabels,
  TASK_KEY,
  formatElapsed,
  formatTokens,
  laneBar,
  maxCards,
  cardsPerRow,
  SELECTED_MARK,
  shortModel,
} from '../hooks/features/agents'
import { cockpit, engine, GITHUB, PANE, shownIn, SURFACES } from './helpers'
import type { TestEngine } from './helpers'

const MODEL = 'claude-haiku-4-5-20251001'

/**
 * エンジンの代わり（helpers の engine に加えて）：権限チェックは許可、ツールは成功
 * （Bash の "false" だけ失敗）、agent.spawn は a1, a2, ... を起動、$.agent.list は listed を返す。
 */
function setup(on: On) {
  const base = engine(on, GITHUB)
  const listed: AgentInfo[] = []
  let seq = 0
  on('tool.check', () => ({ decision: 'allow' }))
  on('tool.call', (_, e) => {
    if (e.tool === 'Bash' && 'command' in e && e.command === 'false') {
      return { isError: true, result: 'Exit code 1', text: 'Exit code 1' }
    }

    return { result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' }
  })
  on('agent.spawn', () => {
    seq += 1

    return { model: MODEL, agentId: `a${seq}` }
  })
  on('agent.list', () => ({ value: listed }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_, e) => ({ text: e.answer }))

  return { ...base, listed }
}

function spawnInput(over: Partial<AgentSpawnInput> = {}): AgentSpawnInput {
  return {
    tool_use_id: 'toolu_1',
    prompt: 'hooks/ 以下を読んで、イベントの流れを調べて報告して',
    description: 'イベントの流れを調査',
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
    ...over,
  }
}

function listedAgent(id: string, tokenCount: number): AgentInfo {
  return {
    id,
    description: '',
    type: 'Explore',
    status: 'running',
    kind: 'local_agent',
    taskStatus: 'running',
    label: '',
    startTime: 0,
    cwd: '/work/repo',
    model: MODEL,
    contextWindowSize: 200_000,
    tokenCount,
    tokenSamples: [tokenCount],
    hasRow: true,
  }
}

function end(agentId: string, reason: 'answer' | 'error' = 'answer', answer = '調べた結果、イベントは register.tsx から流れます。') {
  return { agentId, answer, durationMs: 1000, isAborted: false, reason, turnId: `t-${agentId}` } as const
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

/** ペインを描画して Text の文字列を返す（幅を指定できる）。 */
async function shownTexts($: TestEngine, surface: (typeof SURFACES)[number], columns = 60) {
  const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns } })
  // 狭いターミナルはタブ表示なので、エージェントのタブを選んでから読む（選んだタブは覚えられる）。
  if (!isWide(surface, columns)) {
    const tabs = await ui.findAll({ type: 'Button' })
    if (tabs.some(node => node.key === tabKey('agents'))) await ui.press({ key: tabKey('agents') })
  }
  const found = await shownIn(ui)
  await ui.unmount()

  return found
}

/** ペインを描画して Button を押す。 */
async function press($: TestEngine, surface: (typeof SURFACES)[number], key: string) {
  const ui = await $.ui.mount({ ...PANE, surface })
  await ui.press({ key })
  await ui.unmount()
}

// ---- イベント配線 ----

test('tool.call：結果は変えずに返し、サブエージェントのステップとして reducer に届く', async ($, on) => {
  setup(on)
  await start($)
  await $.agent.spawn(spawnInput())
  const ok = await $.tool.call({ tool: 'Bash', command: 'npm test', agentId: 'a1' })
  expect(ok).toEqual({ result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' })
  const failed = await $.tool.call({ tool: 'Bash', command: 'false', agentId: 'a1' })
  expect(failed.isError).toBe(true)
  expect(failed.text).toBe('Exit code 1')
  // メインのループのツール呼び出しはサブエージェントには数えない
  await $.tool.call({ tool: 'Bash', command: 'ls' })

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(shown.some(text => text.endsWith(' · 2 ステップ'))).toBe(true)
  }
})

test('tool.call の値：予約キーを除いた引数・結果・成否、長い文字列は切り詰める', async () => {
  const e = { tool: 'Bash', command: 'npm test', tool_use_id: 'toolu_9', agentId: 'a1' } as ToolCallInput
  expect(toToolCall(e, { result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' })).toEqual({
    tool: 'Bash',
    toolUseId: 'toolu_9',
    agentId: 'a1',
    input: { command: 'npm test' },
    outcome: 'ok',
    text: 'ok',
    result: { stdout: 'ok', stderr: '', interrupted: false },
  })
  expect(toToolCall(e, { isError: true, result: 'Exit code 1', text: 'Exit code 1' })).toEqual(
    expect.objectContaining({ outcome: 'error', text: 'Exit code 1' }),
  )
  expect(toToolCall(e, { deny: '拒否しました' })).toEqual(
    expect.objectContaining({ outcome: 'denied', text: '拒否しました', result: null }),
  )

  const long = toToolCall({ tool: 'Write', file_path: '/a', content: 'x'.repeat(MAX_TEXT * 3) } as ToolCallInput, {
    result: null,
  })
  expect(((long.input as { content: string }).content).length).toBe(MAX_TEXT + 1)
  expect(capJson({ a: undefined, b: () => 1, c: [1, Number.NaN, 'x'] })).toEqual({ c: [1, null, 'x'] })
})

test('reducer が例外を投げても、他の feature の reducer は進む', async () => {
  const broken: Feature = {
    id: 'broken',
    title: 'broken',
    scope: 'session',
    reduce: {
      'agent.start': () => {
        throw new Error('壊れた reducer')
      },
    },
    render: () => null,
  }
  const started = toAgentStart(spawnInput(), { model: MODEL, agentId: 'a1' })!
  const next = runReducers([broken, agentsFeature], {}, 'agent.start', started, 1000)
  expect(Object.keys(next)).toEqual(['agents'])
  expect((next.agents as { agents: { id: string; status: string }[] }).agents).toEqual([
    expect.objectContaining({ id: 'a1', status: 'running', startedAt: 1000 }),
  ])

  // どの feature も変えなければ同じ値を返す
  const prev = { agents: next.agents! }
  const main = toToolCall({ tool: 'Bash', command: 'ls' } as ToolCallInput, { result: null })
  expect(runReducers([broken, agentsFeature], prev, 'tool.call', main, 2000)).toBe(prev)
})

test('観測の失敗（$.agent.list が投げる）でもツール呼び出し・エージェント・ターンは止めない', async ($, on) => {
  engine(on, GITHUB)
  on('tool.check', () => ({ decision: 'allow' }))
  on('tool.call', () => ({ result: 'done', text: 'done' }))
  on('agent.spawn', () => ({ model: MODEL, agentId: 'a1' }))
  on('turn.complete', (_, e) => ({ text: e.answer }))
  on('agent.list', () => {
    throw new Error('list failed')
  })
  await start($)

  expect(await $.agent.spawn(spawnInput())).toEqual({ model: MODEL, agentId: 'a1' })
  const result = await $.tool.call({ tool: 'Read', file_path: '/work/repo/a.ts', agentId: 'a1' })
  expect(result.text).toBe('done')
  expect((await $.turn.complete(end('a1'))).text).toBe(end('a1').answer)
  // 表示は進む（トークン数だけ読めない）
  expect(await shownTexts($, 'terminal')).toContain('✓ 完了')
})

test('tool.check：判定はそのまま返し、値は判定・理由・ルールを持つ', async ($, on) => {
  engine(on, GITHUB)
  on('tool.check', () => ({ decision: 'deny', reason: 'ルールで拒否', rule: 'Bash(rm:*)' }))
  await start($)
  const verdict = await $.tool.check({ tool: 'Bash', input: { command: 'rm -rf build' } })
  expect(verdict).toEqual(expect.objectContaining({ decision: 'deny', reason: 'ルールで拒否', rule: 'Bash(rm:*)' }))

  expect(
    toToolCheck(
      { tool: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 'toolu_1', agentId: 'a1' },
      { decision: 'ask', reason: '確認が必要' },
    ),
  ).toEqual({
    tool: 'Bash',
    toolUseId: 'toolu_1',
    agentId: 'a1',
    input: { command: 'rm -rf build' },
    decision: 'ask',
    reason: '確認が必要',
    rule: null,
  })
})

test('vcs.isolate：作られたコピーはそのまま返し、値は agentId とパスを持つ', async ($, on) => {
  engine(on, GITHUB)
  const made = { path: '/work/worktrees/agent-a1', vcs: 'git', branch: 'worktree-agent-a1' }
  on('vcs.isolate', () => made)
  await start($)
  const input = { name: 'agent-a1', from: '/work/repo', for: 'agent', agentId: 'a1', base: 'head' } as const
  expect(await $.vcs.isolate(input)).toEqual(made)

  expect(toVcsIsolate(input, made)).toEqual({
    name: 'agent-a1',
    from: '/work/repo',
    for: 'agent',
    agentId: 'a1',
    parentAgentId: null,
    path: '/work/worktrees/agent-a1',
    vcs: 'git',
    branch: 'worktree-agent-a1',
    denied: null,
  })
  expect(toVcsIsolate(input, { deny: '作れません' })).toEqual(
    expect.objectContaining({ path: null, denied: '作れません' }),
  )
})

test('agent.start / agent.end / turn.start の値', async () => {
  expect(toAgentStart(spawnInput(), { deny: '拒否' })).toBe(null)
  expect(toAgentStart(spawnInput({ model: 'haiku' }), { model: '', agentId: 'a1' })!.model).toBe('haiku')
  expect(toAgentStart(spawnInput(), { model: '', agentId: 'a1' })!.model).toBe('claude-opus-5-5')
  expect(toAgentStart(spawnInput({ resume: { agentId: 'a1' } }), { model: MODEL, agentId: 'a1' })!.isResume).toBe(
    true,
  )
  expect(toAgentEnd({ ...end('a1'), agentId: undefined })).toBe(null)
  expect(toAgentEnd(end('a1', 'error'))).toEqual(expect.objectContaining({ agentId: 'a1', ok: false, reason: 'error' }))
  expect(toTurnStart({ text: 'やって', turnId: 't1' })).toEqual({ turnId: 't1', agentId: null, text: 'やって' })
})

test('タスク・ツール呼び出しの要約・回答は、資格情報をマスクしてから保存する（#19）', () => {
  const token = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'
  const started = toAgentStart(spawnInput({ prompt: `GITHUB_TOKEN=${token} で gh を使って調べて` }), {
    model: MODEL,
    agentId: 'a1',
  })!
  let state = runReducers([agentsFeature], {}, 'agent.start', started, 1000)
  for (const command of [
    `curl -H "Authorization: Bearer ${'abc.def-' + '123456'}" https://api.example.com`,
    // 要約の長さを超える位置のトークンも、切る前にマスクする
    `${'a'.repeat(110)} ${token}`,
    'npm test',
  ]) {
    const call = toToolCall({ tool: 'Bash', command, agentId: 'a1' } as ToolCallInput, { result: null })
    state = runReducers([agentsFeature], state, 'tool.call', call, 2000)
  }
  state = runReducers([agentsFeature], state, 'agent.end', toAgentEnd(end('a1', 'answer', `トークンは ${token} でした`))!, 3000)

  expect(JSON.stringify(state)).not.toContain('a1B2c3')
  const agent = (state.agents as { agents: AgentRecord[] }).agents[0]!
  expect(agent.task).toBe(`GITHUB_TOKEN=${MASK} で gh を使って調べて`)
  expect(agent.recent.map(use => use.summary)).toEqual([
    `curl -H "Authorization: ${MASK}" https://api.example.com`,
    `${'a'.repeat(110)} ghp_${MASK}`,
    'npm test',
  ])
  expect(agent.answer).toBe(`トークンは ghp_${MASK} でした`)
})

test('終わったエージェントの次のターン（turn.start）で実行中に戻る', async ($, on) => {
  setup(on)
  await start($)
  await $.agent.spawn(spawnInput())
  await $.turn.complete(end('a1'))
  expect(await shownTexts($, 'terminal')).toContain('✓ 完了')

  expect(await $.turn.start({ text: '続けて', turnId: 't2', agentId: 'a1' })).toEqual({ turnId: 't2' })
  expect(await shownTexts($, 'terminal')).toContain('● 実行中')
})

// ---- サブエージェント表示 ----

test('サブエージェントを使っていなければセクションを出さない', async ($, on) => {
  setup(on)
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'ls' })

  for (const surface of SURFACES) {
    expect(await shownTexts($, surface)).not.toContain(AGENTS_TITLE)
  }
})

test('カード：モデル・種類・タスク・状態・経過時間・トークン・ステップ（実行中 → 完了／失敗）', async ($, on) => {
  const { listed, clock } = setup(on)
  await start($)
  await $.agent.spawn(spawnInput())
  await $.agent.spawn(spawnInput({ description: 'テストを書く', subagentType: 'general-purpose', tool_use_id: 'toolu_2' }))
  listed.push(listedAgent('a1', 12_345))
  await $.tool.call({ tool: 'Grep', pattern: 'applyEvent', agentId: 'a1' })
  await $.tool.call({ tool: 'Read', file_path: '/work/repo/hooks/register.tsx', agentId: 'a1' })
  await clock.advance(65_000)

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(shown).toContain(AGENTS_TITLE)
    // 種類とモデルは 2 行目にまとめて薄く（3 行目は経過時間の行、#22）
    expect(shown).toContain('Explore · haiku-4-5')
    expect(shown.some(text => text.startsWith('general-purpose · '))).toBe(true)
    expect(shown).toContain('イベントの流れを調査')
    expect(shown.filter(text => text.includes('実行中')).length).toBe(2)
    expect(shown).toContain('1分5秒 · 12k トークン · 2 ステップ')
    expect(shown).toContain('1分5秒 · トークン — · 0 ステップ')
  }

  await $.turn.complete(end('a1'))
  await $.turn.complete(end('a2', 'error', ''))
  await clock.advance(60_000)

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(shown).toContain('✓ 完了')
    expect(shown).toContain('✗ 失敗')
    // 終わったエージェントの経過時間は止まる
    expect(shown).toContain('1分5秒 · 12k トークン · 2 ステップ')
  }
})

test('並びきらない数になったらレーン表示に切り替える', async ($, on) => {
  setup(on)
  await start($)
  const limit = maxCards(60)
  for (let i = 0; i < limit; i += 1) await $.agent.spawn(spawnInput({ description: `タスク ${i + 1}` }))

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface, 60)
    expect(shown.some(text => text.includes('件 · 時間軸'))).toBe(false)
    expect(shown).toContain('タスク 1')
  }

  await $.agent.spawn(spawnInput({ description: `タスク ${limit + 1}` }))
  await $.turn.complete(end('a1'))
  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface, 60)
    expect(shown.some(text => text.startsWith(`${limit + 1} 件 · 時間軸`))).toBe(true)
    expect(shown.some(text => text.includes('━'))).toBe(true)
    // レーンのラベルは全員に共通する先頭の語（「タスク」）を省く。
    expect(shown).toContain(`${limit + 1}`)
    // カードは横に 2 枚までなので、広いペインでも 8 件を超えればレーン
    const wide = await shownTexts($, surface, 120)
    expect(wide.some(text => text.includes('件 · 時間軸'))).toBe(true)
  }
})

test('カードを選ぶと詳細（タスク全文・直近 3 件のツール呼び出し・回答の冒頭）を開き、閉じられる', async ($, on) => {
  setup(on)
  await start($)
  const prompt = 'hooks/ 以下を読んで、イベントの流れを調べて報告して。特に register.tsx を詳しく。'
  await $.agent.spawn(spawnInput({ prompt }))
  for (const command of ['ls', 'git status', 'npm test', 'false']) {
    await $.tool.call({ tool: 'Bash', command, agentId: 'a1' })
  }
  await $.turn.complete(end('a1'))

  for (const surface of SURFACES) {
    expect(await shownTexts($, surface)).not.toContain('回答の冒頭')

    await press($, surface, 'agent:a1')
    const shown = await shownTexts($, surface)
    // ターミナルでは列の幅で先に改行するので、空白と改行を除いて比べる。
    expect(shown.map(text => text.replace(/\s/g, ''))).toContain(prompt.replace(/\s/g, ''))
    expect(shown).toContain('✗ Bash  false')
    expect(shown).toContain('✓ Bash  npm test')
    expect(shown).toContain('✓ Bash  git status')
    expect(shown).not.toContain('✓ Bash  ls')
    expect(shown).toContain('回答の冒頭')
    expect(shown).toContain('調べた結果、イベントは register.tsx から流れます。')

    await press($, surface, CLOSE_KEY)
    expect(await shownTexts($, surface)).not.toContain('回答の冒頭')
  }
})

test('選んでいるカードは、色に加えて太い枠と ▸ の印で分かる（#31）', async ($, on) => {
  setup(on)
  await start($)
  await $.agent.spawn(spawnInput({ prompt: '調べて' }))

  /** カードの枠（borderStyle を持つ Box）の線の種類。 */
  const borders = async () => {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const styles = (await ui.findAll({ type: 'Box' })).map(node => node.props.borderStyle).filter(style => style !== undefined)
    const texts = (await shownIn(ui)) as string[]
    await ui.unmount()

    return { styles, texts }
  }

  const before = await borders()
  expect(before.styles).toEqual(['round'])
  expect(before.texts).not.toContain(SELECTED_MARK)

  await press($, 'terminal', 'agent:a1')
  const after = await borders()
  expect(after.styles[0]).toBe('bold')
  expect(after.texts).toContain(SELECTED_MARK)
})

test('タスク・ツール呼び出し・回答の ESC シーケンスなどの制御文字は、取り除いて表示する（#20）', async ($, on) => {
  setup(on)
  await start($)
  await $.agent.spawn(spawnInput({ prompt: '\x1b[2J\x1b[H調べて報告して\x1b]0;乗っ取ったタイトル\x07' }))
  await $.tool.call({ tool: 'Bash', command: 'echo \x1b[31m赤\x1b[0m', agentId: 'a1' })
  await $.turn.complete(end('a1', 'answer', '\x1b[1m結果\x1b[0m:\r\nok\x07'))

  for (const surface of SURFACES) {
    await press($, surface, 'agent:a1')
    const shown = await shownTexts($, surface)
    expect(shown.join('\n')).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/)
    expect(shown).toContain('調べて報告して')
    expect(shown).toContain('✓ Bash  echo 赤')
    expect(shown).toContain('結果:\nok')
    await press($, surface, CLOSE_KEY)
  }
})

test('レーン表示でも行を選ぶと詳細を開く', async ($, on) => {
  setup(on)
  await start($)
  for (let i = 0; i <= maxCards(60); i += 1) await $.agent.spawn(spawnInput({ description: `タスク ${i + 1}` }))

  await press($, 'desktop', 'agent:a2')
  const shown = await shownTexts($, 'desktop')
  expect(shown).toContain('まだ回答はありません')
})

test('書式：経過時間・トークン・モデル名・レーンの棒', async () => {
  expect(formatElapsed(45_000)).toBe('45秒')
  expect(formatElapsed(83_000)).toBe('1分23秒')
  expect(formatElapsed(3_720_000)).toBe('1時間2分')
  expect(formatTokens(950)).toBe('950')
  expect(formatTokens(1_234)).toBe('1.2k')
  expect(formatTokens(123_456)).toBe('123k')
  expect(formatTokens(1_500_000)).toBe('1.5M')
  expect(shortModel('claude-opus-4-1-20250805')).toBe('opus-4-1')
  expect(shortModel('claude-sonnet-4-5[1m]')).toBe('sonnet-4-5[1m]')
  expect(shortModel('us.anthropic.claude-haiku-4-5-20251001-v1:0')).toBe('haiku-4-5')
  expect(shortModel('haiku')).toBe('haiku')
  expect(shortModel('')).toBe('既定のモデル')
  expect(laneBar(0, 10, 0, 20, 10)).toBe('━━━━━·····')
  expect(laneBar(10, 20, 0, 20, 10)).toBe('·····━━━━━')
  // 一瞬で終わっても 1 文字は描く
  expect(laneBar(20, 20, 0, 20, 10)).toBe('·········━')
})

test('レーンのラベル：全員に共通する先頭の語を省く（省くと空になるなら省かない）', () => {
  expect(laneLabels(['Implement #9 agents', 'Implement #7 issue', 'Implement #8 session'])).toEqual([
    '#9 agents',
    '#7 issue',
    '#8 session',
  ])
  expect(laneLabels(['Explore repo', 'Explore'])).toEqual(['Explore repo', 'Explore'])
  expect(laneLabels(['a b', 'c d'])).toEqual(['a b', 'c d'])
  expect(laneLabels(['only one'])).toEqual(['only one'])
})

test('詳細の長いタスクは先頭だけ出し、ボタンで全文を開く（ターミナルは枠の内側の幅で折り返す）', async ($, on) => {
  setup(on)
  await start($)
  const prompt = Array.from({ length: 20 }, (_, i) => `手順 ${i + 1}: ファイルを読んで、変更点を確認する。`).join('\n')
  await $.agent.spawn(spawnInput({ prompt }))
  await press($, 'terminal', 'agent:a1')

  let shown = await shownTexts($, 'terminal', 120)
  expect(shown.some(text => text.includes('手順 8:') && !text.includes('手順 9:'))).toBe(true)
  await press($, 'terminal', TASK_KEY)
  shown = await shownTexts($, 'terminal', 120)
  expect(shown.some(text => text.includes('手順 20:'))).toBe(true)
})

test('前のターンで終わったエージェントは 1 行にまとめ、ボタンで開く（実行中は残す）', async ($, on) => {
  const { clock } = setup(on)
  await start($)
  await $.agent.spawn(spawnInput({ description: '前のターンの調査' }))
  await $.agent.spawn(spawnInput({ description: 'まだ動いている', tool_use_id: 'toolu_2' }))
  await $.turn.complete(end('a1'))
  await clock.advance(10_000)
  // 次のメインのターン
  await $.turn.start({ turnId: 't2', text: '次の依頼' })

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(shown).toContain('まだ動いている')
    expect(shown).not.toContain('前のターンの調査')
    expect(shown).toContain('（完了・失敗 1 件）')
  }
  await press($, 'terminal', OLD_KEY)
  expect(await shownTexts($, 'terminal')).toContain('前のターンの調査')
})

test('isFromEarlierTurn：メインのターンが始まる前に終わったものだけ', () => {
  const agent = { status: 'done', endedAt: 100 } as AgentRecord
  expect(isFromEarlierTurn(agent, 200)).toBe(true)
  expect(isFromEarlierTurn(agent, 50)).toBe(false)
  expect(isFromEarlierTurn(agent, null)).toBe(false)
  expect(isFromEarlierTurn({ ...agent, status: 'running' }, 200)).toBe(false)
})

test('カードは 2 枚並べて各 44 桁を割るなら 1 枚ずつ（フル HD の dock 約 84 桁）', () => {
  expect(cardsPerRow(84)).toBe(1)
  expect(cardsPerRow(110)).toBe(2)
})
