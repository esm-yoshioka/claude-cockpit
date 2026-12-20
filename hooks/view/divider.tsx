// まとまりの見出しの行（#27・#31）。今の状況・作業の中身・コードのまとまりの頭に 1 本ずつ、
// 「━━ STATUS ━━━━」のように見出しを兼ねた線を引く。色はまとまりごと（core/theme.ts の GROUP_COLOR）。
//
// 作業中（メインのターンかサブエージェントが実行中）だけ、線の上を彗星（·•●）が流れる（部品 = core/ticker.ts の flow）。
// 作業中でないとき・設定 motion がオフのとき・部品を置けない面では、止まった線（view/ticker.tsx の tickerLine が決める）。
// 考え方は scasella/claude-flightdeck（MIT）の「作業中だけ動く区切り線」を参考にした。ソースは流用していない。
import type { ElementTable, PluginOptions, RenderElement } from 'claude-code'

import type { CockpitFeatureState } from '../../types'
import type { ViewContext } from '../core/feature'
import { GROUP_COLOR, GROUP_LABEL } from '../core/theme'
import type { LayoutGroup } from './layout'
import { tickerLine } from './ticker'

/** 設定（userConfig の motion）。既定はオン（false・"false" を明示したときだけオフ）。 */
export function isMotionOn(options: PluginOptions): boolean {
  const value = options.motion

  return value !== false && value !== 'false'
}

// 読み込み時はオン（設定を読むまでの既定）。
let motion = true

/** 設定を読み込む。register から呼ぶ（設定を変えると読み込み直される）。 */
export function configureMotion(options: PluginOptions): void {
  motion = isMotionOn(options)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 作業中か：メインのターンが実行中（turn の reason が null）か、実行中のサブエージェントがある。
 * イベントから組み立てた状態（featureState の turn・agents）を読むだけで、feature の中身は変えない。
 */
export function isWorking(featureState: CockpitFeatureState): boolean {
  const turn = featureState.turn
  if (isRecord(turn) && typeof turn.turnId === 'string' && turn.reason === null) return true
  const agents = featureState.agents
  if (isRecord(agents) && Array.isArray(agents.agents)) {
    return agents.agents.some(agent => isRecord(agent) && agent.status === 'running')
  }

  return false
}

/** まとまりの見出しの行。id はペインの中で線ごとに別にする。 */
export function dividerLine(
  ui: ElementTable,
  view: ViewContext,
  id: string,
  working: boolean,
  group: LayoutGroup,
): RenderElement {
  const running = working && motion

  // 見た目（線は薄く、見出しと彗星は濃く）は一続きごとに core/ticker.ts の flowSegments が決める。
  return tickerLine(ui, view, `divider-${id}`, { kind: 'flow', running, label: GROUP_LABEL[group], color: GROUP_COLOR[group] })
}
