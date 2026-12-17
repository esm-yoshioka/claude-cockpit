// セッションの開始時にペインを開く（userConfig の openOnStart、#28）。
//
// session.start からの open は人が頼んでいない open なので、ターミナルが狭いと描かれないまま待つ
// （$.ui.panes() で isPlaced: false。144 桁から、前に開いて手で閉じていなければ 110 桁から描かれる）。
// 待っている間は取得せず（isPaneOpen が isPlaced を見る）、描かれたら 1 回取得する。
import type { EngineInterface, PluginOptions } from 'claude-code'

import { isPaneOpen, openPane } from './pane'
import { refresh } from './refresh'
import { claimOpenOnStart } from './state'

/** 設定（userConfig の openOnStart）。既定はオン（false・"false" を明示したときだけオフ）。 */
export function isOpenOnStart(options: PluginOptions): boolean {
  const value = options.openOnStart

  return value !== false && value !== 'false'
}

// 描かれないまま待っているペインが、描かれたら取得するための印（同じ読み込みの中だけ。
// 再読み込みで消えても、描かれたあとは 2 分ごとの取得が拾う）。
let isWaitingForPlacement = false
let isCheckScheduled = false

/** 読み込みのたびに印を消す（register から呼ぶ）。 */
export function resetStartup(): void {
  isWaitingForPlacement = false
  isCheckScheduled = false
}

/**
 * ペインを開き、描かれたら取得する。プロセスで 1 回だけ（再読み込み・有効化の session.start では開かない）。
 * ターミナルの幅はまだ分からないので、dock の幅は求めない（エンジンの既定の割合。ドラッグで変えた幅はそちらが優先）。
 */
export async function openOnStart($: EngineInterface): Promise<void> {
  if (!(await claimOpenOnStart($))) return

  const opened = await openPane($)
  if (opened.isPlaced) {
    await refresh($)
  } else {
    isWaitingForPlacement = true
  }
}

/**
 * ペインの描画のたびに呼ぶ：待っていたペインが描かれたら、フックの外（タイマー）で 1 回だけ取得する。
 * 描画中は $.state に書けないので、ここでは予約だけする。
 */
export function refreshWhenPlaced($: EngineInterface): void {
  if (!isWaitingForPlacement || isCheckScheduled) return
  isCheckScheduled = true
  $.clock.after(0, async () => {
    try {
      if (isWaitingForPlacement && (await isPaneOpen($))) {
        isWaitingForPlacement = false
        await refresh($)
      }
    } catch {
      // 取得の失敗は refresh 側で表示に反映済み。
    } finally {
      isCheckScheduled = false
    }
  })
}
