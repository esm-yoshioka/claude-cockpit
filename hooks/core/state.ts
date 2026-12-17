// ペインが読む値（$.state）と、その読み書き。
// validate の決まりで atom はこのファイルに置き、$.state の読み書きもここに集める。
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { CockpitFeatureState, CockpitJson, CockpitSnapshot } from '../../types'
import { FEATURES } from '../features'
import { stripControlJson } from './control'
import { hasReducer, runReducers } from './feature'
import type { CockpitEvents } from './feature'

export const EMPTY_SNAPSHOT: CockpitSnapshot = {
  repo: { kind: 'none', reason: 'not-git' },
  gh: 'unchecked',
  sections: {},
  updatedAt: null,
}

// 保存形式を変えたら shape のタグを変える（古い値は初期値として読まれる）。
const snapshot = atom({ plugin: 'cockpit', key: 'snapshot' } as const, EMPTY_SNAPSHOT, {
  shape: 'snapshot-1',
})
const isRefreshing = atom({ plugin: 'cockpit', key: 'isRefreshing' } as const, false)
const featureState = atom({ plugin: 'cockpit', key: 'featureState' } as const, {} as CockpitFeatureState, {
  shape: 'feature-state-1',
})

const viewState = atom({ plugin: 'cockpit', key: 'viewState' } as const, {} as CockpitFeatureState, {
  shape: 'view-state-1',
})

export type PaneState = {
  snapshot: CockpitSnapshot
  isRefreshing: boolean
  featureState: CockpitFeatureState
  viewState: CockpitFeatureState
}

/** 描画中に読む（読んだ値が変わると描き直される）。 */
export async function readPaneState($: EngineInterface): Promise<PaneState> {
  const [snap, busy, local, shown] = await Promise.all([
    read($, snapshot),
    read($, isRefreshing),
    read($, featureState),
    read($, viewState),
  ])

  return { snapshot: snap, isRefreshing: busy, featureState: local, viewState: shown }
}

/**
 * feature の表示上の状態を書き換える（Button の onPress などから。描画中は書けない）。
 * 書き換えると、その値を読んでいるペインが描き直される。
 */
export async function updateViewState(
  $: EngineInterface,
  featureId: string,
  fn: (prev: CockpitJson | undefined) => CockpitJson,
): Promise<void> {
  await update($, viewState, prev => ({ ...prev, [featureId]: fn(prev[featureId]) }))
}

export async function setRefreshing($: EngineInterface, value: boolean): Promise<void> {
  await update($, isRefreshing, () => value)
}

/**
 * 取得結果を保存する。git / gh の出力（issue の本文・PR やコミットのタイトル・エラー文など）の制御文字は
 * ここで取り除く（#20）。gh の JSON では ESC が \u001b と書かれていて、読み込んだあとでないと見つからないため、
 * 実行結果（run）ではなく保存の入口で通す。
 */
export async function saveSnapshot($: EngineInterface, value: CockpitSnapshot): Promise<void> {
  const clean = stripControlJson(value as unknown as CockpitJson) as unknown as CockpitSnapshot
  await update($, snapshot, () => clean)
}

/**
 * イベントを各 feature の reducer に通し、結果を featureState に書く。
 * reducer が投げた例外はその feature だけ無視する（他の feature と本体は止めない）。
 */
export async function applyEvent<K extends keyof CockpitEvents>(
  $: EngineInterface,
  name: K,
  e: CockpitEvents[K],
): Promise<void> {
  if (!hasReducer(FEATURES, name)) return

  const now = await $.clock.now()
  // 会話とともに残す：再開・巻き戻しでは戻り、/clear では消える（作業計画・エージェントなどが前の会話から持ち越されない）。
  await update($, featureState, prev => runReducers(FEATURES, prev, name, e, now), { lasts: 'transcript' })
}

// セッション情報（#8）：effort とペインの開閉。権限モードはエンジンの値（engine.mode）を読む。
const sessionEffort = atom({ plugin: 'cockpit', key: 'sessionEffort' } as const, null as string | null)
const isPaneShown = atom({ plugin: 'cockpit', key: 'isPaneShown' } as const, false)
const engineMode = { plugin: 'engine', key: 'mode' } as const

/** 描画中に読む、変わるとすぐ描き直したい値（読んだ値が変わると描き直される）。 */
export type SessionLive = {
  /** 権限モード（settings の綴り：default / acceptEdits / plan …）。読めなければ null。 */
  mode: string | null
  /** 直近のターンの effort。まだ無ければ null。 */
  effort: string | null
}

export async function readSessionLive($: EngineInterface): Promise<SessionLive> {
  const [mode, effort] = await Promise.all([read($, engineMode), read($, sessionEffort)])

  return { mode: typeof mode === 'string' && mode.length > 0 ? mode : null, effort }
}

/** 値が変わったときだけ書く（同じ値で描き直さない）。 */
export async function saveSessionEffort($: EngineInterface, value: string): Promise<void> {
  if ((await read($, sessionEffort)) !== value) await update($, sessionEffort, () => value)
}

/** 描画中に読む（開閉で描き直される）。 */
export async function readPaneShown($: EngineInterface): Promise<boolean> {
  return read($, isPaneShown)
}

export async function setPaneShown($: EngineInterface, value: boolean): Promise<void> {
  if ((await read($, isPaneShown)) !== value) await update($, isPaneShown, () => value)
}

// セッションの開始時にペインを開いたか（#28）。$.state は再読み込みでも残るので、
// 再読み込み・有効化の session.start で開き直さない（人が閉じたペインを勝手に戻さない）。
const isOpenOnStartClaimed = atom({ plugin: 'cockpit', key: 'isOpenOnStartClaimed' } as const, false)

/** このセッションでまだ開いていなければ印をつけて true を返す（2 回目からは false）。 */
export async function claimOpenOnStart($: EngineInterface): Promise<boolean> {
  if (await read($, isOpenOnStartClaimed)) return false
  await update($, isOpenOnStartClaimed, () => true)

  return true
}

/**
 * 会話の入れ替え（/clear・再開・分岐・巻き戻し、#29）で持ち越す値。
 * $.state はセッションごとに持たれるので、/clear で新しいセッションになると初期値に戻る。
 * 取得結果（snapshot）は取り直し、イベント由来の状態（featureState）と表示上の状態（viewState）は持ち越さない。
 */
export type CarriedState = {
  /** 直近のターンの effort（次のターンまで空にしない）。 */
  effort: string | null
  /** ペインを開いているか（ペインは /clear のあとも開いたまま。フッターのモードラベルを消し続ける）。 */
  isPaneShown: boolean
  /** 開始時に開いたか（入れ替えのあとの再読み込みで開き直さない）。 */
  isOpenOnStartClaimed: boolean
}

/** 入れ替えの前に読む。 */
export async function readCarriedState($: EngineInterface): Promise<CarriedState> {
  const [effort, shown, claimed] = await Promise.all([
    read($, sessionEffort),
    read($, isPaneShown),
    read($, isOpenOnStartClaimed),
  ])

  return { effort, isPaneShown: shown, isOpenOnStartClaimed: claimed }
}

/** 入れ替えのあとに書き戻す（初期値と同じ値は書かない）。 */
export async function restoreCarriedState($: EngineInterface, carried: CarriedState): Promise<void> {
  if (carried.effort !== null) await update($, sessionEffort, () => carried.effort)
  if (carried.isPaneShown) await update($, isPaneShown, () => true)
  if (carried.isOpenOnStartClaimed) await update($, isOpenOnStartClaimed, () => true)
}
