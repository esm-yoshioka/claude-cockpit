// ペインに並ぶセクション（表示順）。各 issue で実装したものをここに足す。
// 設定（userConfig の sections）で、表示するセクションとその順番を選べる（#24）。
import type { PluginOptions } from 'claude-code'

import type { Feature } from '../core/feature'
import { agentsFeature } from './agents'
import { branchFeature } from './branch'
import { checksFeature } from './checks'
import { commitsFeature } from './commits'
import { filesFeature } from './files'
import { issueFeature } from './issue'
import { logFeature } from './log'
import { permissionsFeature } from './permissions'
import { prFeature } from './pr'
import { sessionFeature } from './session'
import { tasksFeature } from './tasks'
import { turnFeature } from './turn'
import { worktreesFeature } from './worktrees'

export const FEATURES: readonly Feature[] = [
  sessionFeature,
  turnFeature,
  tasksFeature,
  branchFeature,
  filesFeature,
  commitsFeature,
  worktreesFeature,
  prFeature,
  checksFeature,
  agentsFeature,
  logFeature,
  permissionsFeature,
  issueFeature,
]

/**
 * 設定（userConfig の sections）の値から、表示するセクションの id を書いた順に返す。
 * カンマ・空白・改行区切りで、大文字小文字は区別しない。知らない id と重複は無視する。
 * 空（または知らない id だけ）なら null = 全セクションを今の順番で出す。
 */
export function parseSections(value: unknown): string[] | null {
  const items = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : typeof value === 'string'
      ? [value]
      : []
  const known = new Set(FEATURES.map(feature => feature.id))
  const ids = items
    .flatMap(item => item.split(/[\s,]+/))
    .map(item => item.trim().toLowerCase())
    .filter(id => known.has(id))
  const unique = [...new Set(ids)]

  return unique.length > 0 ? unique : null
}

// 読み込み時は全セクション（設定を読むまでの既定）。
let sectionOrder: readonly string[] | null = null

/** 設定（userConfig の sections）を読み込む。register から呼ぶ（設定を変えると読み込み直される）。 */
export function configureSections(options: PluginOptions): void {
  sectionOrder = parseSections(options.sections)
}

/** 設定で選んだセクションの id（書いた順）。設定が空なら null（全セクション・今の順番）。 */
export function configuredOrder(): readonly string[] | null {
  return sectionOrder
}

/** 表示・取得するセクション（FEATURES の順）。設定に書かれていないものは除く。 */
export function enabledFeatures(): readonly Feature[] {
  const order = sectionOrder
  if (order === null) return FEATURES
  const shown = new Set(order)

  return FEATURES.filter(feature => shown.has(feature.id))
}
