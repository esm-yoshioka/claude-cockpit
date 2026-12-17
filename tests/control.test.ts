// 制御文字の除去（core/control.ts、#20）のテスト。
import { expect, test } from 'claude-code/testing'

import type { AgentSpawnInput, ToolCallInput } from 'claude-code'

import { stripControl, stripControlJson } from '../hooks/core/control'
import { toAgentEnd, toAgentStart, toToolCall, toToolCheck, toTurnStart } from '../hooks/core/events'

const ESC = '\x1b'

test('stripControl：色・カーソル移動・画面の消去（CSI）を取り除く', () => {
  expect(stripControl(`${ESC}[31m失敗${ESC}[0m 3 件`)).toBe('失敗 3 件')
  expect(stripControl(`${ESC}[1;32m✓${ESC}[39;22m ok`)).toBe('✓ ok')
  expect(stripControl(`前${ESC}[2J${ESC}[H${ESC}[10;20H${ESC}[?25l後`)).toBe('前後')
  expect(stripControl(`進捗${ESC}[2K${ESC}[1A${ESC}[G 完了`)).toBe('進捗 完了')
  // 8bit の CSI
  expect(stripControl('\x9b31m赤\x9b0m')).toBe('赤')
})

test('stripControl：OSC（タイトル・ハイパーリンク）・DCS などの文字列を持つシーケンスを中身ごと取り除く', () => {
  expect(stripControl(`${ESC}]0;乗っ取ったタイトル\x07本文`)).toBe('本文')
  expect(stripControl(`${ESC}]8;;https://example.com${ESC}\\リンク${ESC}]8;;${ESC}\\`)).toBe('リンク')
  expect(stripControl(`${ESC}]52;c;ZXZpbA==\x07コピー`)).toBe('コピー')
  expect(stripControl(`${ESC}Pq#0;2;0;0;0${ESC}\\画像`)).toBe('画像')
  expect(stripControl(`${ESC}_アプリ向け${ESC}\\残る`)).toBe('残る')
  // 8bit の OSC / DCS と ST
  expect(stripControl('\x9d0;タイトル\x9c本文')).toBe('本文')
  expect(stripControl('\x90データ\x9c本文')).toBe('本文')
  // 終端の無い始まりは、始まりの文字だけを消す（本文は残す）
  expect(stripControl(`${ESC}]終端なし`)).toBe('終端なし')
})

test('stripControl：そのほかの ESC の列・C0・DEL・C1 を取り除き、タブと改行は残して CR は改行にする', () => {
  expect(stripControl(`${ESC}(B${ESC}7保存${ESC}8${ESC}c`)).toBe('保存')
  expect(stripControl('a\x00b\x07c\x08d\x0be\x0cf\x7fg\x85h\x9ci')).toBe('abcdefghi')
  expect(stripControl('a\tb\nc')).toBe('a\tb\nc')
  expect(stripControl('1行目\r\n2行目\r3行目\n')).toBe('1行目\n2行目\n3行目\n')
  // 単独の ESC
  expect(stripControl(`末尾${ESC}`)).toBe('末尾')
})

test('stripControl：普通の文字列は変えない', () => {
  for (const text of [
    '',
    'npm test -- --watch=false',
    'git push origin feat/20-control',
    '/work/repo/hooks/core/control.ts',
    'ログインを直す（#42）',
    '絵文字 ✓ ✗ ● 🚀 と全角スペース　も',
    'Exit code 1\n  3 failed, 12 passed',
    '[31m だけ（ESC なし）はそのまま',
  ]) {
    expect(stripControl(text)).toBe(text)
  }
})

test('stripControlJson：値の中の文字列をすべて通し、数値・真偽値・null はそのまま', () => {
  expect(
    stripControlJson({ title: `${ESC}[1m太字${ESC}[0m`, n: 1, ok: true, none: null, list: [`a\r\nb`, 2, { x: '\x07y' }] }),
  ).toEqual({ title: '太字', n: 1, ok: true, none: null, list: ['a\nb', 2, { x: 'y' }] })
})

// 取得結果やツールの出力をすべて通すので、始まりの文字が並ぶ長い入力でも二乗の時間にならないことを確かめる。
test('stripControl：長い入力でも処理時間が入力の長さに比例する範囲に収まる', () => {
  const LENGTH = 200_000
  for (const unit of [`${ESC}]`, `${ESC}]a`, '\x9d', '\x9da', `${ESC}[`, `${ESC}[1;`, `${ESC}(`, '\r', `${ESC}P`]) {
    const text = unit.repeat(Math.ceil(LENGTH / unit.length))
    const startedAt = Date.now()
    stripControl(text)
    expect(Date.now() - startedAt).toBeLessThan(500)
  }
})

// ---- 入口：イベントの変換（core/events.ts） ----

const RED = `${ESC}[31m`
const RESET = `${ESC}[0m`

test('イベントの変換：ツールの引数・結果・判定理由・ルールから制御文字を取り除く', () => {
  const call = toToolCall(
    { tool: 'Bash', command: `echo ${RED}赤${RESET}`, tool_use_id: 'toolu_1' } as ToolCallInput,
    { result: { stdout: `${RED}3 failed${RESET}\r\n`, stderr: '' }, text: `${ESC}]0;title\x07${RED}3 failed${RESET}` },
  )
  expect(call.input).toEqual({ command: 'echo 赤' })
  expect(call.text).toBe('3 failed')
  expect(call.result).toEqual({ stdout: '3 failed\n', stderr: '' })

  // 切り詰めたときの末尾も、取り除いてから
  const long = toToolCall({ tool: 'Bash', command: 'npm test' } as ToolCallInput, {
    result: null,
    text: `${'x'.repeat(5000)}${RED}Tests: 2 failed${RESET}`,
  })
  expect(long.tail?.endsWith('Tests: 2 failed')).toBe(true)

  const check = toToolCheck(
    { tool: 'Bash', input: { command: `rm ${ESC}[2Kx` }, tool_use_id: 'toolu_2' },
    { decision: 'deny', reason: `${RED}危険${RESET}`, rule: `Bash(rm${ESC}[1m:*)` },
  )
  expect(check.input).toEqual({ command: 'rm x' })
  expect(check.reason).toBe('危険')
  expect(check.rule).toBe('Bash(rm:*)')
})

test('イベントの変換：サブエージェントのタスク・回答・ターンのプロンプトから制御文字を取り除く', () => {
  const input = {
    tool_use_id: 'toolu_1',
    prompt: `${ESC}[2J${ESC}[H調べて\r\n報告して`,
    description: `${RED}調査${RESET}`,
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
  } as AgentSpawnInput
  const started = toAgentStart(input, { model: 'claude-haiku-4-5', agentId: 'a1' })!
  expect(started.prompt).toBe('調べて\n報告して')
  expect(started.description).toBe('調査')

  const ended = toAgentEnd({
    agentId: 'a1',
    answer: `結果${ESC}[1A${ESC}[2K: ok\x07`,
    durationMs: 1000,
    isAborted: false,
    reason: 'answer',
    turnId: 't1',
  })!
  expect(ended.answer).toBe('結果: ok')
  expect(toTurnStart({ text: `${ESC}]8;;https://x${ESC}\\やって${ESC}]8;;${ESC}\\`, turnId: 't1' }).text).toBe('やって')
})
