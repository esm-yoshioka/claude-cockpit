// cockpit の $.state 契約。ペインの描画はここで宣言した値だけを読む。

/** $.state に置ける JSON 値。 */
export type CockpitJson =
  | null
  | boolean
  | number
  | string
  | readonly CockpitJson[]
  | { readonly [key: string]: CockpitJson }

/** 作業ディレクトリのリポジトリ判定結果。 */
export type CockpitRepo =
  /** git リポジトリで origin が GitHub。slug は "owner/name"。 */
  | { kind: 'github'; root: string; slug: string }
  /** git/GitHub 系セクションを出さない場合。 */
  | { kind: 'none'; reason: 'not-git' | 'no-origin' | 'not-github' }
  /** git 自体が実行できないなど、判定に失敗した場合。 */
  | { kind: 'error'; message: string }

/** gh CLI の状態。GitHub リポジトリでないときは 'unchecked'。 */
export type CockpitGh = 'ok' | 'unauthenticated' | 'missing' | 'error' | 'unchecked'

/** セクションごとの取得結果。失敗しても他のセクションには影響しない。 */
export type CockpitSectionResult =
  | { ok: true; data: CockpitJson }
  | { ok: false; error: string }

/** 直近の取得結果一式。 */
export type CockpitSnapshot = {
  repo: CockpitRepo
  gh: CockpitGh
  sections: { readonly [featureId: string]: CockpitSectionResult }
  /** 取得完了時刻（epoch ms）。まだ一度も取得していなければ null。 */
  updatedAt: number | null
}

/** feature id → その feature がイベントから組み立てた値。 */
export type CockpitFeatureState = { readonly [featureId: string]: CockpitJson }

declare module 'claude-code' {
  interface PluginState {
    cockpit: {
      snapshot: Shaped<CockpitSnapshot>
      isRefreshing: boolean
      /** イベントから各 feature が組み立てたセッション内の状態（feature id ごと）。 */
      featureState: Shaped<CockpitFeatureState>
      /** 各 feature の表示上の状態（折りたたみ・選択中の行など。feature id ごと）。 */
      viewState: Shaped<CockpitFeatureState>
      /** 直近のターンで使われた effort（classic.Stop で記録。まだ無ければ null）。 */
      sessionEffort: string | null
      /** Cockpit ペインが開いているか（ui.open / ui.close で記録。フッターの表示切り替えに使う）。 */
      isPaneShown: boolean
      /** セッションの開始時にペインを開いたか（openOnStart。再読み込みで開き直さないための印）。 */
      isOpenOnStartClaimed: boolean
    }
  }
}
