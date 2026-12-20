// ブランチ（#2）：現在のブランチ名と、upstream との ahead/behind を 1 行で出す。
import type { CockpitJson } from '../../types'
import type { Feature } from '../core/feature'
import { ROLE } from '../core/theme'

export const DETACHED_TEXT = '(detached HEAD)'
export const IN_SYNC_TEXT = '最新'
export const NO_UPSTREAM_TEXT = 'upstream なし'
export const GONE_TEXT = 'upstream 削除済み'
export const NO_COMMITS_TEXT = 'コミットなし'

/** collect の結果。$.state に置くので JSON だけで表す。 */
export type BranchInfo = {
  /** ブランチ名。detached HEAD のときは null。 */
  branch: string | null
  /** upstream 名（例 "origin/main"）。設定がなければ null。 */
  upstream: string | null
  ahead: number
  behind: number
  /** upstream が設定されているが、リモートから消えている。 */
  isGone: boolean
  /** まだコミットがない（git init 直後）。 */
  isUnborn: boolean
}

/**
 * `git status --porcelain=v1 --branch` の 1 行目（"## ..."）を読む。
 *   ## main...origin/main [ahead 1, behind 2]
 *   ## main...origin/main [gone]
 *   ## main                      （upstream なし）
 *   ## HEAD (no branch)          （detached HEAD）
 *   ## No commits yet on main    （古い git では "Initial commit on main"）
 */
export function parseBranchHeader(line: string): BranchInfo {
  const info: BranchInfo = { branch: null, upstream: null, ahead: 0, behind: 0, isGone: false, isUnborn: false }
  let rest = line.replace(/^##\s*/, '').trim()

  const unborn = /^(?:No commits yet|Initial commit) on (.+)$/.exec(rest)
  if (unborn) {
    info.isUnborn = true
    rest = unborn[1]!
  }
  if (rest.startsWith('HEAD (no branch)')) return info

  // 末尾の [ahead N, behind M] / [gone]
  const bracket = /\s+\[([^\]]*)\]$/.exec(rest)
  if (bracket) {
    rest = rest.slice(0, bracket.index)
    const detail = bracket[1]!
    if (detail === 'gone') info.isGone = true
    info.ahead = Number(/ahead (\d+)/.exec(detail)?.[1] ?? 0)
    info.behind = Number(/behind (\d+)/.exec(detail)?.[1] ?? 0)
  }

  // ブランチ名に ".." は使えないので "..." で分けてよい。
  const dots = rest.indexOf('...')
  if (dots >= 0) {
    info.branch = rest.slice(0, dots)
    info.upstream = rest.slice(dots + 3)
  } else {
    info.branch = rest
  }

  return info
}

function isBranchInfo(data: CockpitJson | undefined): data is BranchInfo {
  return typeof data === 'object' && data !== null && !Array.isArray(data) && 'ahead' in data
}

type Status = { text: string; color?: typeof ROLE.attention | typeof ROLE.ok; dim?: boolean }

/** ブランチ名の右に出す短い状態。detached のときは出さない。 */
export function branchStatus(info: BranchInfo): Status | null {
  if (info.branch === null) return null
  if (info.isUnborn) return { text: NO_COMMITS_TEXT, dim: true }
  if (info.upstream === null) return { text: NO_UPSTREAM_TEXT, dim: true }
  if (info.isGone) return { text: GONE_TEXT, color: ROLE.attention }

  const arrows = [info.ahead > 0 ? `↑${info.ahead}` : '', info.behind > 0 ? `↓${info.behind}` : '']
    .filter(part => part.length > 0)
    .join(' ')
  if (arrows.length === 0) return { text: IN_SYNC_TEXT, color: ROLE.ok }

  return { text: arrows, color: ROLE.attention }
}

export const branchFeature: Feature = {
  id: 'branch',
  title: 'BRANCH',
  scope: 'repo',

  async collect(ctx) {
    const [current, status] = await Promise.all([
      ctx.run(['git', 'branch', '--show-current']),
      ctx.run(['git', 'status', '--porcelain=v1', '--branch']),
    ])
    if (!current.ok) throw new Error(current.error)
    if (!status.ok) throw new Error(status.error)

    const header = status.stdout.split(/\r?\n/).find(line => line.startsWith('##')) ?? ''
    const info = parseBranchHeader(header)
    // ブランチ名は --show-current を正とする（空なら detached HEAD）。
    const name = current.stdout.trim()
    info.branch = name.length > 0 ? name : null

    return info
  },

  render(ui, { data }) {
    const { Box, Text } = ui
    if (!isBranchInfo(data)) return null

    const status = branchStatus(data)

    // 長いブランチ名は名前の側を切り詰め、状態は常に見えるようにする。
    return (
      <Box flexDirection="row" gap={2}>
        <Box flexShrink={1}>
          {data.branch === null ? (
            <Text color={ROLE.attention} wrap="truncate">
              {DETACHED_TEXT}
            </Text>
          ) : (
            <Text bold wrap="truncate">
              {data.branch}
            </Text>
          )}
        </Box>
        {status && (
          <Box flexShrink={0}>
            <Text color={status.color} dimColor={status.dim} wrap="truncate">
              {status.text}
            </Text>
          </Box>
        )}
      </Box>
    )
  },
}
