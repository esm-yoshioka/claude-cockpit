// テスト共通：エンジンの代わり（ペインの開閉・時計・git / gh の応答）と描画の読み取り。
import { mock } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { On, PaneOpenArgs } from 'claude-code'

export const SURFACES = ['terminal', 'desktop'] as const

export const PANE = {
  plugin: 'cockpit',
  component: 'Pane',
  requestId: 'cockpit',
  props: {
    title: 'Cockpit',
    isFocused: false,
    bodyColumns: 120,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

export type Reply = { exitCode: number; stdout?: string; stderr?: string } | 'missing'
export type World = Record<string, Reply>

export const GITHUB: World = {
  'git rev-parse --show-toplevel': { exitCode: 0, stdout: '/work/repo\n' },
  'git remote get-url origin': { exitCode: 0, stdout: 'git@github.com:octo/hello.git\n' },
  'gh auth status --hostname github.com': { exitCode: 0 },
}

/**
 * エンジンの代わり：ペインの開閉と git / gh の応答。
 * world のキーは argv を空白でつないだもの。無いコマンドは終了コード 1 で失敗する。
 * 'missing' はコマンドが起動できない（$.process.run が reject する）ことを表す。
 * place は open を描くか（false なら狭いターミナルで描かれないまま待つ。placed に足すと描かれる）。既定はいつも描く。
 */
export function engine(on: On, world: World, options: { place?: () => boolean } = {}) {
  const open = new Set<string>()
  const placed = new Set<string>()
  /** $.ui.open に渡された引数（新しいものが後ろ）。 */
  const opens: PaneOpenArgs[] = []
  const calls: string[] = []

  const clock = mock.clock(on, { now: Date.UTC(2026, 11, 16, 3, 0) })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'cockpit' } }))
  on('ui.open', (_, e) => {
    open.add(e.id)
    opens.push(e)
    if (options.place?.() ?? true) placed.add(e.id)
    if (!placed.has(e.id)) return { value: { isPlaced: false, reason: 'terminal too narrow' } }

    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    open.delete(e.id)
    placed.delete(e.id)

    return { value: undefined }
  })
  on('ui.panes', () => ({
    value: [...open].map(id => {
      const isPlaced = placed.has(id)

      return { id, title: 'Cockpit', isShown: isPlaced, isFocused: false, isPlaced }
    }),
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

  return { open, placed, opens, calls, clock }
}

export type TestEngine = Parameters<TestBody>[0]

/** ターミナルから打ったのと同じ形で /cockpit を実行する。 */
export function cockpit($: TestEngine, args = '') {
  return $.command.run({
    command: 'cockpit',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 160 },
  })
}

/** 描いたペイン（mount の結果）の読み取りに使う部分。 */
type Drawing = {
  findAll: (query: { type?: string; key?: string; in?: string }) => Promise<{ type: string; key: string | undefined; text: string }[]>
}

/**
 * 描いたペインの Text の文字列を、上から順にすべて返す。
 * 時計などの部品（Client、#22）は、その部品が描いた Text をその位置に入れる。
 */
export async function shownIn(ui: Drawing): Promise<string[]> {
  const shown: string[] = []
  for (const node of await ui.findAll({})) {
    if (node.type === 'Text') shown.push(node.text)
    if (node.type === 'Client' && node.key !== undefined) {
      for (const inner of await ui.findAll({ type: 'Text', in: node.key })) shown.push(inner.text)
    }
  }

  return shown
}

/** ペインを描画して、Text の文字列をすべて返す（部品が描いた分も）。 */
export async function texts(surface: (typeof SURFACES)[number], $: TestEngine) {
  const ui = await $.ui.mount({ ...PANE, surface })
  const found = await shownIn(ui)
  await ui.unmount()

  return found
}
