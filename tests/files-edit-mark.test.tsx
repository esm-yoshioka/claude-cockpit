// 変更ファイル（#3）：このセッションで Claude が編集したファイルの印。
import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import { filesFeature, EDIT_MARK, EDIT_MARK_LEGEND, MAX_EDITED_PATHS, normalizePath, repoRelative } from '../hooks/features/files'
import type { CockpitToolCall } from '../hooks/core/feature'
import { cockpit, engine, GITHUB, SURFACES, texts } from './helpers'
import type { TestEngine, World } from './helpers'

const STATUS = 'git status --porcelain=v1 -z'
const STAGED = 'git diff --cached --numstat -z'
const UNSTAGED = 'git diff --numstat -z'

// ステージ済み: staged.txt、未ステージ: src/app.ts・notes.ipynb・read.txt・failed.txt・denied.txt、未追跡: new.txt
const STATUS_OUT =
  'M  staged.txt\0 M src/app.ts\0 M notes.ipynb\0 M read.txt\0 M failed.txt\0 M denied.txt\0?? new.txt\0'

function world(root = '/work/repo', status = STATUS_OUT): World {
  return {
    ...GITHUB,
    'git rev-parse --show-toplevel': { exitCode: 0, stdout: `${root}\n` },
    [STATUS]: { exitCode: 0, stdout: status },
    [STAGED]: { exitCode: 0, stdout: '' },
    [UNSTAGED]: { exitCode: 0, stdout: '' },
  }
}

const OK = { result: { ok: true }, text: '更新しました' }

/** エンジンの代わり：ツールの実行（failed.txt はエラー、denied.txt は拒否）。 */
function setup(on: On, w: World = world()) {
  engine(on, w)
  on('tool.call', (_, e) => {
    const path = 'file_path' in e && typeof e.file_path === 'string' ? e.file_path : ''
    if (path.endsWith('failed.txt')) return { isError: true, result: 'String not found', text: 'String not found' }
    if (path.endsWith('denied.txt')) return { deny: '許可されていません' }

    return OK
  })
}

async function open($: TestEngine, cwd = '/work/repo') {
  await $.session.start({ cwd, surface: 'terminal', isInteractive: true })
  await cockpit($)
}

/** 印の付いた行のパス（印の Text の直後がパスの Text）。 */
function marked(shown: string[]): string[] {
  const rows: string[] = []
  shown.forEach((text, i) => {
    // 凡例の印（直後が凡例の文）は除く。
    if (text === EDIT_MARK && shown[i + 1] !== EDIT_MARK_LEGEND) rows.push(shown[i + 1]!)
  })

  return rows
}

test('Edit / Write / MultiEdit / NotebookEdit で成功したファイルに印、凡例も出る', async ($, on) => {
  setup(on)
  await open($)
  await $.tool.call({ tool: 'Edit', file_path: '/work/repo/staged.txt', old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Write', file_path: '/work/repo/new.txt', content: 'hello' })
  await $.tool.call({
    tool: 'MultiEdit',
    file_path: '/work/repo/src/app.ts',
    edits: [{ old_string: 'a', new_string: 'b' }],
  } as unknown as Parameters<TestEngine['tool']['call']>[0])
  await $.tool.call({ tool: 'NotebookEdit', notebook_path: '/work/repo/notes.ipynb', new_source: 'print(1)' })

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(marked(shown).sort()).toEqual(['new.txt', 'notes.ipynb', 'src/app.ts', 'staged.txt'])
    expect(shown).toContain(EDIT_MARK_LEGEND)
  }
})

test('失敗・拒否された呼び出しと Read には印を付けない。印がなければ凡例も出さない', async ($, on) => {
  setup(on)
  await open($)
  await $.tool.call({ tool: 'Edit', file_path: '/work/repo/failed.txt', old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Write', file_path: '/work/repo/denied.txt', content: 'x' })
  await $.tool.call({ tool: 'Read', file_path: '/work/repo/read.txt' })

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('read.txt')
    expect(shown).not.toContain(EDIT_MARK)
    expect(shown).not.toContain(EDIT_MARK_LEGEND)
  }
})

test('サブエージェントの編集にも印を付け、ツール呼び出しの結果は変えない', async ($, on) => {
  setup(on)
  await open($)
  const ok = await $.tool.call({ tool: 'Write', file_path: '/work/repo/new.txt', content: 'x', agentId: 'a1' })
  expect(ok).toEqual(OK)
  const failed = await $.tool.call({ tool: 'Edit', file_path: '/work/repo/failed.txt', old_string: 'a', new_string: 'b' })
  expect(failed).toEqual({ isError: true, result: 'String not found', text: 'String not found' })
  const denied = await $.tool.call({ tool: 'Write', file_path: '/work/repo/denied.txt', content: 'x' })
  expect(denied.deny).toBe('許可されていません')

  for (const surface of SURFACES) {
    expect(marked(await texts(surface, $))).toEqual(['new.txt'])
  }
})

test('MM のファイルはステージ済み・未ステージの両方の行に印', async ($, on) => {
  setup(on, world('/work/repo', 'MM both.txt\0 M other.txt\0'))
  await open($)
  await $.tool.call({ tool: 'Edit', file_path: '/work/repo/both.txt', old_string: 'a', new_string: 'b' })

  for (const surface of SURFACES) {
    expect(marked(await texts(surface, $))).toEqual(['both.txt', 'both.txt'])
  }
})

test('リネームは新しいパスで突き合わせる', async ($, on) => {
  setup(on, world('/work/repo', 'R  new.txt\0old.txt\0'))
  await open($)
  await $.tool.call({ tool: 'Edit', file_path: '/work/repo/new.txt', old_string: 'a', new_string: 'b' })

  for (const surface of SURFACES) {
    expect(marked(await texts(surface, $))).toEqual(['old.txt → new.txt'])
  }
})

test('パスの正規化：相対パス・./ と ..・重複した区切り', async ($, on) => {
  setup(on)
  await open($)
  await $.tool.call({ tool: 'Edit', file_path: 'src/app.ts', old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Write', file_path: '/work/repo/sub/../new.txt', content: 'x' })
  await $.tool.call({ tool: 'Write', file_path: '/work//repo/./staged.txt', content: 'x' })

  for (const surface of SURFACES) {
    expect(marked(await texts(surface, $)).sort()).toEqual(['new.txt', 'src/app.ts', 'staged.txt'])
  }
})

test('Windows のパス：バックスラッシュ・大文字小文字の違いを吸収する', async ($, on) => {
  setup(on, world('C:/Work/Repo'))
  await open($, 'C:\\Work\\Repo')
  await $.tool.call({ tool: 'Edit', file_path: 'C:\\Work\\Repo\\src\\app.ts', old_string: 'a', new_string: 'b' })
  await $.tool.call({ tool: 'Write', file_path: 'c:\\work\\repo\\NEW.TXT', content: 'x' })

  for (const surface of SURFACES) {
    expect(marked(await texts(surface, $)).sort()).toEqual(['new.txt', 'src/app.ts'])
  }
})

test('リポジトリの外（別のワークツリー・別のリポジトリ）の編集は印にしない', async ($, on) => {
  setup(on)
  await open($)
  await $.tool.call({ tool: 'Write', file_path: '/work/repo-other/new.txt', content: 'x' })
  await $.tool.call({ tool: 'Write', file_path: '/work/other/staged.txt', content: 'x' })
  await $.tool.call({ tool: 'Write', file_path: '../repo2/src/app.ts', content: 'x' })

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).not.toContain(EDIT_MARK)
    expect(shown).not.toContain(EDIT_MARK_LEGEND)
  }
})

test('編集の印があっても、変更がなければセクションを出さない', async ($, on) => {
  setup(on, world('/work/repo', ''))
  await open($)
  await $.tool.call({ tool: 'Write', file_path: '/work/repo/new.txt', content: 'x' })

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).not.toContain('変更ファイル')
    expect(shown).not.toContain(EDIT_MARK_LEGEND)
  }
})

function call(tool: string, input: Record<string, string>, outcome: CockpitToolCall['outcome'] = 'ok'): CockpitToolCall {
  return { tool, toolUseId: null, agentId: null, input, outcome, text: '', result: null }
}

test('reducer：覚える数に上限、同じパスは 1 つにまとめる', async () => {
  const reducer = filesFeature.reduce!['tool.call']!
  let state = reducer(undefined, call('Write', { file_path: '/r/a.txt' }), 0)
  expect(reducer(state, call('Write', { file_path: '/r/a.txt' }), 0)).toBeUndefined()
  expect(reducer(state, call('Read', { file_path: '/r/b.txt' }), 0)).toBeUndefined()
  expect(reducer(state, call('Edit', { file_path: '/r/b.txt' }, 'error'), 0)).toBeUndefined()
  for (let i = 0; i < MAX_EDITED_PATHS + 10; i++) {
    state = reducer(state, call('Edit', { file_path: `/r/f${i}.txt` }), 0)
  }
  const edited = (state as { edited: string[] }).edited
  expect(edited.length).toBe(MAX_EDITED_PATHS)
  expect(edited[edited.length - 1]).toBe(`/r/f${MAX_EDITED_PATHS + 9}.txt`)
  expect(edited).not.toContain('/r/a.txt')
})

test('normalizePath / repoRelative', async () => {
  expect(normalizePath('C:\\a\\.\\b\\..\\c.txt')).toBe('C:/a/c.txt')
  expect(normalizePath('./src//x.ts')).toBe('src/x.ts')
  expect(normalizePath('\\\\server\\share\\x')).toBe('//server/share/x')
  expect(repoRelative('/work/repo', '/work/repo/a/b.ts')).toBe('a/b.ts')
  expect(repoRelative('/work/repo', '/work/repo2/a.ts')).toBeNull()
  expect(repoRelative('/work/repo', '/work/repo')).toBeNull()
  expect(repoRelative('/work/repo', '../x.ts')).toBeNull()
  expect(repoRelative('C:/Work/Repo', 'c:/work/repo/A.ts')).toBe('a.ts')
  expect(repoRelative('/work/repo', '/WORK/repo/a.ts')).toBeNull()
})
