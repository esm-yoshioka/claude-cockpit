// レイアウト（#14）：広い表示は 3 段、狭いターミナルはタブ。中身の無いセクション・タブは出さない。
import { expect, test } from 'claude-code/testing'

import { FEATURES } from '../hooks/features'
import { DOCK_COLUMNS } from '../hooks/core/pane'
import { FULL_KEY, tabKey } from '../hooks/view/pane'
import { COLUMN_GAP, MIN_COLUMN_WIDTH, packColumns, pickTab, TABS, tabsFor, TIERS, tiersFor } from '../hooks/view/layout'
import { cockpit, engine, GITHUB, PANE } from './helpers'
import type { TestEngine } from './helpers'

const title = (id: string) => FEATURES.find(feature => feature.id === id)!.title

// ブランチ・変更ファイル・コミットに中身があり、ほかの git / gh は失敗（エラーもセクションの中身として出る）。
const WORLD = {
  ...GITHUB,
  'git branch --show-current': { exitCode: 0, stdout: 'main\n' },
  'git status --porcelain=v1 -z': { exitCode: 0, stdout: ' M a.ts\0' },
  'git diff --cached --numstat -z': { exitCode: 0, stdout: '' },
  'git diff --numstat -z': { exitCode: 0, stdout: '1\t0\ta.ts\0' },
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

async function mount($: TestEngine, surface: 'terminal' | 'desktop', columns: number) {
  return $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns } })
}

async function shown($: TestEngine, surface: 'terminal' | 'desktop', columns: number) {
  const ui = await mount($, surface, columns)
  const texts = (await ui.findAll({ type: 'Text' })).map(node => node.text)
  const nodes = await ui.findAll({ type: 'Button' })
  await ui.unmount()

  return { texts, buttons: nodes.map(node => node.key), labels: nodes.map(node => node.text) }
}

/** 見出しが出てくる順に、セクションの id を並べる。 */
function order(texts: string[]): string[] {
  return texts.flatMap(text => FEATURES.filter(feature => feature.title === text).map(feature => feature.id))
}

test('広い表示：上段（セッション・ブランチ）→ 中段 → 下段の順に並べ、タブは出さない', async ($, on) => {
  engine(on, WORLD)
  await start($)
  for (const surface of ['terminal', 'desktop'] as const) {
    const { texts, buttons } = await shown($, surface, 160)
    const ids = order(texts)
    const expected = TIERS.flat(2).filter(id => ids.includes(id))
    expect(ids).toEqual(expected)
    expect(ids).toContain('branch')
    expect(ids).toContain('files')
    expect(buttons.some(key => key?.startsWith('tab:'))).toBe(false)
  }
})

test('Desktop は狭くても段の表示（列が縦に積まれる）', async ($, on) => {
  engine(on, WORLD)
  await start($)
  const { texts, buttons } = await shown($, 'desktop', 50)
  expect(order(texts)).toContain('files')
  expect(order(texts)).toContain('branch')
  expect(buttons.some(key => key?.startsWith('tab:'))).toBe(false)
})

test('狭いターミナル：タブで切り替える（最初は概要）', async ($, on) => {
  engine(on, WORLD)
  await start($)
  let { texts, buttons, labels } = await shown($, 'terminal', 60)
  expect(buttons).toContain(tabKey('overview'))
  expect(buttons).toContain(tabKey('code'))
  expect(labels).toContain('[概要]')
  expect(texts).toContain(title('branch'))
  expect(texts).not.toContain(title('files'))

  const ui = await mount($, 'terminal', 60)
  await ui.press({ key: tabKey('code') })
  await ui.unmount()
  ;({ texts, labels } = await shown($, 'terminal', 60))
  expect(labels).toContain('[ファイル・コミット]')
  expect(texts).toContain(title('files'))
  expect(texts).toContain(title('commits'))
  expect(texts).not.toContain(title('branch'))
})

test('狭いターミナル：中身の無いタブは出さない', async ($, on) => {
  engine(on, WORLD)
  await start($)
  const { buttons } = await shown($, 'terminal', 60)
  // サブエージェント・作業計画／テストはまだ何も無い。
  expect(buttons).not.toContain(tabKey('agents'))
  expect(buttons).not.toContain(tabKey('plan'))
})

test('packColumns：最小幅を割らない数ずつ行に分け、列の幅を決める', () => {
  expect(packColumns(['a', 'b', 'c', 'd'], 160)).toEqual([{ columns: ['a', 'b', 'c', 'd'], width: 38 }])
  const narrow = packColumns(['a', 'b', 'c', 'd'], 100)
  expect(narrow.map(row => row.columns)).toEqual([['a', 'b'], ['c', 'd']])
  expect(narrow[0]!.width).toBeGreaterThanOrEqual(MIN_COLUMN_WIDTH)
  expect(narrow[0]!.width * 2 + COLUMN_GAP).toBeLessThanOrEqual(100)
  expect(packColumns(['a'], 50)).toEqual([{ columns: ['a'], width: 50 }])
  expect(packColumns([], 100)).toEqual([])
})

test('配置に無いセクションは下段／概要タブの末尾に出る。タブの選択は中身のあるものから', () => {
  expect(tiersFor(['session', 'extra']).at(-1)!.at(-1)).toEqual(['extra'])
  expect(tabsFor(['extra'])[0]!.features).toContain('extra')
  const visible = TABS.filter(tab => tab.id !== 'overview')
  expect(pickTab(visible, 'overview')?.id).toBe(visible[0]!.id)
  expect(pickTab(visible, 'pr')?.id).toBe('pr')
  expect(pickTab([], 'pr')).toBe(null)
})

test('全セクションが配置（段とタブ）に載っている', () => {
  const inTiers = new Set(TIERS.flat(2))
  const inTabs = new Set(TABS.flatMap(tab => tab.features))
  for (const feature of FEATURES) {
    expect(inTiers.has(feature.id)).toBe(true)
    expect(inTabs.has(feature.id)).toBe(true)
  }
})

test('開くときは dock の幅を広めに求め、/cockpit full と「全画面」ボタンは全画面で開く', async ($, on) => {
  const opens: { columns?: number; placement?: string }[] = []
  on('ui.open', { id: 'cockpit' }, async (_, e, next) => {
    opens.push({ columns: e.columns, placement: e.placement })

    return next(e)
  })
  engine(on, WORLD)
  await start($)
  expect(opens[0]).toEqual({ columns: DOCK_COLUMNS, placement: undefined })

  await $.command.run({
    command: 'cockpit',
    args: 'full',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
  expect(opens.at(-1)?.placement).toBe('full')

  // ターミナルの dock には「全画面」ボタン、全画面では「Esc で戻る」。Desktop にはボタンを出さない。
  const ui = await mount($, 'terminal', 60)
  expect((await ui.findAll({ type: 'Button' })).map(node => node.key)).toContain(FULL_KEY)
  await ui.press({ key: FULL_KEY })
  await ui.unmount()
  expect(opens.at(-1)?.placement).toBe('full')
  expect((await shown($, 'desktop', 120)).buttons).not.toContain(FULL_KEY)

  const full = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, placement: 'full', bodyColumns: 200 } })
  const texts = (await full.findAll({ type: 'Text' })).map(node => node.text)
  await full.unmount()
  expect(texts).toContain('Esc で戻る')
})
