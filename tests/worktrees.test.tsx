// ワークツリー（#17）のテスト。
import { expect, test } from 'claude-code/testing'
import type { AgentSpawnInput, On } from 'claude-code'

import { runReducers } from '../hooks/core/feature'
import { formatDateTime } from '../hooks/core/format'
import { LOG_FORMAT } from '../hooks/features/commits'
import {
  CLOSE_KEY,
  CURRENT_TAG,
  DETACHED_LABEL,
  MAIN_TAG,
  MAX_WORKTREES,
  normalizePath,
  parseWorktreeList,
  rowKey,
  worktreesFeature,
  WORKTREES_TITLE,
} from '../hooks/features/worktrees'
import { cockpit, engine, GITHUB, PANE, SURFACES, texts } from './helpers'
import type { TestEngine, World } from './helpers'

const LIST = 'git worktree list --porcelain'
const ORIGIN_HEAD = 'git symbolic-ref --quiet --short refs/remotes/origin/HEAD'
const MODEL = 'claude-haiku-4-5-20251001'

const MAIN = '/work/repo'
const WT_A = '/work/repo/.claude/worktrees/agent-a1'
const WT_B = '/work/wt/fix'
const WT_GONE = '/work/wt/gone'

const T1 = 1_765_854_000 // 秒
const full = (n: number) => String(n).padStart(40, '0')
const record = (n: number, subject: string) => `c${n}\x1f${full(n)}\x1f${T1 - n * 60}\x1f${subject}\x1e\n`

type Tree = {
  path: string
  /** 'detached' なら detached HEAD。 */
  branch: string | 'detached'
  head?: string
  locked?: string
  prunable?: string
  status?: string
  cached?: string
  numstat?: string
  /** upstream より先のコミット（完全なハッシュ）。null なら upstream なし。 */
  ahead?: string[] | null
  /** origin/main..HEAD の件数とログ。 */
  count?: number
  log?: string
  /** status が失敗する（フォルダが壊れているなど）。 */
  broken?: string
}

function porcelain(trees: Tree[]): string {
  return trees
    .map(tree => {
      const lines = [`worktree ${tree.path}`, `HEAD ${tree.head ?? 'f'.repeat(40)}`]
      lines.push(tree.branch === 'detached' ? 'detached' : `branch refs/heads/${tree.branch}`)
      if (tree.locked !== undefined) lines.push(tree.locked ? `locked ${tree.locked}` : 'locked')
      if (tree.prunable !== undefined) lines.push(`prunable ${tree.prunable}`)

      return `${lines.join('\n')}\n`
    })
    .join('\n')
}

function treeWorld(trees: Tree[]): World {
  const world: World = {
    ...GITHUB,
    [LIST]: { exitCode: 0, stdout: porcelain(trees) },
    [ORIGIN_HEAD]: { exitCode: 0, stdout: 'origin/main\n' },
  }
  for (const tree of trees) {
    const git = (args: string) => `git -C ${tree.path} ${args}`
    world[git('status --porcelain=v1 -z')] =
      tree.broken !== undefined ? { exitCode: 128, stderr: tree.broken } : { exitCode: 0, stdout: tree.status ?? '' }
    world[git('diff --cached --numstat -z')] = { exitCode: 0, stdout: tree.cached ?? '' }
    world[git('diff --numstat -z')] = { exitCode: 0, stdout: tree.numstat ?? '' }
    if (tree.ahead !== null) {
      world[git('rev-list @{u}..HEAD')] = { exitCode: 0, stdout: (tree.ahead ?? []).map(hash => `${hash}\n`).join('') }
    }
    world[git('rev-list --count origin/main..HEAD')] = { exitCode: 0, stdout: `${tree.count ?? 0}\n` }
    world[git(`log origin/main..HEAD -n 10 ${LOG_FORMAT}`)] = { exitCode: 0, stdout: tree.log ?? '' }
  }

  return world
}

/** よく使う構成：メイン（このセッション）・エージェントのワークツリー・detached + locked・prunable。 */
function standard(): Tree[] {
  return [
    { path: MAIN, branch: 'main', status: '', ahead: [] },
    {
      path: WT_A,
      branch: 'worktree-agent-a1',
      status: ' M src/a.ts\0A  src/b.ts\0?? notes.md\0',
      cached: '5\t0\tsrc/b.ts\0',
      numstat: '7\t3\tsrc/a.ts\0',
      ahead: null,
      count: 2,
      log: record(1, 'エージェントの変更 1') + record(2, 'エージェントの変更 2'),
    },
    { path: WT_B, branch: 'detached', head: 'abcdef1234567890abcdef1234567890abcdef12', locked: 'USB にある', ahead: null, count: 0 },
    { path: WT_GONE, branch: 'old', prunable: 'gitdir file points to non-existent location' },
  ]
}

function setup(on: On, world: World) {
  const base = engine(on, world)
  let seq = 0
  on('agent.spawn', () => {
    seq += 1

    return { model: MODEL, agentId: `a${seq}` }
  })
  on('agent.list', () => ({ value: [] }))
  on('turn.complete', (_, e) => ({ text: e.answer }))

  return base
}

async function open($: TestEngine) {
  await $.session.start({ cwd: MAIN, surface: 'terminal', isInteractive: true })
  await cockpit($)
}

function spawnInput(over: Partial<AgentSpawnInput> = {}): AgentSpawnInput {
  return {
    tool_use_id: 'toolu_1',
    prompt: 'src を直して',
    description: 'src を修正',
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
    ...over,
  }
}

async function press($: TestEngine, surface: (typeof SURFACES)[number], key: string) {
  const ui = await $.ui.mount({ ...PANE, surface })
  await ui.press({ key })
  await ui.unmount()
}

/** 描画して、ワークツリーのセクションの Text だけ（見出しの次から、次の見出しの前まで）を返す。 */
async function section($: TestEngine, surface: (typeof SURFACES)[number]) {
  const shown = await texts(surface, $)
  const start = shown.indexOf(WORKTREES_TITLE)
  if (start < 0) return null
  const next = shown.findIndex((text, i) => i > start && /^(PR|サブエージェント|対応中)/.test(text ?? ''))

  return shown.slice(start + 1, next < 0 ? undefined : next)
}

test('すべてのワークツリーを並べ、ブランチ・detached・locked・prunable・メイン・このセッションが分かる', async ($, on) => {
  setup(on, treeWorld(standard()))
  await open($)

  for (const surface of SURFACES) {
    const shown = (await section($, surface))!
    expect(shown).not.toBe(null)
    expect(shown).toContain('main')
    expect(shown).toContain('worktree-agent-a1')
    expect(shown).toContain(`${DETACHED_LABEL} abcdef1`)
    expect(shown).toContain('old')
    expect(shown).toContain(`[${MAIN_TAG}]`)
    expect(shown).toContain(`[${CURRENT_TAG}]`)
    expect(shown).toContain('[locked]')
    expect(shown).toContain('[prunable]')
    // 並びは git の順
    expect(shown.indexOf('main')).toBeLessThan(shown.indexOf('worktree-agent-a1'))
    expect(shown.indexOf('worktree-agent-a1')).toBeLessThan(shown.indexOf('old'))
  }
})

test('変更ファイル数と増減行数、未 push の数（upstream なしは分岐元から数える）', async ($, on) => {
  setup(on, treeWorld(standard()))
  await open($)

  for (const surface of SURFACES) {
    const shown = (await section($, surface))!
    expect(shown).toContain('変更なし · 未 push 0')
    expect(shown).toContain('変更 3 +12 -3 · 未 push 2（upstream なし）')
    expect(shown).toContain('変更なし · 未 push 0（upstream なし）')
  }
})

test('upstream があれば @{u}..HEAD の数、分岐元が分からなければ「upstream なし」', async ($, on) => {
  const trees = standard().slice(0, 2)
  trees[0] = { ...trees[0]!, ahead: [full(7), full(8), full(9)] }
  const world = treeWorld(trees)
  delete world[ORIGIN_HEAD]
  setup(on, world)
  await open($)

  for (const surface of SURFACES) {
    const shown = (await section($, surface))!
    expect(shown).toContain('変更なし · 未 push 3')
    expect(shown).toContain('変更 3 +12 -3 · upstream なし')
  }
})

test('prunable のワークツリーでは git を実行しない', async ($, on) => {
  const { calls } = setup(on, treeWorld(standard()))
  await open($)

  expect(calls.some(line => line.startsWith(`git -C ${WT_GONE} `))).toBe(false)
  expect(calls.some(line => line.startsWith(`git -C ${WT_A} status`))).toBe(true)
})

test('1 つのワークツリーの失敗は、その行だけにエラーを出す', async ($, on) => {
  const trees = standard()
  trees[2] = { ...trees[2]!, broken: 'fatal: not a git repository' }
  setup(on, treeWorld(trees))
  await open($)

  for (const surface of SURFACES) {
    const shown = (await section($, surface))!
    expect(shown).toContain('fatal: not a git repository')
    expect(shown).toContain('変更 3 +12 -3 · 未 push 2（upstream なし）')
    expect(shown).toContain('変更なし · 未 push 0')
  }
})

test('ワークツリーが 1 つ（メインだけ）ならセクションを出さず、各ワークツリーも調べない', async ($, on) => {
  const { calls } = setup(on, treeWorld(standard().slice(0, 1)))
  await open($)

  for (const surface of SURFACES) {
    expect(await texts(surface, $)).not.toContain(WORKTREES_TITLE)
  }
  expect(calls.some(line => line.startsWith('git -C '))).toBe(false)
})

test('git worktree list が失敗したら、このセクションだけにエラーを出す', async ($, on) => {
  const world = treeWorld(standard())
  world[LIST] = { exitCode: 129, stderr: 'error: unknown option porcelain' }
  setup(on, world)
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain(WORKTREES_TITLE)
    expect(shown).toContain('error: unknown option porcelain')
    expect(shown).toContain('octo/hello')
  }
})

test(`${MAX_WORKTREES} 件を超えた分は調べずに「他 N 件」（このセッションのものは必ず含める）`, async ($, on) => {
  const trees: Tree[] = Array.from({ length: 13 }, (_, i) => ({ path: `/work/wt/t${i}`, branch: `b${i}`, ahead: [] }))
  // このセッションは最後のワークツリー
  trees[12] = { path: MAIN, branch: 'session-branch', ahead: [] }
  const { calls } = setup(on, treeWorld(trees))
  await open($)

  for (const surface of SURFACES) {
    const shown = (await section($, surface))!
    expect(shown).toContain('他 3 件')
    expect(shown).toContain('session-branch')
    expect(shown).toContain('b0')
    expect(shown).not.toContain('b9')
  }
  expect(new Set(calls.filter(line => line.startsWith('git -C ') && line.endsWith('status --porcelain=v1 -z')).map(line => line.split(' ')[2])).size).toBe(
    MAX_WORKTREES,
  )
})

test('サブエージェントのワークツリーに、種類・モデル・状態を出す（パスの表記の違いは無視）', async ($, on) => {
  setup(on, treeWorld(standard()))
  // エンジンが返すパスは末尾の / 付き
  on('vcs.isolate', () => ({ path: `${WT_A}/`, vcs: 'git', branch: 'worktree-agent-a1' }))
  await open($)
  await $.agent.spawn(spawnInput())
  const made = await $.vcs.isolate({ name: 'agent-a1', from: MAIN, for: 'agent', agentId: 'a1', base: 'head' })
  // 観測しても結果は変えない
  expect(made).toEqual({ path: `${WT_A}/`, vcs: 'git', branch: 'worktree-agent-a1' })

  for (const surface of SURFACES) {
    const shown = (await section($, surface))!
    expect(shown).toContain('🤖 Explore · haiku-4-5 · 実行中')
    // エージェントのワークツリーの行（ブランチ名の後）に出る
    expect(shown.indexOf('🤖 Explore · haiku-4-5 · 実行中')).toBeGreaterThan(shown.indexOf('worktree-agent-a1'))
    expect(shown.indexOf('🤖 Explore · haiku-4-5 · 実行中')).toBeLessThan(shown.indexOf(`${DETACHED_LABEL} abcdef1`))
  }

  await $.turn.complete({ agentId: 'a1', answer: '直しました', durationMs: 1000, isAborted: false, reason: 'answer', turnId: 't1' })
  for (const surface of SURFACES) {
    expect(await section($, surface)).toContain('🤖 Explore · haiku-4-5 · 完了')
  }
})

test('vcs.isolate が先に届いても、あとの agent.start でモデルが付く', async () => {
  const features = [worktreesFeature]
  let state = runReducers(features, {}, 'vcs.isolate', {
    name: 'agent-a2',
    from: 'C:\\work\\repo',
    for: 'agent',
    agentId: 'a2',
    parentAgentId: null,
    path: 'C:\\Work\\Repo\\.claude\\worktrees\\agent-a2\\',
    vcs: 'git',
    branch: 'worktree-agent-a2',
    denied: null,
  }, 0)
  state = runReducers(features, state, 'agent.start', {
    agentId: 'a2',
    toolUseId: null,
    parentAgentId: null,
    subagentType: 'general-purpose',
    description: '調査',
    prompt: '',
    model: 'claude-sonnet-4-5',
    name: null,
    background: false,
    fork: false,
    isResume: false,
  }, 0)
  expect(state['worktrees']).toEqual({
    agents: [
      {
        id: 'a2',
        path: 'C:\\Work\\Repo\\.claude\\worktrees\\agent-a2\\',
        type: 'general-purpose',
        description: '調査',
        model: 'claude-sonnet-4-5',
        status: 'running',
      },
    ],
  })
  // Windows の表記（\ と大文字小文字・末尾の区切り）を揃えて比べる
  expect(normalizePath('C:\\Work\\Repo\\.claude\\worktrees\\agent-a2\\')).toBe(normalizePath('c:/work/repo/.claude/worktrees/agent-a2'))
  expect(normalizePath('/Work/Repo/')).not.toBe(normalizePath('/work/repo'))

  // セッション用・拒否されたもの・知らないエージェントの終了は無視する
  const ignored = runReducers(features, {}, 'vcs.isolate', {
    name: 's', from: '/w', for: 'session', agentId: null, parentAgentId: null, path: '/w2', vcs: 'git', branch: null, denied: null,
  }, 0)
  expect(ignored).toEqual({})
  const denied = runReducers(features, {}, 'vcs.isolate', {
    name: 'x', from: '/w', for: 'agent', agentId: 'a9', parentAgentId: null, path: null, vcs: null, branch: null, denied: 'だめ',
  }, 0)
  expect(denied).toEqual({})
  const unknownEnd = runReducers(features, {}, 'agent.end', {
    agentId: 'zz', turnId: 't', ok: true, reason: 'answer', answer: '', durationMs: 0,
  }, 0)
  expect(unknownEnd).toEqual({})
})

test('vcs.isolate の観測が失敗しても、作られたコピーはそのまま返す', async ($, on) => {
  setup(on, treeWorld(standard()))
  on('vcs.isolate', () => ({ deny: '作れません' }))
  await open($)
  expect(await $.vcs.isolate({ name: 'agent-a1', from: MAIN, for: 'agent', agentId: 'a1', base: 'head' })).toEqual({
    deny: '作れません',
  })
  for (const surface of SURFACES) {
    expect((await section($, surface))!.some(text => text?.startsWith('🤖'))).toBe(false)
  }
})

test('行を選ぶと変更ファイルとコミットを開き、もう一度選ぶか「閉じる」で閉じる', async ($, on) => {
  setup(on, treeWorld(standard()))
  await open($)

  for (const surface of SURFACES) {
    expect(await section($, surface)).not.toContain('変更ファイル（3 件）')

    await press($, surface, rowKey(WT_A))
    const shown = (await section($, surface))!
    expect(shown).toContain(WT_A)
    expect(shown).toContain('変更ファイル（3 件）')
    expect(shown).toContain('src/b.ts')
    expect(shown).toContain('+5')
    expect(shown).toContain('src/a.ts')
    expect(shown).toContain('+7')
    expect(shown).toContain('-3')
    expect(shown).toContain('notes.md')
    expect(shown).toContain('コミット（origin/main から 2 件 · 未 push 2（upstream なし））')
    expect(shown).toContain('エージェントの変更 1')
    expect(shown).toContain('c2')
    expect(shown).toContain(formatDateTime((T1 - 60) * 1000))

    await press($, surface, rowKey(WT_A))
    expect(await section($, surface)).not.toContain('変更ファイル（3 件）')

    await press($, surface, rowKey(WT_B))
    const locked = (await section($, surface))!
    expect(locked).toContain('locked: USB にある')
    expect(locked).toContain('なし')
    await press($, surface, CLOSE_KEY)
    expect(await section($, surface)).not.toContain('locked: USB にある')
  }
})

test('git worktree list --porcelain を読む', async () => {
  const parsed = parseWorktreeList(
    [
      'worktree C:/work/repo',
      'HEAD 1111111111111111111111111111111111111111',
      'branch refs/heads/main',
      '',
      'worktree C:/work/wt/a',
      'HEAD 2222222222222222222222222222222222222222',
      'detached',
      'locked',
      '',
      'worktree /x/bare.git',
      'bare',
      '',
      'worktree /x/gone',
      'HEAD 3333333333333333333333333333333333333333',
      'branch refs/heads/feat/x',
      'locked 持ち出し中',
      'prunable gitdir file points to non-existent location',
      '',
    ].join('\r\n'),
  )
  expect(parsed).toEqual([
    { path: 'C:/work/repo', head: '1'.repeat(40), branch: 'main', detached: false, bare: false, locked: null, prunable: null },
    { path: 'C:/work/wt/a', head: '2'.repeat(40), branch: null, detached: true, bare: false, locked: '', prunable: null },
    { path: '/x/bare.git', head: null, branch: null, detached: false, bare: true, locked: null, prunable: null },
    {
      path: '/x/gone',
      head: '3'.repeat(40),
      branch: 'feat/x',
      detached: false,
      bare: false,
      locked: '持ち出し中',
      prunable: 'gitdir file points to non-existent location',
    },
  ])
  expect(parseWorktreeList('')).toEqual([])
})
