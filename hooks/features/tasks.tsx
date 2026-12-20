// 作業計画（#12）：Claude のタスクリストの要約（「3/7 完了・実行中: テスト追加」）と各タスクの状態。
//
// 値はすべて成功した tool.call から組み立てる（collect なし）。
//   TodoWrite   一覧をまるごと置き換える（引数 todos。全部終わってエンジンが空で保存したら消す）
//   TaskCreate  タスクを 1 件足す（id は結果の task.id）
//   TaskUpdate  1 件の題名・activeForm・状態を変える（status: deleted なら消す）
//   TaskList    結果の一覧で置き換える（activeForm はこれまでの値を引き継ぐ）
//   TaskGet     結果の 1 件で上書きする
//
// サブエージェントの扱い：
//   TodoWrite のリストはエージェントごとの手元のものなので、サブエージェント（agentId あり）の分は無視する
//   （メインの計画を上書きしないため。サブエージェントの様子は「サブエージェント」セクションに出る）。
//   Task 系のツールはセッションで 1 つの共有リストを書く（サブエージェントの TaskCreate / TaskUpdate も同じリスト）ので、
//   誰の呼び出しでも反映する。Agent ツールの結果の taskCalls は、同じ呼び出しが tool.call で届いているので読まない。
//
// イベントの値は core/events.ts で切り詰め済み（配列 100 件・文字列 4000 文字・合計 16000 文字）。
// 上限で読めなかった項目は「未着手・題名 …」として数え、一覧の下に省略があったことを出す。
import type { ElementTable, RenderElement } from 'claude-code'

import type { CockpitJson } from '../../types'
import type { CockpitToolCall, Feature } from '../core/feature'
import { ROLE } from '../core/theme'

export type TaskStatus = 'pending' | 'in_progress' | 'completed'

export type TaskItem = {
  /** Task 系ツールの id（TodoWrite の項目は null）。 */
  id: string | null
  /** 題名（TodoWrite の content、Task 系の subject）。 */
  content: string
  /** 実行中に出す進行形（「テストを追加中」など）。無ければ ""。 */
  activeForm: string
  status: TaskStatus
}

export type TasksLocal = {
  /** メインのループの TodoWrite の一覧。 */
  todos: TaskItem[]
  /** TodoWrite の一覧が記録の上限で切れていた（読めない項目・続きがあるかもしれない）。 */
  todosPartial: boolean
  /** Task 系ツールの共有リスト。 */
  tasks: TaskItem[]
  /** 表示する一覧（最後に書かれたほう）。 */
  shown: 'todos' | 'tasks'
}

export const TASKS_TITLE = 'PLAN'
export const STATUS_ICON: Record<TaskStatus, string> = { pending: '☐', in_progress: '▶', completed: '☑' }
export const PARTIAL_TEXT = '（記録の上限を超えた分は読めていません）'

/** 一覧に出す最大の件数（超えた分は「ほか N 件」）。 */
export const MAX_SHOWN = 10
/** 覚えておくタスクの数（core/events.ts の配列の上限と同じ）。 */
const MAX_STORED = 100
/** 覚えておく題名・進行形の長さ（文字数）。 */
const MAX_LABEL = 200
/** core/events.ts の配列の上限。この件数ちょうどなら切れているかもしれない。 */
const CAPPED_ITEMS = 100
const ELLIPSIS = '…'

const EMPTY: TasksLocal = { todos: [], todosPartial: false, tasks: [], shown: 'todos' }

// ---- 値の読み取り ----

type JsonRecord = { readonly [key: string]: CockpitJson }

function isRecord(value: CockpitJson | undefined): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}${ELLIPSIS}` : text
}

/** 1 行で出す文字列（空白を詰めて切る）。文字列でなければ null。 */
function label(value: CockpitJson | undefined): string | null {
  if (typeof value !== 'string') return null

  return clip(value.replace(/\s+/g, ' ').trim(), MAX_LABEL)
}

function taskId(value: CockpitJson | undefined): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'string' && value.trim().length > 0) return value.trim()

  return null
}

function toStatus(value: CockpitJson | undefined): TaskStatus | null {
  return value === 'pending' || value === 'in_progress' || value === 'completed' ? value : null
}

function toLocal(prev: CockpitJson | undefined): TasksLocal {
  if (!isRecord(prev)) return EMPTY
  const todos = Array.isArray(prev.todos) ? (prev.todos as unknown as TaskItem[]) : []
  const tasks = Array.isArray(prev.tasks) ? (prev.tasks as unknown as TaskItem[]) : []

  return {
    todos,
    todosPartial: prev.todosPartial === true,
    tasks,
    shown: prev.shown === 'tasks' ? 'tasks' : 'todos',
  }
}

function toJson(local: TasksLocal): CockpitJson {
  return local as unknown as CockpitJson
}

/**
 * TodoWrite の todos（または結果の newTodos）を読む。配列でなければ null。
 * 切り詰めで読めない項目は「未着手・題名 …」とし、partial を立てる。
 */
export function parseTodos(value: CockpitJson | undefined): { items: TaskItem[]; partial: boolean } | null {
  if (!Array.isArray(value)) return null
  let partial = value.length >= CAPPED_ITEMS
  const items: TaskItem[] = []
  for (const raw of value as readonly CockpitJson[]) {
    const todo: JsonRecord = isRecord(raw) ? raw : {}
    const content = label(todo.content)
    const status = toStatus(todo.status)
    if (content === null || content === ELLIPSIS || content.length === 0 || status === null) partial = true
    items.push({
      id: null,
      content: content || ELLIPSIS,
      activeForm: label(todo.activeForm) ?? '',
      status: status ?? 'pending',
    })
  }

  return { items, partial }
}

/** 多すぎたら、終わったものから古い順に捨てる。 */
function trim(items: TaskItem[]): TaskItem[] {
  let excess = items.length - MAX_STORED
  if (excess <= 0) return items
  const kept = items.filter(item => {
    if (excess > 0 && item.status === 'completed') {
      excess -= 1

      return false
    }

    return true
  })

  return kept.slice(-MAX_STORED)
}

/** id が同じものを置き換える（無ければ末尾に足す）。 */
function upsert(items: TaskItem[], item: TaskItem): TaskItem[] {
  const index = item.id === null ? -1 : items.findIndex(existing => existing.id === item.id)
  if (index < 0) return trim([...items, item])
  const next = [...items]
  next[index] = item

  return next
}

// ---- reducer ----

function onTodoWrite(local: TasksLocal, e: CockpitToolCall): TasksLocal | undefined {
  // サブエージェントの手元のリストはメインの計画ではない。
  if (e.agentId !== null) return undefined
  const saved = isRecord(e.result) ? e.result.newTodos : undefined
  // 全部終わるとエンジンは一覧を空にして保存する。そのときは消す（セクションも消える）。
  if (Array.isArray(saved) && saved.length === 0) return { ...local, todos: [], todosPartial: false, shown: 'todos' }
  // 結果は oldTodos と newTodos の 2 つを持つぶん切り詰められやすいので、引数を先に読む。
  const parsed = parseTodos(isRecord(e.input) ? e.input.todos : undefined) ?? parseTodos(saved)
  if (parsed === null) return undefined

  return { ...local, todos: parsed.items, todosPartial: parsed.partial, shown: 'todos' }
}

function createdId(e: CockpitToolCall): string | null {
  const task = isRecord(e.result) ? e.result.task : undefined
  const id = isRecord(task) ? taskId(task.id) : null
  if (id !== null) return id
  // 結果の記録が無いときは本文（"Task #3 created successfully: ..."）から読む。
  const match = /#(\w+)/.exec(e.text)

  return match ? match[1]! : null
}

function onTaskCreate(local: TasksLocal, e: CockpitToolCall): TasksLocal | undefined {
  const input: JsonRecord = isRecord(e.input) ? e.input : {}
  const task = isRecord(e.result) && isRecord(e.result.task) ? e.result.task : {}
  const item: TaskItem = {
    id: createdId(e),
    content: label(task.subject) || label(input.subject) || '',
    activeForm: label(input.activeForm) ?? '',
    status: 'pending',
  }

  return { ...local, tasks: upsert(local.tasks, item), shown: 'tasks' }
}

function onTaskUpdate(local: TasksLocal, e: CockpitToolCall): TasksLocal | undefined {
  if (isRecord(e.result) && e.result.success === false) return undefined
  const input: JsonRecord = isRecord(e.input) ? e.input : {}
  const id = taskId(input.taskId) ?? (isRecord(e.result) ? taskId(e.result.taskId) : null)
  if (id === null) return undefined
  if (input.status === 'deleted') {
    return { ...local, tasks: local.tasks.filter(item => item.id !== id), shown: 'tasks' }
  }
  const existing = local.tasks.find(item => item.id === id)
  const item: TaskItem = {
    id,
    content: label(input.subject) || existing?.content || '',
    activeForm: label(input.activeForm) ?? existing?.activeForm ?? '',
    status: toStatus(input.status) ?? existing?.status ?? 'pending',
  }

  return { ...local, tasks: upsert(local.tasks, item), shown: 'tasks' }
}

function onTaskList(local: TasksLocal, e: CockpitToolCall): TasksLocal | undefined {
  const listed = isRecord(e.result) ? e.result.tasks : undefined
  if (!Array.isArray(listed)) return undefined
  const tasks: TaskItem[] = []
  for (const raw of listed as readonly CockpitJson[]) {
    if (!isRecord(raw)) continue
    const id = taskId(raw.id)
    const existing = id === null ? undefined : local.tasks.find(item => item.id === id)
    tasks.push({
      id,
      content: label(raw.subject) || existing?.content || '',
      activeForm: existing?.activeForm ?? '',
      status: toStatus(raw.status) ?? existing?.status ?? 'pending',
    })
  }
  // 上限で切れた一覧なら、載っていない既知のタスクも残す。
  const rest = listed.length >= CAPPED_ITEMS ? local.tasks.filter(item => !tasks.some(t => t.id === item.id)) : []

  return { ...local, tasks: trim([...tasks, ...rest]), shown: 'tasks' }
}

function onTaskGet(local: TasksLocal, e: CockpitToolCall): TasksLocal | undefined {
  const task = isRecord(e.result) ? e.result.task : undefined
  if (!isRecord(task)) return undefined
  const id = taskId(task.id)
  if (id === null) return undefined
  const existing = local.tasks.find(item => item.id === id)
  const item: TaskItem = {
    id,
    content: label(task.subject) || existing?.content || '',
    activeForm: existing?.activeForm ?? '',
    status: toStatus(task.status) ?? existing?.status ?? 'pending',
  }

  return { ...local, tasks: upsert(local.tasks, item), shown: 'tasks' }
}

const HANDLERS: Record<string, (local: TasksLocal, e: CockpitToolCall) => TasksLocal | undefined> = {
  TodoWrite: onTodoWrite,
  TaskCreate: onTaskCreate,
  TaskUpdate: onTaskUpdate,
  TaskList: onTaskList,
  TaskGet: onTaskGet,
}

const reduce: Feature['reduce'] = {
  'tool.call': (prev, e) => {
    const handler = HANDLERS[e.tool]
    // 失敗・拒否された呼び出しはリストを変えていない。
    if (handler === undefined || e.outcome !== 'ok') return undefined
    const next = handler(toLocal(prev), e)

    return next === undefined ? undefined : toJson(next)
  },
}

// ---- 表示用 ----

/** 表示する一覧（最後に書かれたほう。それが空ならもう一方）。 */
export function shownItems(local: TasksLocal): { items: TaskItem[]; partial: boolean } {
  const todos = { items: local.todos, partial: local.todosPartial }
  const tasks = { items: local.tasks, partial: false }
  const [first, second] = local.shown === 'tasks' ? [tasks, todos] : [todos, tasks]

  return first.items.length > 0 ? first : second
}

function itemLabel(item: TaskItem): string {
  return item.content || item.activeForm || (item.id === null ? '（題名なし）' : `タスク #${item.id}`)
}

/** 「3/7 完了・実行中: テスト追加」。実行中のものが無ければ「3/7 完了」。 */
export function summarize(items: readonly TaskItem[]): string {
  const done = items.filter(item => item.status === 'completed').length
  const running = items.find(item => item.status === 'in_progress')
  const head = `${done}/${items.length} 完了`

  return running ? `${head}・実行中: ${running.activeForm || itemLabel(running)}` : head
}

/**
 * 長い一覧で出す範囲 [start, end)。最初の未完了の 1 つ前から MAX_SHOWN 件
 * （終わりに寄りすぎたら末尾の MAX_SHOWN 件）。
 */
export function visibleRange(items: readonly TaskItem[], max = MAX_SHOWN): { start: number; end: number } {
  if (items.length <= max) return { start: 0, end: items.length }
  const firstOpen = items.findIndex(item => item.status !== 'completed')
  const anchor = firstOpen < 0 ? items.length : firstOpen
  const start = Math.max(0, Math.min(anchor - 1, items.length - max))

  return { start, end: start + max }
}

function row(ui: ElementTable, item: TaskItem, key: string): RenderElement {
  const { Text } = ui
  const text = `${STATUS_ICON[item.status]} ${itemLabel(item)}`
  if (item.status === 'completed') {
    return (
      <Text key={key} dimColor wrap="truncate">
        {text}
      </Text>
    )
  }
  if (item.status === 'in_progress') {
    return (
      <Text key={key} bold color={ROLE.running} wrap="truncate">
        {text}
      </Text>
    )
  }

  return (
    <Text key={key} wrap="truncate">
      {text}
    </Text>
  )
}

export const tasksFeature: Feature = {
  id: 'tasks',
  title: TASKS_TITLE,
  scope: 'session',
  reduce,
  render(ui, { local }) {
    const { Box, Text } = ui
    const { items, partial } = shownItems(toLocal(local))
    // タスクリストが無い（空）ならセクションごと出さない。
    if (items.length === 0) return null

    const { start, end } = visibleRange(items)
    const after = items.length - end

    return (
      <Box flexDirection="column">
        <Text bold wrap="truncate">
          {summarize(items)}
        </Text>
        {start > 0 && <Text dimColor>{`（前に ${start} 件）`}</Text>}
        {items.slice(start, end).map((item, i) => row(ui, item, `task-${start + i}`))}
        {after > 0 && <Text dimColor>{`ほか ${after} 件`}</Text>}
        {partial && <Text dimColor wrap="truncate">{PARTIAL_TEXT}</Text>}
      </Box>
    )
  },
}
