// プロンプトの上に入るとき（inline）の要約表示（#25）。
//
// 全画面でないターミナル（メインスクリーンのレイアウト、または全画面で 110 桁未満）では、ペインは
// プロンプトの上に入る（Pane の props.placement が 'inline'）。そこでは全セクションを積まず、数行の要約にする。
//   見出し（リポジトリ・更新時刻・更新ボタン）は段の表示と同じものを pane.tsx が描き、その下に
//   ブランチと PR/CI → セッション → ターン → 権限チェック → 実行中のエージェント → 対応中の issue → 案内 の順で 1 行ずつ。
//   中身の無い行（承認待ちも拒否も無い、実行中のエージェントが無い、など）は出さない。
//
// 要約の行は各 feature のデータ（collect の結果と reducer の状態）を読むだけで、feature 側は変えない。
// どの行も 1 行に切り詰める（全角は Text の truncate に任せる）。
//
// scasella/claude-flightdeck（MIT）の「狭い場所では要約に切り替える」考え方を参考にした。コードは流用していない。
import type { Color, ElementTable, RenderElement } from 'claude-code'

import type { CockpitFeatureState, CockpitJson, CockpitSnapshot } from '../../types'
import { INLINE_ROWS } from '../core/pane'
import type { SessionLive } from '../core/state'
import { ROLE, severest } from '../core/theme'
import type { RoleColor } from '../core/theme'
import type { AgentRecord } from '../features/agents'
import { branchStatus, DETACHED_TEXT } from '../features/branch'
import type { BranchInfo } from '../features/branch'
import type { IssueChecklist } from '../features/issue'
import type { PermissionsLocal } from '../features/permissions'
import { ciSummary, NO_PR_TEXT } from '../features/pr'
import type { PrData } from '../features/pr'
import { formatTokens, modeLabel } from '../features/session'
import type { SessionData } from '../features/session'
import { countsLine, errorCount, statusLine } from '../features/turn'
import type { TurnLocal } from '../features/turn'

/**
 * inline でもこの行数以上の高さがあれば、要約にせず段の表示（全セクション）にする。
 * 全画面でないターミナルの /cockpit full は「いちばん高い inline の席」になり placement は 'inline' のままなので、
 * 高さで見分ける（人がドラッグで高くしたときも全体を出す）。
 */
export const INLINE_FULL_MIN_ROWS = 20

/** 要約の最後の案内。 */
export const FULL_HINT_TEXT = '全部見るには /cockpit full'

/** 見出しと案内を除いて、要約に出す行の上限。 */
export const MAX_SUMMARY_LINES = INLINE_ROWS - 2

/** 要約の 1 行。色は行の中で一番重い状態（失敗は error、待ち・実行中は warning）。 */
export type SummaryLine = { key: string; text: string; color?: Color; dim?: boolean }

export type SummaryInput = {
  snapshot: CockpitSnapshot
  featureState: CockpitFeatureState
  live: SessionLive
  now: number
  /** 表示するセクションの id（設定 sections で選ばれ、今のリポジトリで出せるもの）。 */
  enabled: ReadonlySet<string>
}

/** この席では要約を出すか。inline で、全体を出すほどの高さが無いとき。 */
export function isInlineSummary(placement: string, bodyRows: number | undefined): boolean {
  return placement === 'inline' && (bodyRows === undefined || bodyRows < INLINE_FULL_MIN_ROWS)
}

type JsonRecord = { readonly [key: string]: CockpitJson }

function isRecord(value: CockpitJson | undefined): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 取得したセクションの値。未取得なら undefined、取得に失敗したら { error }。 */
function collected(snapshot: CockpitSnapshot, id: string): { data: CockpitJson } | { error: string } | undefined {
  const result = snapshot.sections[id]
  if (!result) return undefined

  return result.ok ? { data: result.data } : { error: result.error }
}

const SEP = ' · '

// ---- 各行 ----

/** 「feat/25-inline ↑1 · PR #12 open 承認済み · CI: 成功 5 / 失敗 1」。 */
export function branchLine(snapshot: CockpitSnapshot, enabled: ReadonlySet<string>): SummaryLine | null {
  const parts: string[] = []
  let color: RoleColor | undefined

  const raise = (next: RoleColor) => {
    color = severest(color, next)
  }

  const branch = enabled.has('branch') ? collected(snapshot, 'branch') : undefined
  if (branch && 'error' in branch) {
    parts.push('ブランチを取得できませんでした')
    raise(ROLE.fail)
  } else if (branch && isRecord(branch.data) && 'ahead' in branch.data) {
    const info = branch.data as unknown as BranchInfo
    const status = branchStatus(info)
    parts.push(info.branch === null ? DETACHED_TEXT : status ? `${info.branch} ${status.text}` : info.branch)
    if (info.branch === null || status?.color === ROLE.attention) raise(ROLE.attention)
  }

  const pr = enabled.has('pr') ? collected(snapshot, 'pr') : undefined
  if (pr && 'error' in pr) {
    parts.push('PR を取得できませんでした')
    raise(ROLE.fail)
  } else if (pr && isRecord(pr.data)) {
    const data = pr.data as unknown as PrData
    if (data.kind === 'none') {
      parts.push(NO_PR_TEXT)
    } else if (data.kind === 'pr') {
      const review = REVIEW_LABEL[data.review]
      parts.push(`PR #${data.number} ${data.state}${review ? ` ${review}` : ''}`)
      const ci = ciSummary(data.checks)
      if (ci !== null) parts.push(ci)
      if (data.checks.failure > 0 || data.review === 'CHANGES_REQUESTED') raise(ROLE.fail)
      else if (data.checks.pending > 0) raise(ROLE.running)
    }
  }

  return parts.length === 0 ? null : { key: 'branch', text: parts.join(SEP), color }
}

const REVIEW_LABEL: Record<string, string> = {
  APPROVED: '承認済み',
  CHANGES_REQUESTED: '修正依頼',
  REVIEW_REQUIRED: 'レビュー待ち',
}

/** 利用制限は、警告の色になる 70% から出す（それまでは段の表示で見る）。 */
const LIMIT_WARNING = 70
const LIMIT_ERROR = 90

function levelColor(percent: number): RoleColor | undefined {
  if (percent >= LIMIT_ERROR) return ROLE.fail
  if (percent >= LIMIT_WARNING) return ROLE.attention

  return undefined
}

/** 「Opus 5.5 / effort high / mode オート · ctx 45%（165k / 367k）· 5h 72%」。 */
export function sessionLine(snapshot: CockpitSnapshot, live: SessionLive, enabled: ReadonlySet<string>): SummaryLine | null {
  if (!enabled.has('session')) return null
  const result = collected(snapshot, 'session')
  if (result && 'error' in result) return { key: 'session', text: 'セッションを取得できませんでした', color: ROLE.fail }
  const data = result && isRecord(result.data) && 'perModel' in result.data ? (result.data as unknown as SessionData) : null

  const head: string[] = []
  const effort = live.effort ?? data?.effortSetting ?? null
  if (data?.model) head.push(data.model)
  if (effort !== null) head.push(`effort ${effort}`)
  if (live.mode !== null) head.push(`mode ${modeLabel(live.mode)}`)

  const parts: string[] = head.length > 0 ? [head.join(' / ')] : []
  let color: RoleColor | undefined = live.mode === 'bypassPermissions' ? ROLE.attention : undefined
  const raise = (next: RoleColor | undefined) => {
    color = severest(color, next)
  }

  const context = data?.context
  if (context && context.tokens !== null) {
    const percent = (context.tokens / context.limit) * 100
    parts.push(`ctx ${Math.round(percent)}%（${formatTokens(context.tokens)} / ${formatTokens(context.limit)}）`)
    raise(levelColor(percent))
  }
  for (const limit of [data?.fiveHour, data?.sevenDay, ...(data?.perModel ?? [])]) {
    if (!limit || limit.percent < LIMIT_WARNING) continue
    parts.push(`${limit.label} ${Math.round(limit.percent)}%`)
    raise(levelColor(limit.percent))
  }

  return parts.length === 0 ? null : { key: 'session', text: parts.join(SEP), color }
}

function turnOf(value: CockpitJson | undefined): TurnLocal | null {
  return isRecord(value) && typeof value.turnId === 'string' ? (value as unknown as TurnLocal) : null
}

const TURN_COLOR = { answer: ROLE.ok, aborted: ROLE.attention, refusal: ROLE.attention, error: ROLE.fail } as const

/** 「ターン ● 実行中 · 1分2秒 · エージェント 2 · 編集 3 · エラー 0」。最初のターンまでは出さない。 */
export function turnLine(featureState: CockpitFeatureState, now: number, enabled: ReadonlySet<string>): SummaryLine | null {
  if (!enabled.has('turn')) return null
  const turn = turnOf(featureState.turn)
  if (turn === null) return null
  const color = errorCount(turn) > 0 ? ROLE.fail : turn.reason === null ? ROLE.running : TURN_COLOR[turn.reason]

  return { key: 'turn', text: `ターン ${statusLine(turn, now)}${SEP}${countsLine(turn)}`, color }
}

/** 「承認待ち 1 件 / 拒否 2 件 · 直近の拒否: Bash rm -rf build」。どちらも 0 件なら出さない。 */
export function permissionsLine(featureState: CockpitFeatureState, enabled: ReadonlySet<string>): SummaryLine | null {
  if (!enabled.has('permissions')) return null
  const value = featureState.permissions
  if (!isRecord(value) || !Array.isArray(value.pending) || typeof value.denied !== 'number') return null
  const state = value as unknown as PermissionsLocal
  const pending = state.pending.length
  if (pending === 0 && state.denied === 0) return null

  const last = state.recent.at(-1)
  const parts = [`承認待ち ${pending} 件 / 拒否 ${state.denied} 件`]
  if (last) parts.push(`直近の拒否: ${last.tool}${last.summary ? ` ${last.summary}` : ''}`)

  return { key: 'permissions', text: parts.join(SEP), color: pending > 0 ? ROLE.attention : undefined }
}

/** 「エージェント実行中 2: Explore 調査 · general-purpose 実装」。実行中のものが無ければ出さない。 */
export function agentsLine(featureState: CockpitFeatureState, enabled: ReadonlySet<string>): SummaryLine | null {
  if (!enabled.has('agents')) return null
  const value = featureState.agents
  if (!isRecord(value) || !Array.isArray(value.agents)) return null
  const running = (value.agents as unknown as AgentRecord[]).filter(agent => agent.status === 'running')
  if (running.length === 0) return null
  const names = running.map(agent => [agent.type, agent.description].filter(part => part.length > 0).join(' '))

  return { key: 'agents', text: `エージェント実行中 ${running.length}: ${names.join(SEP)}` }
}

/** 「#25 タイトル ☑ 2/5」。対応中の issue が無い・クローズ済みなら出さない（行を空けておく）。 */
export function issueLine(snapshot: CockpitSnapshot, enabled: ReadonlySet<string>): SummaryLine | null {
  if (!enabled.has('issue')) return null
  const result = collected(snapshot, 'issue')
  if (!result) return null
  if ('error' in result) return { key: 'issue', text: 'issue を取得できませんでした', color: ROLE.fail }
  const data = result.data
  if (!isRecord(data) || typeof data.number !== 'number') return null
  const head = `#${data.number}`

  switch (data.kind) {
    case 'detail': {
      if (data.state === 'closed') return null
      const checklist = data.checklist as unknown as IssueChecklist | null
      const progress = checklist ? ` ☑ ${checklist.done}/${checklist.total}` : ''

      return { key: 'issue', text: `${head} ${String(data.title)}${progress}` }
    }
    case 'not-found':
      return { key: 'issue', text: `${head} が見つかりません`, color: ROLE.attention }
    case 'error':
      return { key: 'issue', text: `${head} ${String(data.error)}`, color: ROLE.fail }
    default:
      return { key: 'issue', text: head }
  }
}

/**
 * 要約の行（見出しを除く）。上から ブランチと PR/CI → セッション → ターン → 権限チェック →
 * 実行中のエージェント → 対応中の issue、最後に /cockpit full の案内。中身の無い行は出さない。
 * 行が多いときは後ろ（issue 側）から削り、案内は残す。
 */
export function summaryLines(input: SummaryInput): SummaryLine[] {
  const { snapshot, featureState, live, now, enabled } = input
  const lines = [
    branchLine(snapshot, enabled),
    sessionLine(snapshot, live, enabled),
    turnLine(featureState, now, enabled),
    permissionsLine(featureState, enabled),
    agentsLine(featureState, enabled),
    issueLine(snapshot, enabled),
  ].filter((line): line is SummaryLine => line !== null)

  return [...lines.slice(0, MAX_SUMMARY_LINES), { key: 'hint', text: FULL_HINT_TEXT, dim: true }]
}

/**
 * 要約の行を描く。見出し（header）と、リポジトリ・gh の注意（repoLine / ghLine。無ければ null）は
 * 段の表示と同じものを pane.tsx から受け取る。行の間は空けない。
 */
export function renderSummary(
  ui: ElementTable,
  lines: readonly SummaryLine[],
  header: RenderElement,
  repoLine: RenderElement | null,
  ghLine: RenderElement | null,
): RenderElement {
  const { Box, Text } = ui

  return (
    <Box flexDirection="column">
      {header}
      {repoLine}
      {ghLine}
      {lines.map(line => (
        <Text key={line.key} color={line.color} dimColor={line.dim} wrap="truncate">
          {line.text}
        </Text>
      ))}
    </Box>
  )
}
