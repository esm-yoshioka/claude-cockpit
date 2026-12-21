// レイアウト（#14）：行を上から積み、短い要約は左右 2 列、長いセクションは全幅。40 桁未満のターミナルはタブ。
import { expect, test } from 'claude-code/testing'

import { FEATURES } from '../hooks/features'
import { dockColumns } from '../hooks/core/pane'
import { tabKey, TITLE_BAR_LABEL } from '../hooks/view/pane'
import { canPair, MIN_COLUMN_WIDTH, pairWidth, pairWidths, pickTab, ROWS, rowsFor, TABS, tabsFor } from '../hooks/view/layout'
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

const PRESENTATION = { isFullscreen: true, columns: 200 }

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await $.command.run({ command: 'cockpit', args: '', origin: { kind: 'composer' }, presentation: PRESENTATION })
}

async function mount($: TestEngine, surface: 'terminal' | 'desktop', columns: number) {
  return $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns } })
}

async function shown($: TestEngine, surface: 'terminal' | 'desktop', columns: number) {
  const ui = await mount($, surface, columns)
  const textNodes = await ui.findAll({ type: 'Text' })
  const texts = textNodes.map(node => node.text)
  const nodes = await ui.findAll({ type: 'Button' })
  await ui.unmount()
  // 選んでいるタブは反転した Text（#31）。
  const selectedTab = textNodes.find(node => node.props.inverse === true && node.text.trim() !== TITLE_BAR_LABEL)?.text.trim()

  return { texts, buttons: nodes.map(node => node.key), selectedTab }
}

/** 見出しが出てくる順に、セクションの id を並べる。 */
function order(texts: string[]): string[] {
  return texts.flatMap(text => FEATURES.filter(feature => feature.title === text).map(feature => feature.id))
}

const ROW_ORDER = ROWS.flatMap(row => (row.kind === 'full' ? row.ids : [...row.left, ...row.right]))

test('段の表示：行の順（今の状況 → 作業の中身 → コード）に並べ、タブは出さない（2 列でも 1 列でも）', async ($, on) => {
  engine(on, WORLD)
  await start($)
  for (const surface of ['terminal', 'desktop'] as const) {
    for (const columns of [120, 60]) {
      const { texts, buttons } = await shown($, surface, columns)
      const ids = order(texts)
      expect(ids).toEqual(ROW_ORDER.filter(id => ids.includes(id)))
      expect(ids).toContain('branch')
      expect(ids).toContain('files')
      expect(buttons.some(key => key?.startsWith('tab:'))).toBe(false)
    }
  }
})

test('Desktop は狭くてもタブにしない', async ($, on) => {
  engine(on, WORLD)
  await start($)
  const { texts, buttons } = await shown($, 'desktop', 30)
  expect(order(texts)).toContain('files')
  expect(buttons.some(key => key?.startsWith('tab:'))).toBe(false)
})

test('40 桁未満のターミナル：タブで切り替える（最初は OVERVIEW）', async ($, on) => {
  engine(on, WORLD)
  await start($)
  let { texts, buttons, selectedTab } = await shown($, 'terminal', 30)
  expect(buttons).toContain(tabKey('overview'))
  expect(buttons).toContain(tabKey('code'))
  expect(selectedTab).toBe('OVERVIEW')
  expect(texts).toContain(title('branch'))
  expect(texts).not.toContain(title('files'))

  const ui = await mount($, 'terminal', 30)
  await ui.press({ key: tabKey('code') })
  await ui.unmount()
  ;({ texts, selectedTab } = await shown($, 'terminal', 30))
  expect(selectedTab).toBe('CODE')
  expect(texts).toContain(title('files'))
  expect(texts).toContain(title('commits'))
  expect(texts).not.toContain(title('branch'))
})

test('40 桁未満のターミナル：中身の無いタブは出さない', async ($, on) => {
  engine(on, WORLD)
  await start($)
  const { buttons } = await shown($, 'terminal', 30)
  expect(buttons).not.toContain(tabKey('agents'))
  expect(buttons).not.toContain(tabKey('plan'))
})

test('2 列にするのは各列が 36 桁以上取れるときだけ', () => {
  expect(canPair(MIN_COLUMN_WIDTH * 2 + 1)).toBe(false)
  expect(canPair(MIN_COLUMN_WIDTH * 2 + 2)).toBe(true)
  expect(canPair(74)).toBe(true)
  expect(pairWidth(120)).toBe(59)
})

test('2 列の幅は左 6 : 右 4、右が 36 桁を割るなら半々', () => {
  // WQHD の dock（約 112 桁）
  expect(pairWidths(112)).toEqual([66, 44])
  expect(pairWidths(120)).toEqual([70, 48])
  // フル HD の dock（約 84 桁）では右が 36 桁を割るので半々
  expect(pairWidths(84)).toEqual([41, 41])
})

// #30：段ごとに割合が違うと、右の列の始まる位置が段でずれる。
test('2 列の段はどれも同じ幅で分ける（ターン ｜ テスト・ビルドもセッションの段と同じ）', async ($, on) => {
  engine(on, GITHUB)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('tool.check', () => ({ decision: 'allow' }))
  on('tool.call', () => ({ result: 'ok', text: 'ok' }))
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
  // ターン ｜ テスト・ビルド の段に中身を入れる
  await $.turn.start({ turnId: 't1', text: 'テストを流して' })
  await $.tool.call({ tool: 'Bash', command: 'npm test' } as never)

  for (const columns of [84, 112]) {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, bodyColumns: columns } })
    const tree = await ui.drawn()
    await ui.unmount()
    const pairs: number[][] = []
    type Node = { props?: { key?: string; width?: number }; children?: unknown[] }
    const walk = (node: unknown) => {
      if (typeof node !== 'object' || node === null) return
      const kids = ((node as Node).children ?? []) as Node[]
      const left = kids.find(kid => kid?.props?.key === 'left')
      const right = kids.find(kid => kid?.props?.key === 'right')
      if (left && right) pairs.push([left.props?.width ?? -1, right.props?.width ?? -1])
      kids.forEach(walk)
    }
    walk(tree)
    // ターン ｜ テスト・ビルド の段も、セッションの段と同じ幅（112 桁なら 6 : 4。前は半々だった）
    expect(pairs.length).toBeGreaterThanOrEqual(1)
    for (const pair of pairs) expect(pair).toEqual(pairWidths(columns))
  }
})

test('配置に無いセクションは最後に全幅、OVERVIEW タブの末尾に出る。タブの選択は中身のあるものから', () => {
  expect(rowsFor(['session', 'extra']).at(-1)).toEqual({ kind: 'full', ids: ['extra'] })
  expect(tabsFor(['extra'])[0]!.features).toContain('extra')
  const visible = TABS.filter(tab => tab.id !== 'overview')
  expect(pickTab(visible, 'overview')?.id).toBe(visible[0]!.id)
  expect(pickTab(visible, 'pr')?.id).toBe('pr')
  expect(pickTab([], 'pr')).toBe(null)
})

test('全セクションが配置（行とタブ）に載っている', () => {
  const inRows = new Set(ROW_ORDER)
  const inTabs = new Set(TABS.flatMap(tab => tab.features))
  for (const feature of FEATURES) {
    expect(inRows.has(feature.id)).toBe(true)
    expect(inTabs.has(feature.id)).toBe(true)
  }
})

test('開くときはターミナル幅の 40% を求め、/cockpit full は全画面で開く（ボタンは出さない）', async ($, on) => {
  const opens: { columns?: number; placement?: string }[] = []
  on('ui.open', { id: 'cockpit' }, async (_, e, next) => {
    opens.push({ columns: e.columns, placement: e.placement })

    return next(e)
  })
  engine(on, WORLD)
  await start($)
  expect(opens[0]).toEqual({ columns: 80, placement: undefined })
  expect(dockColumns(undefined)).toBe(undefined)
  expect(dockColumns(50)).toBe(24)

  await $.command.run({ command: 'cockpit', args: 'full', origin: { kind: 'composer' }, presentation: PRESENTATION })
  expect(opens.at(-1)?.placement).toBe('full')

  // 「全画面」ボタンは出さない（ヘッダーのボタンは「更新」だけ）。全画面では「Esc で戻る」を添える。
  for (const surface of ['terminal', 'desktop'] as const) {
    expect((await shown($, surface, 120)).buttons.filter(key => !key?.startsWith('tab:'))).not.toContain('full')
  }

  const full = await $.ui.mount({ ...PANE, surface: 'terminal', props: { ...PANE.props, placement: 'full', bodyColumns: 200 } })
  const texts = (await full.findAll({ type: 'Text' })).map(node => node.text)
  await full.unmount()
  expect(texts).toContain('Esc で戻る')
})
