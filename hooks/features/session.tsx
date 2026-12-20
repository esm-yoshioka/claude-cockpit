// セッション（#8）：モデル・effort・権限モード、コンテキストの使用量（自動圧縮の位置を 100%）、
// 利用制限（5 時間・7 日・モデル別の週間）。git リポジトリの外でも出す。
// リクエスト数・圧縮回数・コストは出さない。
import type { ElementTable, RenderElement, SessionUsage } from 'claude-code'

import type { CockpitJson } from '../../types'
import type { CollectContext, Feature, ViewContext } from '../core/feature'
import { formatDateTime } from '../core/format'
import { ROLE } from '../core/theme'
import type { RoleColor } from '../core/theme'
import { textWidth } from '../core/wrap'

/** 利用制限 1 つ分。resetsAt は epoch ms（不明なら null）。 */
export type SessionLimit = { label: string; percent: number; resetsAt: number | null }

/** collect の結果。$.state に置くので JSON だけで表す。 */
export type SessionData = {
  /** モデルの表示名（無ければ null）。 */
  model: string | null
  /** settings の effortLevel。ターンがまだ無く、実際の effort が分からないときに使う。 */
  effortSetting: string | null
  /**
   * コンテキストの使用量。limit は自動圧縮が始まるトークン数（basis: 'compact'）。
   * 自動圧縮の位置が分からないときはウィンドウの大きさ（basis: 'window'）。
   */
  context: { tokens: number | null; limit: number; basis: 'compact' | 'window' } | null
  fiveHour: SessionLimit | null
  sevenDay: SessionLimit | null
  /** モデル別の週間制限（seven_day_opus など）。取得できなければ空。 */
  perModel: SessionLimit[]
}

const FIVE_HOUR = 'five_hour'
const SEVEN_DAY = 'seven_day'
const PER_MODEL_PREFIX = 'seven_day_'

export const RESET_SUFFIX = 'リセット'

/** 権限モード（settings の綴り）の表示名。知らないものはそのまま出す。 */
const MODE_LABELS: Readonly<Record<string, string>> = {
  default: '通常',
  acceptEdits: '編集を自動承認',
  plan: 'プラン',
  bypassPermissions: '確認なし',
  dontAsk: '許可済みのみ',
  auto: 'オート',
}

export function modeLabel(mode: string): string {
  return MODE_LABELS[mode] ?? mode
}

/** "seven_day_opus" → "Opus"。 */
function perModelLabel(kind: string): string {
  const name = kind.slice(PER_MODEL_PREFIX.length).replace(/_/g, ' ')

  return name.charAt(0).toUpperCase() + name.slice(1)
}

function toLimit(label: string, limit: SessionUsage['rateLimits'][number]): SessionLimit | null {
  if (typeof limit.percentUsed !== 'number' || !Number.isFinite(limit.percentUsed)) return null
  const resetsAt = typeof limit.resetsAt === 'string' ? Date.parse(limit.resetsAt) : NaN

  return { label, percent: limit.percentUsed, resetsAt: Number.isFinite(resetsAt) ? resetsAt : null }
}

/** $.session.usage() の答えなどを、描画に要る形に縮める。 */
export function summarizeSession(
  usage: SessionUsage | null,
  model: string | null,
  effortSetting: unknown,
): SessionData {
  const breakdown = usage?.context.breakdown
  const label = breakdown?.modelLabel ?? model

  let context: SessionData['context'] = null
  if (usage) {
    const threshold = breakdown?.isAutoCompactEnabled ? breakdown.autoCompactThreshold : undefined
    const limit = threshold !== undefined && threshold > 0 ? threshold : usage.context.window
    const tokens = usage.context.tokens ?? breakdown?.totalTokens ?? null
    if (limit > 0) context = { tokens, limit, basis: limit === threshold ? 'compact' : 'window' }
  }

  const limits = usage?.rateLimits ?? []
  const find = (kind: string) => limits.find(limit => limit.kind === kind)
  const fiveHour = find(FIVE_HOUR)
  const sevenDay = find(SEVEN_DAY)
  const perModel = limits
    .filter(limit => limit.kind.startsWith(PER_MODEL_PREFIX) && limit.kind.length > PER_MODEL_PREFIX.length)
    .flatMap(limit => toLimit(perModelLabel(limit.kind), limit) ?? [])

  return {
    model: label !== null && label !== undefined && label.length > 0 ? label : null,
    effortSetting: typeof effortSetting === 'string' && effortSetting.length > 0 ? effortSetting : null,
    context,
    fiveHour: fiveHour ? toLimit('5h', fiveHour) : null,
    sevenDay: sevenDay ? toLimit('7d', sevenDay) : null,
    perModel,
  }
}

async function collect({ session }: CollectContext): Promise<CockpitJson> {
  // どれか 1 つが取れなくても、取れたものは出す。
  const [usage, model, effortSetting] = await Promise.all([
    session.usage().catch(() => null),
    session.model().catch(() => null),
    session.effortSetting().catch(() => null),
  ])

  return summarizeSession(usage, model, effortSetting)
}

function isSessionData(data: CockpitJson | undefined): data is SessionData {
  return typeof data === 'object' && data !== null && !Array.isArray(data) && 'perModel' in data
}

/** "■■■□□"。percent は 0〜100 に丸めて、width 個のうち何個塗るかを決める。 */
export function gaugeBar(percent: number, width: number): string {
  const filled = Math.min(width, Math.max(0, Math.round((percent / 100) * width)))

  return '■'.repeat(filled) + '□'.repeat(width - filled)
}

function gaugeColor(percent: number): RoleColor | undefined {
  if (percent >= 90) return ROLE.fail
  if (percent >= 70) return ROLE.attention

  return undefined
}

/** 12345 → "12k"、1234567 → "1.2M"。 */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  if (n >= 1_000) return `${Math.round(n / 1_000)}k`

  return String(n)
}

const LABEL_WIDTH = 4

function gauge(ui: ElementTable, key: string, label: string, percent: number | null, width: number) {
  const { Box, Text } = ui

  return (
    <Box key={key} flexDirection="row" gap={1} flexShrink={0}>
      <Box width={LABEL_WIDTH} flexShrink={0}>
        <Text>{label}</Text>
      </Box>
      <Text color={percent === null ? undefined : gaugeColor(percent)} dimColor={percent === null}>
        {gaugeBar(percent ?? 0, width)}
      </Text>
      <Text>{percent === null ? '—' : `${Math.round(percent)}%`}</Text>
    </Box>
  )
}

function limitRow(ui: ElementTable, key: string, limit: SessionLimit, width: number, beside: SessionLimit[]) {
  const { Box, Text } = ui

  return (
    <Box key={key} flexDirection="row" flexWrap="wrap" columnGap={2}>
      {gauge(ui, 'gauge', limit.label, limit.percent, width)}
      {limit.resetsAt !== null && (
        <Text dimColor wrap="truncate">
          {`${formatDateTime(limit.resetsAt)} ${RESET_SUFFIX}`}
        </Text>
      )}
      {beside.map(item => (
        <Box key={`model-${item.label}`} flexDirection="row" gap={1} flexShrink={0}>
          <Text>{item.label}</Text>
          <Text color={gaugeColor(item.percent)}>{gaugeBar(item.percent, 5)}</Text>
          <Text>{`${Math.round(item.percent)}%`}</Text>
        </Box>
      ))}
    </Box>
  )
}

/** ゲージ部分（"ctx ■■■■■ 91%"）の幅。 */
function gaugeWidth(barWidth: number): number {
  return LABEL_WIDTH + 1 + barWidth + 1 + 4
}

/** ゲージの横に置く「335k / 367k（自動圧縮まで）」。列に収まらなければ括弧書きを省く。 */
export function contextDetail(context: NonNullable<SessionData['context']>, barWidth: number, columns: number): string {
  const detail =
    context.tokens === null
      ? `— / ${formatTokens(context.limit)}`
      : `${formatTokens(context.tokens)} / ${formatTokens(context.limit)}`
  const full = context.basis === 'compact' ? `${detail}（自動圧縮まで）` : `${detail}（ウィンドウ）`

  return gaugeWidth(barWidth) + 2 + textWidth(full) <= columns ? full : detail
}

function contextRow(
  ui: ElementTable,
  context: NonNullable<SessionData['context']>,
  width: number,
  columns: number,
) {
  const { Box, Text } = ui
  const percent = context.tokens === null ? null : (context.tokens / context.limit) * 100

  return (
    <Box key="context" flexDirection="row" flexWrap="wrap" columnGap={2}>
      {gauge(ui, 'gauge', 'ctx', percent, width)}
      <Text dimColor wrap="truncate">
        {contextDetail(context, width, columns)}
      </Text>
    </Box>
  )
}

function renderSession(ui: ElementTable, data: SessionData | null, view: ViewContext): RenderElement | null {
  const { Box, Text } = ui
  const model = data?.model ?? null
  const effort = view.live.effort ?? data?.effortSetting ?? null
  const mode = view.live.mode
  const width = view.columns >= 50 ? 10 : 5

  const rows: RenderElement[] = []
  // 「モデル / effort / mode」の 1 行。区切りの「/」は項目の間だけに置く。
  const parts: RenderElement[] = []
  if (model !== null) {
    parts.push(
      <Box key="name" flexShrink={1}>
        <Text bold wrap="truncate">
          {model}
        </Text>
      </Box>,
    )
  }
  if (effort !== null) parts.push(<Text key="effort">{`effort ${effort}`}</Text>)
  if (mode !== null) {
    parts.push(
      <Text key="mode" color={mode === 'bypassPermissions' ? ROLE.attention : undefined}>{`mode ${modeLabel(mode)}`}</Text>,
    )
  }
  if (parts.length > 0) {
    rows.push(
      <Box key="model" flexDirection="row" flexWrap="wrap" columnGap={1}>
        {parts.flatMap((part, i) =>
          i === 0
            ? [part]
            : [
                <Text key={`sep-${i}`} dimColor>
                  /
                </Text>,
                part,
              ],
        )}
      </Box>,
    )
  }
  if (data?.context) rows.push(contextRow(ui, data.context, width, view.columns))
  if (data?.fiveHour) rows.push(limitRow(ui, 'five-hour', data.fiveHour, width, []))
  if (data?.sevenDay) rows.push(limitRow(ui, 'seven-day', data.sevenDay, width, data.perModel))
  else if (data && data.perModel.length > 0) {
    // 7 日制限が無くモデル別だけあるときは、モデル別を 1 行ずつ出す。
    data.perModel.forEach(item => rows.push(limitRow(ui, `model-${item.label}`, item, width, [])))
  }

  if (rows.length === 0) return null

  return <Box flexDirection="column">{rows}</Box>
}

export const sessionFeature: Feature = {
  id: 'session',
  title: 'SESSION',
  scope: 'session',
  collect,

  render(ui, { data }, view) {
    return renderSession(ui, isSessionData(data) ? data : null, view)
  },
}
