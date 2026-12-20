import { expect, test } from 'claude-code/testing'
import type { On, SessionUsage } from 'claude-code'

import { formatDateTime } from '../hooks/core/format'
import { contextDetail, formatTokens, gaugeBar, summarizeSession } from '../hooks/features/session'
import { cockpit, engine, GITHUB, SURFACES, texts } from './helpers'
import type { TestEngine, World } from './helpers'

const FIVE_HOUR_RESET = '2026-12-16T10:00:00Z'
const SEVEN_DAY_RESET = '2026-12-20T00:00:00Z'

const NOT_GIT: World = { 'git rev-parse --show-toplevel': { exitCode: 128, stderr: 'fatal: not a git repository' } }

type Limit = SessionUsage['rateLimits'][number]

/** $.session.usage({ breakdown: 'summary' }) の答え（テストで使う項目だけ）。 */
function usage(rateLimits: Limit[], context: Partial<SessionUsage['context']> = {}): SessionUsage {
  return {
    startedAt: 0,
    context: {
      tokens: 80_000,
      window: 200_000,
      percent: 40,
      breakdown: { autoCompactThreshold: 160_000, isAutoCompactEnabled: true, totalTokens: 78_000, modelLabel: 'Opus 4.6' },
      ...context,
    },
    rateLimits,
  } as unknown as SessionUsage
}

const LIMITS: Limit[] = [
  { kind: 'five_hour', percentUsed: 58, resetsAt: FIVE_HOUR_RESET },
  { kind: 'seven_day', percentUsed: 40.5, resetsAt: SEVEN_DAY_RESET },
  { kind: 'seven_day_opus', percentUsed: 12 },
]

type SessionWorld = {
  usage?: SessionUsage | 'fail'
  model?: string | 'fail'
  effortSetting?: string
  mode?: string
}

/** セッションの値（usage / model / settings の effortLevel / エンジンの権限モード）を答える。 */
function sessionWorld(on: On, world: SessionWorld) {
  on('session.usage', () => {
    if (world.usage === 'fail' || world.usage === undefined) throw new Error('no usage')

    return { value: world.usage }
  })
  on('session.model', () => {
    if (world.model === 'fail' || world.model === undefined) throw new Error('no model')

    return { value: world.model }
  })
  on('settings.read', () => ({ value: world.effortSetting === undefined ? {} : { effortLevel: world.effortSetting } }))
  if (world.mode !== undefined) {
    const mode = world.mode
    on('state.get', { plugin: 'engine', key: 'mode' }, () => ({ value: { value: mode, version: 1 } }))
  }
}

async function open($: TestEngine, cwd = '/work/repo') {
  await $.session.start({ cwd, surface: 'terminal', isInteractive: true })
  await cockpit($)
}

test('モデル・effort・権限モード・コンテキスト・利用制限を両方の画面に出す', async ($, on) => {
  engine(on, GITHUB)
  sessionWorld(on, { usage: usage(LIMITS), model: 'claude-opus-4-6', effortSetting: 'high', mode: 'plan' })
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('SESSION')
    expect(shown).toContain('Opus 4.6')
    expect(shown).toContain('effort high')
    expect(shown).toContain('mode プラン')
    // コンテキスト：自動圧縮の位置（160k）を 100% とする。
    expect(shown).toContain('ctx')
    expect(shown).toContain('50%')
    expect(shown).toContain('80k / 160k（自動圧縮まで）')
    // 5 時間・7 日の制限とリセット日時。
    expect(shown).toContain('5h')
    expect(shown).toContain('58%')
    expect(shown).toContain(`${formatDateTime(Date.parse(FIVE_HOUR_RESET))} リセット`)
    expect(shown).toContain('7d')
    expect(shown).toContain('41%')
    expect(shown).toContain(`${formatDateTime(Date.parse(SEVEN_DAY_RESET))} リセット`)
    // モデル別の週間制限は 7 日制限の横に。
    expect(shown).toContain('Opus')
    expect(shown).toContain('12%')
    // リクエスト数・圧縮回数・コストは出さない。
    expect(shown.some(text => /\$|コスト|リクエスト|圧縮回数/.test(text ?? ''))).toBe(false)
  }
})

test('セッションは最初のセクション', async ($, on) => {
  engine(on, GITHUB)
  sessionWorld(on, { usage: usage(LIMITS), model: 'opus' })
  await open($)

  const shown = await texts('desktop', $)
  const headings = ['SESSION', 'BRANCH'].map(title => shown.indexOf(title))
  expect(headings[0]).toBeGreaterThanOrEqual(0)
  expect(headings[0]).toBeLessThan(headings[1]!)
})

test('git リポジトリの外でもセッションは出す', async ($, on) => {
  engine(on, NOT_GIT)
  sessionWorld(on, { usage: usage(LIMITS), model: 'claude-opus-4-6', mode: 'acceptEdits' })
  await open($, '/tmp')

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('git/GitHub リポジトリではありません')
    expect(shown).toContain('SESSION')
    expect(shown).toContain('Opus 4.6')
    expect(shown).toContain('mode 編集を自動承認')
    expect(shown).toContain('58%')
  }
})

test('モデル別の週間制限が無ければ何も出さない', async ($, on) => {
  engine(on, NOT_GIT)
  sessionWorld(on, { usage: usage(LIMITS.slice(0, 2)), model: 'claude-opus-4-6' })
  await open($, '/tmp')

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('7d')
    expect(shown).not.toContain('Opus')
    expect(shown).not.toContain('12%')
  }
})

test('利用制限が無ければ（サブスクリプション外）制限の行を出さない', async ($, on) => {
  engine(on, NOT_GIT)
  sessionWorld(on, { usage: usage([]), model: 'claude-opus-4-6' })
  await open($, '/tmp')

  const shown = await texts('terminal', $)
  expect(shown).toContain('ctx')
  expect(shown).not.toContain('5h')
  expect(shown).not.toContain('7d')
})

test('取れない値は出さず、何も無ければセクションごと出さない', async ($, on) => {
  engine(on, NOT_GIT)
  sessionWorld(on, { usage: 'fail', model: 'fail' })
  await open($, '/tmp')

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('git/GitHub リポジトリではありません')
    expect(shown).not.toContain('SESSION')
  }
})

test('usage が取れなくてもモデルと権限モードは出す', async ($, on) => {
  engine(on, NOT_GIT)
  sessionWorld(on, { usage: 'fail', model: 'claude-sonnet-4-6', mode: 'default' })
  await open($, '/tmp')

  const shown = await texts('desktop', $)
  expect(shown).toContain('claude-sonnet-4-6')
  expect(shown).toContain('mode 通常')
  expect(shown).not.toContain('ctx')
})

test('最初の応答の前（tokens なし）はゲージを空で出す', async ($, on) => {
  engine(on, NOT_GIT)
  sessionWorld(on, {
    usage: usage([], { tokens: undefined, breakdown: undefined } as Partial<SessionUsage['context']>),
    model: 'claude-opus-4-6',
  })
  await open($, '/tmp')

  const shown = await texts('terminal', $)
  expect(shown).toContain('ctx')
  expect(shown).toContain('—')
  expect(shown).toContain('— / 200k（ウィンドウ）')
})

test('ターンの effort（Stop）を settings の effortLevel より優先する', async ($, on) => {
  const { clock } = engine(on, NOT_GIT)
  sessionWorld(on, { usage: usage(LIMITS), model: 'claude-opus-4-6', effortSetting: 'high' })
  on('classic.Stop', () => ({}))
  await open($, '/tmp')
  expect(await texts('desktop', $)).toContain('effort high')

  await $.classic.Stop({ stop_hook_active: false, effort: { level: 'xhigh' } })
  await clock.settle()

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('effort xhigh')
    expect(shown).not.toContain('effort high')
  }
})

const SESSION_MODE = { plugin: 'cockpit', component: 'SessionMode', props: { modes: ['plan mode'] } } as const

/** フッターのモード表示（SessionMode）を描いて、そのテキストを返す。 */
async function footer($: TestEngine, surface: (typeof SURFACES)[number]) {
  const ui = await $.ui.mount({ ...SESSION_MODE, surface })
  const found = await ui.findAll({ type: 'Text' })
  await ui.unmount()

  return found.map(node => node.text)
}

test('ターミナルではペインが開いている間だけフッターのモード表示を消す', async ($, on) => {
  engine(on, NOT_GIT)
  sessionWorld(on, { usage: usage(LIMITS), model: 'claude-opus-4-6', mode: 'plan' })
  // エンジンが描くフッターの代わり。
  on('ui.render', { component: 'SessionMode' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.modes.join(' & ')}</Text>
  })
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })

  expect(await footer($, 'terminal')).toContain('plan mode')

  await cockpit($)
  expect(await footer($, 'terminal')).not.toContain('plan mode')
  // Desktop には出したまま。
  expect(await footer($, 'desktop')).toContain('plan mode')

  await cockpit($)
  expect(await footer($, 'terminal')).toContain('plan mode')
})

test('描いたままのフッターも、ペインを閉じると描き直されて戻る', async ($, on) => {
  engine(on, NOT_GIT)
  sessionWorld(on, { usage: usage(LIMITS), model: 'claude-opus-4-6' })
  on('ui.render', { component: 'SessionMode' }, ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>{e.props.modes.join(' & ')}</Text>
  })
  await $.session.start({ cwd: '/tmp', surface: 'terminal', isInteractive: true })
  await cockpit($)

  const ui = await $.ui.mount({ ...SESSION_MODE, surface: 'terminal' })
  expect(await ui.find({ type: 'Text', text: 'plan mode' })).toBeUndefined()

  await cockpit($)
  expect((await ui.find({ type: 'Text', text: 'plan mode' }))?.text).toBe('plan mode')
  await ui.unmount()
})

test('summarizeSession：自動圧縮がオフならウィンドウを 100% にする', () => {
  const data = summarizeSession(
    usage([], { breakdown: { isAutoCompactEnabled: false, totalTokens: 1 } } as Partial<SessionUsage['context']>),
    'opus',
    undefined,
  )
  expect(data.context).toEqual({ tokens: 80_000, limit: 200_000, basis: 'window' })
  expect(data.model).toBe('opus')
  expect(data.effortSetting).toBeNull()
  expect(data.fiveHour).toBeNull()
  expect(data.perModel).toEqual([])
})

test('summarizeSession：モデル別の週間制限を拾う', () => {
  const data = summarizeSession(usage(LIMITS), null, 'medium')
  expect(data.perModel).toEqual([{ label: 'Opus', percent: 12, resetsAt: null }])
  expect(data.fiveHour).toEqual({ label: '5h', percent: 58, resetsAt: Date.parse(FIVE_HOUR_RESET) })
  expect(data.effortSetting).toBe('medium')
})

test('ゲージとトークン数の書式', () => {
  expect(gaugeBar(58, 5)).toBe('■■■□□')
  expect(gaugeBar(0, 5)).toBe('□□□□□')
  expect(gaugeBar(130, 5)).toBe('■■■■■')
  expect(formatTokens(80_000)).toBe('80k')
  expect(formatTokens(1_000_000)).toBe('1M')
  expect(formatTokens(950)).toBe('950')
})

test('コンテキストの行：列に収まらなければ「（自動圧縮まで）」を省いて 1 行にする', () => {
  const context = { tokens: 335_000, limit: 367_000, basis: 'compact' as const }
  expect(contextDetail(context, 10, 80)).toBe('335k / 367k（自動圧縮まで）')
  // フル HD の dock の左の列（約 41 桁、ゲージ 5）
  expect(contextDetail(context, 5, 41)).toBe('335k / 367k')
})
