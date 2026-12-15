// ペインの描画。$.state を読むだけで、書き込みはしない。
import type { EngineInterface, RenderElement, RenderInput } from 'claude-code'

import type { CockpitGh, CockpitRepo, CockpitSnapshot } from '../../types'
import { isApplicable } from '../core/feature'
import type { ViewContext } from '../core/feature'
import { refresh } from '../core/refresh'
import { readPaneState } from '../core/state'
import { FEATURES } from '../features'

export const NOT_REPO_TEXT = 'git/GitHub リポジトリではありません'
export const GH_LOGIN_TEXT = 'gh auth login が必要'
export const GH_MISSING_TEXT = 'gh が見つかりません（GitHub の情報は表示できません）'
export const LOADING_TEXT = '読み込み中…'

export async function renderPane($: EngineInterface, e: RenderInput<'Pane'>): Promise<RenderElement> {
  const ui = $.ui.resolve(e)
  const { Box, Text, Button } = ui
  const { snapshot: snap, isRefreshing: busy, featureState } = await readPaneState($)

  if (e.props.placement === 'widget') {
    return (
      <Box>
        <Text wrap="truncate">{glance(snap)}</Text>
      </Box>
    )
  }

  const now = await $.clock.now()
  const view: ViewContext = { surface: e.surface, columns: e.props.bodyColumns, snapshot: snap, now }

  const sections = FEATURES.filter(feature => isApplicable(feature, snap.repo, snap.gh)).flatMap(feature => {
    const result = snap.sections[feature.id]
    if (result && !result.ok) {
      return [
        <Text key={feature.id} color="error" wrap="truncate">
          {feature.title}: {result.error}
        </Text>,
      ]
    }
    const drawn = feature.render(ui, { data: result?.data, local: featureState[feature.id] }, view)

    return drawn === null ? [] : [drawn]
  })

  return (
    <Box flexDirection="column" gap={1}>
      <Box flexDirection="row" justifyContent="space-between" gap={1}>
        <Text bold wrap="truncate">
          {heading(snap.repo)}
        </Text>
        <Box flexDirection="row" gap={1}>
          <Text dimColor>{statusText(snap, busy)}</Text>
          <Button key="refresh" onPress={() => refresh($)}>
            更新
          </Button>
        </Box>
      </Box>
      {snap.updatedAt !== null && repoNotice(ui, snap.repo)}
      {snap.updatedAt !== null && snap.repo.kind === 'github' && ghNotice(ui, snap.gh)}
      {sections}
    </Box>
  )
}

function heading(repo: CockpitRepo): string {
  return repo.kind === 'github' ? repo.slug : 'Cockpit'
}

function statusText(snap: CockpitSnapshot, busy: boolean): string {
  if (busy) return '取得中…'
  if (snap.updatedAt === null) return LOADING_TEXT

  return `${formatClock(snap.updatedAt)} 更新`
}

function repoNotice(ui: ReturnType<EngineInterface['ui']['resolve']>, repo: CockpitRepo): RenderElement | null {
  const { Text } = ui
  if (repo.kind === 'none') return <Text dimColor>{NOT_REPO_TEXT}</Text>
  if (repo.kind === 'error') return <Text color="error">{repo.message}</Text>

  return null
}

function ghNotice(ui: ReturnType<EngineInterface['ui']['resolve']>, gh: CockpitGh): RenderElement | null {
  const { Text } = ui
  if (gh === 'unauthenticated') return <Text color="warning">{GH_LOGIN_TEXT}</Text>
  if (gh === 'missing') return <Text color="warning">{GH_MISSING_TEXT}</Text>
  if (gh === 'error') return <Text color="error">gh の状態を確認できませんでした</Text>

  return null
}

function glance(snap: CockpitSnapshot): string {
  if (snap.updatedAt === null) return `Cockpit · ${LOADING_TEXT}`
  if (snap.repo.kind === 'github') return `Cockpit · ${snap.repo.slug}`

  return `Cockpit · ${NOT_REPO_TEXT}`
}

function formatClock(epochMs: number): string {
  const date = new Date(epochMs)
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}
