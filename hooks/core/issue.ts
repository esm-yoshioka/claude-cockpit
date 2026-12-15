// 対応中の issue 番号（#6）：プロンプトからの検出と、「リポジトリ + ブランチ」ごとの保存（$.store）。
import type { EngineInterface, PromptOrigin } from 'claude-code'

import type { CockpitRepo } from '../../types'
import { detectRepo } from './repo'
import { run } from './run'

// 先頭か、英数字・_・& 以外の文字の直後の "#数字"。&#123;（HTML 実体参照）や C#1 は拾わない。
// \w は ASCII だけなので「対応#12」の #12 は拾う。
const ISSUE_REF = /(?:^|[^\w&])#(\d{1,9})\b/g

/**
 * 本文の "#123" を探す。番号が 1 つだけ（同じ番号の繰り返しは可）のときだけ返し、無いか複数なら null。
 * 「#7・#8・#9 を閉じて」のように複数の issue に触れる指示で、対応中の issue が切り替わらないようにする。
 */
export function findIssueNumber(text: string): number | null {
  const numbers = new Set<number>()
  for (const match of text.matchAll(ISSUE_REF)) {
    const number = Number(match[1])
    if (number > 0) numbers.add(number)
  }

  return numbers.size === 1 ? [...numbers][0]! : null
}

/** `/cockpit issue` の引数（"42" / "#42"）。正の整数でなければ null。 */
export function parseIssueArg(arg: string): number | null {
  const match = /^#?(\d{1,9})$/.exec(arg.trim())
  if (!match) return null
  const number = Number(match[1])

  return number > 0 ? number : null
}

// 人が書いたプロンプト以外（バックグラウンドタスクの通知・スケジュール実行・他エージェントからの伝言）は見ない。
const IGNORED_ORIGINS = new Set<PromptOrigin['kind']>(['task-notification', 'scheduled-trigger', 'peer'])

export function isPersonPrompt(e: { command?: unknown; isMeta?: true; origin?: PromptOrigin }): boolean {
  if (e.command !== undefined || e.isMeta === true) return false

  return e.origin === undefined || !IGNORED_ORIGINS.has(e.origin.kind)
}

/** $.store のキー。git の ref 名と GitHub の owner/name には ":" が入らないので区切りに使う。 */
export function storeKey(slug: string, branch: string): string {
  return `active-issue:${slug.toLowerCase()}:${branch}`
}

async function currentBranch($: EngineInterface): Promise<string | null> {
  const result = await run($, ['git', 'branch', '--show-current'], { timeoutMs: 5_000 })
  if (!result.ok) return null
  const branch = result.stdout.trim()

  return branch.length > 0 ? branch : null
}

export type IssueScope =
  | { kind: 'ok'; slug: string; branch: string }
  | { kind: 'not-github' }
  /** detached HEAD など、ブランチが無い（保存も読み出しもしない）。 */
  | { kind: 'no-branch' }

export async function detectIssueScope($: EngineInterface): Promise<IssueScope> {
  const repo = await detectRepo($)
  if (repo.kind !== 'github') return { kind: 'not-github' }

  return scopeOf($, repo.slug)
}

async function scopeOf($: EngineInterface, slug: string): Promise<IssueScope> {
  const branch = await currentBranch($)

  return branch === null ? { kind: 'no-branch' } : { kind: 'ok', slug, branch }
}

export async function loadActiveIssue($: EngineInterface, slug: string, branch: string): Promise<number | null> {
  const value = await $.store.get(storeKey(slug, branch))

  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

/** number が null なら解除。値が変わったときだけ true。 */
export async function saveActiveIssue(
  $: EngineInterface,
  slug: string,
  branch: string,
  number: number | null,
): Promise<boolean> {
  const before = await loadActiveIssue($, slug, branch)
  if (before === number) return false
  if (number === null) await $.store.delete(storeKey(slug, branch))
  else await $.store.set(storeKey(slug, branch), number)

  return true
}

/** 取得（refresh）用。読めなければ「対応中の issue なし」として扱う。 */
export async function readActiveIssue($: EngineInterface, repo: CockpitRepo): Promise<number | null> {
  if (repo.kind !== 'github') return null
  try {
    const scope = await scopeOf($, repo.slug)

    return scope.kind === 'ok' ? await loadActiveIssue($, scope.slug, scope.branch) : null
  } catch {
    return null
  }
}
