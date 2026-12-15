// ペインのセクション（feature）の型。各 issue のセクションはこの形で features/ に足す。
//
//   イベント（tool.call など）→ reduce.<event>（純関数）で featureState を更新
//   定期取得（ペインを開いたとき・ターン終了・2 分ごと・/cockpit refresh）→ collect
//   描画 → render（collect の結果と featureState だけを読む）
//
// validate の決まりで feature には $ を渡さない（$ は呼び出し箇所で $.noun.event(...) と書く）。
// 必要な操作は CollectContext で渡す。
import type { ElementTable, RenderElement, RenderSurface, SessionUsage, TurnCompleteInput } from 'claude-code'

import type { CockpitGh, CockpitJson, CockpitRepo, CockpitSnapshot } from '../../types'
import type { RunOptions, RunResult } from './run'
import type { SessionLive } from './state'

/** feature が購読できるイベント。新しいイベントはここと register.tsx の applyEvent 呼び出しに足す。 */
export type CockpitEvents = {
  'turn.complete': TurnCompleteInput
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
