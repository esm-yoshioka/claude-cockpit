import { expect, test } from 'claude-code/testing'

import { ciSummary, classifyCheck, PR_VIEW_ARGV, toPrData } from '../hooks/features/pr'
import { cockpit, engine, GITHUB, SURFACES, texts } from './helpers'
import type { Reply, World } from './helpers'

const PR_VIEW = PR_VIEW_ARGV.join(' ')

function prWorld(reply: Reply): World {
  return { ...GITHUB, [PR_VIEW]: reply }
}

function prJson(pr: Record<string, unknown>): Reply {
  return { exitCode: 0, stdout: JSON.stringify(pr) }
}

const success = (name: string) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion: 'SUCCESS' })
const failure = (name: string) => ({ __typename: 'CheckRun', name, status: 'COMPLETED', conclusion: 'FAILURE' })
const running = (name: string) => ({ __typename: 'CheckRun', name, status: 'IN_PROGRESS', conclusion: '' })

async function start($: Parameters<typeof cockpit>[0]) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

test('open の PR：番号・タイトル・状態・レビュー・CI の件数と失敗したチェック名', async ($, on) => {
  engine(
    on,
    prWorld(
      prJson({
        number: 42,
        title: 'ログインを直す',
        state: 'OPEN',
        isDraft: false,
        reviewDecision: 'APPROVED',
        url: 'https://github.com/octo/hello/pull/42',
        statusCheckRollup: [
          success('build'),
          success('lint'),
          { __typename: 'StatusContext', context: 'ci/legacy', state: 'SUCCESS' },
          { __typename: 'CheckRun', name: 'docs', status: 'COMPLETED', conclusion: 'NEUTRAL' },
          { __typename: 'CheckRun', name: 'deploy', status: 'COMPLETED', conclusion: 'SKIPPED' },
          success('unit'),
          failure('e2e'),
          { __typename: 'StatusContext', context: 'ci/external', state: 'ERROR' },
          running('slow'),
          { __typename: 'CheckRun', name: 'queued', status: 'QUEUED', conclusion: '' },
        ],
      }),
    ),
  )
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('PR / CI')
    expect(shown).toContain('#42 ログインを直す')
    expect(shown).toContain('open')
    expect(shown).toContain('承認済み')
    expect(shown).toContain('CI: 成功 5 / 失敗 2 / 実行中 2')
    expect(shown).toContain('✗ e2e')
    expect(shown).toContain('✗ ci/external')
    expect(shown).not.toContain('✗ build')
    expect(shown).not.toContain('PR なし')
  }
})

test('draft の PR は open より draft を優先し、0 件の区分は出さない', async ($, on) => {
  engine(
    on,
    prWorld(
      prJson({
        number: 7,
        title: '作業中',
        state: 'OPEN',
        isDraft: true,
        reviewDecision: 'REVIEW_REQUIRED',
        url: 'https://github.com/octo/hello/pull/7',
        statusCheckRollup: [running('build'), running('test')],
      }),
    ),
  )
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('#7 作業中')
    expect(shown).toContain('draft')
    expect(shown).not.toContain('open')
    expect(shown).toContain('レビュー待ち')
    expect(shown).toContain('CI: 実行中 2')
    expect(shown.some(text => text.startsWith('✗'))).toBe(false)
  }
})

test('merged の PR、チェックがなければ「CI: チェックなし」', async ($, on) => {
  engine(
    on,
    prWorld(
      prJson({
        number: 3,
        title: '済んだ変更',
        state: 'MERGED',
        isDraft: false,
        reviewDecision: '',
        url: 'https://github.com/octo/hello/pull/3',
        statusCheckRollup: [],
      }),
    ),
  )
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('#3 済んだ変更')
    expect(shown).toContain('merged')
    expect(shown).toContain('CI: チェックなし')
    for (const label of ['承認済み', '修正依頼', 'レビュー待ち']) expect(shown).not.toContain(label)
  }
})

test('closed の PR と修正依頼', async ($, on) => {
  engine(
    on,
    prWorld(
      prJson({
        number: 9,
        title: '取り下げ',
        state: 'CLOSED',
        isDraft: false,
        reviewDecision: 'CHANGES_REQUESTED',
        statusCheckRollup: [success('build')],
      }),
    ),
  )
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('closed')
    expect(shown).toContain('修正依頼')
    expect(shown).toContain('CI: 成功 1')
  }
})

test('PR がなければ「PR なし」と 1 行だけ', async ($, on) => {
  engine(
    on,
    prWorld({ exitCode: 1, stderr: 'no pull requests found for branch "feat/x"\n' }),
  )
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('PR / CI')
    expect(shown).toContain('PR なし')
    expect(shown.some(text => text.startsWith('CI:'))).toBe(false)
    expect(shown.some(text => text.includes('no pull requests'))).toBe(false)
  }
})

test('gh 未ログインならセクションを出さず、取得もしない', async ($, on) => {
  const { calls } = engine(on, {
    ...prWorld(prJson({ number: 1, title: 'x', state: 'OPEN', isDraft: false, reviewDecision: '', statusCheckRollup: [] })),
    'gh auth status --hostname github.com': { exitCode: 1, stderr: 'You are not logged into any GitHub hosts.' },
  })
  await start($)

  expect(calls).not.toContain(PR_VIEW)
  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('gh auth login が必要')
    expect(shown).not.toContain('PR / CI')
    expect(shown).not.toContain('PR なし')
  }
})

test('gh がそれ以外で失敗したら、このセクションにだけ短いエラーを出す', async ($, on) => {
  engine(on, prWorld({ exitCode: 1, stderr: 'HTTP 502: Bad Gateway (https://api.github.com/graphql)\nmore detail' }))
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('PR / CI')
    expect(shown).toContain('HTTP 502: Bad Gateway (https://api.github.com/graphql)')
    expect(shown).not.toContain('PR なし')
    expect(shown).toContain('octo/hello')
    expect(shown).not.toContain('gh auth login が必要')
  }
})

test('gh の出力が JSON でなければエラーにする', async ($, on) => {
  engine(on, prWorld({ exitCode: 0, stdout: 'not json' }))
  await start($)

  expect(await texts('terminal', $)).toContain('PR 情報を読み取れませんでした')
})

test('チェックの分類', async () => {
  const run = (status: string, conclusion: string) => classifyCheck({ __typename: 'CheckRun', name: 'x', status, conclusion })
  expect(run('COMPLETED', 'SUCCESS')).toBe('success')
  expect(run('COMPLETED', 'NEUTRAL')).toBe('success')
  expect(run('COMPLETED', 'SKIPPED')).toBe('ignored')
  for (const conclusion of ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE']) {
    expect(run('COMPLETED', conclusion)).toBe('failure')
  }
  expect(run('COMPLETED', '')).toBe('pending')
  for (const status of ['QUEUED', 'IN_PROGRESS', 'WAITING', 'PENDING', 'REQUESTED']) expect(run(status, '')).toBe('pending')

  const ctx = (state: string) => classifyCheck({ __typename: 'StatusContext', context: 'x', state })
  expect(ctx('SUCCESS')).toBe('success')
  expect(ctx('FAILURE')).toBe('failure')
  expect(ctx('ERROR')).toBe('failure')
  expect(ctx('PENDING')).toBe('pending')
  expect(ctx('EXPECTED')).toBe('pending')

  expect(classifyCheck(null)).toBe('ignored')
})

test('gh の JSON を描画に要る形に縮める', async () => {
  const data = toPrData({
    number: 5,
    title: 't',
    state: 'OPEN',
    isDraft: false,
    reviewDecision: 'APPROVED',
    url: 'https://github.com/octo/hello/pull/5',
    statusCheckRollup: [success('a'), failure('b'), running('c')],
  })
  expect(data).toEqual({
    kind: 'pr',
    number: 5,
    title: 't',
    state: 'open',
    review: 'APPROVED',
    checks: { success: 1, failure: 1, pending: 1, failed: ['b'] },
  })

  expect(ciSummary({ success: 5, failure: 1, pending: 2 })).toBe('CI: 成功 5 / 失敗 1 / 実行中 2')
  expect(ciSummary({ success: 0, failure: 3, pending: 0 })).toBe('CI: 失敗 3')
  expect(ciSummary({ success: 0, failure: 0, pending: 0 })).toBe(null)
})

test('gh の結果の ESC シーケンスなどの制御文字は、取り除いて表示する（#20）', async ($, on) => {
  engine(
    on,
    prWorld(
      prJson({
        number: 7,
        title: '\x1b]0;乗っ取ったタイトル\x07\x1b[2J\x1b[31mログインを直す\x1b[0m',
        state: 'OPEN',
        isDraft: false,
        reviewDecision: '',
        url: 'https://github.com/octo/hello/pull/7',
        statusCheckRollup: [failure('\x1b[1Ae2e\x9b0m')],
      }),
    ),
  )
  await start($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown.join('\n')).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/)
    expect(shown).toContain('#7 ログインを直す')
    expect(shown.join('\n')).toContain('e2e')
  }
})
