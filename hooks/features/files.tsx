// 変更ファイル（#3）：git status をステージ済み／未ステージ・未追跡に分け、増減行数を添える。
// このセッションで Claude（メイン・サブエージェントとも）が Edit / Write / MultiEdit / NotebookEdit で
// 成功させたファイルには印を付ける。tool.call の reducer はツールに渡されたパスを（区切りだけ揃えて）覚え、
// 描画のときにリポジトリのルートからの相対パスに直して git の行と突き合わせる。
import type { CockpitJson, CockpitRepo } from '../../types'
import type { CollectContext, Feature } from '../core/feature'
import { ROLE } from '../core/theme'
import type { RoleColor } from '../core/theme'

export const MAX_FILES_PER_GROUP = 20
export const STAGED_LABEL = 'ステージ済み（次のコミットに入る）'
export const UNSTAGED_LABEL = '未ステージ／未追跡'
export const EDIT_MARK = '✎'
export const EDIT_MARK_LEGEND = 'このセッションで Claude が編集したファイル'
/** 覚えておく編集済みパスの数（超えたら古いものから捨てる）。 */
export const MAX_EDITED_PATHS = 500

/** ファイルを書き換えるツールと、そのパスが入る引数。 */
const EDIT_TOOLS: Record<string, string> = {
  Edit: 'file_path',
  Write: 'file_path',
  MultiEdit: 'file_path',
  NotebookEdit: 'notebook_path',
}

/** reduce で組み立てる値：編集したファイルのパス（normalizePath 済み。古い順）。 */
export type FilesLocal = { edited: string[] }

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

// ---- 編集の印 ----

/** Windows 形式の絶対パス（C:/... や //server/...）か。区切りは normalizePath で / に揃えたあとに見る。 */
function isWindowsPath(path: string): boolean {
  return /^[A-Za-z]:\//.test(path) || path.startsWith('//')
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:\//.test(path)
}

/** 区切りを / に揃え、重複した / と . / .. を畳み、末尾の / を落とす。 */
export function normalizePath(raw: string): string {
  const path = raw.replace(/\\/g, '/')
  const unc = path.startsWith('//')
  const drive = /^[A-Za-z]:\//.exec(path)?.[0] ?? ''
  const absolute = unc || drive !== '' || path.startsWith('/')
  const rest = path.slice(drive.length)
  const parts: string[] = []
  for (const part of rest.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop()
      else if (!absolute) parts.push(part)
      continue
    }
    parts.push(part)
  }
  const joined = parts.join('/')
  if (unc) return `//${joined}`
  if (drive !== '') return `${drive.slice(0, 2)}/${joined}`

  return absolute ? `/${joined}` : joined
}

/**
 * 覚えたパスをリポジトリのルートからの相対パスにする（ルートの外なら null）。
 * 相対パスはリポジトリのルートからのものとみなす。Windows 形式なら大文字小文字を区別しないので小文字にする。
 */
export function repoRelative(root: string, path: string): string | null {
  const base = normalizePath(root)
  const windows = isWindowsPath(base) || isWindowsPath(path)
  const fold = (text: string) => (windows ? text.toLowerCase() : text)
  if (!isAbsolutePath(path)) return path === '' || path.startsWith('../') || path === '..' ? null : fold(path)
  const prefix = base.endsWith('/') ? base : `${base}/`
  if (!fold(path).startsWith(fold(prefix))) return null
  const rel = path.slice(prefix.length)

  return rel === '' ? null : fold(rel)
}

function toFilesLocal(prev: CockpitJson | undefined): FilesLocal {
  if (typeof prev === 'object' && prev !== null && !Array.isArray(prev)) {
    const edited = (prev as { edited?: unknown }).edited
    if (Array.isArray(edited)) return { edited: edited.filter((item): item is string => typeof item === 'string') }
  }

  return { edited: [] }
}

/** 編集したファイルのうち、git の行と突き合わせる鍵（リポジトリ相対。Windows 形式なら小文字）。 */
function editedKeys(local: CockpitJson | undefined, repo: CockpitRepo): { keys: Set<string>; fold: boolean } {
  const keys = new Set<string>()
  if (repo.kind !== 'github') return { keys, fold: false }
  const fold = isWindowsPath(normalizePath(repo.root))
  for (const path of toFilesLocal(local).edited) {
    const rel = repoRelative(repo.root, path)
    if (rel !== null) keys.add(rel)
  }

  return { keys, fold }
}

const reduce: Feature['reduce'] = {
  'tool.call': (prev, e) => {
    if (e.outcome !== 'ok') return undefined
    const field = EDIT_TOOLS[e.tool]
    if (field === undefined) return undefined
    if (typeof e.input !== 'object' || e.input === null || Array.isArray(e.input)) return undefined
    const raw = (e.input as Record<string, CockpitJson>)[field]
    if (typeof raw !== 'string' || raw === '') return undefined
    const path = normalizePath(raw)
    if (path === '') return undefined
    const { edited } = toFilesLocal(prev)
    // 同じパスは最新の位置に移す（上限を超えたら古いものから捨てる）。
    if (edited[edited.length - 1] === path) return undefined
    const next = [...edited.filter(item => item !== path), path].slice(-MAX_EDITED_PATHS)

    return { edited: next }
  },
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

export const STATUS_COLOR: Record<string, RoleColor> = {
  M: ROLE.attention,
  A: ROLE.ok,
  D: ROLE.fail,
  R: ROLE.info,
  C: ROLE.info,
  '??': ROLE.subtle,
}

export const filesFeature: Feature = {
  id: 'files',
  title: 'FILES',
  scope: 'repo',
  collect,
  reduce,
  render(ui, { data, local }, view) {
    const { Box, Text } = ui
    if (!isFilesData(data) || (data.staged.length === 0 && data.unstaged.length === 0)) return null

    const { keys, fold } = editedKeys(local, view.snapshot.repo)
    const isEdited = (entry: FileEntry) => keys.has(fold ? entry.path.toLowerCase() : entry.path)
    const visible = [...data.staged.slice(0, MAX_FILES_PER_GROUP), ...data.unstaged.slice(0, MAX_FILES_PER_GROUP)]
    // 印が 1 つでも見えるときだけ、印の列と凡例を出す。
    const hasMark = visible.some(isEdited)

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
                <Text color={STATUS_COLOR[entry.status] ?? ROLE.fail}>{entry.status}</Text>
              </Box>
              {hasMark && (
                <Box flexShrink={0} width={1}>
                  {isEdited(entry) && <Text color={ROLE.accent}>{EDIT_MARK}</Text>}
                </Box>
              )}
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
                  <Text color={ROLE.ok}>{`+${entry.added}`}</Text>
                </Box>
              )}
              {entry.deleted !== null && (
                <Box flexShrink={0}>
                  <Text color={ROLE.fail}>{`-${entry.deleted}`}</Text>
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
        {hasMark && (
          <Box flexDirection="row" gap={1}>
            <Text color={ROLE.accent}>{EDIT_MARK}</Text>
            <Text dimColor wrap="truncate">
              {EDIT_MARK_LEGEND}
            </Text>
          </Box>
        )}
      </Box>
    )
  },
}
