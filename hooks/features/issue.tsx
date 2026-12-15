// 対応中の issue（#6, #7）：番号と、gh issue view の内容（タイトル・状態・ラベル・担当者・本文・コメント・チェック項目の進捗）。
import { formatMarkdown } from '../core/markdown'
import type { ElementTable, RenderElement } from 'claude-code'

import type { CockpitJson } from '../../types'
import type { CollectContext, Feature, FeatureRenderInput } from '../core/feature'
import { fitter } from '../core/wrap'
import { formatDateTime } from '../core/format'

export const NO_ISSUE_TEXT = '対応中の issue なし'
export const NOT_FOUND_TEXT = 'issue が見つかりません'
export const READ_ERROR_TEXT = 'issue 情報を読み取れませんでした'

const FIELDS = 'number,title,state,labels,assignees,body,comments,url'
export function issueViewArgv(number: number): string[] {
  return ['gh', 'issue', 'view', String(number), '--json', FIELDS]
}

// $.state を小さく保つための上限（collect の時点で切る）。
/** 本文の最大文字数。 */
export const MAX_BODY_CHARS = 4_000
/** コメント 1 件の最大文字数。 */
export const MAX_COMMENT_CHARS = 2_000
/** 保存するコメントの件数（新しいものから）。 */
export const MAX_COMMENTS = 20
/** 未完了のチェック項目を保存する件数。 */
const MAX_UNCHECKED = 20
const MAX_ITEM_CHARS = 200

// 描画の目安。
/** 折りたたんだときに出す行数・文字数（これを超える本文・コメントは「長い」とみなす）。 */
const PREVIEW_LINES = 6
const PREVIEW_CHARS = 400
/** 折りたたんだときに出す行数（ターミナルでは折り返したあとの行）：本文とコメント。 */
export const BODY_ROWS = 4
export const COMMENT_ROWS = 3
/** 最初に出すコメントの件数（残りはボタンで開く）。 */
const SHOWN_COMMENTS = 3

export type IssueChecklist = { done: number; total: number; unchecked: string[] }

export type IssueComment = {
  /** 折りたたみの状態を覚えるための識別子（gh の id、無ければ投稿時刻と投稿者）。 */
  id: string
  author: string
  /** 投稿時刻（epoch ms）。読めなければ null。 */
  createdAt: number | null
  body: string
  /** MAX_COMMENT_CHARS で切ったとき true。 */
  isCut: boolean
}

export type IssueDetail = {
  kind: 'detail'
  number: number
  title: string
  state: 'open' | 'closed'
  labels: string[]
  assignees: string[]
  body: string
  /** MAX_BODY_CHARS で切ったとき true。 */
  isBodyCut: boolean
  url: string
  /** チェック項目（本文に無ければ null）。切る前の本文から数える。 */
  checklist: IssueChecklist | null
  /** 新しい順、最大 MAX_COMMENTS 件。 */
  comments: IssueComment[]
  /** コメントの総数。 */
  commentCount: number
}

/** collect の結果。 */
export type IssueData =
  | { number: null }
  /** gh が使えない（未ログインなど）ので番号だけ。 */
  | { kind: 'number'; number: number }
  | { kind: 'not-found'; number: number }
  /** gh が失敗した（番号は出したまま、このセクションにエラーを 1 行出す）。 */
  | { kind: 'error'; number: number; error: string }
  | IssueDetail

function isIssueData(data: CockpitJson | undefined): data is IssueData & CockpitJson {
  return typeof data === 'object' && data !== null && !Array.isArray(data) && 'number' in data
}

// ---- チェック項目 ----

// "- [ ] 項目" / "* [x] 項目" / "1. [X] 項目"（字下げ可）。
const TASK_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s+\[([ xX])\]\s+(\S.*)$/
// コードブロックの開始・終了（``` か ~~~、3 文字以上）。
const FENCE = /^\s{0,3}(`{3,}|~{3,})/

/**
 * 本文のチェック項目を数える。コードブロックと HTML コメント（issue テンプレートの説明など）の中は数えない。
 * 項目が 1 つも無ければ null。
 */
export function parseChecklist(body: string): IssueChecklist | null {
  let done = 0
  let total = 0
  const unchecked: string[] = []
  let fence: string | null = null
  let inComment = false

  for (const rawLine of body.split(/\r?\n/)) {
    if (fence !== null) {
      // 開いたのと同じ記号で、同じ長さ以上なら閉じる。
      const close = FENCE.exec(rawLine)
      if (close && close[1]![0] === fence[0] && close[1]!.length >= fence.length) fence = null
      continue
    }

    let line = rawLine
    if (inComment) {
      const end = line.indexOf('-->')
      if (end < 0) continue
      line = line.slice(end + 3)
      inComment = false
    } else {
      const open = FENCE.exec(line)
      if (open) {
        fence = open[1]!
        continue
      }
    }
    line = line.replace(/<!--[\s\S]*?-->/g, '')
    const commentStart = line.indexOf('<!--')
    if (commentStart >= 0) {
      line = line.slice(0, commentStart)
      inComment = true
    }

    const item = TASK_ITEM.exec(line)
    if (!item) continue
    total += 1
    if (item[1] === ' ') {
      if (unchecked.length < MAX_UNCHECKED) unchecked.push(cut(item[2]!.trim(), MAX_ITEM_CHARS).text)
    } else {
      done += 1
    }
  }

  return total > 0 ? { done, total, unchecked } : null
}

// ---- 取得 ----

// gh の「その番号の issue が無い」ときのメッセージ（`GraphQL: Could not resolve to an issue or pull request with the number of 999.`）。
const NOT_FOUND_PATTERN = /could not resolve to an? (issue|pull ?request)|\bnot found\b/i

function cut(text: string, max: number): { text: string; isCut: boolean } {
  return text.length > max ? { text: text.slice(0, max), isCut: true } : { text, isCut: false }
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function names(list: unknown, field: 'name' | 'login'): string[] {
  if (!Array.isArray(list)) return []

  return list
    .map(item => (typeof item === 'object' && item !== null ? str((item as Record<string, unknown>)[field]) : ''))
    .filter(name => name.length > 0)
}

function toComment(raw: unknown, index: number): IssueComment & { order: number } {
  const comment = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const author = typeof comment.author === 'object' && comment.author !== null ? (comment.author as Record<string, unknown>) : {}
  const parsed = Date.parse(str(comment.createdAt))
  const createdAt = Number.isNaN(parsed) ? null : parsed
  const login = str(author.login) || '(不明)'
  const body = cut(str(comment.body).replace(/\r\n/g, '\n').trim(), MAX_COMMENT_CHARS)

  return {
    id: str(comment.id) || `${createdAt ?? index}:${login}`,
    author: login,
    createdAt,
    body: body.text,
    isCut: body.isCut,
    order: index,
  }
}

/** gh issue view --json の出力を、描画に要る形に縮める。 */
export function toIssueDetail(raw: unknown, fallbackNumber: number): IssueDetail {
  if (typeof raw !== 'object' || raw === null) throw new Error(READ_ERROR_TEXT)
  const issue = raw as Record<string, unknown>

  const fullBody = str(issue.body).replace(/\r\n/g, '\n').trim()
  const body = cut(fullBody, MAX_BODY_CHARS)
  const rawComments: unknown[] = Array.isArray(issue.comments) ? issue.comments : []
  // gh は古い順。投稿時刻で新しい順に並べ（同時刻なら後ろのものを先に）、上限で切る。
  const comments = rawComments
    .map(toComment)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0) || b.order - a.order)
    .slice(0, MAX_COMMENTS)
    .map(({ order: _order, ...comment }) => comment)

  return {
    kind: 'detail',
    number: typeof issue.number === 'number' ? issue.number : fallbackNumber,
    title: str(issue.title),
    state: str(issue.state).toUpperCase() === 'CLOSED' ? 'closed' : 'open',
    labels: names(issue.labels, 'name'),
    assignees: names(issue.assignees, 'login'),
    body: body.text,
    isBodyCut: body.isCut,
    url: str(issue.url),
    checklist: parseChecklist(fullBody),
    comments,
    commentCount: rawComments.length,
  }
}

async function collect(ctx: CollectContext): Promise<CockpitJson> {
  const number = ctx.activeIssue
  if (number === null) return { number: null } satisfies IssueData
  // gh が使えなければ番号だけ（ログインの案内はペイン本体が出す）。
  if (ctx.gh !== 'ok') return { kind: 'number', number } satisfies IssueData

  const result = await ctx.run(issueViewArgv(number))
  if (!result.ok) {
    if (result.exitCode !== null && NOT_FOUND_PATTERN.test(result.stderr)) {
      return { kind: 'not-found', number } satisfies IssueData
    }

    // 例外にするとセクション全体がエラー 1 行になり番号（#6）まで消えるので、番号は残してエラーを添える。
    return { kind: 'error', number, error: result.error } satisfies IssueData
  }

  try {
    return toIssueDetail(JSON.parse(result.stdout), number)
  } catch {
    return { kind: 'error', number, error: READ_ERROR_TEXT } satisfies IssueData
  }
}

// ---- 描画 ----

/** 長い文章を先頭の数行に縮める。縮めたら isLong。 */
export function preview(text: string): { text: string; isLong: boolean } {
  const lines = text.split('\n')
  let shown = lines.slice(0, PREVIEW_LINES).join('\n')
  if (shown.length > PREVIEW_CHARS) shown = shown.slice(0, PREVIEW_CHARS)
  const isLong = shown.length < text.length

  return { text: isLong ? `${shown.trimEnd()}…` : text, isLong }
}

/** 表示上の状態：どの issue のものか + 開いている部分（'body' / 'comments' / 'comment:<id>'）。 */
type IssueView = { number: number; open: { [part: string]: boolean } }

function readView(viewState: CockpitJson | undefined, number: number): IssueView {
  if (typeof viewState === 'object' && viewState !== null && !Array.isArray(viewState)) {
    const view = viewState as { number?: unknown; open?: unknown }
    // 別の issue の状態は使わない。
    if (view.number === number && typeof view.open === 'object' && view.open !== null && !Array.isArray(view.open)) {
      return { number, open: view.open as { [part: string]: boolean } }
    }
  }

  return { number, open: {} }
}

/** クローズ済みのときに添えるタイトル。 */
const fitTitle = (title: string) => `（${title}）`

const STATE_LABEL = {
  open: { text: 'オープン', color: 'success' },
  closed: { text: 'クローズ', color: 'merged' },
} as const

/**
 * 1 つの区切り（本文・コメント）の文章。Markdown を簡単に整え、ターミナルでは列の幅で折り返してから、
 * maxRows 行を超えていれば先頭だけ出して折りたたみのボタンを付ける。
 */
function foldable(
  ui: ElementTable,
  options: {
    key: string
    text: string
    isOpen: boolean
    onToggle: () => void
    fit: (text: string) => string
    maxRows: number
  },
): RenderElement[] {
  const { Box, Text, Button } = ui
  const rows = formatMarkdown(options.text).flatMap(line =>
    options.fit(line.text).split('\n').map(text => ({ text, style: line.style })),
  )
  const isLong = rows.length > options.maxRows
  const shown = isLong && !options.isOpen ? rows.slice(0, options.maxRows) : rows
  const elements: RenderElement[] = shown.map((row, i) => (
    <Text
      key={`${options.key}-row-${i}`}
      bold={row.style === 'heading'}
      dimColor={row.style === 'code'}
      wrap="wrap"
    >
      {row.text === '' ? ' ' : row.text}
    </Text>
  ))
  if (isLong) {
    elements.push(
      <Box key={`${options.key}-more`} flexDirection="row">
        <Button key={options.key} onPress={options.onToggle}>
          {options.isOpen ? '折りたたむ' : `全文を表示（${rows.length} 行）`}
        </Button>
      </Box>,
    )
  }

  return elements
}

function renderDetail(
  ui: ElementTable,
  issue: IssueDetail,
  { viewState, setViewState }: Pick<FeatureRenderInput, 'viewState' | 'setViewState'>,
  fit: (text: string) => string,
): RenderElement {
  const { Box, Text, Button } = ui
  const view = readView(viewState, issue.number)
  const toggle = (part: string) => () =>
    setViewState(prev => {
      const current = readView(prev, issue.number)

      return { number: issue.number, open: { ...current.open, [part]: current.open[part] !== true } }
    })

  const state = STATE_LABEL[issue.state]
  const { checklist } = issue
  const hiddenUnchecked = checklist === null ? 0 : checklist.total - checklist.done - checklist.unchecked.length
  const showAll = view.open.comments === true
  const comments = showAll ? issue.comments : issue.comments.slice(0, SHOWN_COMMENTS)
  const hiddenComments = issue.comments.length - comments.length

  return (
    <Box flexDirection="column">
      <Text bold wrap="wrap">{fit(`#${issue.number} ${issue.title}`)}</Text>
      <Text color={state.color}>{state.text}</Text>
      {issue.labels.length > 0 && <Text wrap="truncate">{`ラベル: ${issue.labels.join(', ')}`}</Text>}
      {issue.assignees.length > 0 && <Text wrap="truncate">{`担当: ${issue.assignees.join(', ')}`}</Text>}

      {checklist !== null && (
        <Box flexDirection="column" marginTop={1}>
          <Text color={checklist.done === checklist.total ? 'success' : 'warning'}>
            {`${checklist.done}/${checklist.total} 完了`}
          </Text>
          {checklist.unchecked.map((item, i) => (
            <Text key={`unchecked-${i}`} wrap="truncate">{`☐ ${item}`}</Text>
          ))}
          {hiddenUnchecked > 0 && <Text dimColor>{`ほか ${hiddenUnchecked} 件`}</Text>}
        </Box>
      )}

      <Box flexDirection="column" marginTop={1}>
        {issue.body.length === 0 ? (
          <Text dimColor>本文なし</Text>
        ) : (
          foldable(ui, {
            fit,
            key: 'issue-body',
            maxRows: BODY_ROWS,
            text: issue.body,
            isOpen: view.open.body === true,
            onToggle: toggle('body'),
          })
        )}
        {issue.isBodyCut && view.open.body === true && (
          <Text dimColor wrap="truncate">{`（長いため途中まで。続きは ${issue.url || 'GitHub'}）`}</Text>
        )}
      </Box>

      <Box flexDirection="column" marginTop={1}>
        <Text bold>{issue.commentCount === 0 ? 'コメントなし' : `コメント ${issue.commentCount} 件`}</Text>
        {comments.map(comment => (
          <Box key={`comment-${comment.id}`} flexDirection="column" marginTop={1}>
            <Text dimColor wrap="truncate">
              {comment.createdAt === null ? comment.author : `${comment.author} · ${formatDateTime(comment.createdAt)}`}
            </Text>
            {foldable(ui, {
            fit,
              key: `issue-comment-${comment.id}`,
              maxRows: COMMENT_ROWS,
              text: comment.isCut ? `${comment.body}…` : comment.body,
              isOpen: view.open[`comment:${comment.id}`] === true,
              onToggle: toggle(`comment:${comment.id}`),
            })}
          </Box>
        ))}
        {(hiddenComments > 0 || (showAll && issue.comments.length > SHOWN_COMMENTS)) && (
          <Box flexDirection="row" marginTop={1}>
            <Button key="issue-comments" onPress={toggle('comments')}>
              {showAll ? `最新 ${SHOWN_COMMENTS} 件だけ表示` : `ほか ${hiddenComments} 件を表示`}
            </Button>
          </Box>
        )}
        {issue.commentCount > issue.comments.length && (
          <Text dimColor>{`（最新 ${issue.comments.length} 件まで。残りは GitHub で）`}</Text>
        )}
      </Box>
    </Box>
  )
}

export const issueFeature: Feature = {
  id: 'issue',
  title: '対応中の issue',
  scope: 'repo',
  collect,

  render(ui, { data, viewState, setViewState }, view) {
    const { Box, Text } = ui
    if (!isIssueData(data)) return null
    if (data.number === null) return <Text dimColor>{NO_ISSUE_TEXT}</Text>
    if ('kind' in data && data.kind === 'detail' && data.state === 'closed') {
      // クローズ済みの issue は対応中から外れたものとして扱い、本文やコメントは出さない。
      return (
        <Box flexDirection="column">
          <Text dimColor>{`${NO_ISSUE_TEXT}（#${data.number} はクローズ済み）`}</Text>
          <Text dimColor wrap="truncate">{fitTitle(data.title)}</Text>
        </Box>
      )
    }
    if ('kind' in data && data.kind === 'detail') return renderDetail(ui, data, { viewState, setViewState }, fitter(view.surface, view.columns))
    if ('kind' in data && data.kind === 'not-found') {
      return (
        <Box flexDirection="column">
          <Text bold>{`#${data.number}`}</Text>
          <Text color="warning">{NOT_FOUND_TEXT}</Text>
        </Box>
      )
    }
    if ('kind' in data && data.kind === 'error') {
      return (
        <Box flexDirection="column">
          <Text bold>{`#${data.number}`}</Text>
          <Text color="error" wrap="truncate">
            {data.error}
          </Text>
        </Box>
      )
    }

    return <Text bold>{`#${data.number}`}</Text>
  },
}
