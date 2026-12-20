// ワークツリー（#17）：git worktree の一覧と、それぞれの変更・未 push・そこで作業中のサブエージェント。
// 行を選ぶと、そのワークツリーの変更ファイルとコミットを開く。
//
//   collect     git worktree list --porcelain → ワークツリーごとに git -C <path> で status / diff / rev-list / log
//               （変更ファイルは files.tsx、コミットは commits.tsx の解析を使い回す）
//   vcs.isolate サブエージェント用のワークツリー（agentId → path）を記録する
//   agent.start / agent.usage / agent.end  そのエージェントのモデル・種類・状態を記録する
//               （agents セクションの状態は読めないので、ここでも小さく持つ）
import type { ElementTable, RenderElement } from 'claude-code'

import type { CockpitJson } from '../../types'
import type { CollectContext, Feature } from '../core/feature'
import { formatDateTime } from '../core/format'
import { ROLE } from '../core/theme'
import type { RoleColor } from '../core/theme'
import { shortModel, STATUS_LABEL } from './agents'
import type { AgentStatus } from './agents'
import { LOG_FORMAT, parseCommitLog, resolveBase, UNPUSHED_MARK } from './commits'
import { buildFiles, displayPath, parseNumstat, parseStatus, STAGED_LABEL, STATUS_COLOR, UNSTAGED_LABEL } from './files'
import type { FileEntry } from './files'

export const WORKTREES_TITLE = 'WORKTREES'
/** 詳しく調べるワークツリーの数（超えた分は「他 N 件」。このセッションのものとメインは必ず含める）。 */
export const MAX_WORKTREES = 10
/** 同時に調べるワークツリーの数（1 つにつき git を 5〜6 回実行する）。 */
const CONCURRENCY = 4
/** ワークツリーごとに覚えておく変更ファイルの数（ステージ済み + 未ステージ）。 */
export const MAX_FILES = 30
/** ワークツリーごとに覚えておくコミットの数。 */
export const MAX_COMMITS = 10
/** 1 行に出すサブエージェントの数。 */
const MAX_AGENTS_PER_ROW = 3
/** 覚えておくサブエージェントの数（超えたら終わったものから古い順に捨てる）。 */
const MAX_AGENTS = 30

export const DETACHED_LABEL = '(detached HEAD)'
export const NO_UPSTREAM = 'upstream なし'
export const MAIN_TAG = 'メイン'
export const CURRENT_TAG = 'このセッション'
export const CLOSE_KEY = 'worktrees:close'
export const rowKey = (path: string) => `worktree:${path}`

// ---- git worktree list --porcelain ----

export type WorktreeEntry = {
  path: string
  /** HEAD のコミット（完全なハッシュ）。無ければ null。 */
  head: string | null
  /** ブランチ名（refs/heads/ を除く）。detached なら null。 */
  branch: string | null
  detached: boolean
  bare: boolean
  /** locked なら理由（理由なしは ""）。locked でなければ null。 */
  locked: string | null
  /** prunable（フォルダが無いなど）なら理由。でなければ null。 */
  prunable: string | null
}

/**
 * `git worktree list --porcelain` を読む。1 件は空行で区切られた
 *   worktree <path> / HEAD <sha> / branch refs/heads/<name> | detached / bare / locked [理由] / prunable [理由]
 * 最初の 1 件がメインのワークツリー。
 */
export function parseWorktreeList(stdout: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = []
  let current: WorktreeEntry | null = null
  for (const raw of stdout.split(/\r?\n/)) {
    const line = raw.trimEnd()
    if (line.length === 0) {
      current = null
      continue
    }
    const space = line.indexOf(' ')
    const key = space < 0 ? line : line.slice(0, space)
    const value = space < 0 ? '' : line.slice(space + 1)
    if (key === 'worktree') {
      current = { path: value, head: null, branch: null, detached: false, bare: false, locked: null, prunable: null }
      entries.push(current)
      continue
    }
    if (current === null) continue
    if (key === 'HEAD') current.head = value || null
    else if (key === 'branch') current.branch = value.replace(/^refs\/heads\//, '')
    else if (key === 'detached') current.detached = true
    else if (key === 'bare') current.bare = true
    else if (key === 'locked') current.locked = value
    else if (key === 'prunable') current.prunable = value
  }

  return entries
}

/**
 * 比べるためのパス：\ を / に、末尾の / を除き、ドライブ文字のある（Windows の）パスは大文字小文字を無視する。
 * 表示には元の表記を使う。
 */
export function normalizePath(path: string): string {
  let text = path.trim().replace(/\\/g, '/')
  if (text.length > 1) text = text.replace(/\/+$/, '')
  if (/^[a-z]:(\/|$)/i.test(text)) text = text.toLowerCase()

  return text
}

// ---- 取得 ----

export type WorktreeCommit = { hash: string; subject: string; time: number; isUnpushed: boolean }

export type WorktreeRow = {
  path: string
  branch: string | null
  /** 短縮した HEAD（detached のときの表示用）。 */
  head: string | null
  detached: boolean
  locked: string | null
  prunable: string | null
  isMain: boolean
  isCurrent: boolean
  /** git の実行に失敗したときのエラー文（この行だけに出す）。 */
  error: string | null
  /** 調べなかった（prunable）か失敗したときは null。 */
  changes: { files: number; added: number; deleted: number } | null
  /** 未 push のコミット数。upstream が無ければ分岐元からの数（分岐元も分からなければ null）。 */
  unpushed: number | null
  hasUpstream: boolean
  /** 詳細用：変更ファイル（最大 MAX_FILES 件）。 */
  staged: FileEntry[]
  unstaged: FileEntry[]
  /** 詳細用：分岐元から積んだコミット（新しい順、最大 MAX_COMMITS 件）と、その総数。 */
  commits: WorktreeCommit[]
  commitTotal: number
}

export type WorktreesData = {
  /** 分岐元（origin のデフォルトブランチ）。分からなければ null。 */
  base: string | null
  /** 調べたワークツリー（表示順）。 */
  worktrees: WorktreeRow[]
  /** ワークツリーの総数（bare を除く）。 */
  total: number
}

type Run = CollectContext['run']

/** 上限を超えたら、このセッションのものとメインを残して先頭から選ぶ（順番は git のまま）。 */
function pick<T extends { isMain: boolean; isCurrent: boolean }>(items: T[], max: number): T[] {
  if (items.length <= max) return items
  const keep = new Set(items.filter(item => item.isCurrent || item.isMain).slice(0, max))
  for (const item of items) {
    if (keep.size >= max) break
    keep.add(item)
  }

  return items.filter(item => keep.has(item))
}

/** 同時に limit 件まで実行する Promise.all。 */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next++
      results[index] = await fn(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))

  return results
}

function capFiles(staged: FileEntry[], unstaged: FileEntry[]): { staged: FileEntry[]; unstaged: FileEntry[] } {
  const shownStaged = staged.slice(0, MAX_FILES)

  return { staged: shownStaged, unstaged: unstaged.slice(0, Math.max(0, MAX_FILES - shownStaged.length)) }
}

function sumLines(entries: FileEntry[]): { added: number; deleted: number } {
  return entries.reduce(
    (sum, entry) => ({ added: sum.added + (entry.added ?? 0), deleted: sum.deleted + (entry.deleted ?? 0) }),
    { added: 0, deleted: 0 },
  )
}

const toCount = (stdout: string): number | null => {
  const value = Number.parseInt(stdout.trim(), 10)

  return Number.isFinite(value) ? value : null
}

async function inspect(run: Run, base: string | null, row: WorktreeRow): Promise<WorktreeRow> {
  // prunable（フォルダが無いなど）は調べない。
  if (row.prunable !== null) return row
  const git = (...args: string[]) => run(['git', '-C', row.path, ...args])
  const range = base === null ? null : `${base}..HEAD`
  try {
    const [status, staged, unstaged, upstream, counted, log] = await Promise.all([
      git('status', '--porcelain=v1', '-z'),
      git('diff', '--cached', '--numstat', '-z'),
      git('diff', '--numstat', '-z'),
      git('rev-list', '@{u}..HEAD'),
      range === null ? null : git('rev-list', '--count', range),
      range === null ? null : git('log', range, '-n', String(MAX_COMMITS), LOG_FORMAT),
    ])
    const failed = [status, staged, unstaged, log].find(result => result !== null && !result.ok)
    if (failed && !failed.ok) return { ...row, error: failed.error }
    if (!status.ok || !staged.ok || !unstaged.ok) return row

    const statusEntries = parseStatus(status.stdout).filter(entry => entry.xy !== '!!')
    const files = buildFiles(statusEntries, parseNumstat(staged.stdout), parseNumstat(unstaged.stdout))
    const lines = sumLines([...files.staged, ...files.unstaged])
    const total = counted?.ok ? toCount(counted.stdout) : null
    // upstream が無い（@{u} が解決できない）ときは、分岐元から積んだ数を未 push とみなす（commits.tsx と同じ）。
    const hasUpstream = upstream.ok
    const unpushedHashes = new Set(
      upstream.ok
        ? upstream.stdout
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean)
        : [],
    )
    const entries = log?.ok ? parseCommitLog(log.stdout) : []

    return {
      ...row,
      changes: { files: statusEntries.length, ...lines },
      unpushed: hasUpstream ? unpushedHashes.size : total,
      hasUpstream,
      ...capFiles(files.staged, files.unstaged),
      commits: entries.map(entry => ({
        hash: entry.hash,
        subject: entry.subject,
        time: entry.time,
        isUnpushed: !hasUpstream || unpushedHashes.has(entry.fullHash),
      })),
      commitTotal: Math.max(total ?? 0, entries.length),
    }
  } catch (err) {
    return { ...row, error: err instanceof Error ? err.message : String(err) }
  }
}

async function collect({ run, repo }: CollectContext): Promise<CockpitJson> {
  const list = await run(['git', 'worktree', 'list', '--porcelain'])
  if (!list.ok) throw new Error(list.error)
  const parsed = parseWorktreeList(list.stdout)
  const mainPath = parsed[0]?.path ?? null
  const entries = parsed.filter(entry => !entry.bare)
  // ワークツリーが 1 つ（メインだけ）なら何も調べない（セクションも出さない）。
  if (entries.length < 2) return { base: null, worktrees: [], total: entries.length }

  const root = repo.kind === 'github' ? normalizePath(repo.root) : null
  const rows = entries.map(
    (entry): WorktreeRow => ({
      path: entry.path,
      branch: entry.branch,
      head: entry.head === null ? null : entry.head.slice(0, 7),
      detached: entry.detached,
      locked: entry.locked,
      prunable: entry.prunable,
      isMain: entry.path === mainPath,
      isCurrent: root !== null && normalizePath(entry.path) === root,
      error: null,
      changes: null,
      unpushed: null,
      hasUpstream: false,
      staged: [],
      unstaged: [],
      commits: [],
      commitTotal: 0,
    }),
  )
  // 分岐元はワークツリー間で共通（origin の参照は共有）なので 1 回だけ調べる。分からなくても続ける。
  const base = await resolveBase(run).catch(() => null)
  const worktrees = await mapLimit(pick(rows, MAX_WORKTREES), CONCURRENCY, row => inspect(run, base, row))
  const data: WorktreesData = { base, worktrees, total: entries.length }

  return data as unknown as CockpitJson
}

function isWorktreesData(data: CockpitJson | undefined): data is WorktreesData & CockpitJson {
  return (
    typeof data === 'object' &&
    data !== null &&
    !Array.isArray(data) &&
    Array.isArray((data as { worktrees?: unknown }).worktrees)
  )
}

// ---- reducer（サブエージェント → ワークツリー） ----

export type WorktreeAgent = {
  id: string
  /** vcs.isolate で作られたワークツリーのパス。まだ分からなければ null。 */
  path: string | null
  type: string
  description: string
  model: string
  status: AgentStatus
}

export type WorktreesLocal = { agents: WorktreeAgent[] }

function toLocal(prev: CockpitJson | undefined): WorktreesLocal {
  if (typeof prev === 'object' && prev !== null && !Array.isArray(prev)) {
    const agents = (prev as { agents?: unknown }).agents
    if (Array.isArray(agents)) return { agents: agents as WorktreeAgent[] }
  }

  return { agents: [] }
}

/** 多すぎたら、終わったものから古い順に捨てる。それでも多ければ古い順に捨てる。 */
function trim(agents: WorktreeAgent[]): WorktreeAgent[] {
  let excess = agents.length - MAX_AGENTS
  if (excess <= 0) return agents
  const kept = agents.filter(agent => {
    if (excess > 0 && agent.status !== 'running') {
      excess -= 1

      return false
    }

    return true
  })

  return kept.slice(-MAX_AGENTS)
}

/** agentId のエージェントを書き換える（無ければ create で作る。create が無ければ変更なし）。 */
function upsert(
  prev: CockpitJson | undefined,
  agentId: string,
  fn: (agent: WorktreeAgent) => WorktreeAgent,
  create?: () => WorktreeAgent,
): CockpitJson | undefined {
  const { agents } = toLocal(prev)
  const index = agents.findIndex(agent => agent.id === agentId)
  if (index < 0) {
    if (!create) return undefined

    return { agents: trim([...agents, fn(create())]) } as unknown as CockpitJson
  }
  const next = [...agents]
  next[index] = fn(next[index]!)

  return { agents: next } as unknown as CockpitJson
}

const blank = (id: string): WorktreeAgent => ({ id, path: null, type: '', description: '', model: '', status: 'running' })

const reduce: Feature['reduce'] = {
  // vcs.isolate と agent.start のどちらが先に届いてもよいように、どちらからでも作る。
  'vcs.isolate': (prev, e) => {
    if (e.for !== 'agent' || e.agentId === null || e.path === null) return undefined
    const path = e.path

    return upsert(prev, e.agentId, agent => ({ ...agent, path }), () => blank(e.agentId!))
  },
  'agent.start': (prev, e) =>
    upsert(
      prev,
      e.agentId,
      agent => ({ ...agent, type: e.subagentType, description: e.description, model: e.model, status: 'running' }),
      () => blank(e.agentId),
    ),
  'agent.usage': (prev, e) => (e.model === null ? undefined : upsert(prev, e.agentId, agent => ({ ...agent, model: e.model! }))),
  'agent.end': (prev, e) => upsert(prev, e.agentId, agent => ({ ...agent, status: e.ok ? 'done' : 'failed' })),
}

// ---- 描画 ----

type Ui = ElementTable

const STATUS_COLOR_OF_AGENT = { running: ROLE.running, done: ROLE.ok, failed: ROLE.fail } as const

export function branchLabel(row: Pick<WorktreeRow, 'branch' | 'head' | 'detached'>): string {
  if (row.branch !== null) return row.branch
  if (row.detached) return row.head === null ? DETACHED_LABEL : `${DETACHED_LABEL} ${row.head}`

  return row.head ?? '?'
}

/** "変更 3 +12 -4" / "変更なし"。 */
export function changesText(row: WorktreeRow): string | null {
  if (row.changes === null) return null
  if (row.changes.files === 0) return '変更なし'

  return `変更 ${row.changes.files} +${row.changes.added} -${row.changes.deleted}`
}

/** "未 push 2" / "未 push 2（upstream なし）" / "upstream なし"。 */
export function unpushedText(row: WorktreeRow): string | null {
  if (row.changes === null) return null
  if (row.hasUpstream) return `未 push ${row.unpushed ?? 0}`
  if (row.unpushed === null) return NO_UPSTREAM

  return `未 push ${row.unpushed}（${NO_UPSTREAM}）`
}

/** "🤖 Explore · haiku-4-5 · 実行中"。 */
export function agentText(agent: WorktreeAgent): string {
  return `🤖 ${agent.type || 'サブエージェント'} · ${shortModel(agent.model)} · ${STATUS_LABEL[agent.status]}`
}

function agentsAt(agents: WorktreeAgent[], path: string): WorktreeAgent[] {
  const key = normalizePath(path)
  const matched = agents.filter(agent => agent.path !== null && normalizePath(agent.path) === key)
  // 実行中を先に、それぞれ新しい順。
  const order = (agent: WorktreeAgent) => (agent.status === 'running' ? 0 : 1)

  return [...matched].reverse().sort((a, b) => order(a) - order(b))
}

function tag(ui: Ui, key: string, text: string, color?: RoleColor): RenderElement {
  const { Box, Text } = ui

  return (
    <Box key={key} flexShrink={0}>
      <Text color={color} dimColor={color === undefined}>{`[${text}]`}</Text>
    </Box>
  )
}

function row(ui: Ui, item: WorktreeRow, agents: WorktreeAgent[], isSelected: boolean, select: (path: string) => void): RenderElement {
  const { Box, Text, Button } = ui
  const stats = [changesText(item), unpushedText(item)].filter((text): text is string => text !== null)
  const shown = agents.slice(0, MAX_AGENTS_PER_ROW)
  const hidden = agents.length - shown.length

  return (
    <Button key={rowKey(item.path)} plain onPress={() => select(item.path)}>
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Box flexShrink={0}>
            <Text color={item.isCurrent ? ROLE.accent : undefined} dimColor={!item.isCurrent}>
              {item.isCurrent ? '●' : '○'}
            </Text>
          </Box>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Text bold={isSelected} color={isSelected ? ROLE.accent : undefined} wrap="truncate">
              {branchLabel(item)}
            </Text>
          </Box>
          {item.isMain && tag(ui, 'main', MAIN_TAG)}
          {item.isCurrent && tag(ui, 'current', CURRENT_TAG, ROLE.accent)}
          {item.locked !== null && tag(ui, 'locked', 'locked', ROLE.attention)}
          {item.prunable !== null && tag(ui, 'prunable', 'prunable', ROLE.fail)}
        </Box>
        <Box flexDirection="column" paddingLeft={2}>
          {item.error !== null ? (
            <Text color={ROLE.fail} wrap="truncate">
              {item.error}
            </Text>
          ) : stats.length > 0 ? (
            <Text dimColor wrap="truncate">
              {stats.join(' · ')}
            </Text>
          ) : null}
          {shown.map(agent => (
            <Text key={`agent:${agent.id}`} color={STATUS_COLOR_OF_AGENT[agent.status]} wrap="truncate">
              {agentText(agent)}
            </Text>
          ))}
          {hidden > 0 && <Text dimColor>{`ほか ${hidden} 件のサブエージェント`}</Text>}
        </Box>
      </Box>
    </Button>
  )
}

function fileLine(ui: Ui, key: string, entry: FileEntry): RenderElement {
  const { Box, Text } = ui

  return (
    <Box key={key} flexDirection="row" gap={1}>
      <Box flexShrink={0} width={2}>
        <Text color={STATUS_COLOR[entry.status] ?? ROLE.fail}>{entry.status}</Text>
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
          <Text color={ROLE.ok}>{`+${entry.added}`}</Text>
        </Box>
      )}
      {entry.deleted !== null && (
        <Box flexShrink={0}>
          <Text color={ROLE.fail}>{`-${entry.deleted}`}</Text>
        </Box>
      )}
    </Box>
  )
}

function detail(ui: Ui, item: WorktreeRow, base: string | null, agents: WorktreeAgent[], close: () => void): RenderElement {
  const { Box, Text, Button } = ui
  const fileCount = item.changes?.files ?? 0
  const shownFiles = item.staged.length + item.unstaged.length
  const restFiles = fileCount - shownFiles
  const restCommits = item.commitTotal - item.commits.length
  const group = (key: string, label: string, entries: FileEntry[]) =>
    entries.length === 0 ? null : (
      <Box key={key} flexDirection="column">
        <Text dimColor>{label}</Text>
        {entries.map(entry => fileLine(ui, `${key}:${entry.path}`, entry))}
      </Box>
    )

  return (
    <Box flexDirection="column" borderStyle="single" borderColor={ROLE.accent} paddingX={1}>
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Box flexShrink={1} minWidth={0}>
          <Text bold wrap="truncate">
            {branchLabel(item)}
          </Text>
        </Box>
        <Button key={CLOSE_KEY} onPress={close}>
          閉じる
        </Button>
      </Box>
      <Text dimColor wrap="truncate-middle">
        {item.path}
      </Text>
      {item.locked !== null && (
        <Text color={ROLE.attention} wrap="truncate">{`locked${item.locked ? `: ${item.locked}` : ''}`}</Text>
      )}
      {item.prunable !== null && (
        <Text color={ROLE.fail} wrap="truncate">{`prunable${item.prunable ? `: ${item.prunable}` : ''}`}</Text>
      )}
      {agents.map(agent => (
        <Text key={`detail-agent:${agent.id}`} color={STATUS_COLOR_OF_AGENT[agent.status]} wrap="truncate">
          {agent.description ? `${agentText(agent)} · ${agent.description}` : agentText(agent)}
        </Text>
      ))}
      {item.error !== null ? (
        <Text color={ROLE.fail} wrap="wrap">
          {item.error}
        </Text>
      ) : item.changes === null ? (
        <Text dimColor>調べていません</Text>
      ) : (
        <Box flexDirection="column" gap={1}>
          <Box flexDirection="column">
            <Text bold>{`変更ファイル（${fileCount} 件）`}</Text>
            {fileCount === 0 ? <Text dimColor>なし</Text> : null}
            {group('staged', STAGED_LABEL, item.staged)}
            {group('unstaged', UNSTAGED_LABEL, item.unstaged)}
            {restFiles > 0 && <Text dimColor>{`他 ${restFiles} 件`}</Text>}
          </Box>
          <Box flexDirection="column">
            <Text bold wrap="truncate">
              {base === null
                ? `コミット（分岐元が分からないため表示しません · ${unpushedText(item) ?? ''}）`
                : `コミット（${base} から ${item.commitTotal} 件 · ${unpushedText(item) ?? ''}）`}
            </Text>
            {base !== null && item.commits.length === 0 && <Text dimColor>なし</Text>}
            {item.commits.map(commit => (
              <Box key={`commit:${commit.hash}`} flexDirection="row" gap={1}>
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
            {restCommits > 0 && <Text dimColor>{`他 ${restCommits} 件`}</Text>}
          </Box>
        </Box>
      )}
    </Box>
  )
}

function selectedPath(viewState: CockpitJson | undefined): string | null {
  if (typeof viewState !== 'object' || viewState === null || Array.isArray(viewState)) return null
  const selected = (viewState as { selected?: unknown }).selected

  return typeof selected === 'string' ? selected : null
}

export const worktreesFeature: Feature = {
  id: 'worktrees',
  title: WORKTREES_TITLE,
  scope: 'repo',
  collect,
  reduce,
  render(ui, { data, local, viewState, setViewState }) {
    const { Box, Text } = ui
    // ワークツリーが 1 つ（メインだけ）ならセクションごと出さない。
    if (!isWorktreesData(data) || data.total < 2 || data.worktrees.length === 0) return null

    const { agents } = toLocal(local)
    const selected = selectedPath(viewState)
    const current = data.worktrees.find(item => item.path === selected) ?? null
    // 同じ行をもう一度選ぶと閉じる。
    const select = (path: string) => setViewState(prev => ({ selected: selectedPath(prev) === path ? null : path }))
    const close = () => setViewState(() => ({ selected: null }))
    const rest = data.total - data.worktrees.length

    return (
      <Box flexDirection="column">
        {data.worktrees.map(item => row(ui, item, agentsAt(agents, item.path), item === current, select))}
        {rest > 0 && <Text dimColor>{`他 ${rest} 件`}</Text>}
        {current && detail(ui, current, data.base, agentsAt(agents, current.path), close)}
      </Box>
    )
  },
}
