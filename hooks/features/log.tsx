// セッションのログ（#26）：プロンプト・サブエージェントの起動と完了・ファイルの編集・エラー・拒否・ターンの終了を、
// 時刻つきで 1 行ずつ並べる。
//
// 値はすべてイベントから組み立てる（collect なし）。
//   turn.start     メインのループのプロンプト（冒頭だけ）
//   agent.start    サブエージェントの起動・再開
//   agent.end      サブエージェントの完了・失敗
//   tool.call      編集の成功（Edit / Write / MultiEdit / NotebookEdit）、ツールのエラー、拒否（人が承認しなかったものも）
//   tool.check     権限チェックの deny（同じ呼び出しの tool.call の拒否とは 1 行にまとめる）
//   turn.complete  メインのループのターンの終了
//
// 成功したツール呼び出し（編集以外）は行にしない（多すぎて流れてしまうため）。
// 残すのは直近 MAX_ENTRIES 行。表示は直近 PREVIEW_LINES 行で、残りはボタンで開く。
// サブエージェントのカードを選んでいる間は、そのエージェントの行だけに絞る（ViewContext.selectedAgentId）。
// 文字列は制御文字を取り除き（#20）、資格情報らしき文字列をマスク（#19）してから縮めて $.state に載せる。
// 状態は featureState（会話とともに残す）に入るので、/clear で消え、再開・巻き戻しでは戻る。
//
// 考え方は scasella/claude-flightdeck（MIT）のセッションのログを参考にした（ソースは流用していない）。
import type { ElementTable, RenderElement } from 'claude-code'

import type { CockpitJson } from '../../types'
import { stripControl } from '../core/control'
import type { Feature } from '../core/feature'
import { maskSecrets } from '../core/mask'
import { ROLE } from '../core/theme'
import type { RoleColor } from '../core/theme'
import { formatElapsed, summarizeToolInput } from './agents'
import { isRejection } from './permissions'
import { editedPath, REASON_LABEL } from './turn'
import type { TurnEndReason } from './turn'

export type LogKind = 'prompt' | 'agent-start' | 'agent-end' | 'edit' | 'error' | 'denied' | 'turn-end'

export type LogEntry = {
  /** 出来事の時刻（epoch ms）。 */
  at: number
  kind: LogKind
  /** その出来事のエージェント（メインのループなら null）。起動・完了の行はそのエージェント自身。 */
  agentId: string | null
  /** 1 行の本文（制御文字を除き、マスク・切り詰め済み）。 */
  text: string
  /** 完了・失敗の別（agent-end と turn-end。ほかは true）。 */
  ok: boolean
}

export type LogLocal = {
  /** 古い順、最大 MAX_ENTRIES 行。 */
  entries: LogEntry[]
  /** エージェントの id → 表示名（説明。無ければ種類）。行の頭と絞り込みの表示に使う。 */
  agents: Record<string, string>
  /** tool.check の deny で行にした呼び出しの id（同じ呼び出しの tool.call で二重に出さない）。 */
  deniedIds: string[]
}

export const LOG_TITLE = 'LOG'
/** 残す行の数（超えたら古いものから捨てる）。 */
export const MAX_ENTRIES = 60
/** 折りたたんでいるときに出す直近の行の数。 */
export const PREVIEW_LINES = 5
/** プロンプトの冒頭として残す長さ（文字数）。 */
export const MAX_PROMPT = 80
/** 1 行の本文の上限（文字数）。 */
const MAX_TEXT = 160
const MAX_DETAIL = 100
const MAX_LABEL = 60
/** 行の頭に付けるエージェント名の長さ（絞り込んでいないとき）。 */
const PREFIX_LABEL = 16
const MAX_AGENTS = 30
const MAX_DENIED_IDS = 50

/** 古い行も開く／折りたたむボタンの key。 */
export const MORE_KEY = 'log:more'

// ---- reducer ----

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * 外から来た文字列を 1 行にする：制御文字を取り除き、マスクしてから空白をまとめて縮める
 * （先に切ると、途中で切れたトークンがマスクの形に合わずに残るため）。
 */
export function oneLine(text: string, max = MAX_TEXT): string {
  return clip(maskSecrets(stripControl(text)).replace(/\s+/g, ' ').trim(), max)
}

/** エラー文などの最初の中身のある行（マスク・切り詰め済み）。 */
function firstLine(text: string, max = MAX_DETAIL): string {
  const line = stripControl(text)
    .split('\n')
    .find(part => part.trim().length > 0)

  return line === undefined ? '' : oneLine(line, max)
}

const EMPTY: LogLocal = { entries: [], agents: {}, deniedIds: [] }

function toLocal(prev: CockpitJson | undefined): LogLocal {
  if (typeof prev !== 'object' || prev === null || Array.isArray(prev)) return EMPTY
  const local = prev as Partial<LogLocal>
  if (!Array.isArray(local.entries)) return EMPTY
  const agents = typeof local.agents === 'object' && local.agents !== null && !Array.isArray(local.agents) ? local.agents : {}

  return { entries: local.entries, agents, deniedIds: Array.isArray(local.deniedIds) ? local.deniedIds : [] }
}

function toJson(local: LogLocal): CockpitJson {
  return local as unknown as CockpitJson
}

function append(local: LogLocal, entry: LogEntry): LogLocal {
  return { ...local, entries: [...local.entries, entry].slice(-MAX_ENTRIES) }
}

function addEntry(prev: CockpitJson | undefined, entry: LogEntry): CockpitJson {
  return toJson(append(toLocal(prev), entry))
}

/** エージェントの表示名を覚える（多すぎたら古いものから捨てる）。 */
function rememberAgent(local: LogLocal, agentId: string, label: string): LogLocal {
  const entries: [string, string][] = [...Object.entries(local.agents).filter(([id]) => id !== agentId), [agentId, label]]
  const agents = Object.fromEntries(entries.slice(-MAX_AGENTS))

  return { ...local, agents }
}

function agentLabel(local: LogLocal, agentId: string): string {
  return local.agents[agentId] ?? agentId
}

/** ツールと引数の要約（"Bash npm test"）。 */
function toolText(tool: string, input: CockpitJson): string {
  const summary = summarizeToolInput(input)

  return summary.length > 0 ? `${oneLine(tool, 40)} ${clip(summary, MAX_DETAIL)}` : oneLine(tool, 40)
}

const reduce: Feature['reduce'] = {
  'turn.start': (prev, e, now) => {
    // サブエージェントのターンの指示は agent.start の行で出す。続きのターンなど本文の無いものも出さない。
    if (e.agentId !== null) return undefined
    const text = oneLine(e.text, MAX_PROMPT)
    if (text.length === 0) return undefined

    return addEntry(prev, { at: now, kind: 'prompt', agentId: null, text, ok: true })
  },
  'agent.start': (prev, e, now) => {
    const label = oneLine(e.description, MAX_LABEL) || oneLine(e.subagentType, MAX_LABEL) || e.agentId
    const local = rememberAgent(toLocal(prev), e.agentId, label)
    const type = oneLine(e.subagentType, 40)
    const text = `${e.isResume ? '再開' : '起動'} ${label}${type && type !== label ? `（${type}）` : ''}`

    return toJson(append(local, { at: now, kind: 'agent-start', agentId: e.agentId, text, ok: true }))
  },
  'agent.end': (prev, e, now) => {
    const local = toLocal(prev)
    const label = agentLabel(local, e.agentId)
    const status = e.ok ? '完了' : `失敗（${REASON_LABEL[e.reason as TurnEndReason] ?? e.reason}）`
    const text = `${status} ${label} · ${formatElapsed(e.durationMs)}`

    return toJson(append(local, { at: now, kind: 'agent-end', agentId: e.agentId, text, ok: e.ok }))
  },
  'tool.check': (prev, e, now) => {
    if (e.decision !== 'deny') return undefined
    const local = toLocal(prev)
    if (e.toolUseId !== null && local.deniedIds.includes(e.toolUseId)) return undefined
    const why = oneLine(e.reason ?? e.rule ?? '', MAX_DETAIL)
    const text = `拒否 ${toolText(e.tool, e.input)}${why ? ` — ${why}` : ''}`
    const deniedIds = e.toolUseId === null ? local.deniedIds : [...local.deniedIds, e.toolUseId].slice(-MAX_DENIED_IDS)

    return toJson(append({ ...local, deniedIds }, { at: now, kind: 'denied', agentId: e.agentId, text, ok: true }))
  },
  'tool.call': (prev, e, now) => {
    if (isRejection(e.outcome, e.text)) {
      const local = toLocal(prev)
      // 権限チェックの deny ですでに行にしたもの。
      if (e.toolUseId !== null && local.deniedIds.includes(e.toolUseId)) return undefined
      const why = firstLine(e.text)
      const text = `拒否 ${toolText(e.tool, e.input)}${why ? ` — ${why}` : ''}`

      return addEntry(prev, { at: now, kind: 'denied', agentId: e.agentId, text, ok: true })
    }
    if (e.outcome === 'error') {
      const why = firstLine(e.text)
      const text = `エラー ${toolText(e.tool, e.input)}${why ? ` — ${why}` : ''}`

      return addEntry(prev, { at: now, kind: 'error', agentId: e.agentId, text, ok: false })
    }
    const path = editedPath(e.tool, e.input)
    if (path === null) return undefined

    return addEntry(prev, {
      at: now,
      kind: 'edit',
      agentId: e.agentId,
      text: `${oneLine(e.tool, 40)} ${oneLine(path)}`,
      ok: true,
    })
  },
  'turn.complete': (prev, e, now) => {
    // サブエージェントのターンの終了は agent.end の行で出す。
    if (e.agentId !== undefined && e.agentId !== null) return undefined
    const reason = REASON_LABEL[e.reason as TurnEndReason] ?? e.reason
    const elapsed = e.durationMs > 0 ? ` · ${formatElapsed(e.durationMs)}` : ''

    return addEntry(prev, {
      at: now,
      kind: 'turn-end',
      agentId: null,
      text: `ターン終了 · ${reason}${elapsed}`,
      ok: e.reason === 'answer',
    })
  },
}

// ---- 描画 ----

const pad = (n: number) => String(n).padStart(2, '0')

/** "19:05:42"（ローカル時刻）。 */
export function formatTime(epochMs: number): string {
  const date = new Date(epochMs)

  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

const KIND_ICON: Record<LogKind, string> = {
  prompt: '›',
  'agent-start': '▶',
  'agent-end': '✓',
  edit: '✎',
  error: '✗',
  denied: '⊘',
  'turn-end': '■',
}

function icon(entry: LogEntry): string {
  return entry.kind === 'agent-end' && !entry.ok ? '✗' : KIND_ICON[entry.kind]
}

function color(entry: LogEntry): RoleColor | undefined {
  switch (entry.kind) {
    case 'prompt':
      return ROLE.accent
    case 'agent-end':
      return entry.ok ? ROLE.ok : ROLE.fail
    case 'error':
      return ROLE.fail
    case 'denied':
      return ROLE.attention
    case 'turn-end':
      return entry.ok ? undefined : ROLE.fail
    default:
      return undefined
  }
}

/** 行の本文：絞り込んでいないときは、サブエージェントの行の頭にそのエージェント名を付ける（起動・完了の行は本文に名前がある）。 */
export function lineText(entry: LogEntry, local: LogLocal, isFiltered: boolean): string {
  const named = entry.kind === 'agent-start' || entry.kind === 'agent-end'
  const prefix =
    isFiltered || named || entry.agentId === null ? '' : `[${clip(agentLabel(local, entry.agentId), PREFIX_LABEL)}] `

  return `${icon(entry)} ${prefix}${entry.text}`
}

function row(ui: ElementTable, entry: LogEntry, text: string, index: number): RenderElement {
  const { Box, Text } = ui

  return (
    <Box key={`log-${index}`} flexDirection="row" gap={1}>
      <Box flexShrink={0}>
        <Text dimColor>{formatTime(entry.at)}</Text>
      </Box>
      <Box flexGrow={1} flexShrink={1} minWidth={0}>
        <Text color={color(entry)} dimColor={entry.kind === 'turn-end' && entry.ok} wrap="truncate">
          {text}
        </Text>
      </Box>
    </Box>
  )
}

function isExpanded(viewState: CockpitJson | undefined): boolean {
  if (typeof viewState !== 'object' || viewState === null || Array.isArray(viewState)) return false

  return (viewState as { expanded?: unknown }).expanded === true
}

/** エージェントで絞り込んだ行（agentId が null なら全部）。 */
export function filterEntries(entries: readonly LogEntry[], agentId: string | null): LogEntry[] {
  return agentId === null ? [...entries] : entries.filter(entry => entry.agentId === agentId)
}

export const logFeature: Feature = {
  id: 'log',
  title: LOG_TITLE,
  scope: 'session',
  reduce,
  render(ui, { local, viewState, setViewState }, view) {
    const { Box, Text, Button } = ui
    const state = toLocal(local)
    // まだ何も起きていなければ出さない。
    if (state.entries.length === 0) return null

    const agentId = view.selectedAgentId ?? null
    const isFiltered = agentId !== null
    const entries = filterEntries(state.entries, agentId)
    const expanded = isExpanded(viewState)
    // 新しい行を上に並べる（権限チェックのセクションと同じ向き）。
    const shown = (expanded ? entries : entries.slice(-PREVIEW_LINES)).reverse()
    const hidden = entries.length - shown.length
    const toggle = () => setViewState(prev => ({ expanded: !isExpanded(prev) }))

    return (
      <Box flexDirection="column">
        {agentId !== null && (
          <Text dimColor wrap="truncate">{`「${agentLabel(state, agentId)}」の行だけ（カードの選択を外すと全部）`}</Text>
        )}
        {entries.length === 0 ? (
          <Text dimColor>このエージェントの行はまだありません</Text>
        ) : (
          shown.map((entry, i) => row(ui, entry, lineText(entry, state, isFiltered), i))
        )}
        {entries.length > PREVIEW_LINES && (
          <Box flexDirection="row">
            <Button key={MORE_KEY} onPress={toggle}>
              {expanded ? '折りたたむ' : `古い ${hidden} 行も表示`}
            </Button>
          </Box>
        )}
      </Box>
    )
  },
}
