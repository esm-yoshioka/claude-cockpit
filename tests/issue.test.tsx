import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { findIssueNumber, isPersonPrompt, parseIssueArg, storeKey } from '../hooks/core/issue'
import { NO_ISSUE_TEXT } from '../hooks/features/issue'
import { cockpit, engine, GITHUB, SURFACES, texts } from './helpers'
import type { TestEngine, World } from './helpers'

const BRANCH = 'git branch --show-current'
const KEY = storeKey('octo/hello', 'main')

function issueWorld(branch = 'main'): World {
  return { ...GITHUB, [BRANCH]: { exitCode: 0, stdout: `${branch}\n` } }
}

/** エンジンの代わり + $.store + プロンプトの行き先（届いた本文を記録）。 */
function setup(on: On, world: World, store: Record<string, unknown> = {}) {
  const base = engine(on, world)
  mock.store(on, store)
  const delivered: string[] = []
  on('prompt.submit', (_, e) => {
    delivered.push(e.text)

    return { text: e.text }
  })

  return { ...base, delivered }
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
}

async function submit($: TestEngine, clock: { advance: (ms: number) => Promise<void> }, text: string) {
  const result = await $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })
  await clock.advance(1)

  return result
}

test('プロンプトの #番号 が 1 つだけなら覚え（複数なら変えない）、本文はそのまま通す', async ($, on) => {
  const { clock, delivered } = setup(on, issueWorld())
  await start($)
  await cockpit($)

  const text = '#12 を対応して'
  await submit($, clock, text)
  expect(delivered).toEqual([text])
  expect((await cockpit($, 'issue')).text).toBe('対応中の issue: #12')

  // 複数の issue に触れる指示では切り替えない。
  await submit($, clock, '#7・#8・#9 を閉じて')
  expect((await cockpit($, 'issue')).text).toBe('対応中の issue: #12')

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('対応中の issue')
    expect(shown).toContain('#12')
  }
})

test('&#123; や C#1 は issue 番号として拾わない', async ($, on) => {
  const { clock } = setup(on, issueWorld())
  await start($)

  await submit($, clock, 'エンティティ &#123; と言語 C#1 の話')
  expect((await cockpit($, 'issue')).text).toBe('対応中の issue はありません。')
})

test('番号はブランチごとに分かれる', async ($, on) => {
  const world = issueWorld('main')
  const { clock } = setup(on, world)
  await start($)

  await submit($, clock, '#5 をやる')
  expect((await cockpit($, 'issue')).text).toBe('対応中の issue: #5')

  world[BRANCH] = { exitCode: 0, stdout: 'feat/other\n' }
  expect((await cockpit($, 'issue')).text).toBe('対応中の issue はありません。')
})

test('/cockpit issue で指定・解除し、不正な値は使い方を返す', async ($, on) => {
  setup(on, issueWorld())
  await start($)
  await cockpit($)

  expect((await cockpit($, 'issue 42')).text).toBe('対応中の issue を #42 にしました。')
  expect(await texts('desktop', $)).toContain('#42')

  expect((await cockpit($, 'issue #43')).text).toBe('対応中の issue を #43 にしました。')
  expect((await cockpit($, 'issue abc')).text).toContain('使い方')
  expect((await cockpit($, 'issue 0')).text).toContain('使い方')

  expect((await cockpit($, 'issue clear')).text).toBe('対応中の issue を解除しました。')
  for (const surface of SURFACES) {
    expect(await texts(surface, $)).toContain(NO_ISSUE_TEXT)
  }
})

test('保存済みの番号はセッションを開き直しても表示される', async ($, on) => {
  setup(on, issueWorld(), { [KEY]: 7 })
  await start($)
  await cockpit($)

  for (const surface of SURFACES) {
    expect(await texts(surface, $)).toContain('#7')
  }
})

test('GitHub リポジトリでなければ保存しない', async ($, on) => {
  const world: World = { 'git rev-parse --show-toplevel': { exitCode: 128, stderr: 'fatal: not a git repository' } }
  const { clock } = setup(on, world)
  await start($)

  await submit($, clock, '#5 をやる')
  expect((await cockpit($, 'issue 5')).text).toBe('git/GitHub リポジトリではないため、対応中の issue は使えません。')

  // あとで GitHub リポジトリになっても、さきほどの #5 は保存されていない
  Object.assign(world, issueWorld())
  expect((await cockpit($, 'issue')).text).toBe('対応中の issue はありません。')
})

test('detached HEAD では保存しない', async ($, on) => {
  const world = issueWorld('')
  const { clock } = setup(on, world)
  await start($)

  await submit($, clock, '#5 をやる')
  expect((await cockpit($, 'issue 5')).text).toContain('detached HEAD')

  world[BRANCH] = { exitCode: 0, stdout: 'main\n' }
  expect((await cockpit($, 'issue')).text).toBe('対応中の issue はありません。')
})

test('git が動かなくてもプロンプトはそのまま届く', async ($, on) => {
  const { clock, delivered } = setup(on, { ...GITHUB, 'git rev-parse --show-toplevel': 'missing' })
  await start($)

  const result = await submit($, clock, '#9 を直す')
  expect(result.text).toBe('#9 を直す')
  expect(delivered).toEqual(['#9 を直す'])
})

test('番号の検出と引数の読み取り', async () => {
  expect(findIssueNumber('#12 と #34')).toBe(null)
  expect(findIssueNumber('#7・#8・#9 を閉じて')).toBe(null)
  expect(findIssueNumber('#12 の続き。#12 を直して')).toBe(12)
  expect(findIssueNumber('対応#12 を')).toBe(12)
  expect(findIssueNumber('(#8)')).toBe(8)
  expect(findIssueNumber('#0 と #3')).toBe(3)
  expect(findIssueNumber('#12abc')).toBe(null)
  expect(findIssueNumber('a#1 &#2 C#3')).toBe(null)
  expect(findIssueNumber('番号なし')).toBe(null)

  expect(parseIssueArg('42')).toBe(42)
  expect(parseIssueArg('#42')).toBe(42)
  expect(parseIssueArg('0')).toBe(null)
  expect(parseIssueArg('4x')).toBe(null)

  expect(isPersonPrompt({ origin: { kind: 'composer' } })).toBe(true)
  expect(isPersonPrompt({ origin: { kind: 'composer' }, command: { name: 'cockpit' } })).toBe(false)
  expect(isPersonPrompt({ origin: { kind: 'composer' }, isMeta: true })).toBe(false)
  expect(isPersonPrompt({ origin: { kind: 'task-notification' } } as never)).toBe(false)
})
