// ターンのまとめ（#11）のテスト。
import { expect, test } from 'claude-code/testing'
import type { AgentSpawnInput, On } from 'claude-code'

import { runReducers } from '../hooks/core/feature'
import { toToolCall, toTurnStart } from '../hooks/core/events'
import { MAX_FILES, TURN_TITLE, turnFeature } from '../hooks/features/turn'
import { cockpit, engine, GITHUB, PANE, SURFACES } from './helpers'
import type { TestEngine } from './helpers'

const MODEL = 'claude-haiku-4-5-20251001'

/**
 * エンジンの代わり（helpers の engine に加えて）：権限チェックは許可、ツールは成功
 * （Bash の "false" と old_string が "missing" の Edit は失敗、Write の /secret は拒否）、
 * agent.spawn は a1, a2, ... を起動する（再開ならそのエージェント）。
 */
function setup(on: On) {
  const base = engine(on, GITHUB)
  let seq = 0
  on('tool.check', () => ({ decision: 'allow' }))
  on('tool.call', (_, e) => {
    if (e.tool === 'Bash' && 'command' in e && e.command === 'false') {
      return { isError: true, result: 'Exit code 1', text: 'Exit code 1' }
    }
    if (e.tool === 'Edit' && 'old_string' in e && e.old_string === 'missing') {
      return { isError: true, result: 'String not found', text: 'String not found' }
    }
    if (e.tool === 'Write' && 'file_path' in e && e.file_path === '/secret') return { deny: '拒否しました' }

    return { result: 'ok', text: 'ok' }
  })
  on('agent.spawn', (_, e) => {
    if (e.resume !== undefined) return { model: MODEL, agentId: e.resume.agentId }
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
    background: false,
    fork: false,
    ...over,
  }
}

type Reason = 'answer' | 'aborted' | 'error'

function complete(turnId: string, reason: Reason = 'answer', durationMs = 83_000, agentId?: string) {
  return { answer: 'できました', durationMs, isAborted: reason === 'aborted', reason, turnId, agentId } as const
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

async function shownTexts($: TestEngine, surface: (typeof SURFACES)[number], columns = 60) {
  const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns } })
  const found = await ui.findAll({ type: 'Text' })
  await ui.unmount()

  return found.map(node => node.text)
}

test('ターンが始まるまではセクションを出さない（サブエージェントのターンだけでも出さない）', async ($, on) => {
  setup(on)
  await start($)
  await $.tool.call({ tool: 'Edit', file_path: '/work/repo/a.ts', old_string: 'a', new_string: 'b' })
  await $.turn.start({ text: '', turnId: 'sub-1', agentId: 'a9' })

  for (const surface of SURFACES) {
    expect(await shownTexts($, surface)).not.toContain(TURN_TITLE)
  }
})

test('所要時間：実行中は現在までの時間、終わったら最終の時間と「完了」', async ($, on) => {
  const { clock } = setup(on)
  await start($)
  await $.turn.start({ text: 'やって', turnId: 't1' })
  await clock.advance(65_000)

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(shown).toContain(TURN_TITLE)
    expect(shown).toContain('● 実行中 · 1分5秒')
    expect(shown).toContain('エージェント 0 · 編集ファイル 0 · エラー 0')
  }

  await $.turn.complete(complete('t1', 'answer', 83_000))
  await clock.advance(600_000)
  for (const surface of SURFACES) {
    expect(await shownTexts($, surface)).toContain('✓ 完了 · 1分23秒')
  }
})

test('終わり方：中断・エラー（エラーで終わったターンはエラー数に 1 足す）', async ($, on) => {
  setup(on)
  await start($)
  await $.turn.start({ text: 'やって', turnId: 't1' })
  await $.turn.complete(complete('t1', 'aborted', 5_000))
  for (const surface of SURFACES) {
    expect(await shownTexts($, surface)).toContain('■ 中断 · 5秒')
  }

  await $.turn.start({ text: 'もう一度', turnId: 't2' })
  await $.tool.call({ tool: 'Bash', command: 'false' })
  await $.turn.complete(complete('t2', 'error', 12_000))
  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(shown).toContain('✗ エラー · 12秒')
    expect(shown).toContain('エージェント 0 · 編集ファイル 0 · エラー 2')
  }
})

test('使ったエージェント数・編集ファイル数・エラー数（サブエージェントの分も同じターンに数える）', async ($, on) => {
  setup(on)
  await start($)
  await $.turn.start({ text: 'やって', turnId: 't1' })
  await $.agent.spawn(spawnInput())
  await $.agent.spawn(spawnInput({ tool_use_id: 'toolu_2' }))
  // 再開は同じエージェントなので数えない
  await $.agent.spawn(spawnInput({ tool_use_id: 'toolu_3', resume: { agentId: 'a1' } }))
  // サブエージェントのターンは別のターンにしない
  await $.turn.start({ text: '', turnId: 'sub-1', agentId: 'a1' })
  await $.tool.call({ tool: 'Edit', file_path: '/work/repo/a.ts', old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Edit', file_path: '/work/repo/a.ts', old_string: 'c', new_string: 'd' })
  await $.tool.call({ tool: 'Write', file_path: '/work/repo/b.ts', content: 'x', agentId: 'a1' })
  // MultiEdit はこの版の型には無いが、古いエンジンから届いたときのために数える
  await $.tool.call({ tool: 'MultiEdit', file_path: '/work/repo/c.ts', edits: [], agentId: 'a2' } as never)
  await $.tool.call({ tool: 'NotebookEdit', notebook_path: '/work/repo/n.ipynb', new_source: '' })
  // 読んだだけ・失敗した編集・拒否された書き込みは編集ファイルに数えない
  await $.tool.call({ tool: 'Read', file_path: '/work/repo/d.ts' })
  await $.tool.call({ tool: 'Edit', file_path: '/work/repo/e.ts', old_string: 'missing', new_string: 'x', agentId: 'a1' })
  await $.tool.call({ tool: 'Write', file_path: '/secret', content: 'x' })
  await $.tool.call({ tool: 'Bash', command: 'false', agentId: 'a2' })
  await $.turn.complete(complete('sub-1', 'answer', 1_000, 'a1'))

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    // サブエージェントのターンの終了ではメインのターンは終わらない
    expect(shown.some(text => text.startsWith('● 実行中'))).toBe(true)
    // エラー 2 = 失敗した Edit と Bash。拒否はエラーに含めず別に出す
    expect(shown).toContain('エージェント 2 · 編集ファイル 4 · エラー 2 · 拒否 1')
  }

  // 次のターンで数え直す。ターンの外のツール呼び出しは数えない
  await $.turn.complete(complete('t1'))
  await $.tool.call({ tool: 'Write', file_path: '/work/repo/late.ts', content: 'x', agentId: 'a1' })
  await $.turn.start({ text: '次', turnId: 't2' })
  for (const surface of SURFACES) {
    expect(await shownTexts($, surface)).toContain('エージェント 0 · 編集ファイル 0 · エラー 0')
  }
})

test('コストは出さない', async ($, on) => {
  setup(on)
  await start($)
  await $.turn.start({ text: 'やって', turnId: 't1' })
  await $.turn.complete(complete('t1'))

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(shown.some(text => /\$|コスト|USD/.test(text))).toBe(false)
  }
})

test('状態は小さく保つ：ファイルのパスは上限まで、超えたら「以上」', async () => {
  let state = runReducers([turnFeature], {}, 'turn.start', toTurnStart({ text: '', turnId: 't1' }), 0)
  for (let i = 0; i < MAX_FILES + 20; i += 1) {
    const call = toToolCall({ tool: 'Write', file_path: `/f${i}`, content: '' } as never, { result: null })
    state = runReducers([turnFeature], state, 'tool.call', call, 0)
  }
  const local = state.turn as { files: string[]; filesCapped: boolean }
  expect(local.files.length).toBe(MAX_FILES)
  expect(local.filesCapped).toBe(true)
})

test('ツール呼び出し・エージェント・ターンの結果は変えずに返す', async ($, on) => {
  setup(on)
  await start($)
  expect(await $.turn.start({ text: 'やって', turnId: 't1' })).toEqual({ turnId: 't1' })
  expect(await $.agent.spawn(spawnInput())).toEqual({ model: MODEL, agentId: 'a1' })
  expect(await $.tool.call({ tool: 'Edit', file_path: '/work/repo/a.ts', old_string: 'a', new_string: 'b' })).toEqual({
    result: 'ok',
    text: 'ok',
  })
  const failed = await $.tool.call({ tool: 'Bash', command: 'false' })
  expect(failed.isError).toBe(true)
  expect(await $.tool.call({ tool: 'Write', file_path: '/secret', content: 'x' })).toEqual({ deny: '拒否しました' })
  expect(await $.turn.complete(complete('t1'))).toEqual(expect.objectContaining({ text: 'できました' }))
})

test('reducer が壊れた値を受けても例外にせず、変更なしとして扱う', async () => {
  const call = toToolCall({ tool: 'Write', file_path: '/a', content: '' } as never, { result: null })
  // ターンが始まっていなければ何も数えない
  expect(runReducers([turnFeature], {}, 'tool.call', call, 0)).toEqual({})
  const broken = { turn: 'broken' }
  expect(runReducers([turnFeature], broken, 'tool.call', call, 0)).toBe(broken)
})
