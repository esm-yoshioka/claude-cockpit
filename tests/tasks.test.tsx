// 作業計画（#12）のテスト：TodoWrite / Task 系ツールの tool.call からタスクリストを読み、要約と一覧を出す。
import { expect, test } from 'claude-code/testing'
import type { On, ToolCallInput } from 'claude-code'

import { runReducers } from '../hooks/core/feature'
import { toToolCall } from '../hooks/core/events'
import {
  MAX_SHOWN,
  PARTIAL_TEXT,
  parseTodos,
  summarize,
  tasksFeature,
  TASKS_TITLE,
  visibleRange,
} from '../hooks/features/tasks'
import type { TaskItem, TasksLocal } from '../hooks/features/tasks'
import { cockpit, engine, GITHUB, PANE, SURFACES } from './helpers'
import type { TestEngine } from './helpers'

type Todo = { content: string; status: 'pending' | 'in_progress' | 'completed'; activeForm: string }

/** 「3/7 完了・実行中: テスト追加」になる一覧。 */
const PLAN: Todo[] = [
  { content: '型を調べる', status: 'completed', activeForm: '型を調べ中' },
  { content: 'reducer を書く', status: 'completed', activeForm: 'reducer を書き中' },
  { content: '表示を書く', status: 'completed', activeForm: '表示を書き中' },
  { content: 'テストを足す', status: 'in_progress', activeForm: 'テスト追加' },
  { content: 'validate を通す', status: 'pending', activeForm: 'validate 中' },
  { content: 'コミットする', status: 'pending', activeForm: 'コミット中' },
  { content: '報告する', status: 'pending', activeForm: '報告中' },
]

/**
 * エンジンの代わり：ツールは成功し、組み込みのツールと同じ形の結果を返す。
 * TodoWrite は全部終わると空で保存する。TaskCreate は 1, 2, ... の id を振る。
 * Bash の "false" と TaskUpdate の taskId "missing" は失敗する。
 */
function setup(on: On) {
  const base = engine(on, GITHUB)
  let seq = 0
  let saved: Todo[] = []
  on('tool.check', () => ({ decision: 'allow' }))
  on('tool.call', (_, e) => {
    const args = e as unknown as Record<string, unknown>
    switch (e.tool) {
      case 'TodoWrite': {
        const todos = Array.isArray(args.todos) ? (args.todos as Todo[]) : []
        const oldTodos = saved
        saved = todos.every(todo => todo.status === 'completed') ? [] : todos
        return { result: { oldTodos, newTodos: saved }, text: 'Todos have been modified successfully.' }
      }
      case 'TaskCreate': {
        seq += 1
        const subject = args.subject as string
        return { result: { task: { id: String(seq), subject } }, text: `Task #${seq} created successfully: ${subject}` }
      }
      case 'TaskUpdate': {
        const taskId = args.taskId as string
        if (taskId === 'missing') {
          return { result: { success: false, taskId, updatedFields: [], error: 'Task not found' }, text: 'Task not found' }
        }
        return { result: { success: true, taskId, updatedFields: ['status'] }, text: `Updated task #${taskId}` }
      }
      case 'Bash':
        if (args.command === 'false') return { isError: true, result: 'Exit code 1', text: 'Exit code 1' }
        return { result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' }
      default:
        return { result: null, text: '' }
    }
  })

  return base
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

/** ペインを描画して Text の文字列を返す。 */
async function shownTexts($: TestEngine, surface: (typeof SURFACES)[number], columns = PANE.props.bodyColumns) {
  const ui = await $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns } })
  const found = await ui.findAll({ type: 'Text' })
  await ui.unmount()

  return found.map(node => node.text)
}

function todoWrite($: TestEngine, todos: Todo[], agentId?: string) {
  return $.tool.call({ tool: 'TodoWrite', todos, ...(agentId === undefined ? {} : { agentId }) } as ToolCallInput)
}

function taskCreate($: TestEngine, subject: string, activeForm?: string, agentId?: string) {
  return $.tool.call({
    tool: 'TaskCreate',
    subject,
    description: `${subject}の詳細`,
    ...(activeForm === undefined ? {} : { activeForm }),
    ...(agentId === undefined ? {} : { agentId }),
  } as ToolCallInput)
}

function taskUpdate($: TestEngine, taskId: string, over: Record<string, unknown>) {
  return $.tool.call({ tool: 'TaskUpdate', taskId, ...over } as ToolCallInput)
}

/** このセクションの見出しの直後から n 行。 */
function sectionLines(shown: string[], n: number): string[] {
  const at = shown.indexOf(TASKS_TITLE)
  expect(at).toBeGreaterThan(-1)

  return shown.slice(at + 1, at + 1 + n)
}

// ---- TodoWrite ----

test('TodoWrite：要約「3/7 完了・実行中: テスト追加」と各タスクの状態を出す', async ($, on) => {
  setup(on)
  await start($)
  await todoWrite($, PLAN)

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(sectionLines(shown, 8)).toEqual([
      '3/7 完了・実行中: テスト追加',
      '☑ 型を調べる',
      '☑ reducer を書く',
      '☑ 表示を書く',
      '▶ テストを足す',
      '☐ validate を通す',
      '☐ コミットする',
      '☐ 報告する',
    ])
  }
})

test('TodoWrite：呼ぶたびに一覧をまるごと置き換える', async ($, on) => {
  setup(on)
  await start($)
  await todoWrite($, PLAN)
  await todoWrite($, [
    { content: '設計を見直す', status: 'in_progress', activeForm: '設計を見直し中' },
    { content: '直す', status: 'pending', activeForm: '直し中' },
  ])

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(sectionLines(shown, 3)).toEqual(['0/2 完了・実行中: 設計を見直し中', '▶ 設計を見直す', '☐ 直す'])
    expect(shown).not.toContain('☑ 型を調べる')
  }
})

test('TodoWrite：サブエージェントの手元のリストはメインの計画を上書きしない', async ($, on) => {
  setup(on)
  await start($)
  await todoWrite($, PLAN)
  await todoWrite($, [{ content: 'サブの作業', status: 'in_progress', activeForm: 'サブの作業中' }], 'a1')

  const shown = await shownTexts($, 'terminal')
  expect(shown).toContain('3/7 完了・実行中: テスト追加')
  expect(shown).not.toContain('▶ サブの作業')
})

test('TodoWrite：全部終わってエンジンが一覧を空にしたら、セクションを消す', async ($, on) => {
  setup(on)
  await start($)
  await todoWrite($, PLAN)
  expect(await shownTexts($, 'terminal')).toContain(TASKS_TITLE)
  await todoWrite($, PLAN.map(todo => ({ ...todo, status: 'completed' as const })))

  for (const surface of SURFACES) {
    expect(await shownTexts($, surface)).not.toContain(TASKS_TITLE)
  }
})

// ---- Task 系ツール ----

test('TaskCreate / TaskUpdate：1 件ずつ足して状態を変え、deleted は消す（サブエージェントの分も共有リストに入る）', async ($, on) => {
  setup(on)
  await start($)
  await taskCreate($, '型を調べる')
  await taskCreate($, 'テストを足す', 'テスト追加')
  await taskCreate($, '要らない作業')
  await taskCreate($, 'サブが足した作業', undefined, 'a1')
  await taskUpdate($, '1', { status: 'completed' })
  await taskUpdate($, '2', { status: 'in_progress' })
  await taskUpdate($, '3', { status: 'deleted' })

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(sectionLines(shown, 4)).toEqual([
      '1/3 完了・実行中: テスト追加',
      '☑ 型を調べる',
      '▶ テストを足す',
      '☐ サブが足した作業',
    ])
    expect(shown).not.toContain('☐ 要らない作業')
  }

  // 題名と進行形の変更
  await taskUpdate($, '4', { subject: 'サブの作業（改）', activeForm: 'サブの作業中', status: 'in_progress' })
  await taskUpdate($, '2', { status: 'completed' })
  expect(sectionLines(await shownTexts($, 'terminal'), 4)).toEqual([
    '2/3 完了・実行中: サブの作業中',
    '☑ 型を調べる',
    '☑ テストを足す',
    '▶ サブの作業（改）',
  ])
})

test('TaskList / TaskGet の結果で一覧を合わせる（activeForm は引き継ぐ）', () => {
  const call = (tool: string, input: Record<string, unknown>, result: unknown) =>
    toToolCall({ tool, ...input } as ToolCallInput, { result: result as never, text: '' })
  let state = runReducers([tasksFeature], {}, 'tool.call', call('TaskCreate', { subject: 'A', activeForm: 'A 中' }, { task: { id: '1', subject: 'A' } }), 0)
  state = runReducers(
    [tasksFeature],
    state,
    'tool.call',
    call('TaskList', {}, {
      tasks: [
        { id: '1', subject: 'A', status: 'in_progress', blockedBy: [] },
        { id: '2', subject: 'B', status: 'pending', blockedBy: [] },
      ],
    }),
    0,
  )
  let local = state.tasks as unknown as TasksLocal
  expect(local.tasks).toEqual([
    { id: '1', content: 'A', activeForm: 'A 中', status: 'in_progress' },
    { id: '2', content: 'B', activeForm: '', status: 'pending' },
  ])
  expect(summarize(local.tasks)).toBe('0/2 完了・実行中: A 中')

  state = runReducers(
    [tasksFeature],
    state,
    'tool.call',
    call('TaskGet', { taskId: '2' }, { task: { id: '2', subject: 'B2', description: '', status: 'completed', blocks: [], blockedBy: [] } }),
    0,
  )
  local = state.tasks as unknown as TasksLocal
  expect(local.tasks[1]).toEqual({ id: '2', content: 'B2', activeForm: '', status: 'completed' })
})

test('失敗・拒否された呼び出しはリストを変えず、ツールの結果もそのまま返す', async ($, on) => {
  setup(on)
  await start($)
  await taskCreate($, '型を調べる')
  const failed = await taskUpdate($, 'missing', { status: 'completed' })
  expect(failed.text).toBe('Task not found')
  const done = await taskUpdate($, '1', { status: 'in_progress' })
  expect(done).toEqual({ result: { success: true, taskId: '1', updatedFields: ['status'] }, text: 'Updated task #1' })
  const written = await todoWrite($, PLAN.slice(0, 4))
  expect(written.text).toBe('Todos have been modified successfully.')

  const shown = await shownTexts($, 'terminal')
  // 最後に書かれたのは TodoWrite の一覧
  expect(shown).toContain('3/4 完了・実行中: テスト追加')

  const errored = toToolCall({ tool: 'TodoWrite', todos: [] } as unknown as ToolCallInput, { isError: true, result: 'x', text: 'x' })
  const denied = toToolCall({ tool: 'TaskCreate', subject: 'x' } as unknown as ToolCallInput, { deny: '拒否' })
  const prev = { tasks: { todos: [], todosPartial: false, tasks: [], shown: 'todos' } }
  expect(runReducers([tasksFeature], prev, 'tool.call', errored, 0)).toBe(prev)
  expect(runReducers([tasksFeature], prev, 'tool.call', denied, 0)).toBe(prev)
})

test('おかしな引数でもツール呼び出しは止めず、他のツールでは何も変えない', async ($, on) => {
  setup(on)
  await start($)
  const odd = await $.tool.call({ tool: 'TodoWrite', todos: 'not a list' } as unknown as ToolCallInput)
  // 空で保存されたので一覧は消える（引数の todos は読めないが、結果の newTodos が空）
  expect(odd.text).toBe('Todos have been modified successfully.')
  const ls = await $.tool.call({ tool: 'Bash', command: 'false' } as ToolCallInput)
  expect(ls.isError).toBe(true)

  for (const surface of SURFACES) {
    expect(await shownTexts($, surface)).not.toContain(TASKS_TITLE)
  }
})

// ---- 表示しない・長い一覧・切り詰め ----

test('タスクリストが無ければ（空でも）セクションを出さない', async ($, on) => {
  setup(on)
  await start($)
  for (const surface of SURFACES) {
    expect(await shownTexts($, surface)).not.toContain(TASKS_TITLE)
  }
  await todoWrite($, [])
  for (const surface of SURFACES) {
    expect(await shownTexts($, surface)).not.toContain(TASKS_TITLE)
  }
})

test('長い一覧は最初の未完了の手前から出し、残りは「ほか N 件」', async ($, on) => {
  setup(on)
  await start($)
  const todos: Todo[] = Array.from({ length: 25 }, (_, i) => ({
    content: `作業 ${i + 1}`,
    status: i < 8 ? 'completed' : i === 8 ? 'in_progress' : 'pending',
    activeForm: `作業 ${i + 1} 中`,
  }))
  await todoWrite($, todos)

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    const lines = sectionLines(shown, MAX_SHOWN + 3)
    expect(lines[0]).toBe('8/25 完了・実行中: 作業 9 中')
    expect(lines[1]).toBe('（前に 7 件）')
    expect(lines[2]).toBe('☑ 作業 8')
    expect(lines[3]).toBe('▶ 作業 9')
    expect(lines[MAX_SHOWN + 1]).toBe('☐ 作業 17')
    expect(lines[MAX_SHOWN + 2]).toBe('ほか 8 件')
  }
  expect(visibleRange(todos.map(t => ({ id: null, content: t.content, activeForm: '', status: t.status })))).toEqual({
    start: 7,
    end: 17,
  })
})

test('ふつうの大きさの一覧は切り詰めの上限（配列 100 件・合計 16000 文字）に収まる', () => {
  const todos: Todo[] = Array.from({ length: 30 }, (_, i) => ({
    content: `${'とても長いタスクの説明'.repeat(5)} ${i}`,
    status: 'pending',
    activeForm: `${'とても長いタスクの説明'.repeat(5)}中 ${i}`,
  }))
  const call = toToolCall({ tool: 'TodoWrite', todos } as ToolCallInput, {
    result: { oldTodos: todos, newTodos: todos } as never,
    text: '',
  })
  const parsed = parseTodos((call.input as { todos: Todo[] }).todos)!
  expect(parsed.partial).toBe(false)
  expect(parsed.items.map(item => item.content)).toEqual(todos.map(todo => todo.content))
})

test('上限を超えた一覧は読めた分を出し、省略があったことを示す', async ($, on) => {
  setup(on)
  await start($)
  const todos: Todo[] = Array.from({ length: 150 }, (_, i) => ({
    content: `${'x'.repeat(150)} ${i}`,
    status: i === 0 ? 'in_progress' : 'pending',
    activeForm: `作業中 ${i}`,
  }))
  await todoWrite($, todos)

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    const at = shown.indexOf(TASKS_TITLE)
    // 配列は 100 件までで、読めない項目も未着手として数える
    expect(shown[at + 1]).toBe('0/100 完了・実行中: 作業中 0')
    expect(shown).toContain('ほか 90 件')
    expect(shown).toContain(PARTIAL_TEXT)
  }
})

test('summarize：実行中が無ければ件数だけ、進行形が無ければ題名', () => {
  const item = (status: TaskItem['status'], content: string, activeForm = ''): TaskItem => ({
    id: null,
    content,
    activeForm,
    status,
  })
  expect(summarize([item('completed', 'A'), item('pending', 'B')])).toBe('1/2 完了')
  expect(summarize([item('in_progress', 'A')])).toBe('0/1 完了・実行中: A')
})
