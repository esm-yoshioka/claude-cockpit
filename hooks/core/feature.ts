// ペインのセクション（feature）の型。各 issue のセクションはこの形で features/ に足す。
//
//   イベント（tool.call など）→ reduce.<event>（純関数）で featureState を更新
//   定期取得（ペインを開いたとき・ターン終了・2 分ごと・/cockpit refresh）→ collect
//   描画 → render（collect の結果と featureState だけを読む）
//
// validate の決まりで feature には $ を渡さない（$ は呼び出し箇所で $.noun.event(...) と書く）。
// 必要な操作は CollectContext で渡す。
import type { ElementTable, RenderElement, RenderSurface, SessionUsage, TurnCompleteInput } from 'claude-code'

import type { CockpitFeatureState, CockpitGh, CockpitJson, CockpitRepo, CockpitSnapshot } from '../../types'
import type { RunOptions, RunResult } from './run'
import type { SessionLive } from './state'

/**
 * feature が購読できるイベント。新しいイベントはここと register.tsx の applyEvent 呼び出しに足す。
 * 値はすべて JSON にできる形で、文字列は core/events.ts で制御文字を取り除き、長いものは切り詰めてある
 * （reducer の結果は $.state に載るため）。
 * agentId はサブエージェントのループ内なら その id、メインのループなら null。
 */
export type CockpitEvents = {
  /** ターンの開始（メインとサブエージェントの両方）。 */
  'turn.start': CockpitTurnStart
  /** ターンの終了（メインとサブエージェントの両方。answer は切り詰め済み）。 */
  'turn.complete': TurnCompleteInput
  /** 権限チェックの判定（ask のあとの人の承認・拒否はここには来ない）。 */
  'tool.check': CockpitToolCheck
  /** ツール呼び出しの結果（実行後）。 */
  'tool.call': CockpitToolCall
  /** サブエージェントの起動（agent.spawn が成功したとき。再開も含む）。 */
  'agent.start': CockpitAgentStart
  /** サブエージェントのモデルとトークン数（$.agent.list() の値。サブエージェントのツール呼び出し後と終了時）。 */
  'agent.usage': CockpitAgentUsage
  /** サブエージェントの終了（そのエージェントの turn.complete）。 */
  'agent.end': CockpitAgentEnd
  /** 作業用コピー（ワークツリー）の作成。 */
  'vcs.isolate': CockpitVcsIsolate
}

export type CockpitTurnStart = {
  turnId: string
  agentId: string | null
  /** ターンを始めたプロンプト（切り詰め済み）。続きのターンなどでは ""。 */
  text: string
}

export type CockpitToolCheck = {
  tool: string
  /** 実際の呼び出しの id。$.tool.check の問い合わせなどでは null。 */
  toolUseId: string | null
  agentId: string | null
  /** 判定に使われたツールの引数（切り詰め済み）。 */
  input: CockpitJson
  decision: 'allow' | 'ask' | 'deny'
  reason: string | null
  /** 判定した設定のルール（例 "Bash(git push:*)"）。 */
  rule: string | null
}

export type CockpitToolCall = {
  tool: string
  toolUseId: string | null
  agentId: string | null
  /** ツールの引数（tool / tool_use_id / agentId などの予約キーを除く。切り詰め済み）。例: Bash なら { command }。 */
  input: CockpitJson
  /** ok: 成功、error: ツールがエラーを返した、denied: 実行前に拒否された。 */
  outcome: 'ok' | 'error' | 'denied'
  /** モデルが読んだ結果の文字列（エラー文・拒否理由を含む。切り詰め済み）。 */
  text: string
  /**
   * text を切り詰めたときだけ、元の文字列の末尾（2000 字）。テストの集計行など末尾にある情報を読むため。
   * 切り詰めていなければ無い。
   */
  tail?: string
  /** ツールの結果レコード（Bash なら { stdout, stderr, interrupted, ... }。切り詰め済み）。無ければ null。 */
  result: CockpitJson
}

export type CockpitAgentStart = {
  agentId: string
  /** 起動した Agent ツール呼び出しの id（無ければ null）。 */
  toolUseId: string | null
  /** 起動したエージェントの id（メインから起動したなら null）。 */
  parentAgentId: string | null
  /** 種類（general-purpose、Explore など）。 */
  subagentType: string
  /** タスクの短い説明。 */
  description: string
  /** タスク全文（切り詰め済み）。 */
  prompt: string
  /** 実際に動くモデル（agent.spawn の結果。core なら解決済みの id）。 */
  model: string
  name: string | null
  background: boolean
  fork: boolean
  /** 既存のエージェントの再開なら true。 */
  isResume: boolean
}

export type CockpitAgentUsage = {
  agentId: string
  /** 今動いているモデル（フォールバックで変わることがある）。不明なら null。 */
  model: string | null
  /** 直近のリクエストの入力 + これまでの出力のトークン数（≒ コンテキスト量）。 */
  tokens: number
  /** モデルのコンテキストウィンドウ（トークン）。不明なら null。 */
  contextWindow: number | null
}

export type CockpitAgentEnd = {
  agentId: string
  turnId: string
  /** reason が answer なら true（aborted / refusal / error は失敗）。 */
  ok: boolean
  reason: 'answer' | 'aborted' | 'refusal' | 'error'
  /** 最終回答（切り詰め済み）。 */
  answer: string
  durationMs: number
}

export type CockpitVcsIsolate = {
  /** コピーの名前（vcs.status / vcs.release でも使われる）。 */
  name: string
  /** コピー元のフォルダ。 */
  from: string
  for: 'agent' | 'session'
  /** そこで動くサブエージェント（for: 'agent' のとき）。 */
  agentId: string | null
  parentAgentId: string | null
  /** 作られたコピーのフォルダ。拒否されたら null。 */
  path: string | null
  vcs: string | null
  branch: string | null
  /** 拒否されたときの理由。 */
  denied: string | null
}

/**
 * イベント 1 件から、その feature の新しい状態を返す純関数。
 * prev は前回の値（初回は undefined）、now は epoch ms。undefined を返すと変更なし。
 */
export type FeatureReducer<K extends keyof CockpitEvents> = (
  prev: CockpitJson | undefined,
  e: CockpitEvents[K],
  now: number,
) => CockpitJson | undefined

export type CollectContext = {
  repo: CockpitRepo
  gh: CockpitGh
  /** 対応中の issue 番号（このリポジトリ + ブランチで保存されたもの）。無ければ null。 */
  activeIssue: number | null
  run: (argv: readonly string[], options?: RunOptions) => Promise<RunResult>
  /** セッションの値（#8）。feature には $ を渡せないので、使う呼び出しだけを渡す。 */
  session: {
    /** $.session.usage({ breakdown: 'summary' })：コンテキスト（自動圧縮の位置を含む）と利用制限。 */
    usage: () => Promise<SessionUsage>
    /** $.session.model()：/model の表記のモデル名。 */
    model: () => Promise<string>
    /** settings の effortLevel（まだターンが無いときの effort の代わり）。 */
    effortSetting: () => Promise<unknown>
  }
}

export type ViewContext = {
  surface: RenderSurface
  /** ペイン本体の幅（セル数）。 */
  columns: number
  snapshot: CockpitSnapshot
  now: number
  /** 描画中に読んだ権限モードと effort（変わるとペインが描き直される）。 */
  live: SessionLive
  /**
   * 時間で変わる部分を部品（Client。view/ticker.tsx の tickerLine）で描き直してよいか（#22）。
   * false なら描画したときの値で止まった表示にする（Client を含むペインが拒否されたあとの描き直しなど）。
   */
  canTick: boolean
  /**
   * サブエージェントのカードで選んで詳細を開いているエージェントの id（#26。ログの絞り込みに使う）。
   * 選んでいない・サブエージェントのセクションを出していないときは null（無ければ null と同じ）。
   */
  selectedAgentId?: string | null
}

export type Feature = {
  id: string
  title: string
  /** repo: git/GitHub リポジトリのときだけ出す。session: 常に出す。 */
  scope: 'repo' | 'session'
  /** gh のログインが必要か（未ログインなら取得も表示もしない）。 */
  needsGh?: boolean
  /** 定期取得。例外を投げるとこのセクションだけにエラーを出す。 */
  collect?: (ctx: CollectContext) => Promise<CockpitJson>
  /** イベントの購読。 */
  reduce?: { [K in keyof CockpitEvents]?: FeatureReducer<K> }
  /** 本文の描画（見出しは本体が描く）。null を返すと「内容がない」としてセクションごと出さない。 */
  render: (ui: ElementTable, input: FeatureRenderInput, view: ViewContext) => RenderElement | null
}

export type FeatureRenderInput = {
  /** collect の結果（未取得なら undefined）。 */
  data: CockpitJson | undefined
  /** reduce で組み立てた値（イベントがまだなければ undefined）。 */
  local: CockpitJson | undefined
  /** 表示上の状態（折りたたみ・選択中の行など。まだ無ければ undefined）。 */
  viewState: CockpitJson | undefined
  /**
   * 表示上の状態を書き換える。Button の onPress などから呼ぶ（render の中で直接呼ばない）。
   * 例: onPress={() => setViewState(prev => ({ ...(prev as object), expanded: true }))}
   */
  setViewState: (fn: (prev: CockpitJson | undefined) => CockpitJson) => void
}

/** repo / gh の状態からこの feature を取得・表示してよいか。 */
export function isApplicable(feature: Feature, repo: CockpitRepo, gh: CockpitGh): boolean {
  if (feature.scope === 'repo' && repo.kind !== 'github') return false
  if (feature.needsGh === true && gh !== 'ok') return false

  return true
}

/** そのイベントを購読している feature があるか。 */
export function hasReducer(features: readonly Feature[], name: keyof CockpitEvents): boolean {
  return features.some(feature => feature.reduce?.[name] !== undefined)
}

/**
 * イベントを各 feature の reducer に通して、新しい featureState を返す（純関数）。
 * reducer が投げた例外はその feature だけ無視する（今回のイベントを取りこぼすだけで、他の feature は進む）。
 * どの feature も変えなければ prev をそのまま返す。
 */
export function runReducers<K extends keyof CockpitEvents>(
  features: readonly Feature[],
  prev: CockpitFeatureState,
  name: K,
  e: CockpitEvents[K],
  now: number,
): CockpitFeatureState {
  let next = prev
  for (const feature of features) {
    const reducer = feature.reduce?.[name] as FeatureReducer<K> | undefined
    if (!reducer) continue
    try {
      const value = reducer(prev[feature.id], e, now)
      if (value !== undefined) next = { ...next, [feature.id]: value }
    } catch {
      // この feature だけ今回のイベントを取りこぼす。
    }
  }

  return next
}
