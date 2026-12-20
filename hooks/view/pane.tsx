// ペインの描画。$.state を読むだけで、書き込みはしない。
import type { EngineInterface, RenderElement, RenderInput } from 'claude-code'

import type { CockpitFeatureState, CockpitGh, CockpitJson, CockpitRepo, CockpitSnapshot } from '../../types'
import { isApplicable } from '../core/feature'
import type { Feature, ViewContext } from '../core/feature'
import { formatClock } from '../core/format'
import { refresh } from '../core/refresh'
import { readPaneState, readSessionLive, updateViewState } from '../core/state'
import { ROLE } from '../core/theme'
import { configuredOrder, enabledFeatures } from '../features'
import { openedAgentId } from '../features/agents'
import { dividerLine, isWorking } from './divider'
import {
  canPair,
  COLUMN_GAP,
  isWide,
  LAYOUT_STATE_KEY,
  pairWidths,
  pickTab,
  rowGroup,
  rowsFor,
  savedTab,
  tabsFor,
} from './layout'
import type { LayoutGroup, LayoutRow } from './layout'
import { isInlineSummary, renderSummary, summaryLines } from './summary'

export const NOT_REPO_TEXT = 'git/GitHub リポジトリではありません'
export const GH_LOGIN_TEXT = 'gh auth login が必要'
export const GH_MISSING_TEXT = 'gh が見つかりません（GitHub の情報は表示できません）'
export const LOADING_TEXT = '読み込み中…'

/** 狭い表示のタブのボタンの key。 */
export const tabKey = (id: string) => `tab:${id}`

export type PaneOptions = {
  /** 時間で変わる部分を部品（Client）で描き直すか（#22）。既定は true。false なら描画したときの値で止める。 */
  canTick?: boolean
}

/** ペイン全体を描けなかったときの 1 行の表示（後ろに理由が続く）。 */
export const PANE_ERROR_TEXT = '描画できませんでした'

/**
 * ペインを描く。配置・枠・状態の読み込みなどで例外が出たら、空のペインやエンジン側のエラーにせず、
 * 理由つきの 1 行を返す。セクション単位の失敗は renderBody がそのセクションの中で受ける。
 */
export async function renderPane(
  $: EngineInterface,
  e: RenderInput<'Pane'>,
  options: PaneOptions = {},
): Promise<RenderElement> {
  try {
    return await drawPane($, e, options)
  } catch (err) {
    // ここで resolve に失敗したら描けるものが無いので、エンジンに任せる。
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box>
        <Text color={ROLE.fail} wrap="truncate">
          {`${PANE_ERROR_TEXT}: ${paneErrorReason(err)}`}
        </Text>
      </Box>
    )
  }
}

/** 例外の理由を 1 行にする（複数行のメッセージは最初の行だけ）。 */
export function paneErrorReason(err: unknown): string {
  const message = err instanceof Error ? err.message || err.name : String(err)
  const line = message.split(/\r?\n/).find(part => part.trim().length > 0)?.trim()

  return line ?? '理由不明'
}

/** 描いた段と、そのまとまり（区切り線を引く位置を決める）。 */
type DrawnRow = { group: LayoutGroup | null; element: RenderElement }

async function drawPane($: EngineInterface, e: RenderInput<'Pane'>, options: PaneOptions): Promise<RenderElement> {
  const ui = $.ui.resolve(e)
  const { Box, Text, Button } = ui
  const { snapshot: snap, isRefreshing: busy, featureState, viewState } = await readPaneState($)

  if (e.props.placement === 'widget') {
    return (
      <Box>
        <Text wrap="truncate">{glance(snap)}</Text>
      </Box>
    )
  }

  const [now, live] = await Promise.all([$.clock.now(), readSessionLive($)])
  const view: ViewContext = {
    surface: e.surface,
    columns: e.props.bodyColumns,
    snapshot: snap,
    now,
    live,
    canTick: options.canTick !== false,
    // サブエージェントのカードで選んでいるエージェント（ログの絞り込み、#26）。
    selectedAgentId: selectedAgent(featureState, viewState),
  }

  // 各セクションは「見出し + 本文」。見出しはここで描き、feature は本文だけを返す。
  // 設定（sections）で選んだセクションだけ。並びは段・タブの組み立て（rowsFor / tabsFor）で設定の順にする。
  const applicable = enabledFeatures().filter(feature => isApplicable(feature, snap.repo, snap.gh))
  const byId = new Map(applicable.map(feature => [feature.id, feature]))

  const header = headerRow($, ui, snap, busy, e.props.placement)
  const repoLine = snap.updatedAt !== null ? repoNotice(ui, snap.repo) : null
  const ghLine = snap.updatedAt !== null && snap.repo.kind === 'github' ? ghNotice(ui, snap.gh) : null

  // プロンプトの上（inline）では、全セクションを積まずに数行の要約にする（#25。view/summary.tsx）。
  if (isInlineSummary(e.props.placement, e.props.scroll?.bodyRows)) {
    const enabled = new Set(applicable.map(feature => feature.id))
    const lines = summaryLines({ snapshot: snap, featureState, live, now, enabled })

    return renderSummary(ui, lines, header, repoLine, ghLine)
  }

  const renderBody = (feature: Feature, columns: number): RenderElement | null => {
    const result = snap.sections[feature.id]
    if (result && !result.ok) {
      return (
        <Text color={ROLE.fail} wrap="truncate">
          {result.error}
        </Text>
      )
    }
    try {
      const setViewState = (fn: (prev: CockpitJson | undefined) => CockpitJson) => {
        updateViewState($, feature.id, fn).catch(() => {
          // 書けなくても表示が切り替わらないだけ。
        })
      }

      return feature.render(
        ui,
        { data: result?.data, local: featureState[feature.id], viewState: viewState[feature.id], setViewState },
        { ...view, columns },
      )
    } catch (err) {
      // 1 つのセクションの描画失敗でペイン全体を落とさない。
      return (
        <Text color={ROLE.fail} wrap="truncate">
          表示できませんでした: {err instanceof Error ? err.message : String(err)}
        </Text>
      )
    }
  }

  // まずペインの幅で描いて、中身のある（null でない）セクションを知る。
  const width = view.columns
  const bodies = new Map(applicable.map(feature => [feature.id, renderBody(feature, width)]))
  const hasBody = (id: string) => bodies.get(id) != null

  const section = (id: string, columns: number): RenderElement | null => {
    const feature = byId.get(id)
    if (!feature) return null
    // 列の幅がペインの幅と違えば、その幅で描き直す（各セクションは columns に合わせて切り詰める）。
    const body = columns === width ? bodies.get(id) : renderBody(feature, columns)
    if (body == null) return null

    // 見出しは太字の短い英語の名前（#31）。色はまとまりの見出しの行に任せ、ここでは付けない。
    return (
      <Box key={id} flexDirection="column">
        <Text bold>{feature.title}</Text>
        {body}
      </Box>
    )
  }

  let sections: RenderElement | null
  if (isWide(e.surface, width)) {
    // 行を上から積む。左右の行は、2 列にできる幅で両側に中身があるときだけ並べ、
    // 片側が空ならもう片側を全幅に、幅が足りなければ縦に積む。中身の無いセクション・行は詰める。
    // 同じ列のセクションの間も、段の間も 1 行空ける（どこまでがひと固まりか分かるように）。
    const stack = (ids: readonly string[], columns: number) => ids.filter(hasBody).map(id => section(id, columns))
    const drawRow = (row: LayoutRow, r: number): RenderElement | null => {
      if (row.kind === 'full') {
        const ids = row.ids.filter(hasBody)

        return ids.length === 0 ? null : <Box key={`row-${r}`} flexDirection="column" gap={1}>{stack(ids, width)}</Box>
      }
      const left = row.left.filter(hasBody)
      const right = row.right.filter(hasBody)
      if (left.length === 0 && right.length === 0) return null
      if (left.length === 0 || right.length === 0 || !canPair(width)) {
        return <Box key={`row-${r}`} flexDirection="column" gap={1}>{stack([...left, ...right], width)}</Box>
      }
      const [leftWidth, rightWidth] = pairWidths(width)

      return (
        <Box key={`row-${r}`} flexDirection="row" gap={COLUMN_GAP}>
          <Box key="left" flexDirection="column" gap={1} width={leftWidth} flexShrink={1}>
            {stack(left, leftWidth)}
          </Box>
          <Box key="right" flexDirection="column" gap={1} width={rightWidth} flexShrink={1}>
            {stack(right, rightWidth)}
          </Box>
        </Box>
      )
    }
    const drawn = rowsFor(applicable.map(feature => feature.id), configuredOrder()).flatMap((row, r): DrawnRow[] => {
      const element = drawRow(row, r)

      return element === null ? [] : [{ group: rowGroup(row), element }]
    })
    // まとまり（今の状況・作業の中身・コード）ごとに、頭に見出しの行を引く（#27・#31）。作業中だけ線が流れる。
    // 見出しの行のすぐ下に段を置き、段の間・まとまりの間は 1 行空ける。
    const working = isWorking(featureState)
    const blocks: { key: string; heading: RenderElement | null; rows: RenderElement[] }[] = []
    let current: LayoutGroup | null = null
    drawn.forEach(({ group, element }, i) => {
      if (group !== null && group !== current) {
        blocks.push({ key: `group-${i}`, heading: dividerLine(ui, view, String(i), working, group), rows: [] })
        current = group
      }
      // 配置に無いセクションだけの段（group が null）は、前のまとまりに続ける。
      if (blocks.length === 0) blocks.push({ key: 'group-none', heading: null, rows: [] })
      blocks.at(-1)!.rows.push(element)
    })
    sections = (
      <Box flexDirection="column" gap={1}>
        {blocks.map(block => (
          <Box key={block.key} flexDirection="column">
            {block.heading}
            <Box flexDirection="column" gap={1}>
              {block.rows}
            </Box>
          </Box>
        ))}
      </Box>
    )
  } else {
    // 狭い表示：中身のあるタブだけを並べ、選んだタブのセクションを出す。
    const tabs = tabsFor(applicable.map(feature => feature.id), configuredOrder()).filter(tab => tab.features.some(hasBody))
    const selected = pickTab(tabs, savedTab(viewState[LAYOUT_STATE_KEY]))
    const selectTab = (id: string) => {
      updateViewState($, LAYOUT_STATE_KEY, () => ({ tab: id })).catch(() => {
        // 書けなくてもタブが切り替わらないだけ。
      })
    }
    sections = selected && (
      <Box flexDirection="column" gap={1}>
        {tabs.length > 1 && (
          <Box flexDirection="row" flexWrap="wrap" gap={1}>
            {/* 選んでいるタブは反転・太字（色が無くても分かる、#31）、ほかは薄く。 */}
            {tabs.map(tab =>
              tab.id === selected.id ? (
                <Button key={tabKey(tab.id)} label={tab.label} onPress={() => selectTab(tab.id)}>
                  <Text bold inverse color={ROLE.accent}>{` ${tab.label} `}</Text>
                </Button>
              ) : (
                <Button key={tabKey(tab.id)} dimColor onPress={() => selectTab(tab.id)}>
                  {` ${tab.label} `}
                </Button>
              ),
            )}
          </Box>
        )}
        {selected.features.filter(hasBody).map(id => section(id, width))}
      </Box>
    )
  }

  return (
    <Box flexDirection="column" gap={1}>
      {header}
      {repoLine}
      {ghLine}
      {sections}
    </Box>
  )
}

/** タイトルバーの頭に反転して出すペインの名前。 */
export const TITLE_BAR_LABEL = 'COCKPIT'

/** ペインの見出しの行（タイトルバー）：ペインの名前・リポジトリ・更新時刻（全画面なら「Esc で戻る」）・更新ボタン。 */
function headerRow(
  $: EngineInterface,
  ui: ReturnType<EngineInterface['ui']['resolve']>,
  snap: CockpitSnapshot,
  busy: boolean,
  placement: string,
): RenderElement {
  const { Box, Text, Button } = ui

  return (
    <Box key="header" flexDirection="row" justifyContent="space-between" gap={1}>
      <Box flexDirection="row" gap={1} flexShrink={1} minWidth={0}>
        <Box flexShrink={0}>
          <Text bold inverse color={ROLE.accent}>{` ${TITLE_BAR_LABEL} `}</Text>
        </Box>
        {snap.repo.kind === 'github' && (
          <Text bold wrap="truncate">
            {snap.repo.slug}
          </Text>
        )}
      </Box>
      <Box flexDirection="row" gap={1} flexShrink={0}>
        <Text dimColor>{statusText(snap, busy)}</Text>
        {placement === 'full' && <Text dimColor>Esc で戻る</Text>}
        <Button key="refresh" onPress={() => refresh($)}>
          更新
        </Button>
      </Box>
    </Box>
  )
}

function statusText(snap: CockpitSnapshot, busy: boolean): string {
  if (busy) return '取得中…'
  if (snap.updatedAt === null) return LOADING_TEXT

  return `${formatClock(snap.updatedAt)} 更新`
}

function repoNotice(ui: ReturnType<EngineInterface['ui']['resolve']>, repo: CockpitRepo): RenderElement | null {
  const { Text } = ui
  if (repo.kind === 'none') return <Text dimColor>{NOT_REPO_TEXT}</Text>
  if (repo.kind === 'error') return <Text color={ROLE.fail}>{repo.message}</Text>

  return null
}

function ghNotice(ui: ReturnType<EngineInterface['ui']['resolve']>, gh: CockpitGh): RenderElement | null {
  const { Text } = ui
  if (gh === 'unauthenticated') return <Text color={ROLE.attention}>{GH_LOGIN_TEXT}</Text>
  if (gh === 'missing') return <Text color={ROLE.attention}>{GH_MISSING_TEXT}</Text>
  if (gh === 'error') return <Text color={ROLE.fail}>gh の状態を確認できませんでした</Text>

  return null
}

function glance(snap: CockpitSnapshot): string {
  if (snap.updatedAt === null) return `Cockpit · ${LOADING_TEXT}`
  if (snap.repo.kind === 'github') return `Cockpit · ${snap.repo.slug}`

  return `Cockpit · ${NOT_REPO_TEXT}`
}

/** サブエージェントのセクションを出していて、カードで選んで詳細を開いているエージェントの id（#26）。 */
function selectedAgent(featureState: CockpitFeatureState, viewState: CockpitFeatureState): string | null {
  if (!enabledFeatures().some(feature => feature.id === 'agents')) return null

  return openedAgentId(featureState['agents'], viewState['agents'])
}
