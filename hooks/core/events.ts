// エンジンのイベントを、feature の reducer に渡す形（CockpitEvents）に変換する。
// reducer の結果は $.state に載るので、値は JSON にできる形にし、長い文字列は切り詰める。
// 文字列はすべて制御文字（ESC シーケンスなど）を取り除いてから渡す（#20）。
import type {
  AgentSpawnInput,
  AgentSpawnResult,
  EngineInterface,
  ToolCallInput,
  ToolCallResult,
  TurnCompleteInput,
  TurnStartInput,
  VcsIsolateInput,
  VcsIsolateResult,
} from 'claude-code'

import type { CockpitJson } from '../../types'
import { stripControl } from './control'
import type {
  CockpitAgentEnd,
  CockpitAgentStart,
  CockpitAgentUsage,
  CockpitToolCall,
  CockpitToolCheck,
  CockpitTurnStart,
  CockpitVcsIsolate,
} from './feature'

/** 1 つの文字列の上限（文字数）。 */
export const MAX_TEXT = 4000
/** tool.call の text を切り詰めたときに別に残す末尾の長さ（文字数）。 */
export const MAX_TAIL = 2000
/** 1 つのイベントに含める文字列の合計の上限（文字数）。超えた分は "…" だけになる。 */
const MAX_TOTAL_TEXT = 16_000
/**
 * これ以下の短い文字列（ファイルのパス・ツール名など）は、合計の上限を使い切っていても切らない。
 * 大きな編集内容のあとに来た file_path が "…" になって、編集印などが取りこぼされないようにする。
 */
const MAX_SHORT_TEXT = 300
const MAX_ITEMS = 100
const MAX_KEYS = 50
const MAX_DEPTH = 6

const ELLIPSIS = '…'

/** 制御文字を取り除き、長い文字列を先頭 max 文字に切る（切ったら末尾に "…"）。 */
export function capText(text: string, max = MAX_TEXT): string {
  return cut(stripControl(text), max)
}

function cut(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + ELLIPSIS : text
}

/**
 * 任意の値を JSON にできる形に縮める：文字列・配列・キーの数・深さを制限し、
 * 関数や undefined は落とす。文字列は制御文字を取り除いてから、合計 MAX_TOTAL_TEXT 文字まで
 * （MAX_SHORT_TEXT 以下の短いものは残す）。
 */
export function capJson(value: unknown): CockpitJson {
  const budget = { left: MAX_TOTAL_TEXT }

  return capValue(value, MAX_DEPTH, budget) ?? null
}

function capValue(value: unknown, depth: number, budget: { left: number }): CockpitJson | undefined {
  if (value === null) return null
  switch (typeof value) {
    case 'string': {
      const clean = stripControl(value)
      const max = clean.length <= MAX_SHORT_TEXT ? clean.length : Math.min(MAX_TEXT, budget.left)
      const text = cut(clean, max)
      budget.left = Math.max(0, budget.left - Math.min(clean.length, max))

      return text
    }
    case 'number':
      return Number.isFinite(value) ? value : null
    case 'boolean':
      return value
    case 'object':
      break
    default:
      return undefined
  }
  if (depth <= 0) return null
  if (Array.isArray(value)) {
    return value.slice(0, MAX_ITEMS).map(item => capValue(item, depth - 1, budget) ?? null)
  }
  const out: Record<string, CockpitJson> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>).slice(0, MAX_KEYS)) {
    const capped = capValue(item, depth - 1, budget)
    if (capped !== undefined) out[key] = capped
  }

  return out
}

// tool.call / tool.check の入力のうち、ツールの引数ではないキー。
const RESERVED_KEYS = new Set(['tool', 'tool_use_id', 'agentId', 'requestMeta', 'consent'])

function toolArgs(e: object): CockpitJson {
  const args: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(e)) {
    if (!RESERVED_KEYS.has(key)) args[key] = value
  }

  return capJson(args)
}

export function toToolCall(e: ToolCallInput, result: ToolCallResult): CockpitToolCall {
  const base = {
    tool: stripControl(e.tool),
    toolUseId: e.tool_use_id || null,
    agentId: e.agentId ?? null,
    input: toolArgs(e),
  }
  if (result.deny !== undefined) return { ...base, outcome: 'denied', text: capText(result.deny), result: null }
  const text = stripControl(
    typeof result.text === 'string' ? result.text : typeof result.result === 'string' ? result.result : '',
  )
  // テストの集計行などは出力の末尾にあるので、切り詰めたときは末尾も別に残す。
  const tail = text.length > MAX_TEXT ? { tail: ELLIPSIS + text.slice(-MAX_TAIL) } : {}

  return {
    ...base,
    outcome: result.isError === true ? 'error' : 'ok',
    text: cut(text, MAX_TEXT),
    ...tail,
    result: capJson(result.result),
  }
}

type ToolCheckEvent = { tool: string; input: unknown; tool_use_id?: string; agentId?: string }
type ToolCheckVerdict = { decision: 'allow' | 'ask' | 'deny'; reason?: string; rule?: string }

export function toToolCheck(e: ToolCheckEvent, verdict: ToolCheckVerdict): CockpitToolCheck {
  return {
    tool: stripControl(e.tool),
    toolUseId: e.tool_use_id || null,
    agentId: e.agentId ?? null,
    input: capJson(e.input),
    decision: verdict.decision,
    reason: verdict.reason === undefined ? null : capText(verdict.reason),
    rule: verdict.rule === undefined ? null : capText(verdict.rule),
  }
}

/** 起動できたときだけ値を返す（拒否・agentId なしは null）。 */
export function toAgentStart(e: AgentSpawnInput, result: AgentSpawnResult): CockpitAgentStart | null {
  if (result.deny !== undefined || result.agentId === undefined) return null

  return {
    agentId: result.agentId,
    toolUseId: e.tool_use_id || null,
    parentAgentId: e.parentAgentId ?? null,
    subagentType: stripControl(e.subagentType),
    description: capText(e.description, 200),
    prompt: capText(e.prompt),
    // フックが空のモデル名を返したときは、呼び出しの指定 → 親のモデルの順に使う。
    model: stripControl(result.model || e.model || e.parentModel),
    name: e.name === undefined ? null : stripControl(e.name),
    background: e.background,
    fork: e.fork,
    isResume: e.resume !== undefined,
  }
}

export function toTurnStart(e: TurnStartInput): CockpitTurnStart {
  return { turnId: e.turnId, agentId: e.agentId ?? null, text: capText(e.text) }
}

/** reducer に渡す turn.complete（answer だけ切り詰める）。 */
export function toTurnComplete(e: TurnCompleteInput): TurnCompleteInput {
  return { ...e, answer: capText(e.answer) }
}

/** サブエージェントのターンの終了なら agent.end を返す（メインのループは null）。 */
export function toAgentEnd(e: TurnCompleteInput): CockpitAgentEnd | null {
  if (e.agentId === undefined) return null

  return {
    agentId: e.agentId,
    turnId: e.turnId,
    ok: e.reason === 'answer',
    reason: e.reason,
    answer: capText(e.answer),
    durationMs: e.durationMs,
  }
}

export function toVcsIsolate(e: VcsIsolateInput, result: VcsIsolateResult): CockpitVcsIsolate {
  return {
    name: stripControl(e.name),
    from: stripControl(e.from),
    for: e.for,
    agentId: e.agentId ?? null,
    parentAgentId: e.parentAgentId ?? null,
    path: result.path === undefined ? null : stripControl(result.path),
    vcs: result.vcs ?? null,
    branch: result.branch === undefined ? null : stripControl(result.branch),
    denied: result.deny === undefined ? null : capText(result.deny),
  }
}

/** $.agent.list() からそのエージェントのモデルとトークン数を読む。一覧に無ければ null。 */
export async function readAgentUsage($: EngineInterface, agentId: string): Promise<CockpitAgentUsage | null> {
  const agents = await $.agent.list()
  const info = agents.find(agent => agent.id === agentId)
  if (!info) return null

  return {
    agentId,
    model: info.model === undefined ? null : stripControl(info.model),
    tokens: info.tokenCount,
    contextWindow: info.contextWindowSize ?? null,
  }
}
