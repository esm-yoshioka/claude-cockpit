// サブエージェント（#9）：エージェントごとのカード、多いときは時間軸のレーン、選ぶと詳細。
//
// 値はすべてイベントから組み立てる（collect なし）。
//   agent.start  カードを作る（モデル・種類・タスク）。再開なら実行中に戻す
//   tool.call    そのエージェントのステップ数と直近のツール呼び出し
//   agent.usage  モデル（フォールバックで変わる）とトークン数（$.agent.list() の tokenCount）
//   agent.end    完了／失敗と回答の冒頭
//   turn.start   終わったエージェント（チームメイトなど）の次のターンで実行中に戻す
//
// タスク・ツール呼び出しの要約・回答は、資格情報らしき文字列をマスクしてから $.state に載せる（#19）。
import { formatElapsed } from '../core/format'
import { fitter } from '../core/wrap'
import type { ElementTable, RenderElement } from 'claude-code'

import type { CockpitJson } from '../../types'
import type { Feature, ViewContext } from '../core/feature'
import { maskSecrets } from '../core/mask'
import type { ElapsedTicker } from '../core/ticker'
import { ROLE } from '../core/theme'
import { tickerLine } from '../view/ticker'

export type AgentStatus = 'running' | 'done' | 'failed'

export type AgentToolUse = {
  tool: string
  /** 引数の要約（Bash のコマンド、ファイルのパスなど。マスク済み）。 */
  summary: string
  ok: boolean
}

export type AgentRecord = {
  id: string
  /** 種類（general-purpose、Explore など）。 */
  type: string
  /** タスクの短い説明。 */
  description: string
  /** タスク全文（マスク・切り詰め済み）。 */
  task: string
  model: string
  status: AgentStatus
  /** 終了の理由（answer / aborted / refusal / error）。実行中は null。 */
  endReason: string | null
  startedAt: number
  endedAt: number | null
  /** コンテキスト量（トークン）。まだ読めていなければ null。 */
  tokens: number | null
  /** ツール呼び出しの回数。 */
  steps: number
  /** 直近のツール呼び出し（古い順、最大 RECENT_TOOLS 件）。 */
  recent: AgentToolUse[]
  /** 回答の冒頭（マスク済み。終了するまで ""）。 */
  answer: string
}

export type AgentsLocal = {
  agents: AgentRecord[]
  /** メインのターンが始まった時刻（turn.start、agentId なし）。これより前に終わったものは「前のターンの分」。 */
  turnStartedAt?: number | null
}

export const AGENTS_TITLE = 'AGENTS'
export const STATUS_LABEL: Record<AgentStatus, string> = { running: '実行中', done: '完了', failed: '失敗' }
export const DEFAULT_MODEL_LABEL = '既定のモデル'
const STATUS_ICON: Record<AgentStatus, string> = { running: '●', done: '✓', failed: '✗' }
/** 選んでいるカードの印。 */
export const SELECTED_MARK = '▸'
const STATUS_COLOR = { running: ROLE.running, done: ROLE.ok, failed: ROLE.fail } as const
const END_REASON_LABEL: Record<string, string> = { aborted: '中断', refusal: '拒否', error: 'API エラー' }

/** 覚えておくエージェントの数（超えたら終わったものから古い順に捨てる）。 */
const MAX_AGENTS = 30
/** 詳細に出す直近のツール呼び出しの数。 */
export const RECENT_TOOLS = 3
/** 覚えておくタスク全文の長さ（文字数）。 */
const MAX_TASK = 2000
/** 覚えておく回答の冒頭の長さ（文字数）。 */
const MAX_ANSWER = 400
const MAX_SUMMARY = 120

/** カード 1 枚の最小幅（枠を含むセル数）。2 枚並べてこれを割るなら 1 枚ずつ（説明・経過時間の行が切れないように）。 */
const CARD_MIN_WIDTH = 44
const CARD_GAP = 1
/** 横に並べるカードの最大数。 */
const MAX_CARDS_PER_ROW = 2
/**
 * カードを縦に積む最大の段数。1 枚は 5 行（枠 2 + 本文 3）なので 3 段で 15 行ほど。
 * ペインには他のセクションも並ぶので、これを超える数になったらレーン表示（1 件 1 行）に切り替える。
 */
const MAX_CARD_ROWS = 3
/** 幅が狭くても、この数まではカードで出す（細い列では縦に積む）。 */
export const MIN_CARDS = 8
/** レーン表示で出す最大の件数（新しいものから。超えた分は「ほか N 件」）。 */
const MAX_LANES = 12
/** レーンのラベルの幅の上限（列の幅の半分まで使う）。 */
const LANE_LABEL_WIDTH = 32
const LANE_STATUS_WIDTH = 12
const MIN_BAR_WIDTH = 8

// ---- reducer ----

function toLocal(prev: CockpitJson | undefined): AgentsLocal {
  if (typeof prev === 'object' && prev !== null && !Array.isArray(prev)) {
    const { agents, turnStartedAt } = prev as { agents?: unknown; turnStartedAt?: unknown }
    if (Array.isArray(agents)) {
      return { agents: agents as AgentRecord[], turnStartedAt: typeof turnStartedAt === 'number' ? turnStartedAt : null }
    }
  }

  return { agents: [], turnStartedAt: null }
}

function toJson(local: AgentsLocal): CockpitJson {
  return local as unknown as CockpitJson
}

function updateAgent(
  prev: CockpitJson | undefined,
  agentId: string | null,
  fn: (agent: AgentRecord) => AgentRecord,
): CockpitJson | undefined {
  if (agentId === null) return undefined
  const local = toLocal(prev)
  const index = local.agents.findIndex(agent => agent.id === agentId)
  // 知らないエージェント（起動を見ていないもの、エンジン内部のフォーク）は無視する。
  if (index < 0) return undefined
  const agents = [...local.agents]
  agents[index] = fn(agents[index]!)

  return toJson({ ...local, agents })
}

/** 多すぎたら、終わったものから古い順に捨てる（実行中は残す）。 */
function trim(agents: AgentRecord[]): AgentRecord[] {
  let excess = agents.length - MAX_AGENTS
  if (excess <= 0) return agents

  return agents.filter(agent => {
    if (excess > 0 && agent.status !== 'running') {
      excess -= 1

      return false
    }

    return true
  })
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * ツールの引数から、1 行で出す要約を作る。資格情報らしき文字列はマスクしてから縮める
 * （先に切ると、途中で切れたトークンがマスクの形に合わずに残るため）。
 */
export function summarizeToolInput(input: CockpitJson): string {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return ''
  const args = input as Record<string, CockpitJson>
  for (const key of ['command', 'file_path', 'notebook_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt']) {
    const value = args[key]
    if (typeof value === 'string' && value.length > 0) {
      return clip(maskSecrets(value).replace(/\s+/g, ' ').trim(), MAX_SUMMARY)
    }
  }

  return ''
}

const reduce: Feature['reduce'] = {
  'agent.start': (prev, e, now) => {
    const local = toLocal(prev)
    const existing = local.agents.find(agent => agent.id === e.agentId)
    if (existing) {
      // 再開：同じカードを実行中に戻す。
      return updateAgent(prev, e.agentId, agent => ({
        ...agent,
        model: e.model,
        status: 'running',
        endReason: null,
        endedAt: null,
        answer: '',
      }))
    }
    const record: AgentRecord = {
      id: e.agentId,
      type: e.subagentType,
      description: e.description,
      task: clip(maskSecrets(e.prompt), MAX_TASK),
      model: e.model,
      status: 'running',
      endReason: null,
      startedAt: now,
      endedAt: null,
      tokens: null,
      steps: 0,
      recent: [],
      answer: '',
    }

    return toJson({ ...local, agents: trim([...local.agents, record]) })
  },
  'tool.call': (prev, e) =>
    updateAgent(prev, e.agentId, agent => ({
      ...agent,
      steps: agent.steps + 1,
      recent: [...agent.recent, { tool: e.tool, summary: summarizeToolInput(e.input), ok: e.outcome === 'ok' }].slice(
        -RECENT_TOOLS,
      ),
    })),
  'agent.usage': (prev, e) =>
    updateAgent(prev, e.agentId, agent => ({
      ...agent,
      model: e.model ?? agent.model,
      tokens: e.tokens > 0 ? e.tokens : agent.tokens,
    })),
  'agent.end': (prev, e, now) =>
    updateAgent(prev, e.agentId, agent => ({
      ...agent,
      status: e.ok ? 'done' : 'failed',
      endReason: e.reason,
      endedAt: now,
      answer: clip(maskSecrets(e.answer).trim(), MAX_ANSWER),
    })),
  'turn.start': (prev, e, now) => {
    if (e.agentId === null) {
      // メインのターンの始まり：これより前に終わったエージェントは「前のターンの分」としてまとめる。
      const local = toLocal(prev)

      return local.agents.length === 0 ? undefined : toJson({ ...local, turnStartedAt: now })
    }

    return updateAgent(prev, e.agentId, agent =>
      agent.status === 'running' ? agent : { ...agent, status: 'running', endReason: null, endedAt: null, answer: '' },
    )
  },
}

// ---- 表示用の書式 ----

/** 経過時間の書式（core/format.ts に移した。時計の部品と共有するため）。 */
export { formatElapsed }

/** "950" / "12.3k" / "1.2M"。 */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens)
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`

  return `${(tokens / 1_000_000).toFixed(1)}M`
}

/** モデル id を短くする："claude-opus-4-1-20250805" → "opus-4-1"。空なら「既定のモデル」。 */
export function shortModel(model: string): string {
  const id = model.trim()
  if (id.length === 0) return DEFAULT_MODEL_LABEL
  const short = id
    .replace(/^.*?claude-/, '')
    .replace(/-\d{8}(?=$|\[|-v\d)/, '')
    .replace(/-v\d+(:\d+)?$/, '')

  return short.length > 0 ? short : id
}

/**
 * 経過時間の 1 行（#22）：`before + 経過時間 + after`。実行中は時計の部分だけ 1 秒ごとに描き直し、
 * 終了したもの（endedAt あり）は止まった時計にする（view/ticker.tsx）。
 */
function elapsedSpec(agent: AgentRecord, before: string, after: string): ElapsedTicker {
  return { kind: 'elapsed', startedAt: agent.startedAt, endedAt: agent.endedAt, before, after }
}

/** 統計の行の、経過時間より後ろ（" · 12k トークン · 2 ステップ"）。 */
function statsTail(agent: AgentRecord): string {
  const tokens = agent.tokens === null ? 'トークン —' : `${formatTokens(agent.tokens)} トークン`

  return ` · ${tokens} · ${agent.steps} ステップ`
}

function statusText(agent: AgentRecord): string {
  const reason = agent.endReason === null ? undefined : END_REASON_LABEL[agent.endReason]

  return reason === undefined ? STATUS_LABEL[agent.status] : `${STATUS_LABEL[agent.status]}（${reason}）`
}

// ---- 描画 ----

/** 横に並べるカードの数（幅から）。 */
export function cardsPerRow(columns: number): number {
  return Math.max(1, Math.min(MAX_CARDS_PER_ROW, Math.floor((columns + CARD_GAP) / (CARD_MIN_WIDTH + CARD_GAP))))
}

/** この幅でカードを並べられる最大の数。超えたらレーン表示にする。 */
export function maxCards(columns: number): number {
  return Math.max(MIN_CARDS, cardsPerRow(columns) * MAX_CARD_ROWS)
}

type Ui = ElementTable
type Select = (agentId: string) => void

const cardKey = (id: string) => `agent:${id}`
export const CLOSE_KEY = 'agents:close'
/** 詳細のタスク全文を開く／折りたたむボタンの key。 */
export const TASK_KEY = 'agents:task'
/** 詳細のタスクを折りたたんだときに出す行数。 */
export const TASK_PREVIEW_LINES = 8
/** 詳細の枠線と左右の余白のぶん（列の幅から引く）。 */
const DETAIL_INSET = 4

/**
 * レーンのラベル：全員に共通する先頭の語（"Implement" など）を省いて、見分けやすくする。
 * 省くと空になるものがあれば省かない。
 */
export function laneLabels(labels: readonly string[]): string[] {
  if (labels.length < 2) return [...labels]
  const words = labels.map(label => label.split(/\s+/u).filter(word => word.length > 0))
  let common = 0
  while (words.every(list => list.length > common + 1 && list[common] === words[0]![common])) common++

  return common === 0 ? [...labels] : words.map(list => list.slice(common).join(' '))
}

function card(
  ui: Ui,
  agent: AgentRecord,
  width: number,
  isSelected: boolean,
  view: ViewContext,
  select: Select,
): RenderElement {
  const { Box, Text, Button } = ui

  // Button の中には時計の部品（Client）を置けないので、枠は Button の外に描き、押せるのは状態・説明と種類・モデルの
  // 2 行にする。経過時間・トークン・ステップの行は部品で、1 秒ごとにその行だけ描き直す（#22）。
  return (
    <Box
      key={agent.id}
      width={width}
      flexShrink={0}
      flexDirection="column"
      // 選んでいるカードは太い枠と ▸ の印でも分かるようにする（色だけに頼らない、#31）。
      borderStyle={isSelected ? 'bold' : 'round'}
      borderColor={isSelected ? ROLE.accent : STATUS_COLOR[agent.status]}
      paddingX={1}
    >
      <Button key={cardKey(agent.id)} plain onPress={() => select(agent.id)}>
        <Box flexDirection="column" flexGrow={1}>
          <Box flexDirection="row" gap={1}>
            {isSelected && (
              <Box flexShrink={0}>
                <Text bold color={ROLE.accent}>
                  {SELECTED_MARK}
                </Text>
              </Box>
            )}
            <Box flexShrink={0}>
              <Text color={STATUS_COLOR[agent.status]}>{`${STATUS_ICON[agent.status]} ${STATUS_LABEL[agent.status]}`}</Text>
            </Box>
            <Box flexGrow={1} flexShrink={1} minWidth={0}>
              <Text bold wrap="truncate">
                {agent.description || '（説明なし）'}
              </Text>
            </Box>
          </Box>
          <Text dimColor wrap="truncate">
            {`${agent.type} · ${shortModel(agent.model)}`}
          </Text>
        </Box>
      </Button>
      {tickerLine(ui, view, `card:${agent.id}`, elapsedSpec(agent, '', statsTail(agent)))}
    </Box>
  )
}

function cards(ui: Ui, agents: AgentRecord[], selected: string | null, view: ViewContext, select: Select): RenderElement {
  const { Box } = ui
  const perRow = cardsPerRow(view.columns)
  const width = Math.max(1, Math.floor((view.columns - CARD_GAP * (perRow - 1)) / perRow))
  const rows: AgentRecord[][] = []
  for (let i = 0; i < agents.length; i += perRow) rows.push(agents.slice(i, i + perRow))

  return (
    <Box flexDirection="column">
      {rows.map((row, i) => (
        <Box key={`row-${i}`} flexDirection="row" gap={CARD_GAP}>
          {row.map(agent => card(ui, agent, width, agent.id === selected, view, select))}
        </Box>
      ))}
    </Box>
  )
}

/**
 * レーンの棒：起動〜終了（実行中は現在まで）を、全体の時間軸 [from, to] の中に文字で描く。
 * 例（幅 20）："·····━━━━━━━━·······"
 */
export function laneBar(start: number, end: number, from: number, to: number, width: number): string {
  const span = Math.max(1, to - from)
  const left = Math.min(width - 1, Math.max(0, Math.floor(((start - from) / span) * width)))
  const right = Math.min(width, Math.max(left + 1, Math.ceil(((end - from) / span) * width)))

  return '·'.repeat(left) + '━'.repeat(right - left) + '·'.repeat(width - right)
}

function lanes(ui: Ui, agents: AgentRecord[], selected: string | null, view: ViewContext, select: Select): RenderElement {
  const { Box, Text, Button } = ui
  const shown = agents.slice(-MAX_LANES)
  const hidden = agents.length - shown.length
  const from = Math.min(...shown.map(agent => agent.startedAt))
  const to = Math.max(view.now, ...shown.map(agent => agent.endedAt ?? view.now))
  const labelWidth = Math.min(LANE_LABEL_WIDTH, Math.floor(view.columns / 2))
  const labels = laneLabels(shown.map(agent => agent.description || agent.type))
  // Button が左に 1 列とるぶんと、間の 2 列を引く。
  const barWidth = Math.max(MIN_BAR_WIDTH, view.columns - labelWidth - LANE_STATUS_WIDTH - 3)

  return (
    <Box flexDirection="column">
      <Text dimColor wrap="truncate">{`${agents.length} 件 · 時間軸 ${formatElapsed(to - from)}（左端が最初の起動、右端が現在）`}</Text>
      {shown.map((agent, i) => (
        // 経過時間は時計の部品（Client）で、Button の中には置けないので、押せるのはラベルと棒まで（#22）。
        <Box key={`lane-${agent.id}`} flexDirection="row" gap={1}>
          <Box flexGrow={1} flexShrink={1} minWidth={0}>
            <Button key={cardKey(agent.id)} plain onPress={() => select(agent.id)}>
              <Box flexDirection="row" gap={1}>
                <Box width={labelWidth} flexShrink={0}>
                  <Text bold={agent.id === selected} color={agent.id === selected ? ROLE.accent : undefined} wrap="truncate">
                    {labels[i]}
                  </Text>
                </Box>
                <Box flexGrow={1} flexShrink={1} minWidth={0}>
                  <Text mono color={STATUS_COLOR[agent.status]} wrap="clip">
                    {laneBar(agent.startedAt, agent.endedAt ?? view.now, from, to, barWidth)}
                  </Text>
                </Box>
              </Box>
            </Button>
          </Box>
          <Box width={LANE_STATUS_WIDTH} flexShrink={0}>
            {tickerLine(ui, view, `lane:${agent.id}`, elapsedSpec(agent, `${STATUS_ICON[agent.status]} `, ''), {
              color: STATUS_COLOR[agent.status],
            })}
          </Box>
        </Box>
      ))}
      {hidden > 0 && <Text dimColor>{`ほか ${hidden} 件（古いもの）`}</Text>}
    </Box>
  )
}

type DetailOptions = {
  view: ViewContext
  close: () => void
  fit: (text: string) => string
  isTaskOpen: boolean
  toggleTask: () => void
}

function detail(ui: Ui, agent: AgentRecord, options: DetailOptions): RenderElement {
  const { Box, Text, Button } = ui
  const { view, close, fit } = options
  // 長いタスク（サブエージェントへの指示文）は先頭だけ出し、ボタンで全文を開く。
  const taskLines = fit(agent.task || agent.description || '（なし）').split('\n')
  const isLong = taskLines.length > TASK_PREVIEW_LINES
  const task = isLong && !options.isTaskOpen ? [...taskLines.slice(0, TASK_PREVIEW_LINES), '…'] : taskLines

  return (
    <Box flexDirection="column" borderStyle="single" borderColor={ROLE.accent} paddingX={1}>
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Box flexShrink={1} minWidth={0}>
          <Text bold wrap="truncate">{`${agent.type} · ${shortModel(agent.model)}`}</Text>
        </Box>
        <Button key={CLOSE_KEY} onPress={close}>
          閉じる
        </Button>
      </Box>
      {tickerLine(ui, view, `detail:${agent.id}`, elapsedSpec(agent, `${statusText(agent)} · `, statsTail(agent)), {
        color: STATUS_COLOR[agent.status],
      })}
      <Text dimColor>タスク</Text>
      <Text wrap="wrap">{task.join('\n')}</Text>
      {isLong && (
        <Box flexDirection="row">
          <Button key={TASK_KEY} onPress={options.toggleTask}>
            {options.isTaskOpen ? '折りたたむ' : `全文を表示（${taskLines.length} 行）`}
          </Button>
        </Box>
      )}
      <Text dimColor>{`直近のツール呼び出し（${RECENT_TOOLS} 件まで）`}</Text>
      {agent.recent.length === 0 ? (
        <Text dimColor>なし</Text>
      ) : (
        [...agent.recent].reverse().map((use, i) => (
          <Text key={`tool-${i}`} color={use.ok ? undefined : ROLE.fail} wrap="truncate">
            {`${use.ok ? '✓' : '✗'} ${use.tool}${use.summary ? `  ${use.summary}` : ''}`}
          </Text>
        ))
      )}
      <Text dimColor>回答の冒頭</Text>
      {agent.answer ? (
        <Text wrap="wrap" maxLines={4}>
          {fit(agent.answer)}
        </Text>
      ) : (
        <Text dimColor>{agent.status === 'running' ? 'まだ回答はありません' : '（回答なし）'}</Text>
      )}
    </Box>
  )
}

/** 前のターンで終わったエージェントを開く／隠すボタンの key。 */
export const OLD_KEY = 'agents:old'

/** 前のターン（メインのターンが始まる前）に終わったエージェントか。 */
export function isFromEarlierTurn(agent: AgentRecord, turnStartedAt: number | null | undefined): boolean {
  return agent.status !== 'running' && typeof turnStartedAt === 'number' && (agent.endedAt ?? 0) < turnStartedAt
}

function isOldShown(viewState: CockpitJson | undefined): boolean {
  if (typeof viewState !== 'object' || viewState === null || Array.isArray(viewState)) return false

  return (viewState as { showOld?: unknown }).showOld === true
}

function isTaskOpen(viewState: CockpitJson | undefined): boolean {
  if (typeof viewState !== 'object' || viewState === null || Array.isArray(viewState)) return false

  return (viewState as { taskOpen?: unknown }).taskOpen === true
}

function selectedId(viewState: CockpitJson | undefined): string | null {
  if (typeof viewState !== 'object' || viewState === null || Array.isArray(viewState)) return null
  const selected = (viewState as { selected?: unknown }).selected

  return typeof selected === 'string' ? selected : null
}

export const agentsFeature: Feature = {
  id: 'agents',
  title: AGENTS_TITLE,
  scope: 'session',
  reduce,
  render(ui, { local, viewState, setViewState }, view) {
    const { Box } = ui
    const { Text, Button } = ui
    const { agents: all, turnStartedAt } = toLocal(local)
    // サブエージェントを使っていなければセクションごと出さない。
    if (all.length === 0) return null

    // 実行中のものと今（直前）のターンの分だけを出し、前のターンで終わったものは 1 行にまとめる。
    const old = all.filter(agent => isFromEarlierTurn(agent, turnStartedAt))
    const showOld = isOldShown(viewState)
    const agents = showOld ? all : all.filter(agent => !isFromEarlierTurn(agent, turnStartedAt))

    const selected = selectedId(viewState)
    const current = agents.find(agent => agent.id === selected) ?? null
    const keep = (prev: CockpitJson | undefined) => ({ showOld: isOldShown(prev) })
    // 同じものをもう一度選ぶと閉じる。
    const select: Select = id =>
      setViewState(prev => ({ ...keep(prev), selected: selectedId(prev) === id ? null : id, taskOpen: false }))
    const close = () => setViewState(prev => ({ ...keep(prev), selected: null, taskOpen: false }))
    const toggleTask = () =>
      setViewState(prev => ({ ...keep(prev), selected: selectedId(prev), taskOpen: !isTaskOpen(prev) }))
    const toggleOld = () =>
      setViewState(prev => ({ selected: selectedId(prev), taskOpen: isTaskOpen(prev), showOld: !isOldShown(prev) }))
    const body =
      agents.length === 0
        ? null
        : agents.length > maxCards(view.columns)
          ? lanes(ui, agents, current?.id ?? null, view, select)
          : cards(ui, agents, current?.id ?? null, view, select)

    return (
      <Box flexDirection="column">
        {body}
        {old.length > 0 && (
          <Box flexDirection="row" gap={1}>
            <Button key={OLD_KEY} onPress={toggleOld}>
              {showOld ? '前のターンの分を隠す' : `前のターンの分 ${old.length} 件を表示`}
            </Button>
            {!showOld && <Text dimColor wrap="truncate">{`（完了・失敗 ${old.length} 件）`}</Text>}
          </Box>
        )}
        {current &&
          detail(ui, current, {
            view,
            close,
            // 詳細は枠線と余白の内側に描くので、そのぶん狭い幅で折り返す。
            fit: fitter(view.surface, Math.max(1, view.columns - DETAIL_INSET)),
            isTaskOpen: isTaskOpen(viewState),
            toggleTask,
          })}
      </Box>
    )
  },
}

/**
 * 詳細を開いているエージェントの id（ログの絞り込み、#26）。render と同じ決め方で、
 * 選んでいても今は出していないもの（前のターンの分を隠しているときなど）は null。
 */
export function openedAgentId(local: CockpitJson | undefined, viewState: CockpitJson | undefined): string | null {
  const selected = selectedId(viewState)
  if (selected === null) return null
  const { agents, turnStartedAt } = toLocal(local)
  const agent = agents.find(item => item.id === selected)
  if (!agent) return null

  return isOldShown(viewState) || !isFromEarlierTurn(agent, turnStartedAt) ? agent.id : null
}
