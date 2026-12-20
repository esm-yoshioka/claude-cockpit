// PR / CI（#5）：現在のブランチの PR と、その CI チェックの状況。
import type { ElementTable, RenderElement } from 'claude-code'

import type { CockpitJson } from '../../types'
import type { CollectContext, Feature } from '../core/feature'
import { ROLE } from '../core/theme'
import type { RoleColor } from '../core/theme'

const FIELDS = 'number,title,state,isDraft,reviewDecision,statusCheckRollup,url'
export const PR_VIEW_ARGV = ['gh', 'pr', 'view', '--json', FIELDS] as const

export const NO_PR_TEXT = 'PR なし'
export const NO_CHECKS_TEXT = 'CI: チェックなし'
/** 失敗したチェック名を出す上限（超えた分は「ほか N 件」）。 */
const MAX_FAILED_NAMES = 5

export type PrState = 'draft' | 'open' | 'merged' | 'closed'
export type CheckOutcome = 'success' | 'failure' | 'pending' | 'ignored'

/** collect が返す値。描画に要るものだけを持つ。 */
export type PrData =
  | { kind: 'none' }
  | {
      kind: 'pr'
      number: number
      title: string
      state: PrState
      /** gh の reviewDecision（APPROVED / CHANGES_REQUESTED / REVIEW_REQUIRED / ""）。 */
      review: string
      checks: { success: number; failure: number; pending: number; failed: string[] }
    }

// 現在のブランチに PR がないときの gh のメッセージ（`no pull requests found for branch "xyz"`）。
const NO_PR_PATTERN = /no (open )?pull requests? found/i

// CheckRun の conclusion のうち失敗として数えるもの。
const FAILED_CONCLUSIONS = new Set([
  'FAILURE',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE',
  'STALE',
])

/**
 * statusCheckRollup の 1 件を成功 / 失敗 / 実行中に分ける。
 * - CheckRun：COMPLETED 以外の status（QUEUED / IN_PROGRESS / WAITING など）は実行中。
 *   NEUTRAL は GitHub と同じく成功扱い。SKIPPED は実行されていないので数えない（ignored）。
 *   COMPLETED なのに conclusion が空・不明なものは、結果が確定していないとみて実行中。
 * - StatusContext：SUCCESS は成功、FAILURE / ERROR は失敗、PENDING / EXPECTED は実行中。
 */
export function classifyCheck(item: unknown): CheckOutcome {
  if (typeof item !== 'object' || item === null) return 'ignored'
  const check = item as Record<string, unknown>
  const typename = check.__typename

  if (typename === 'StatusContext' || (typename === undefined && 'context' in check)) {
    const state = String(check.state ?? '').toUpperCase()
    if (state === 'SUCCESS') return 'success'
    if (state === 'FAILURE' || state === 'ERROR') return 'failure'

    return 'pending'
  }

  const status = String(check.status ?? '').toUpperCase()
  if (status !== 'COMPLETED') return 'pending'
  const conclusion = String(check.conclusion ?? '').toUpperCase()
  if (conclusion === 'SUCCESS' || conclusion === 'NEUTRAL') return 'success'
  if (conclusion === 'SKIPPED') return 'ignored'
  if (FAILED_CONCLUSIONS.has(conclusion)) return 'failure'

  return 'pending'
}

function checkName(item: unknown): string {
  if (typeof item !== 'object' || item === null) return '(不明)'
  const check = item as Record<string, unknown>
  const name = check.name ?? check.context

  return typeof name === 'string' && name.length > 0 ? name : '(不明)'
}

/** gh pr view --json の出力を、描画に要る形に縮める。 */
export function toPrData(raw: unknown): PrData {
  if (typeof raw !== 'object' || raw === null) throw new Error('PR 情報を読み取れませんでした')
  const pr = raw as Record<string, unknown>

  const ghState = String(pr.state ?? '').toUpperCase()
  // draft は open より優先（merged / closed はそのまま）。
  const state: PrState =
    ghState === 'MERGED' ? 'merged' : ghState === 'CLOSED' ? 'closed' : pr.isDraft === true ? 'draft' : 'open'

  const checks = { success: 0, failure: 0, pending: 0, failed: [] as string[] }
  const rollup: unknown[] = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup : []
  for (const item of rollup) {
    const outcome = classifyCheck(item)
    if (outcome === 'ignored') continue
    checks[outcome] += 1
    if (outcome === 'failure') checks.failed.push(checkName(item))
  }

  return {
    kind: 'pr',
    number: typeof pr.number === 'number' ? pr.number : 0,
    title: typeof pr.title === 'string' ? pr.title : '',
    state,
    review: typeof pr.reviewDecision === 'string' ? pr.reviewDecision : '',
    checks,
  }
}

async function collect(ctx: CollectContext): Promise<CockpitJson> {
  const result = await ctx.run(PR_VIEW_ARGV)
  if (!result.ok) {
    // 現在のブランチに PR がないのはエラーではない。
    if (result.exitCode !== null && NO_PR_PATTERN.test(result.stderr)) return { kind: 'none' } satisfies PrData
    throw new Error(result.error)
  }

  let raw: unknown
  try {
    raw = JSON.parse(result.stdout)
  } catch {
    throw new Error('PR 情報を読み取れませんでした')
  }

  return toPrData(raw)
}

const STATE_COLOR = { draft: ROLE.subtle, open: ROLE.ok, merged: ROLE.closed, closed: ROLE.fail } as const

const REVIEW_LABEL: Record<string, { text: string; color: RoleColor }> = {
  APPROVED: { text: '承認済み', color: ROLE.ok },
  CHANGES_REQUESTED: { text: '修正依頼', color: ROLE.fail },
  REVIEW_REQUIRED: { text: 'レビュー待ち', color: ROLE.attention },
}

/** "CI: 成功 5 / 失敗 1 / 実行中 2"（0 件の区分は出さない）。チェックがなければ null。 */
export function ciSummary(checks: { success: number; failure: number; pending: number }): string | null {
  const parts = [
    checks.success > 0 ? `成功 ${checks.success}` : null,
    checks.failure > 0 ? `失敗 ${checks.failure}` : null,
    checks.pending > 0 ? `実行中 ${checks.pending}` : null,
  ].filter(part => part !== null)

  return parts.length > 0 ? `CI: ${parts.join(' / ')}` : null
}

function render(ui: ElementTable, data: CockpitJson | undefined): RenderElement | null {
  const { Box, Text } = ui
  // 未取得のあいだは出さない。
  if (data === undefined || data === null) return null
  const pr = data as PrData
  if (pr.kind === 'none') return <Text dimColor>{NO_PR_TEXT}</Text>

  const review = REVIEW_LABEL[pr.review]
  const { checks } = pr
  const summary = ciSummary(checks)
  // 失敗があれば赤、実行中があれば黄、すべて成功なら緑。
  const ciColor = checks.failure > 0 ? ROLE.fail : checks.pending > 0 ? ROLE.running : ROLE.ok
  const shownFailed = checks.failed.slice(0, MAX_FAILED_NAMES)
  const hiddenFailed = checks.failed.length - shownFailed.length

  return (
    <Box flexDirection="column">
      <Text wrap="truncate">{`#${pr.number} ${pr.title}`}</Text>
      <Box flexDirection="row" gap={1}>
        <Text color={STATE_COLOR[pr.state]}>{pr.state}</Text>
        {review && <Text color={review.color}>{review.text}</Text>}
      </Box>
      {summary === null ? (
        <Text dimColor>{NO_CHECKS_TEXT}</Text>
      ) : (
        <Text color={ciColor} wrap="truncate">
          {summary}
        </Text>
      )}
      {shownFailed.map((name, i) => (
        <Text key={`failed-${i}`} color={ROLE.fail} wrap="truncate">
          {`✗ ${name}`}
        </Text>
      ))}
      {hiddenFailed > 0 && <Text dimColor>{`ほか ${hiddenFailed} 件`}</Text>}
    </Box>
  )
}

export const prFeature: Feature = {
  id: 'pr',
  title: 'PR/CI',
  scope: 'repo',
  needsGh: true,
  collect,
  render: (ui, { data }) => render(ui, data),
}
