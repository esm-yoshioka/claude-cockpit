// 権限チェック（#10）：承認待ち・拒否の件数と、直近の拒否。
//
// 値はすべてイベントから組み立てる（collect なし）。
//   tool.check     ask（実際の呼び出しのもの）を承認待ちにする。deny は拒否として数える
//   tool.call      承認待ちの呼び出しの結果が来たら承認待ちから外す。人が承認しなかった
//                  （結果が「拒否された」もの）なら拒否として数える
//   turn.complete  そのループ（メイン／サブエージェント）のターンが終わったら、残っている承認待ちを消す
//                  （中断などで tool.call が届かなかったものを残さない）
//
// $.tool.check の問い合わせなど toolUseId の無い判定は、エージェントのツール呼び出しではないので数えない。
// 実行しようとした内容と判定理由は、資格情報らしき文字列をマスクしてから $.state に載せる。
import type { ElementTable, RenderElement } from 'claude-code'

import type { CockpitJson } from '../../types'
import type { Feature } from '../core/feature'
import { summarizeToolInput } from './agents'

/** 拒否したもの：check は権限チェックの判定（設定のルール・モード・フック）、person は人が承認しなかったもの。 */
export type DenialBy = 'check' | 'person'

export type DenialRecord = {
  tool: string
  /** 実行しようとした内容の要約（マスク済み）。 */
  summary: string
  /** 判定理由（マスク済み）。無ければ ""。 */
  reason: string
  /** 判定した設定のルール（マスク済み）。無ければ null。 */
  rule: string | null
  by: DenialBy
  agentId: string | null
  at: number
}

export type PendingAsk = {
  toolUseId: string
  agentId: string | null
  tool: string
  /** 実行しようとした内容の要約（マスク済み）。人が承認しなかったときに拒否の記録に使う。 */
  summary: string
  /** 確認になった理由（マスク済み）。 */
  reason: string
  rule: string | null
}

export type PermissionsLocal = {
  /** 承認待ち（ask のあと tool.call がまだ来ていないもの。古い順）。 */
  pending: PendingAsk[]
  /** このセッションで拒否された数。 */
  denied: number
  /** 直近の拒否（古い順、最大 RECENT_DENIALS 件）。 */
  recent: DenialRecord[]
  /** 拒否として数えた呼び出しの id（同じ呼び出しを二重に数えないため。古い順に捨てる）。 */
  deniedIds: string[]
}

export const PERMISSIONS_TITLE = '権限チェック'
/** 表示する直近の拒否の数。 */
export const RECENT_DENIALS = 5
/** 覚えておく承認待ちの数（超えたら古いものから捨てる。普通は 1〜数件）。 */
const MAX_PENDING = 20
const MAX_DENIED_IDS = 50
const MAX_SUMMARY = 120
const MAX_REASON = 200

export const BY_LABEL: Record<DenialBy, string> = { check: '判定で拒否', person: '承認されず' }

// ---- 資格情報のマスク ----

/** マスクした部分の表記。 */
export const MASK = '***'

/** 値がまるごと秘密になるキー（JSON のキー・KEY=value の名前の末尾）。 */
const SECRET_NAME = String.raw`(?:password|passwd|passphrase|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?)`
/** この名前なら値の長さに関係なくマスクする（token などは 8 文字以上のときだけ）。 */
const ALWAYS_MASKED_NAME = /(?:password|passwd|passphrase|secret|credentials?)$/i

type Rule = { pattern: RegExp; replace: string | ((...groups: string[]) => string) }

/** 値（引用符つきでもよい）が、変数の参照（$TOKEN など）でなく、秘密として扱う長さか。 */
function looksSecret(name: string, raw: string): boolean {
  const value = raw.replace(/^["']|["']$/g, '')
  if (value.length === 0 || value === MASK || value.startsWith('$')) return false
  if (ALWAYS_MASKED_NAME.test(name)) return true

  return value.length >= 8 && !/^\d+$/.test(value)
}

function quoteLike(raw: string): string {
  const quote = raw.startsWith('"') ? '"' : raw.startsWith("'") ? "'" : ''

  return `${quote}${MASK}${quote}`
}

const MASK_RULES: readonly Rule[] = [
  // 秘密鍵（PEM）
  {
    pattern: /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    replace: (_m, kind) => `-----BEGIN ${kind}PRIVATE KEY-----${MASK}`,
  },
  // Authorization などのヘッダー（"Authorization": "..." の形も）：値をまるごと
  {
    pattern: /\b((?:proxy-)?authorization|x-api-key|x-auth-token|api-key|private-token|cookie|set-cookie)(["']?\s*[:=]\s*["']?)([^\r\n"'`]+)/gi,
    replace: (_m, name, sep) => `${name}${sep}${MASK}`,
  },
  // Bearer / Basic 認証
  { pattern: /\b([Bb]earer|Basic)(\s+)[A-Za-z0-9._~+/=-]{6,}/g, replace: (_m, scheme, space) => `${scheme}${space}${MASK}` },
  // URL の userinfo（https://user:pass@host → https://user:***@host、https://<長いトークン>@host）
  {
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/:@'"]+):([^\s/@'"]+)@/gi,
    replace: (_m, scheme, user) => `${scheme}${user}:${MASK}@`,
  },
  { pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@'"]{20,}@/gi, replace: (_m, scheme) => `${scheme}${MASK}@` },
  // curl -u user:pass / --user user:pass
  {
    pattern: /(\s-u\s*|--user[=\s]+)(["']?)([^\s:"']+):([^\s"']+)/g,
    replace: (_m, flag, quote, user) => `${flag}${quote}${user}:${MASK}`,
  },
  // --token xxx / --password=xxx / --api-key "xxx"（--with-token < file のような入力の指定は除く）
  {
    pattern: new RegExp(
      String.raw`(--?(?:[a-z0-9]+-)*(?:password|passwd|passphrase|secret|token|api-?key|apikey|access-key|private-key))(=|\s+)(?![-<>|])("[^"]*"|'[^']*'|[^\s"']+)`,
      'gi',
    ),
    replace: (m, flag, sep, value) => (looksSecret(flag, value) ? `${flag}${sep}${quoteLike(value)}` : m),
  },
  // KEY=value / "key": "value" / key: value（名前が password・token・api_key などで終わるもの）
  {
    pattern: new RegExp(String.raw`\b([A-Za-z0-9_.-]*?${SECRET_NAME})(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s"'&;,]+)`, 'gi'),
    replace: (m, name, sep, value) => (looksSecret(name, value) ? `${name}${sep}${quoteLike(value)}` : m),
  },
  // 形でわかるトークン（先頭の種類だけ残す）
  { pattern: /\b(gh[pousr]_)[A-Za-z0-9]{20,}/g, replace: `$1${MASK}` },
  { pattern: /\b(github_pat_)[A-Za-z0-9_]{20,}/g, replace: `$1${MASK}` },
  { pattern: /\b(glpat-)[A-Za-z0-9_-]{20,}/g, replace: `$1${MASK}` },
  { pattern: /\b(sk-)[A-Za-z0-9_-]{16,}/g, replace: `$1${MASK}` },
  { pattern: /\b([sr]k_(?:live|test)_)[A-Za-z0-9]{10,}/g, replace: `$1${MASK}` },
  { pattern: /\b(xox[abposr]-)[A-Za-z0-9-]{10,}/g, replace: `$1${MASK}` },
  { pattern: /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, replace: `$1${MASK}` },
  { pattern: /\b(AIza)[A-Za-z0-9_-]{30,}/g, replace: `$1${MASK}` },
  { pattern: /\b(npm_)[A-Za-z0-9]{30,}/g, replace: `$1${MASK}` },
  // JWT
  { pattern: /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, replace: `eyJ${MASK}` },
]

/** 資格情報らしき文字列（トークン・パスワード・API キーなど）を *** に置き換える（純関数）。 */
export function maskSecrets(text: string): string {
  let out = text
  for (const rule of MASK_RULES) {
    out =
      typeof rule.replace === 'string'
        ? out.replace(rule.pattern, rule.replace)
        : out.replace(rule.pattern, rule.replace as (substring: string, ...args: string[]) => string)
  }

  return out
}

const SECRET_KEY = new RegExp(`${SECRET_NAME}$|^(?:authorization|cookie|pass|pwd)$`, 'i')

/** JSON の値の中の文字列をすべてマスクする。キーが password・token などなら値をまるごと伏せる。 */
export function maskJson(value: CockpitJson): CockpitJson {
  if (typeof value === 'string') return maskSecrets(value)
  if (Array.isArray(value)) return value.map(maskJson)
  if (typeof value !== 'object' || value === null) return value
  const out: Record<string, CockpitJson> = {}
  for (const [key, item] of Object.entries(value as Record<string, CockpitJson>)) {
    out[key] = typeof item === 'string' && item.length > 0 && SECRET_KEY.test(key) ? MASK : maskJson(item)
  }

  return out
}

// ---- reducer ----

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** 実行しようとした内容の 1 行の要約（マスクしてから縮める）。 */
export function describeInput(input: CockpitJson): string {
  const masked = maskJson(input)
  const summary = summarizeToolInput(masked)
  if (summary.length > 0) return summary
  if (masked === null || (typeof masked === 'object' && Object.keys(masked).length === 0)) return ''

  return clip(JSON.stringify(masked).replace(/\s+/g, ' '), MAX_SUMMARY)
}

function maskText(text: string | null, max: number): string {
  return text === null ? '' : clip(maskSecrets(text).replace(/\s+/g, ' ').trim(), max)
}

/**
 * 人が承認しなかったときの結果か（tool.call の text から）。
 * ターミナルで「No」を選んだとき、誰にも聞けずに拒否されたとき（バックグラウンドのエージェントなど）、
 * 自動モードの判定で拒否されたときの文言。承認されて実行したツールのエラー（"Permission denied" など）は含めない。
 */
export function isRejection(outcome: string, text: string): boolean {
  if (outcome === 'denied') return true
  if (outcome !== 'error') return false

  return (
    /doesn't want to proceed with this tool use/i.test(text) ||
    /tool use was rejected/i.test(text) ||
    /^Permission to use .+ has been denied/i.test(text) ||
    /^Permission for this action has been denied/i.test(text)
  )
}

function toLocal(prev: CockpitJson | undefined): PermissionsLocal | null {
  if (typeof prev !== 'object' || prev === null || Array.isArray(prev)) return null
  const local = prev as Partial<PermissionsLocal>
  if (!Array.isArray(local.pending) || !Array.isArray(local.recent) || typeof local.denied !== 'number') return null

  return {
    pending: local.pending,
    denied: local.denied,
    recent: local.recent,
    deniedIds: Array.isArray(local.deniedIds) ? local.deniedIds : [],
  }
}

const EMPTY: PermissionsLocal = { pending: [], denied: 0, recent: [], deniedIds: [] }

function toJson(local: PermissionsLocal): CockpitJson {
  return local as unknown as CockpitJson
}

function addDenial(local: PermissionsLocal, toolUseId: string, record: DenialRecord): PermissionsLocal {
  return {
    pending: local.pending.filter(ask => ask.toolUseId !== toolUseId),
    denied: local.denied + 1,
    recent: [...local.recent, record].slice(-RECENT_DENIALS),
    deniedIds: [...local.deniedIds, toolUseId].slice(-MAX_DENIED_IDS),
  }
}

const reduce: Feature['reduce'] = {
  'tool.check': (prev, e, now) => {
    // allow と、toolUseId の無い問い合わせ（$.tool.check など）は数えない。
    if (e.decision === 'allow' || e.toolUseId === null) return undefined
    const local = toLocal(prev) ?? EMPTY
    if (local.deniedIds.includes(e.toolUseId)) return undefined
    const summary = describeInput(e.input)
    const reason = maskText(e.reason, MAX_REASON)
    const rule = e.rule === null ? null : maskText(e.rule, MAX_REASON)

    if (e.decision === 'deny') {
      return toJson(
        addDenial(local, e.toolUseId, { tool: e.tool, summary, reason, rule, by: 'check', agentId: e.agentId, at: now }),
      )
    }
    // ask：同じ呼び出しの 2 回目の判定（入力の書き換えのあとなど）は 1 件のまま。
    if (local.pending.some(ask => ask.toolUseId === e.toolUseId)) return undefined
    const ask: PendingAsk = { toolUseId: e.toolUseId, agentId: e.agentId, tool: e.tool, summary, reason, rule }

    return toJson({ ...local, pending: [...local.pending, ask].slice(-MAX_PENDING) })
  },
  'tool.call': (prev, e, now) => {
    const local = toLocal(prev)
    if (!local || e.toolUseId === null) return undefined
    const ask = local.pending.find(item => item.toolUseId === e.toolUseId)
    if (!ask) return undefined
    if (isRejection(e.outcome, e.text)) {
      return toJson(
        addDenial(local, ask.toolUseId, {
          tool: ask.tool,
          summary: ask.summary,
          reason: ask.reason,
          rule: ask.rule,
          by: 'person',
          agentId: ask.agentId,
          at: now,
        }),
      )
    }

    return toJson({ ...local, pending: local.pending.filter(item => item !== ask) })
  },
  'turn.complete': (prev, e) => {
    const local = toLocal(prev)
    if (!local) return undefined
    const agentId = e.agentId ?? null
    const pending = local.pending.filter(ask => ask.agentId !== agentId)
    if (pending.length === local.pending.length) return undefined

    return toJson({ ...local, pending })
  },
}

// ---- 描画 ----

function reasonLine(record: DenialRecord): string {
  const parts = [BY_LABEL[record.by]]
  if (record.rule) parts.push(`ルール ${record.rule}`)
  if (record.reason) parts.push(record.by === 'person' ? `確認の理由: ${record.reason}` : record.reason)

  return parts.join(' · ')
}

function denialRow(ui: ElementTable, record: DenialRecord, index: number): RenderElement {
  const { Box, Text } = ui

  return (
    <Box key={`denial-${index}`} flexDirection="column">
      <Box flexDirection="row" gap={2}>
        <Box flexShrink={0}>
          <Text color="error">{`✗ ${record.tool}`}</Text>
        </Box>
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text wrap="truncate">{record.summary || '（内容なし）'}</Text>
        </Box>
      </Box>
      <Text dimColor wrap="truncate">{`  ${reasonLine(record)}`}</Text>
    </Box>
  )
}

export const permissionsFeature: Feature = {
  id: 'permissions',
  title: PERMISSIONS_TITLE,
  scope: 'session',
  reduce,
  render(ui, { local }) {
    const { Box, Text } = ui
    const state = toLocal(local)
    // このセッションでまだ ask も deny も無ければ出さない（0 件 / 0 件 をずっと出しても意味がない）。
    if (!state) return null
    const pending = state.pending.length

    return (
      <Box flexDirection="column">
        <Box flexDirection="row">
          <Text color={pending > 0 ? 'warning' : undefined} bold={pending > 0}>{`承認待ち ${pending} 件`}</Text>
          <Text>{` / 拒否 ${state.denied} 件`}</Text>
        </Box>
        {state.recent.length > 0 && <Text dimColor>{`直近の拒否（${RECENT_DENIALS} 件まで、新しい順）`}</Text>}
        {[...state.recent].reverse().map((record, i) => denialRow(ui, record, i))}
      </Box>
    )
  },
}
