import type { EngineInterface } from 'claude-code'

export const PANE_ID = 'cockpit'
export const PANE_TITLE = 'Cockpit'

/**
 * dock（トランスクリプトの横）で開くときに求める、ターミナル幅に対する割合。
 * トランスクリプト側を狭めすぎないよう 40%（エンジンの上限は 45%。人がドラッグで変えた幅はそちらが優先）。
 */
export const DOCK_RATIO = 0.4

/** ターミナルの幅から、dock で求める幅。幅が分からなければ求めない（エンジンの既定の割合）。 */
export function dockColumns(terminalColumns: number | undefined): number | undefined {
  return terminalColumns && terminalColumns > 0 ? Math.max(24, Math.floor(terminalColumns * DOCK_RATIO)) : undefined
}

/** ペインを開く。full なら全画面（ウィンドウ全体）で開く（Esc で元の位置に戻る）。 */
export async function openPane($: EngineInterface, options: { full?: boolean; terminalColumns?: number } = {}) {
  const columns = dockColumns(options.terminalColumns)

  return $.ui.open({
    id: PANE_ID,
    title: PANE_TITLE,
    ...(columns === undefined ? {} : { columns }),
    ...(options.full ? { placement: 'full' as const } : {}),
  })
}

// 幅の確認用（#14、一時的）：ターミナルの dock で最後に描いたときの本文の幅。
// モジュールの変数なので、再読み込みで消える（次に描いたときにまた入る）。
let lastBodyColumns: number | null = null

export function notePaneColumns(columns: number): void {
  lastBodyColumns = columns
}

export function paneColumns(): number | null {
  return lastBodyColumns
}

/** エンジン側の記録で判定する（モジュールの再読み込み後も正しい）。 */
export async function isPaneOpen($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes()

  return panes.some(pane => pane.id === PANE_ID)
}
