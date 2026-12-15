// 変更ファイル（#3）：git status をステージ済み／未ステージ・未追跡に分け、増減行数を添える。
// 「このセッションで Claude が編集した」印は、tool.call をつないだあとで足す（path はリポジトリ相対で持つ）。
import type { CockpitJson } from '../../types'
import type { CollectContext, Feature } from '../core/feature'

export const MAX_FILES_PER_GROUP = 20
export const STAGED_LABEL = 'ステージ済み（次のコミットに入る）'
export const UNSTAGED_LABEL = '未ステージ／未追跡'

export type StatusEntry = { xy: string; path: string; origPath: string | null }
export type LineCounts = { added: number; deleted: number } | 'binary'

export type FileEntry = {
  /** 表示する状態（M / A / D / R / ?? など。コンフリクトは XY のまま）。 */
  status: string
  /** リポジトリ相対のパス（リネームは新しい方）。 */
  path: string
  /** リネーム・コピー元。 */
  origPath: string | null
  added: number | null
  deleted: number | null
  binary: boolean
}

export type FilesData = { staged: FileEntry[]; unstaged: FileEntry[] }

/**
 * `git status --porcelain=v1 -z` を読む。
 * 1 件は "XY path\0"。リネーム・コピー（X か Y が R / C）は "XY new\0old\0"。パスは引用されない。
 */
export function parseStatus(stdout: string): StatusEntry[] {
  const tokens = stdout.split('\0')
  const entries: StatusEntry[] = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    if (token.length < 4) continue
    const xy = token.slice(0, 2)
    const path = token.slice(3)
    let origPath: string | null = null
    if (/[RC]/.test(xy)) {
      origPath = tokens[i + 1] ?? null
      i++
    }
    entries.push({ xy, path, origPath })
  }

  return entries
}

/**
 * `git diff [--cached] --numstat -z` を読む。キーは（リネームなら新しい）パス。
 *   通常  "add\tdel\tpath\0"
 *   改名  "add\tdel\t\0old\0new\0"
 *   バイナリ "-\t-\tpath\0"
 */
export function parseNumstat(stdout: string): Map<string, LineCounts> {
  const tokens = stdout.split('\0')
  const counts = new Map<string, LineCounts>()
  for (let i = 0; i < tokens.length; i++) {
    const match = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(tokens[i]!)
    if (!match) continue
    let path = match[3]!
    if (path === '') {
      path = tokens[i + 2] ?? ''
      i += 2
    }
    if (path === '') continue
    const value: LineCounts =
      match[1] === '-' || match[2] === '-' ? 'binary' : { added: Number(match[1]), deleted: Number(match[2]) }
    counts.set(path, value)
  }

  return counts
}

function isConflict(xy: string): boolean {
  return xy.includes('U') || xy === 'AA' || xy === 'DD'
}

function entryOf(status: string, entry: StatusEntry, counts: LineCounts | undefined): FileEntry {
  const binary = counts === 'binary'
  const lines = counts !== undefined && counts !== 'binary' ? counts : null

  return {
    status,
    path: entry.path,
    origPath: entry.origPath,
    added: lines?.added ?? null,
    deleted: lines?.deleted ?? null,
    binary,
  }
}

/** X（インデックス側）が空白でなければステージ済み、Y（作業ツリー側）が空白でなければ未ステージ。MM は両方に出る。 */
export function buildFiles(
  status: StatusEntry[],
  staged: Map<string, LineCounts>,
  unstaged: Map<string, LineCounts>,
): FilesData {
  const data: FilesData = { staged: [], unstaged: [] }
  for (const entry of status) {
    const { xy } = entry
    if (xy === '!!') continue
    if (xy === '??') {
      data.unstaged.push(entryOf('??', entry, undefined))
      continue
    }
    if (isConflict(xy)) {
      data.unstaged.push(entryOf(xy, entry, undefined))
      continue
    }
    const x = xy[0]!
    const y = xy[1]!
    if (x !== ' ') data.staged.push(entryOf(x, entry, staged.get(entry.path)))
    if (y !== ' ') data.unstaged.push(entryOf(y, entry, unstaged.get(entry.path)))
  }

  return data
}

export function displayPath(entry: FileEntry): string {
  return entry.origPath === null ? entry.path : `${entry.origPath} → ${entry.path}`
}

async function collect({ run }: CollectContext): Promise<CockpitJson> {
  const [status, staged, unstaged] = await Promise.all([
    run(['git', 'status', '--porcelain=v1', '-z']),
    run(['git', 'diff', '--cached', '--numstat', '-z']),
    run(['git', 'diff', '--numstat', '-z']),
  ])
  if (!status.ok) throw new Error(status.error)
  if (!staged.ok) throw new Error(staged.error)
  if (!unstaged.ok) throw new Error(unstaged.error)

  return buildFiles(parseStatus(status.stdout), parseNumstat(staged.stdout), parseNumstat(unstaged.stdout))
}

function isFilesData(data: CockpitJson | undefined): data is FilesData & CockpitJson {
  return (
    typeof data === 'object' &&
    data !== null &&
    !Array.isArray(data) &&
    Array.isArray((data as { staged?: unknown }).staged) &&
    Array.isArray((data as { unstaged?: unknown }).unstaged)
  )
}

export const STATUS_COLOR: Record<string, 'warning' | 'success' | 'error' | 'suggestion' | 'subtle'> = {
  M: 'warning',
  A: 'success',
  D: 'error',
  R: 'suggestion',
  C: 'suggestion',
  '??': 'subtle',
}

export const filesFeature: Feature = {
  id: 'files',
  title: '変更ファイル',
  scope: 'repo',
  collect,
  render(ui, { data }) {
    const { Box, Text } = ui
    if (!isFilesData(data) || (data.staged.length === 0 && data.unstaged.length === 0)) return null

    const group = (key: string, label: string, entries: FileEntry[]) => {
      if (entries.length === 0) return null
      const shown = entries.slice(0, MAX_FILES_PER_GROUP)
      const rest = entries.length - shown.length

      return (
        <Box key={key} flexDirection="column">
          <Text dimColor>{label}</Text>
          {shown.map(entry => (
            <Box key={`${key}:${entry.path}`} flexDirection="row" gap={1}>
              <Box flexShrink={0} width={2}>
                <Text color={STATUS_COLOR[entry.status] ?? 'error'}>{entry.status}</Text>
              </Box>
              <Box flexGrow={1} flexShrink={1} minWidth={0}>
                <Text wrap="truncate-middle">{displayPath(entry)}</Text>
              </Box>
              {entry.binary && (
                <Box flexShrink={0}>
                  <Text dimColor>bin</Text>
                </Box>
              )}
              {entry.added !== null && (
                <Box flexShrink={0}>
                  <Text color="success">{`+${entry.added}`}</Text>
                </Box>
              )}
              {entry.deleted !== null && (
                <Box flexShrink={0}>
                  <Text color="error">{`-${entry.deleted}`}</Text>
                </Box>
              )}
            </Box>
          ))}
          {rest > 0 && <Text dimColor>{`他 ${rest} 件`}</Text>}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        {group('staged', STAGED_LABEL, data.staged)}
        {group('unstaged', UNSTAGED_LABEL, data.unstaged)}
      </Box>
    )
  },
}
