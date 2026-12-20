// このブランチのコミット（#4）：分岐元（origin のデフォルトブランチ）から積んだコミットを新しい順に並べ、
// 未 push のものに印を付ける。マージコミットは数えない（中身は取り込んだ側のコミットで見える）。範囲が空（デフォルトブランチ上など）ならセクションごと出さない。
import type { CockpitJson } from '../../types'
import type { CollectContext, Feature } from '../core/feature'
import { formatDateTime } from '../core/format'
import { ROLE } from '../core/theme'

/** 並べる件数（残りは「他 N 件」）。 */
export const COMMIT_LIMIT = 8
export const UNPUSHED_MARK = '↑'
export const BASE_UNKNOWN_ERROR =
  '分岐元のブランチを判定できません（git remote set-head origin -a で origin/HEAD を設定してください）'

const FALLBACK_BASES = ['origin/main', 'origin/master'] as const
const FIELD = '\x1f'
const RECORD = '\x1e'

/** 短縮ハッシュ・完全なハッシュ・コミット日時（unix 秒）・メッセージ 1 行目。 */
export const LOG_FORMAT = '--format=%h%x1f%H%x1f%ct%x1f%s%x1e'

export type CommitEntry = { hash: string; fullHash: string; time: number; subject: string }

export type CommitsData = {
  base: string
  total: number
  unpushedCount: number
  hasUpstream: boolean
  commits: { hash: string; subject: string; time: number; isUnpushed: boolean }[]
}

export function parseCommitLog(stdout: string): CommitEntry[] {
  return stdout.split(RECORD).flatMap(record => {
    const fields = record.replace(/^\r?\n/, '').split(FIELD)
    if (fields.length < 4) return []
    const [hash, fullHash, seconds, ...rest] = fields
    if (!hash || !fullHash || !seconds) return []
    const time = Number(seconds) * 1000
    if (!Number.isFinite(time)) return []

    return [{ hash, fullHash, time, subject: rest.join(FIELD).trim() }]
  })
}

/** origin のデフォルトブランチ。origin/HEAD が無ければ origin/main → origin/master の順に探す。 */
export async function resolveBase(run: CollectContext['run']): Promise<string> {
  const head = await run(['git', 'symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  if (head.ok && head.stdout.trim()) return head.stdout.trim()
  for (const ref of FALLBACK_BASES) {
    if ((await run(['git', 'rev-parse', '--verify', '--quiet', ref])).ok) return ref
  }
  throw new Error(BASE_UNKNOWN_ERROR)
}

async function collect({ run }: CollectContext): Promise<CockpitJson> {
  const base = await resolveBase(run)
  const range = `${base}..HEAD`
  const [log, count, upstream] = await Promise.all([
    run(['git', 'log', '--no-merges', range, '-n', String(COMMIT_LIMIT), LOG_FORMAT]),
    run(['git', 'rev-list', '--no-merges', '--count', range]),
    run(['git', 'rev-list', '--no-merges', '@{u}..HEAD']),
  ])
  if (!log.ok) throw new Error(log.error)
  if (!count.ok) throw new Error(count.error)

  const entries = parseCommitLog(log.stdout)
  const counted = Number.parseInt(count.stdout.trim(), 10)
  const total = Number.isFinite(counted) ? Math.max(counted, entries.length) : entries.length
  // upstream が無い（@{u} が解決できない）ときは全件を未 push とみなす。
  const hasUpstream = upstream.ok
  const unpushed = new Set(
    upstream.ok
      ? upstream.stdout
          .split(/\r?\n/)
          .map(line => line.trim())
          .filter(Boolean)
      : [],
  )
  const data: CommitsData = {
    base,
    total,
    hasUpstream,
    unpushedCount: hasUpstream ? Math.min(unpushed.size, total) : total,
    commits: entries.map(entry => ({
      hash: entry.hash,
      subject: entry.subject,
      time: entry.time,
      isUnpushed: !hasUpstream || unpushed.has(entry.fullHash),
    })),
  }

  return data
}

function isCommitsData(data: CockpitJson | undefined): data is CommitsData & CockpitJson {
  return (
    typeof data === 'object' &&
    data !== null &&
    !Array.isArray(data) &&
    Array.isArray((data as { commits?: unknown }).commits)
  )
}

export function summaryText(data: CommitsData): string {
  const unpushed = data.hasUpstream ? `未 push ${data.unpushedCount}` : '未 push・upstream なし'

  return `${data.base} から ${data.total} 件（${unpushed}）`
}

export const commitsFeature: Feature = {
  id: 'commits',
  title: 'COMMITS',
  scope: 'repo',
  collect,
  render(ui, { data }) {
    const { Box, Text } = ui
    if (!isCommitsData(data) || data.commits.length === 0) return null
    const rest = data.total - data.commits.length

    return (
      <Box flexDirection="column">
        <Text dimColor wrap="truncate">
          {summaryText(data)}
        </Text>
        {data.commits.map(commit => (
          <Box key={commit.hash} flexDirection="row" gap={1}>
            <Box flexShrink={0}>
              <Text color={ROLE.attention}>{commit.isUnpushed ? UNPUSHED_MARK : ' '}</Text>
            </Box>
            <Box flexShrink={0}>
              <Text dimColor>{commit.hash}</Text>
            </Box>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text wrap="truncate">{commit.subject}</Text>
            </Box>
            <Box flexShrink={0}>
              <Text dimColor>{formatDateTime(commit.time)}</Text>
            </Box>
          </Box>
        ))}
        {rest > 0 && <Text dimColor>{`他 ${rest} 件`}</Text>}
      </Box>
    )
  },
}
