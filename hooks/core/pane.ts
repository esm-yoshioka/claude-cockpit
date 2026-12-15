import type { EngineInterface } from 'claude-code'

export const PANE_ID = 'cockpit'
export const PANE_TITLE = 'Cockpit'

/** エンジン側の記録で判定する（モジュールの再読み込み後も正しい）。 */
export async function isPaneOpen($: EngineInterface): Promise<boolean> {
  const panes = await $.ui.panes()

  return panes.some(pane => pane.id === PANE_ID)
}
