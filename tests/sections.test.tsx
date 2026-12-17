// 表示するセクションと順番（#24）：設定（userConfig の sections）で選ぶ。
import { expect, test } from 'claude-code/testing'

import { FEATURES, parseSections } from '../hooks/features'
import { tabKey } from '../hooks/view/pane'
import { ROWS, rowsFor, sortRows, sortTabs, TABS, tabsFor } from '../hooks/view/layout'
import { engine, GITHUB, PANE } from './helpers'
import type { TestEngine } from './helpers'

const ALL = FEATURES.map(feature => feature.id)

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
  await $.command.run({
    command: 'cockpit',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 200 },
  })
}

async function mount($: TestEngine, surface: 'terminal' | 'desktop', columns: number) {
  return $.ui.mount({ ...PANE, surface, props: { ...PANE.props, bodyColumns: columns } })
}

async function shown($: TestEngine, surface: 'terminal' | 'desktop', columns: number) {
  const ui = await mount($, surface, columns)
  const texts = (await ui.findAll({ type: 'Text' })).map(node => node.text)
  const buttons = (await ui.findAll({ type: 'Button' })).map(node => node.key)
  await ui.unmount()

  return { texts, buttons }
}

/** 見出しが出てくる順に、セクションの id を並べる。 */
function order(texts: string[]): string[] {
  return texts.flatMap(text => FEATURES.filter(feature => feature.title === text).map(feature => feature.id))
}

const rowOrder = (rows: ReturnType<typeof rowsFor>) =>
  rows.flatMap(row => (row.kind === 'full' ? row.ids : [...row.left, ...row.right]))

// ---- 設定の値 ----

test('設定の値：カンマ・空白・改行区切り、大文字小文字は区別しない。知らない id と重複は捨て、空なら null', () => {
  expect(parseSections('')).toBe(null)
  expect(parseSections(undefined)).toBe(null)
  expect(parseSections(' session, Turn\nbranch  pr ')).toEqual(['session', 'turn', 'branch', 'pr'])
  expect(parseSections('files,files,branch')).toEqual(['files', 'branch'])
  expect(parseSections('session, nosuch')).toEqual(['session'])
  expect(parseSections(['pr', 'issue'])).toEqual(['pr', 'issue'])
  // 知らない id だけ（打ち間違いなど）は空と同じ扱い＝全セクション
  expect(parseSections('nosuch, other')).toBe(null)
})

// ---- 並べ方 ----

test('設定が無いとき：段とタブは今の配置のまま', () => {
  expect(rowsFor(ALL)).toEqual([...ROWS])
  expect(rowsFor(ALL, null)).toEqual([...ROWS])
  expect(tabsFor(ALL)).toEqual([...TABS])
  expect(tabsFor(ALL, null)).toEqual([...TABS])
})

test('段：中のセクションのうち最も前に書かれたものの順に並べ、左右は固定で各列の中だけ書いた順にする', () => {
  const rows = sortRows(ROWS, ['issue', 'files', 'permissions', 'pr', 'session', 'turn'])
  expect(rows).toEqual([
    { kind: 'full', ids: ['issue'] },
    { kind: 'pair', left: ['files'], right: ['commits'] },
    { kind: 'pair', left: ['session'], right: ['permissions', 'pr', 'branch'], leftShare: 0.6 },
    { kind: 'pair', left: ['turn'], right: ['checks'] },
    // 書かれていない段は今の順のまま最後に
    { kind: 'full', ids: ['tasks'] },
    { kind: 'full', ids: ['agents'] },
    { kind: 'full', ids: ['log'] },
    { kind: 'full', ids: ['worktrees'] },
  ])
})

test('タブ：中のセクションのうち最も前に書かれたものの順に並べ、タブの中も書いた順にする', () => {
  const tabs = sortTabs(TABS, ['checks', 'turn', 'files', 'session'])
  expect(tabs.map(tab => tab.id)).toEqual(['plan', 'overview', 'code', 'issue', 'pr', 'agents', 'log'])
  expect(tabs.find(tab => tab.id === 'plan')!.features).toEqual(['checks', 'tasks'])
  expect(tabs.find(tab => tab.id === 'overview')!.features).toEqual(['turn', 'session', 'branch', 'permissions'])
})

// ---- 表示と取得 ----

// テストの環境ではセッションのデータが無くセッションのセクションは出ないので、中身のある files・commits・branch で確かめる。
test(
  '設定に書いたセクションだけを設定の順に出し（左右は固定）、書かなかったセクションは取得もしない',
  { options: { sections: 'commits, branch, files' } },
  async ($, on) => {
    const { calls } = engine(on, WORLD)
    await start($)
    for (const surface of ['terminal', 'desktop'] as const) {
      for (const columns of [120, 60]) {
        const { texts } = await shown($, surface, columns)
        // 変更ファイル ｜ コミットの段が先（commits を最初に書いた）。左右は固定なので files が左
        expect(order(texts)).toEqual(['files', 'commits', 'branch'])
      }
    }
    for (const prefix of ['gh pr', 'gh issue', 'git worktree']) {
      expect(calls.filter(line => line.startsWith(prefix))).toEqual([])
    }
    // 書いたセクションは取得している
    expect(calls).toContain('git branch --show-current')
    expect(calls).toContain('git status --porcelain=v1 -z')
    // コミットは分岐元の確認（git symbolic-ref）から始める。テストの環境では分岐元が無いので git log までは進まない
    expect(calls.some(line => line.startsWith('git symbolic-ref'))).toBe(true)
  },
)

test(
  '40 桁未満のターミナル：タブも設定の順（最初のタブが選ばれる）、タブの中は書いた順',
  { options: { sections: 'commits, branch, files' } },
  async ($, on) => {
    engine(on, WORLD)
    await start($)
    let { texts, buttons } = await shown($, 'terminal', 30)
    const tabs = buttons.filter(key => key?.startsWith('tab:'))
    expect(tabs).toEqual([tabKey('code'), tabKey('overview')])
    expect(order(texts)).toEqual(['commits', 'files'])

    const ui = await mount($, 'terminal', 30)
    await ui.press({ key: tabKey('overview') })
    await ui.unmount()
    ;({ texts } = await shown($, 'terminal', 30))
    expect(order(texts)).toEqual(['branch'])
  },
)

test('設定が空：全セクションを今の順番で出す', { options: { sections: '' } }, async ($, on) => {
  engine(on, WORLD)
  await start($)
  const expected = rowOrder([...ROWS])
  for (const surface of ['terminal', 'desktop'] as const) {
    const { texts } = await shown($, surface, 120)
    const ids = order(texts)
    expect(ids).toEqual(expected.filter(id => ids.includes(id)))
    expect(ids).toContain('branch')
    expect(ids).toContain('files')
    expect(ids).toContain('commits')
  }
})
