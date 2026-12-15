import type { EngineInterface } from 'claude-code'

export const PANE_ID = 'cockpit'
export const PANE_TITLE = 'Cockpit'

/**
 * dock（トランスクリプトの横）で開くときに求める幅。エンジンはターミナル幅の 45% までに抑えるので、
 * 大きめに求めて「取れるだけ広く」開く（人がドラッグで変えた幅はそちらが優先される）。
 */
export const DOCK_COLUMNS = 200

/** ペインを開く。full なら全画面（ウィンドウ全体）で開く（Esc で元の位置に戻る）。 */
export async function openPane($: EngineInterface, full = false) {
  return $.ui.open({ id: PANE_ID, title: PANE_TITLE, columns: DOCK_COLUMNS, ...(full ? { placement: 'full' as const } : {}) })
}

/** エンジン側の記録で判定する（モジュールの再読み込み後も正しい）。 */
export async function isPaneOpen($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes()

  return panes.some(pane => pane.id === PANE_ID)
}
