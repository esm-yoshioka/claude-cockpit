// プロンプトの上に入るとき（inline）の要約表示（#25）。
import { expect, test } from 'claude-code/testing'

import type { CockpitFeatureState, CockpitSnapshot } from '../types'
import { INLINE_ROWS } from '../hooks/core/pane'
import type { SessionLive } from '../hooks/core/state'
import { FEATURES } from '../hooks/features'
import { PR_VIEW_ARGV } from '../hooks/features/pr'
import {
  FULL_HINT_TEXT,
  INLINE_FULL_MIN_ROWS,
  isInlineSummary,
  MAX_SUMMARY_LINES,
  summaryLines,
} from '../hooks/view/summary'
import { cockpit, engine, GITHUB, PANE } from './helpers'
import type { TestEngine } from './helpers'

const ALL = new Set(FEATURES.map(feature => feature.id))
const title = (id: string) => FEATURES.find(feature => feature.id === id)!.title
const NOW = Date.UTC(2026, 11, 16, 3, 0)
const LIVE: SessionLive = { mode: 'auto', effort: 'high' }

const SNAPSHOT: CockpitSnapshot = {
  repo: { kind: 'github', root: '/work/repo', slug: 'octo/hello' },
  gh: 'ok',
  updatedAt: NOW,
  sections: {
    branch: {
      ok: true,
      data: { branch: 'feat/25-inline', upstream: 'origin/feat/25-inline', ahead: 1, behind: 0, isGone: false, isUnborn: false },
    },
    pr: {
      ok: true,
      data: {
        kind: 'pr',
        number: 42,
        title: 'inline の要約',
        state: 'open',
        review: 'APPROVED',
        checks: { success: 5, failure: 1, pending: 0, failed: ['e2e'] },
      },
    },
    session: {
      ok: true,
      data: {
        model: 'Opus 5.5',
        effortSetting: null,
        context: { tokens: 165_000, limit: 367_000, basis: 'compact' },
        fiveHour: { label: '5h', percent: 75, resetsAt: null },
        sevenDay: { label: '7d', percent: 10, resetsAt: null },
        perModel: [],
      },
    },
    issue: {
      ok: true,
      data: {
        kind: 'detail',
        number: 25,
        title: 'プロンプトの上に入るとき（inline）の要約表示',
        state: 'open',
        labels: [],
        assignees: [],
        body: '',
        isBodyCut: false,
        url: 'https://github.com/octo/hello/issues/25',
        checklist: { done: 2, total: 5, unchecked: [] },
        comments: [],
        commentCount: 0,
      },
    },
  },
}

const FEATURE_STATE: CockpitFeatureState = {
  turn: {
    turnId: 't1',
    reason: null,
    startedAt: NOW - 62_000,
    durationMs: null,
    agentIds: ['a1', 'a2'],
    files: ['a.ts'],
    filesCapped: false,
    toolErrors: 0,
    denied: 0,
  },
  permissions: {
    pending: [{ toolUseId: 'u1', agentId: null, tool: 'Bash', summary: 'git push', reason: '', rule: null }],
    denied: 2,
    recent: [{ tool: 'Bash', summary: 'rm -rf build', reason: '', rule: null, by: 'check', agentId: null, at: NOW }],
    deniedIds: [],
  },
  agents: {
    agents: [
      agent('a1', 'Explore', '調査', 'running'),
      agent('a2', 'general-purpose', '実装', 'running'),
      agent('a0', 'Plan', '計画', 'done'),
    ],
    turnStartedAt: NOW - 62_000,
  },
}

function agent(id: string, type: string, description: string, status: string) {
  return {
    id,
    type,
    description,
    task: description,
    model: 'claude-opus-5-5',
    status,
    endReason: null,
    startedAt: NOW - 30_000,
    endedAt: null,
    tokens: null,
    steps: 0,
    recent: [],
    answer: '',
  }
}

test('要約の行：ブランチと PR/CI → セッション → ターン → 権限 → 実行中のエージェント → issue → 案内', () => {
  const lines = summaryLines({ snapshot: SNAPSHOT, featureState: FEATURE_STATE, live: LIVE, now: NOW, enabled: ALL })

  expect(lines.map(line => line.key)).toEqual(['branch', 'session', 'turn', 'permissions', 'agents', 'issue', 'hint'])
  expect(lines.map(line => line.text)).toEqual([
    'feat/25-inline ↑1 · PR #42 open 承認済み · CI: 成功 5 / 失敗 1',
    'Opus 5.5 / effort high / mode オート · ctx 45%（165k / 367k） · 5h 75%',
    'ターン ● 実行中 · 1分2秒 · エージェント 2 · 編集 1 · エラー 0',
    '承認待ち 1 件 / 拒否 2 件 · 直近の拒否: Bash rm -rf build',
    'エージェント実行中 2: Explore 調査 · general-purpose 実装',
    '#25 プロンプトの上に入るとき（inline）の要約表示 ☑ 2/5',
    FULL_HINT_TEXT,
  ])
  // CI の失敗は赤、利用制限 70% 以上は黄、実行中のターンは実行中の色（黄と分ける、#31）、承認待ちは黄。
  expect(lines.map(line => line.color)).toEqual(['error', 'warning', 'suggestion', 'warning', undefined, undefined, undefined])
  expect(lines.at(-1)?.dim).toBe(true)
  // 見出しと合わせて、開くときに求める行数に収まる。
  expect(lines.length).toBeLessThanOrEqual(INLINE_ROWS - 1)
  expect(MAX_SUMMARY_LINES).toBe(INLINE_ROWS - 2)
})

test('中身の無い行は出さない（承認待ち・拒否なし、実行中のエージェントなし、issue なし、ターン前）', () => {
  const snapshot: CockpitSnapshot = {
    ...SNAPSHOT,
    sections: { ...SNAPSHOT.sections, issue: { ok: true, data: { number: null } }, pr: { ok: true, data: { kind: 'none' } } },
  }
  const featureState: CockpitFeatureState = {
    permissions: { pending: [], denied: 0, recent: [], deniedIds: [] },
    agents: { agents: [agent('a0', 'Plan', '計画', 'done')], turnStartedAt: null },
  }
  const lines = summaryLines({ snapshot, featureState, live: LIVE, now: NOW, enabled: ALL })

  expect(lines.map(line => line.key)).toEqual(['branch', 'session', 'hint'])
  expect(lines[0]?.text).toBe('feat/25-inline ↑1 · PR なし')
})

test('設定 sections に無いセクションの行は出さない', () => {
  const enabled = new Set(['session', 'issue'])
  const lines = summaryLines({ snapshot: SNAPSHOT, featureState: FEATURE_STATE, live: LIVE, now: NOW, enabled })

  expect(lines.map(line => line.key)).toEqual(['session', 'issue', 'hint'])
})

test('取得に失敗したセクションは、その行に短いエラーを出す', () => {
  const snapshot: CockpitSnapshot = {
    ...SNAPSHOT,
    sections: { ...SNAPSHOT.sections, pr: { ok: false, error: 'gh: HTTP 502' }, issue: { ok: false, error: 'x' } },
  }
  const lines = summaryLines({ snapshot, featureState: {}, live: LIVE, now: NOW, enabled: ALL })

  expect(lines.find(line => line.key === 'branch')).toEqual({
    key: 'branch',
    text: 'feat/25-inline ↑1 · PR を取得できませんでした',
    color: 'error',
  })
  expect(lines.find(line => line.key === 'issue')?.color).toBe('error')
})

test('要約にするのは inline で、全体を出すほどの高さが無いときだけ', () => {
  expect(isInlineSummary('inline', INLINE_ROWS)).toBe(true)
  expect(isInlineSummary('inline', undefined)).toBe(true)
  // 全画面でないターミナルの /cockpit full（いちばん高い inline の席）や、人が高くしたときは全体。
  expect(isInlineSummary('inline', INLINE_FULL_MIN_ROWS)).toBe(false)
  expect(isInlineSummary('dock', INLINE_ROWS)).toBe(false)
  expect(isInlineSummary('full', INLINE_ROWS)).toBe(false)
})

// ---- ペインとして描く ----

const WORLD = {
  ...GITHUB,
  'git branch --show-current': { exitCode: 0, stdout: 'main\n' },
  'git status --porcelain=v1 --branch': { exitCode: 0, stdout: '## main...origin/main [ahead 1]\n' },
  'git status --porcelain=v1 -z': { exitCode: 0, stdout: ' M a.ts\0' },
  'git diff --cached --numstat -z': { exitCode: 0, stdout: '' },
  'git diff --numstat -z': { exitCode: 0, stdout: '1\t0\ta.ts\0' },
  [PR_VIEW_ARGV.join(' ')]: {
    exitCode: 0,
    stdout: JSON.stringify({ number: 7, title: 't', state: 'OPEN', isDraft: true, reviewDecision: '', statusCheckRollup: [] }),
  },
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

async function shown($: TestEngine, props: { placement: 'inline' | 'dock'; bodyRows: number; bodyColumns: number }) {
  const ui = await $.ui.mount({
    ...PANE,
    surface: 'terminal',
    props: {
      ...PANE.props,
      placement: props.placement,
      bodyColumns: props.bodyColumns,
      scroll: { offset: 0, bodyRows: props.bodyRows },
    },
  })
  const texts = (await ui.findAll({ type: 'Text' })).map(node => node.text)
  const buttons = (await ui.findAll({ type: 'Button' })).map(node => node.key)
  await ui.unmount()

  return { texts, buttons }
}

test('inline：見出しと要約の行だけを出し、セクションの見出しやタブは出さない', async ($, on) => {
  engine(on, WORLD)
  await start($)
  for (const bodyColumns of [120, 30]) {
    const { texts, buttons } = await shown($, { placement: 'inline', bodyRows: INLINE_ROWS, bodyColumns })
    expect(texts).toContain('octo/hello')
    expect(texts).toContain('main ↑1 · PR #7 draft')
    expect(texts).toContain(FULL_HINT_TEXT)
    // 変更ファイルなどのセクションは出さない（見出しも本文も）。
    expect(texts).not.toContain(title('files'))
    expect(texts).not.toContain(title('branch'))
    expect(buttons).toEqual(['refresh'])
  }
})

test('inline でも高さが十分なら（全画面でないターミナルの /cockpit full など）全体を出す', async ($, on) => {
  engine(on, WORLD)
  await start($)
  const { texts } = await shown($, { placement: 'inline', bodyRows: INLINE_FULL_MIN_ROWS, bodyColumns: 120 })
  expect(texts).toContain(title('files'))
  expect(texts).toContain(title('branch'))
  expect(texts).not.toContain(FULL_HINT_TEXT)
})

test('dock は今までどおり（40 桁未満のターミナルはタブ）', async ($, on) => {
  engine(on, WORLD)
  await start($)
  const { texts, buttons } = await shown($, { placement: 'dock', bodyRows: INLINE_ROWS, bodyColumns: 30 })
  expect(buttons).toContain('tab:overview')
  expect(texts).not.toContain(FULL_HINT_TEXT)
})

test('開くときは inline の高さ（rows）を求める（/cockpit full でも。Esc で戻ったときの高さ）', async ($, on) => {
  const { opens } = engine(on, WORLD)
  await start($)
  expect(opens.at(-1)?.rows).toBe(INLINE_ROWS)

  await cockpit($, 'full')
  expect(opens.at(-1)?.placement).toBe('full')
  expect(opens.at(-1)?.rows).toBe(INLINE_ROWS)
})
