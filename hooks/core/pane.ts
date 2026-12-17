import type { EngineInterface } from 'claude-code'

export const PANE_ID = 'cockpit'
export const PANE_TITLE = 'Cockpit'

/**
 * dock（トランスクリプトの横）で開くときに求める、ターミナル幅に対する割合。
 * トランスクリプト側を狭めすぎないよう 40%（エンジンの上限は 45%。人がドラッグで変えた幅はそちらが優先）。
 */
export const DOCK_RATIO = 0.4

/**
 * プロンプトの上（inline）に入るときに求める本文の行数（#25）：見出し 1 + 要約 6 + 案内 1。
 * dock では無視される。人がドラッグで変えた高さはそちらが優先。中身が少なければ枠は中身に合わせて縮む。
 */
export const INLINE_ROWS = 8

/** ターミナルの幅から、dock で求める幅。幅が分からなければ求めない（エンジンの既定の割合）。 */
export function dockColumns(terminalColumns: number | undefined): number | undefined {
  return terminalColumns && terminalColumns > 0 ? Math.max(24, Math.floor(terminalColumns * DOCK_RATIO)) : undefined
}

/**
 * ペインを開く。full なら全画面（ウィンドウ全体）で開く（Esc で元の位置に戻る）。
 * inline の高さ（rows）は full でも求める（Esc で戻ったときの高さになる）。
 */
export async function openPane($: EngineInterface, options: { full?: boolean; terminalColumns?: number } = {}) {
  const columns = dockColumns(options.terminalColumns)

  return $.ui.open({
    id: PANE_ID,
    title: PANE_TITLE,
    rows: INLINE_ROWS,
    ...(columns === undefined ? {} : { columns }),
    ...(options.full ? { placement: 'full' as const } : {}),
  })
}

/**
 * ペインが開いて描かれているか。エンジン側の記録で判定する（モジュールの再読み込み後も正しい）。
 * 人が頼んでいない open（session.start など）で狭いターミナルに描かれないまま待っている間（isPlaced: false）は
 * 開いていないとみなす（定期取得を走らせない。/cockpit は閉じずに開いて描かせる）。
 */
export async function isPaneOpen($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes()

  return panes.some(pane => pane.id === PANE_ID && pane.isPlaced)
}
