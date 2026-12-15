import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { formatDateTime } from '../hooks/core/format'
import { storeKey } from '../hooks/core/issue'
import {
  issueViewArgv,
  MAX_BODY_CHARS,
  MAX_COMMENT_CHARS,
  MAX_COMMENTS,
  NO_ISSUE_TEXT,
  NOT_FOUND_TEXT,
  parseChecklist,
  preview,
  READ_ERROR_TEXT,
  toIssueDetail,
  BODY_ROWS,
} from '../hooks/features/issue'
import { cockpit, engine, GITHUB, PANE, SURFACES, texts } from './helpers'
import type { Reply, TestEngine, World } from './helpers'

const VIEW = issueViewArgv(12).join(' ')
const KEY = storeKey('octo/hello', 'main')

function issueWorld(reply: Reply, extra: World = {}): World {
  return { ...GITHUB, 'git branch --show-current': { exitCode: 0, stdout: 'main\n' }, [VIEW]: reply, ...extra }
}

function issueJson(issue: Record<string, unknown>): Reply {
  return {
    exitCode: 0,
    stdout: JSON.stringify({
      number: 12,
      title: 'ログイン画面を直す',
      state: 'OPEN',
      labels: [],
      assignees: [],
      body: '',
      comments: [],
      url: 'https://github.com/octo/hello/issues/12',
      ...issue,
    }),
  }
}

function comment(id: string, login: string, createdAt: string, body: string) {
  return { id, author: { login }, authorAssociation: 'OWNER', body, createdAt, reactionGroups: [], url: '' }
}

function setup(on: On, world: World, store: Record<string, unknown> = { [KEY]: 12 }) {
  const base = engine(on, world)
  mock.store(on, store)

  return base
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

const LONG_BODY = Array.from({ length: 12 }, (_, i) => `本文の ${i + 1} 行目`).join('\n')

test('タイトル・状態・ラベル・担当者・本文・チェック項目・コメント（新しい順）を出す', async ($, on) => {
  setup(
    on,
    issueWorld(
      issueJson({
        labels: [{ id: 'L1', name: 'bug', color: 'd73a4a' }, { id: 'L2', name: 'ui', color: '000000' }],
        assignees: [{ id: 'U1', login: 'alice', name: 'Alice' }],
        body: '## 要件\n- [x] 画面を作る\n- [ ] 入力チェック\n  * [X] 下位の項目\n- [ ] テストを書く\n\n```md\n- [ ] コード内の項目は数えない\n```',
        comments: [
          comment('IC_1', 'bob', '2026-12-14T01:00:00Z', '最初のコメント'),
          comment('IC_2', 'carol', '2026-12-15T10:30:00Z', '新しいコメント'),
        ],
      }),
    ),
  )
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('対応中の issue')
    expect(shown).toContain('#12 ログイン画面を直す')
    expect(shown).toContain('オープン')
    expect(shown).toContain('ラベル: bug, ui')
    expect(shown).toContain('担当: alice')
    expect(shown).toContain('2/4 完了')
    expect(shown).toContain('☐ 入力チェック')
    expect(shown).toContain('☐ テストを書く')
    expect(shown).not.toContain('☐ 画面を作る')
    expect(shown).not.toContain('☐ コード内の項目は数えない')
    expect(shown).toContain('コメント 2 件')

    const newer = shown.indexOf(`carol · ${formatDateTime(Date.parse('2026-12-15T10:30:00Z'))}`)
    const older = shown.indexOf(`bob · ${formatDateTime(Date.parse('2026-12-14T01:00:00Z'))}`)
    expect(newer).toBeGreaterThan(-1)
    expect(older).toBeGreaterThan(newer)
    expect(shown.indexOf('新しいコメント')).toBeLessThan(shown.indexOf('最初のコメント'))
  }
})

test('チェック項目もコメントも無ければ進捗は出さず、本文の Markdown は整えて出す', async ($, on) => {
  setup(on, issueWorld(issueJson({ body: '## 説明\n説明だけ\n- 普通の箇条書き\n- [リンク](https://example.com) と `code`' })))
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('#12 ログイン画面を直す')
    expect(shown).toContain('説明')
    expect(shown).toContain('説明だけ')
    expect(shown).toContain('・普通の箇条書き')
    expect(shown).toContain('・リンク と code')
    expect(shown.some(text => text.includes('完了'))).toBe(false)
    expect(shown.some(text => text.startsWith('☐'))).toBe(false)
    expect(shown).toContain('コメントなし')
  }
})

test('クローズ済みの issue は対応中から外れたものとして扱い、本文やコメントは出さない', async ($, on) => {
  setup(on, issueWorld(issueJson({ state: 'CLOSED', body: '本文' })))
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('対応中の issue なし（#12 はクローズ済み）')
    expect(shown).toContain('（ログイン画面を直す）')
    expect(shown).not.toContain('本文')
    expect(shown.some(text => text.startsWith('コメント'))).toBe(false)
  }
})

test('長い本文は折りたたみ、ボタンで開閉する', async ($, on) => {
  setup(on, issueWorld(issueJson({ body: LONG_BODY })))
  await start($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const read = async () => (await ui.findAll({ type: 'Text' })).map(node => node.text)

    let shown = await read()
    // 先頭 BODY_ROWS 行だけ
    expect(shown).toContain('本文の 1 行目')
    expect(shown).toContain(`本文の ${BODY_ROWS} 行目`)
    expect(shown).not.toContain(`本文の ${BODY_ROWS + 1} 行目`)
    expect((await ui.find({ key: 'issue-body' }))?.text).toBe('全文を表示（12 行）')

    await ui.press({ key: 'issue-body' })
    shown = await read()
    expect(shown).toContain('本文の 12 行目')
    expect((await ui.find({ key: 'issue-body' }))?.text).toBe('折りたたむ')

    await ui.press({ key: 'issue-body' })
    shown = await read()
    expect(shown).not.toContain('本文の 12 行目')
    expect((await ui.find({ key: 'issue-body' }))?.text).toBe('全文を表示（12 行）')
    await ui.unmount()
  }
})

test('短い本文にはボタンを出さない', async ($, on) => {
  setup(on, issueWorld(issueJson({ body: '短い本文' })))
  await start($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await ui.find({ key: 'issue-body' })).toBe(undefined)
    await ui.unmount()
  }
})

test('長いコメントは 1 件ずつ折りたたみ、4 件目以降はボタンで開く', async ($, on) => {
  const comments = Array.from({ length: 7 }, (_, i) =>
    comment(`IC_${i + 1}`, `user${i + 1}`, `2026-12-0${i + 1}T00:00:00Z`, i === 6 ? LONG_BODY : `コメント ${i + 1}`),
  )
  setup(on, issueWorld(issueJson({ comments })))
  await start($)

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const read = async () => (await ui.findAll({ type: 'Text' })).map(node => node.text)

    let shown = await read()
    expect(shown).toContain('コメント 7 件')
    // 新しい 3 件（7〜5）だけ
    expect(shown).toContain('コメント 5')
    expect(shown).not.toContain('コメント 4')
    expect(shown).not.toContain('本文の 12 行目')
    expect((await ui.find({ key: 'issue-comments' }))?.text).toBe('ほか 4 件を表示')
    expect(await ui.find({ key: 'issue-comment-IC_6' })).toBe(undefined)

    await ui.press({ key: 'issue-comment-IC_7' })
    expect(await read()).toContain('本文の 12 行目')

    await ui.press({ key: 'issue-comments' })
    shown = await read()
    expect(shown).toContain('コメント 1')
    expect(shown).toContain('コメント 2')
    expect((await ui.find({ key: 'issue-comments' }))?.text).toBe('最新 3 件だけ表示')

    // 戻しておく（viewState はペインで共有）
    await ui.press({ key: 'issue-comments' })
    await ui.press({ key: 'issue-comment-IC_7' })
    await ui.unmount()
  }
})

test('gh 未ログインなら番号だけ出し、gh issue view は呼ばない', async ($, on) => {
  const { calls } = setup(
    on,
    issueWorld(issueJson({ body: '- [ ] 項目' }), {
      'gh auth status --hostname github.com': { exitCode: 1, stderr: 'You are not logged into any GitHub hosts.' },
    }),
  )
  await start($)

  expect(calls).not.toContain(VIEW)
  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('gh auth login が必要')
    expect(shown).toContain('対応中の issue')
    expect(shown).toContain('#12')
    expect(shown).not.toContain('#12 ログイン画面を直す')
    expect(shown.some(text => text.includes('完了'))).toBe(false)
  }
})

test('対応中の issue が無ければ gh issue view は呼ばない', async ($, on) => {
  const { calls } = setup(on, issueWorld(issueJson({})), {})
  await start($)

  expect(calls.some(line => line.startsWith('gh issue view'))).toBe(false)
  for (const surface of SURFACES) expect(await texts(surface, $)).toContain(NO_ISSUE_TEXT)
})

test('issue が見つからなければ、番号と短い案内を出す', async ($, on) => {
  setup(
    on,
    issueWorld({
      exitCode: 1,
      stderr: 'GraphQL: Could not resolve to an issue or pull request with the number of 12. (repository.issue)\n',
    }),
  )
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('#12')
    expect(shown).toContain(NOT_FOUND_TEXT)
    expect(shown.some(text => text.includes('GraphQL'))).toBe(false)
  }
})

test('gh がそれ以外で失敗したら、番号は残し、このセクションにだけ短いエラーを出す', async ($, on) => {
  setup(on, issueWorld({ exitCode: 1, stderr: 'HTTP 502: Bad Gateway (https://api.github.com/graphql)\nmore' }))
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('対応中の issue')
    expect(shown).toContain('#12')
    expect(shown).toContain('HTTP 502: Bad Gateway (https://api.github.com/graphql)')
    expect(shown).not.toContain(NOT_FOUND_TEXT)
    // ほかのセクションには出ない
    expect(shown.filter(text => text.includes('HTTP 502'))).toHaveLength(1)
    expect(shown).toContain('octo/hello')
    expect(shown).not.toContain('gh auth login が必要')
  }
})

test('gh の出力が JSON でなければエラーにする', async ($, on) => {
  setup(on, issueWorld({ exitCode: 0, stdout: 'not json' }))
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('#12')
    expect(shown).toContain(READ_ERROR_TEXT)
  }
})

test('チェック項目の読み取り', async () => {
  expect(parseChecklist('- [x] a\n- [ ] b\n* [X] c\n  - [ ] d\n1. [ ] e\n+ [x] f')).toEqual({
    done: 3,
    total: 6,
    unchecked: ['b', 'd', 'e'],
  })
  expect(parseChecklist('\t- [ ] タブで字下げ\r\n- [x] CRLF\r\n')).toEqual({ done: 1, total: 2, unchecked: ['タブで字下げ'] })

  // 項目が無ければ null
  expect(parseChecklist('')).toBe(null)
  expect(parseChecklist('- 普通の箇条書き\n- [リンク](x)\n- [ ]\n[ ] 先頭の記号なし\n-[ ] 空白なし')).toBe(null)

  // コードブロックの中は数えない（``` と ~~~、長いフェンス、閉じ忘れ）
  expect(parseChecklist('```\n- [ ] a\n```\n- [ ] b')).toEqual({ done: 0, total: 1, unchecked: ['b'] })
  expect(parseChecklist('~~~\n- [ ] a\n```\n- [ ] b\n~~~\n- [x] c')).toEqual({ done: 1, total: 1, unchecked: [] })
  expect(parseChecklist('````md\n```\n- [ ] a\n```\n````\n- [ ] b')).toEqual({ done: 0, total: 1, unchecked: ['b'] })
  expect(parseChecklist('- [x] a\n```\n- [ ] b')).toEqual({ done: 1, total: 1, unchecked: [] })

  // HTML コメント（issue テンプレートの説明）の中は数えない
  expect(parseChecklist('<!-- - [ ] a -->\n- [ ] b')).toEqual({ done: 0, total: 1, unchecked: ['b'] })
  expect(parseChecklist('<!--\n- [ ] a\n-->\n- [x] b')).toEqual({ done: 1, total: 1, unchecked: [] })
})

test('gh の JSON を描画に要る形に縮める（本文・コメントの上限）', async () => {
  const comments = Array.from({ length: MAX_COMMENTS + 5 }, (_, i) =>
    comment(`IC_${i}`, `u${i}`, new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString(), 'x'.repeat(MAX_COMMENT_CHARS + 10)),
  )
  const body = `- [ ] 先頭\n${'y'.repeat(MAX_BODY_CHARS)}\n- [x] 切られる位置の項目`
  const data = toIssueDetail(
    {
      number: 12,
      title: 't',
      state: 'OPEN',
      labels: [{ name: 'bug' }],
      assignees: [{ login: 'alice' }],
      body,
      comments,
      url: 'u',
    },
    12,
  )

  expect(data.body.length).toBe(MAX_BODY_CHARS)
  expect(data.isBodyCut).toBe(true)
  // チェック項目は切る前の本文から数える
  expect(data.checklist).toEqual({ done: 1, total: 2, unchecked: ['先頭'] })
  expect(data.commentCount).toBe(MAX_COMMENTS + 5)
  expect(data.comments).toHaveLength(MAX_COMMENTS)
  expect(data.comments[0]!.id).toBe(`IC_${MAX_COMMENTS + 4}`)
  expect(data.comments[0]!.body.length).toBe(MAX_COMMENT_CHARS)
  expect(data.comments[0]!.isCut).toBe(true)
  expect(data.labels).toEqual(['bug'])
  expect(data.assignees).toEqual(['alice'])

  expect(preview('短い')).toEqual({ text: '短い', isLong: false })
  expect(preview(LONG_BODY).isLong).toBe(true)
  expect(preview('z'.repeat(1_000)).text.length).toBeLessThan(1_000)
})
