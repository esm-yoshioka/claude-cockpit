// ターンのまとめ（#11）：実行中または直前のターンの所要時間・使ったエージェント数・編集したファイル数・エラー数。
//
// 値はすべてイベントから組み立てる（collect なし）。数えるのはメインのループのターン（agentId が null の
// turn.start 〜 同じ turnId の turn.complete）だけで、その間のサブエージェントの動きはこのターンに含める。
//   turn.start     メインのターンなら新しいまとめを始める（前のターンの値は捨てる）
//   agent.start    ターン中に起動・再開したエージェント（同じ id は 1 回だけ数える）
//   tool.call      ターン中の編集（Edit / Write / MultiEdit / NotebookEdit が成功したファイル）とエラー
//   turn.complete  メインのターンの終了（所要時間と終わり方）
//
// エラー数は「ツールがエラーを返した回数」に、ターン自体が API エラーで終わったときの 1 を足したもの。
// 実行前に拒否された呼び出し（outcome: denied。権限ルールや人の拒否）はツールの失敗ではないので
// エラーには含めず、あれば「拒否 N」として別に出す。コストは出さない。
import type { CockpitJson } from '../../types'
import type { Feature } from '../core/feature'
import { formatElapsed } from '../core/format'
import { ROLE } from '../core/theme'
import { tickerLine } from '../view/ticker'

export type TurnEndReason = 'answer' | 'aborted' | 'refusal' | 'error'

export type TurnLocal = {
  turnId: string
  /** 終わっていれば終わり方、実行中なら null。 */
  reason: TurnEndReason | null
  startedAt: number
  /** 終わったときの所要時間（エンジンの durationMs）。実行中は null。 */
  durationMs: number | null
  /** ターン中に使ったエージェントの id（重複なし、最大 MAX_AGENT_IDS 件）。 */
  agentIds: string[]
  /** 編集したファイルのパス（重複なし、最大 MAX_FILES 件）。 */
  files: string[]
  /** files が上限に達して、数えきれなかったファイルがあるか。 */
  filesCapped: boolean
  /** ツールがエラーを返した回数。 */
  toolErrors: number
  /** 実行前に拒否された呼び出しの回数。 */
  denied: number
}

export const TURN_TITLE = 'TURN'
/** 覚えておく編集ファイルのパスの数（超えたら「N 以上」と出す）。 */
export const MAX_FILES = 200
/** 覚えておくエージェント id の数。 */
const MAX_AGENT_IDS = 50
/** ファイルを編集するツールと、パスの入った引数。 */
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit'])
const PATH_KEYS = ['file_path', 'notebook_path'] as const

export const RUNNING_LABEL = '実行中'
export const REASON_LABEL: Record<TurnEndReason, string> = {
  answer: '完了',
  aborted: '中断',
  refusal: '応答拒否',
  error: 'エラー',
}
const REASON_COLOR = { answer: ROLE.ok, aborted: ROLE.attention, refusal: ROLE.attention, error: ROLE.fail } as const
const REASON_ICON: Record<TurnEndReason, string> = { answer: '✓', aborted: '■', refusal: '✗', error: '✗' }

// ---- reducer ----

function toLocal(prev: CockpitJson | undefined): TurnLocal | null {
  if (typeof prev !== 'object' || prev === null || Array.isArray(prev)) return null
  const local = prev as unknown as TurnLocal

  return typeof local.turnId === 'string' ? local : null
}

function toJson(local: TurnLocal): CockpitJson {
  return local as unknown as CockpitJson
}

/** 実行中のターンがあれば fn で更新する（無ければ変更なし）。 */
function updateRunning(prev: CockpitJson | undefined, fn: (turn: TurnLocal) => TurnLocal | undefined) {
  const turn = toLocal(prev)
  if (turn === null || turn.reason !== null) return undefined
  const next = fn(turn)

  return next === undefined ? undefined : toJson(next)
}

/** 編集ツールの引数からファイルのパスを取り出す。 */
export function editedPath(tool: string, input: CockpitJson): string | null {
  if (!EDIT_TOOLS.has(tool)) return null
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return null
  const args = input as Record<string, CockpitJson>
  for (const key of PATH_KEYS) {
    const value = args[key]
    if (typeof value === 'string' && value.length > 0) return value
  }

  return null
}

const reduce: Feature['reduce'] = {
  'turn.start': (_prev, e, now) => {
    // サブエージェントのターンは別のターンとしては数えない（メインのターンの一部）。
    if (e.agentId !== null) return undefined
    const turn: TurnLocal = {
      turnId: e.turnId,
      reason: null,
      startedAt: now,
      durationMs: null,
      agentIds: [],
      files: [],
      filesCapped: false,
      toolErrors: 0,
      denied: 0,
    }

    return toJson(turn)
  },
  'agent.start': (prev, e) =>
    updateRunning(prev, turn => {
      if (turn.agentIds.includes(e.agentId) || turn.agentIds.length >= MAX_AGENT_IDS) return undefined

      return { ...turn, agentIds: [...turn.agentIds, e.agentId] }
    }),
  'tool.call': (prev, e) =>
    updateRunning(prev, turn => {
      if (e.outcome === 'denied') return { ...turn, denied: turn.denied + 1 }
      if (e.outcome === 'error') return { ...turn, toolErrors: turn.toolErrors + 1 }
      const path = editedPath(e.tool, e.input)
      if (path === null || turn.files.includes(path)) return undefined
      if (turn.files.length >= MAX_FILES) return turn.filesCapped ? undefined : { ...turn, filesCapped: true }

      return { ...turn, files: [...turn.files, path] }
    }),
  'turn.complete': (prev, e, now) => {
    // メインのループの終了だけ（サブエージェントは agentId を持つ）。
    if (e.agentId !== undefined && e.agentId !== null) return undefined

    return updateRunning(prev, turn => {
      if (turn.turnId !== e.turnId) return undefined
      const durationMs = e.durationMs > 0 ? e.durationMs : Math.max(0, now - turn.startedAt)

      return { ...turn, reason: e.reason, durationMs }
    })
  },
}

// ---- 表示 ----

/** エラー数：ツールのエラー + ターン自体がエラーで終わったなら 1。 */
export function errorCount(turn: TurnLocal): number {
  return turn.toolErrors + (turn.reason === 'error' ? 1 : 0)
}

/** 状態の行（実行中は経過時間、終わっていれば所要時間）。描画は render の tickerLine で、時計の部分だけ描き直す（#22）。 */
export function statusLine(turn: TurnLocal, now: number): string {
  if (turn.reason === null) return `● ${RUNNING_LABEL} · ${formatElapsed(now - turn.startedAt)}`

  return `${REASON_ICON[turn.reason]} ${REASON_LABEL[turn.reason]} · ${formatElapsed(turn.durationMs ?? 0)}`
}

export function countsLine(turn: TurnLocal): string {
  const files = turn.filesCapped ? `${turn.files.length} 以上` : String(turn.files.length)
  // 細い列でも 1 行に収まるよう、ラベルは短く。
  const parts = [`エージェント ${turn.agentIds.length}`, `編集 ${files}`, `エラー ${errorCount(turn)}`]
  if (turn.denied > 0) parts.push(`拒否 ${turn.denied}`)

  return parts.join(' · ')
}

export const turnFeature: Feature = {
  id: 'turn',
  title: TURN_TITLE,
  scope: 'session',
  reduce,
  render(ui, { local }, view) {
    const { Box, Text } = ui
    const turn = toLocal(local)
    // 最初のターンが始まるまではセクションごと出さない。
    if (turn === null) return null
    const color = turn.reason === null ? ROLE.running : REASON_COLOR[turn.reason]

    return (
      <Box flexDirection="column">
        {turn.reason === null ? (
          tickerLine(
            ui,
            view,
            'turn',
            { kind: 'elapsed', startedAt: turn.startedAt, endedAt: null, before: `● ${RUNNING_LABEL} · `, after: '' },
            { color },
          )
        ) : (
          <Text color={color} wrap="truncate">
            {statusLine(turn, view.now)}
          </Text>
        )}
        <Text color={errorCount(turn) > 0 ? ROLE.fail : undefined} wrap="truncate">
          {countsLine(turn)}
        </Text>
      </Box>
    )
  },
}
