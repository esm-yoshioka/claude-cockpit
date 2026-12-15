import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import type { TestBody } from 'claude-code/testing'

import { parseGithubSlug } from '../hooks/core/repo'

const SURFACES = ['terminal', 'desktop'] as const

const PANE = {
  plugin: 'cockpit',
  component: 'Pane',
  requestId: 'cockpit',
  props: {
    title: 'Cockpit',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

type Reply = { exitCode: number; stdout?: string; stderr?: string } | 'missing'
type World = Record<string, Reply>

const GITHUB: World = {
  'git rev-parse --show-toplevel': { exitCode: 0, stdout: '/work/repo\n' },
  'git remote get-url origin': { exitCode: 0, stdout: 'git@github.com:octo/hello.git\n' },
  'gh auth status --hostname github.com': { exitCode: 0 },
}

/** エンジンの代わり：ペインの開閉と git / gh の応答。 */
function engine(on: On, world: World) {
  const open = new Set<string>()
  const calls: string[] = []

  const clock = mock.clock(on, { now: Date.UTC(2026, 11, 16, 3, 0) })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'cockpit' } }))
  on('ui.open', (_, e) => {
    open.add(e.id)

    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    open.delete(e.id)

    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: [...open].map(id => ({ id, title: 'Cockpit', isShown: true, isFocused: false, isPlaced: true })),
  }))
  on('process.run', (_, e) => {
    const line = e.argv.join(' ')
    calls.push(line)
    const reply = world[line] ?? { exitCode: 1, stderr: `unexpected: ${line}` }
    if (reply === 'missing') throw new Error(`spawn ${e.argv[0]} ENOENT`)

    return {
      value: {
        exitCode: reply.exitCode,
        stdout: reply.stdout ?? '',
        stderr: reply.stderr ?? '',
        isStdoutTruncated: false,
        isStderrTruncated: false,
      },
    }
  })

  return { open, calls, clock }
}

type TestEngine = Parameters<TestBody>[0]

/** ターミナルから打ったのと同じ形で /cockpit を実行する。 */
function cockpit($: TestEngine, args = '') {
  return $.command.run({
    command: 'cockpit',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 160 },
  })
}

async function texts(surface: (typeof SURFACES)[number], $: TestEngine) {
  const ui = await $.ui.mount({ ...PANE, surface })
  const found = await ui.findAll({ type: 'Text' })
  await ui.unmount()

  return found.map(node => node.text)
}

test('GitHub リポジトリではリポジトリ名を出し、非リポジトリ表示は出さない', async ($, on) => {
  engine(on, GITHUB)
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  const opened = await cockpit($)
  expect(opened.text).toBe('Cockpit を開きました。')

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('octo/hello')
    expect(shown).not.toContain('git/GitHub リポジトリではありません')
    expect(shown).not.toContain('gh auth login が必要')
  }
})

test('git リポジトリでなければ 1 行だけ表示する', async ($, on) => {
  engine(on, { 'git rev-parse --show-toplevel': { exitCode: 128, stderr: 'fatal: not a git repository' } })
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
  await cockpit($)

  for (const surface of SURFACES) {
    expect(await texts(surface, $)).toContain('git/GitHub リポジトリではありません')
  }
})

test('origin が GitHub でなければ非リポジトリ扱い', async ($, on) => {
  engine(on, {
    ...GITHUB,
    'git remote get-url origin': { exitCode: 0, stdout: 'https://gitlab.com/octo/hello.git\n' },
  })
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)

  expect(await texts('desktop', $)).toContain('git/GitHub リポジトリではありません')
})

test('gh 未ログインなら「gh auth login が必要」', async ($, on) => {
  engine(on, { ...GITHUB, 'gh auth status --hostname github.com': { exitCode: 1, stderr: 'You are not logged into any GitHub hosts.' } })
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('gh auth login が必要')
    expect(shown).toContain('octo/hello')
  }
})

test('git が起動できなくてもペインは落ちず、エラーを短く出す', async ($, on) => {
  engine(on, { 'git rev-parse --show-toplevel': 'missing' })
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)

  const shown = await texts('terminal', $)
  expect(shown.some(text => text?.startsWith('git を実行できません'))).toBe(true)
})

test('/cockpit でもう一度押すと閉じる', async ($, on) => {
  const { open } = engine(on, GITHUB)
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
  expect(open.has('cockpit')).toBe(true)

  const closed = await cockpit($)
  expect(closed.text).toBe('Cockpit を閉じました。')
  expect(open.has('cockpit')).toBe(false)
})

test('/cockpit refresh で再取得し、不明なサブコマンドには使い方を返す', async ($, on) => {
  const { calls } = engine(on, GITHUB)
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })

  const refreshed = await cockpit($, 'refresh')
  expect(refreshed.text).toBe('Cockpit を更新しました。')
  expect(calls).toContain('git rev-parse --show-toplevel')

  const unknown = await cockpit($, 'foo')
  expect(unknown.text).toContain('使い方')
})

test('2 分ごとの取得はペインを閉じている間は走らない', async ($, on) => {
  const { calls, clock } = engine(on, GITHUB)
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })

  await clock.advance(2 * 60 * 1000)
  expect(calls.length).toBe(0)

  await cockpit($)
  const afterOpen = calls.length
  await clock.advance(2 * 60 * 1000)
  expect(calls.length).toBeGreaterThan(afterOpen)
})

test('origin の URL から owner/name を取り出す', async () => {
  expect(parseGithubSlug('git@github.com:octo/hello.git')).toBe('octo/hello')
  expect(parseGithubSlug('https://github.com/octo/hello')).toBe('octo/hello')
  expect(parseGithubSlug('https://github.com/octo/hello.git/')).toBe('octo/hello')
  expect(parseGithubSlug('ssh://git@github.com/octo/hello.git')).toBe('octo/hello')
  expect(parseGithubSlug('https://gitlab.com/octo/hello.git')).toBe(null)
  expect(parseGithubSlug('git@github.example.com:octo/hello.git')).toBe(null)
})

test('ターン終了時、ペインが開いていれば再取得する（サブエージェントのターンでは取得しない）', async ($, on) => {
  const { calls, clock } = engine(on, GITHUB)
  on('turn.complete', (_, e) => ({ text: e.answer }))
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  const turn = { answer: 'done', durationMs: 10, isAborted: false, reason: 'answer' } as const

  // 閉じている間は取得しない
  await $.turn.complete({ ...turn, turnId: 't1' })
  await clock.advance(1)
  expect(calls.length).toBe(0)

  await cockpit($)
  const afterOpen = calls.length

  await $.turn.complete({ ...turn, turnId: 't2', agentId: 'a1' })
  await clock.advance(1)
  expect(calls.length).toBe(afterOpen)

  await $.turn.complete({ ...turn, turnId: 't3' })
  await clock.advance(1)
  expect(calls.length).toBeGreaterThan(afterOpen)
})
