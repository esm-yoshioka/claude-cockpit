// ペインが読む値（$.state）と、その読み書き。
// validate の決まりで atom はこのファイルに置き、$.state の読み書きもここに集める。
import { atom, read, update } from 'claude-code'
import type { EngineInterface } from 'claude-code'

import type { CockpitFeatureState, CockpitJson, CockpitSnapshot } from '../../types'
import { FEATURES } from '../features'
import type { CockpitEvents, FeatureReducer } from './feature'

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

export async function saveSnapshot($: EngineInterface, value: CockpitSnapshot): Promise<void> {
  await update($, snapshot, () => value)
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
  const reducers = FEATURES.flatMap(feature => {
    const reducer = feature.reduce?.[name] as FeatureReducer<K> | undefined

    return reducer ? [{ id: feature.id, reducer }] : []
  })
  if (reducers.length === 0) return

  const now = await $.clock.now()
  await update($, featureState, prev => {
    let next = prev
    for (const { id, reducer } of reducers) {
      try {
        const value = reducer(prev[id], e, now)
        if (value !== undefined) next = { ...next, [id]: value }
      } catch {
        // この feature だけ今回のイベントを取りこぼす。
      }
    }

    return next
  })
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
