// テスト・ビルド（#13）のテスト。
import { expect, test } from 'claude-code/testing'
import type { On, ToolCallInput } from 'claude-code'

import { MAX_TEXT, toToolCall } from '../hooks/core/events'
import { MASK } from '../hooks/core/mask'
import {
  displayCommand,
  CHECKS_TITLE,
  DEFAULT_BUILD_COMMANDS,
  DEFAULT_TEST_COMMANDS,
  configureChecks,
  checksFeature,
  detectChecks,
  parseCommands,
  parseFailures,
} from '../hooks/features/checks'
import { cockpit, engine, GITHUB, SURFACES, texts } from './helpers'
import type { TestEngine, World } from './helpers'

const NOT_GIT: World = { 'git rev-parse --show-toplevel': { exitCode: 128, stderr: 'fatal: not a git repository' } }

type Reply = { ok: string } | { exit: number; out: string } | { error: string } | { background: string } | 'interrupted'

/**
 * エンジンの代わり：権限チェックは許可（denied のコマンドだけ拒否）、Bash / PowerShell はコマンドごとの replies で答える
 * （無いコマンドは出力なしで成功）。終了コード 0 以外は Bash と同じく isError + "Exit code N"。
 */
function setup(on: On, replies: Record<string, Reply> = {}, world: World = GITHUB, denied: readonly string[] = []) {
  const base = engine(on, world)
  on('tool.check', (_, e) => {
    const command = (e.input as { command?: unknown }).command

    return typeof command === 'string' && denied.includes(command)
      ? { decision: 'deny', reason: '拒否' }
      : { decision: 'allow' }
  })
  on('tool.call', (_, e) => {
    const command = 'command' in e && typeof e.command === 'string' ? e.command : ''
    const reply = replies[command] ?? { ok: '' }
    if (reply === 'interrupted') {
      return { result: { stdout: '', stderr: '', interrupted: true }, text: '' }
    }
    if ('exit' in reply) {
      const text = `Exit code ${reply.exit}\n${reply.out}`

      return { isError: true, result: text, text }
    }
    if ('error' in reply) return { isError: true, result: reply.error, text: reply.error }
    if ('background' in reply) {
      const text = `Command running in background with ID: ${reply.background}`

      return { result: { stdout: text, stderr: '', interrupted: false, backgroundTaskId: reply.background }, text }
    }

    return { result: { stdout: reply.ok, stderr: '', interrupted: false }, text: reply.ok }
  })

  return base
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

function bash($: TestEngine, command: string, extra: Record<string, unknown> = {}) {
  return $.tool.call({ tool: 'Bash', command, ...extra } as ToolCallInput)
}

/** このセクションの行（見出しから、次のセクションの見出しの手前まで）。 */
async function section(surface: (typeof SURFACES)[number], $: TestEngine) {
  const shown = await texts(surface, $)
  const from = shown.indexOf(CHECKS_TITLE)
  if (from < 0) return null

  return shown.slice(from + 1, from + 1 + 12)
}

/** 行を 1 本の文字列にする（Text は 1 行に複数並ぶので連結して比べる）。 */
async function joined(surface: (typeof SURFACES)[number], $: TestEngine) {
  return ((await section(surface, $)) ?? []).join('|')
}

// ---- 検出 ----

test('既定のパターン：テスト／ビルドを区切りごとに見つけ、cd・環境変数・npx・python -m を読み飛ばす', async () => {
  configureChecks({})
  expect(detectChecks('npm test')).toEqual({ test: 'npm test' })
  expect(detectChecks('cd packages/app && npm run test:unit -- --watch=false')).toEqual({
    test: 'npm run test:unit -- --watch=false',
  })
  expect(detectChecks('CI=1 npx jest src')).toEqual({ test: 'CI=1 npx jest src' })
  expect(detectChecks('python3 -m pytest -x tests/')).toEqual({ test: 'python3 -m pytest -x tests/' })
  expect(detectChecks('uv run pytest')).toEqual({ test: 'uv run pytest' })
  expect(detectChecks('go test ./... 2>&1 | tail -20')).toEqual({ test: 'go test ./... 2>&1' })
  expect(detectChecks('cargo test --workspace; echo done')).toEqual({ test: 'cargo test --workspace' })
  expect(detectChecks('./gradlew test')).toEqual({ test: './gradlew test' })
  expect(detectChecks('mvn -q test')).toEqual({ test: 'mvn -q test' })
  expect(detectChecks('mvn clean package')).toEqual({ build: 'mvn clean package' })
  expect(detectChecks('dotnet test')).toEqual({ test: 'dotnet test' })
  expect(detectChecks('dotnet build -c Release')).toEqual({ build: 'dotnet build -c Release' })
  expect(detectChecks('make test')).toEqual({ test: 'make test' })
  expect(detectChecks('claude plugin test .')).toEqual({ test: 'claude plugin test .' })
  expect(detectChecks('bun test')).toEqual({ test: 'bun test' })
  expect(detectChecks('vitest run')).toEqual({ test: 'vitest run' })
  expect(detectChecks('npm run build && npm test')).toEqual({ build: 'npm run build', test: 'npm test' })
  expect(detectChecks('go build ./cmd/app')).toEqual({ build: 'go build ./cmd/app' })
  expect(detectChecks('cargo build --release')).toEqual({ build: 'cargo build --release' })
  expect(detectChecks('& .\\gradlew.bat build')).toEqual({ build: '& .\\gradlew.bat build' })
  // テスト／ビルドでないもの
  for (const command of ['git status', 'npm install', 'echo npm test', 'ls tests', 'cat pytest.ini', 'gh pr checks', 'mvn --version', 'go test --help']) {
    expect(detectChecks(command)).toEqual({})
  }
})

test('設定の値：空なら既定、カンマ・改行区切り、default で既定に追加', async () => {
  expect(parseCommands('', DEFAULT_TEST_COMMANDS)).toEqual([...DEFAULT_TEST_COMMANDS])
  expect(parseCommands(undefined, DEFAULT_BUILD_COMMANDS)).toEqual([...DEFAULT_BUILD_COMMANDS])
  expect(parseCommands(' just test ,\nnox ', DEFAULT_TEST_COMMANDS)).toEqual(['just test', 'nox'])
  expect(parseCommands('default, just build', DEFAULT_BUILD_COMMANDS)).toEqual([...DEFAULT_BUILD_COMMANDS, 'just build'])
  expect(parseCommands(['task test*'], DEFAULT_TEST_COMMANDS)).toEqual(['task test*'])
})

test(
  'パターンは設定（userConfig の testCommands / buildCommands）で変えられる',
  { options: { testCommands: 'just test, task test*', buildCommands: 'default, just build' } },
  async ($, on) => {
    setup(on)
    await start($)
    // 設定したテストのパターンだけを使う（既定の npm test は数えない）
    await bash($, 'npm test')
    expect(await section('terminal', $)).toBeNull()
    await bash($, 'task test:unit')
    await bash($, 'just build')
    for (const surface of SURFACES) {
      const shown = await joined(surface, $)
      expect(shown).toContain('テスト:|成功')
      expect(shown).toContain('task test:unit')
      expect(shown).toContain('ビルド:|成功')
      expect(shown).toContain('just build')
    }
    // default を入れたビルドは既定のパターンも生きている
    await bash($, 'cargo build')
    expect(await joined('terminal', $)).toContain('cargo build')
  },
)

// ---- 結果の表示 ----

test('成功：「テスト: 成功（12 分前）」と、薄くコマンド', async ($, on) => {
  const { clock } = setup(on, { 'cd app && npm test': { ok: 'Tests:       12 passed, 12 total' } })
  await start($)
  await bash($, 'cd app && npm test')
  await clock.advance(12 * 60_000)

  for (const surface of SURFACES) {
    const shown = await section(surface, $)
    expect(shown).not.toBeNull()
    expect(shown!.slice(0, 4)).toEqual(['テスト:', '成功', '（12 分前）', '  npm test'])
    // 失敗 0 件は出さない
    expect(shown!.join('|')).not.toContain('件')
  }
})

test('失敗：終了コード（Exit code N）から「ビルド: 失敗」、終了コードとエラー件数を併記', async ($, on) => {
  const { clock } = setup(on, {
    'npm run build': { exit: 2, out: 'src/a.ts(1,1): error TS2304\n\nFound 3 errors in 2 files.' },
  })
  await start($)
  await bash($, 'npm run build')
  await clock.advance(3 * 60_000)

  for (const surface of SURFACES) {
    const shown = await section(surface, $)
    expect(shown!.slice(0, 5)).toEqual(['ビルド:', '失敗', '（3 分前）', '· エラー 3 件', '  終了コード 2 · npm run build'])
  }
})

test('失敗件数：テストの出力から読み取れれば「失敗 N 件」を併記', async ($, on) => {
  setup(on, {
    pytest: { exit: 1, out: 'FAILED tests/test_a.py::test_x\n==== 2 failed, 10 passed in 0.12s ====' },
  })
  await start($)
  await bash($, 'pytest')

  for (const surface of SURFACES) {
    expect(await joined(surface, $)).toContain('テスト:|失敗|（たった今）|· 失敗 2 件|  終了コード 1 · pytest')
  }
})

test('失敗件数の読み取り：jest / vitest / pytest / go / cargo / bun / dotnet / mvn / gradle ほか', async () => {
  const cases: [string, number | null][] = [
    ['Tests:       2 failed, 10 passed, 12 total', 2],
    [' Test Files  1 failed | 3 passed (4)\n      Tests  3 failed | 20 passed (23)', 3],
    ['==== 1 failed, 4 passed, 1 warning in 0.50s ====', 1],
    ['===== 4 passed in 0.10s =====', null],
    ['--- FAIL: TestA (0.00s)\n    --- FAIL: TestA/sub (0.00s)\n--- FAIL: TestB (0.00s)\nFAIL\nFAIL\tpkg\t0.01s', 2],
    ['test result: FAILED. 3 passed; 2 failed; 0 ignored\ntest result: FAILED. 1 passed; 1 failed; 0 ignored', 3],
    ['test result: ok. 5 passed; 0 failed; 0 ignored', null],
    [' 10 pass\n 2 fail\n 30 expect() calls', 2],
    ['Failed!  - Failed:     2, Passed:    10, Skipped:     0, Total:    12', 2],
    ['Tests run: 3, Failures: 1, Errors: 0\nResults:\nTests run: 12, Failures: 2, Errors: 1, Skipped: 0', 3],
    ['12 tests completed, 2 failed', 2],
    ['  10 passing (20ms)\n  2 failing', 2],
    ['12 examples, 1 failure', 1],
    ['# pass 10\n# fail 4', 4],
    ['all good', null],
  ]
  for (const [output, count] of cases) expect(parseFailures('test', output)).toBe(count)

  expect(parseFailures('build', 'Found 1 error in src/a.ts:3')).toBe(1)
  expect(parseFailures('build', 'error: could not compile `app` (bin "app") due to 4 previous errors')).toBe(4)
  expect(parseFailures('build', 'Build FAILED.\n    0 Warning(s)\n    5 Error(s)')).toBe(5)
})

test('出力が長くても、末尾の集計行から失敗件数を読む（text は先頭だけに切り詰められる）', async ($, on) => {
  const long = `${'PASS src/a.test.ts\n'.repeat(Math.ceil((MAX_TEXT * 2) / 19))}Tests:       4 failed, 100 passed, 104 total`
  setup(on, { 'npx jest': { exit: 1, out: long } })
  await start($)
  await bash($, 'npx jest')
  expect(await joined('terminal', $)).toContain('· 失敗 4 件')

  // 切り詰めたときだけ末尾を別に持つ
  const e = { tool: 'Bash', command: 'npx jest' } as ToolCallInput
  const cut = toToolCall(e, { isError: true, result: long, text: long })
  expect(cut.text.length).toBe(MAX_TEXT + 1)
  expect(cut.tail?.endsWith('Tests:       4 failed, 100 passed, 104 total')).toBe(true)
  expect(toToolCall(e, { result: { stdout: 'ok' }, text: 'ok' }).tail).toBeUndefined()
})

test('パイプで終了コードが 0 でも、失敗件数が 1 件以上なら失敗にする', async ($, on) => {
  setup(on, { 'npm test 2>&1 | tail -5': { ok: 'Tests:       1 failed, 3 passed, 4 total' } })
  await start($)
  await bash($, 'npm test 2>&1 | tail -5')
  expect(await joined('terminal', $)).toContain('テスト:|失敗|（たった今）|· 失敗 1 件|  npm test')
})

test('種類ごとに直近の 1 回だけを出す（テスト → ビルドの順）', async ($, on) => {
  const { clock } = setup(on, {
    'npm test': { exit: 1, out: 'Tests: 2 failed, 1 passed, 3 total' },
    'go build ./...': { ok: '' },
  })
  await start($)
  await bash($, 'npm test')
  await clock.advance(5 * 60_000)
  await bash($, 'go build ./...')
  await clock.advance(5 * 60_000)
  await bash($, 'npm test -- --onlyFailures')

  const shown = await joined('terminal', $)
  expect(shown).toContain('テスト:|成功|（たった今）|  npm test -- --onlyFailures|ビルド:|成功|（5 分前）|  go build ./...')
  expect(shown).not.toContain('失敗')
})

test('1 つのコマンドにビルドとテストがあれば両方に同じ結果を記録する', async ($, on) => {
  setup(on, { 'npm run build && npm test': { exit: 1, out: 'build failed' } })
  await start($)
  await bash($, 'npm run build && npm test')
  const shown = await joined('desktop', $)
  expect(shown).toContain('テスト:|失敗|（たった今）|  終了コード 1 · npm test')
  expect(shown).toContain('ビルド:|失敗|（たった今）|  終了コード 1 · npm run build')
})

test('バックグラウンド実行は「結果不明」、中断は「中断」、拒否は数えない', async ($, on) => {
  const { clock } = setup(
    on,
    {
      'npm test': { background: 'bg1' },
      'cargo build': 'interrupted',
      'go test ./...': { error: 'Command was interrupted by the user' },
      'cargo test': { error: "The user doesn't want to proceed with this tool use. The tool use was rejected." },
    },
    GITHUB,
    ['pytest'],
  )
  await start($)
  await bash($, 'npm test', { run_in_background: true })
  await clock.advance(2 * 60_000)
  await bash($, 'cargo build')
  for (const surface of SURFACES) {
    const shown = await joined(surface, $)
    expect(shown).toContain('テスト:|結果不明|（2 分前にバックグラウンドで開始）|  npm test')
    expect(shown).toContain('ビルド:|中断|（たった今）|  cargo build')
  }

  // 終了コードのないエラーで "interrupt" を含めば中断
  await bash($, 'go test ./...')
  expect(await joined('terminal', $)).toContain('テスト:|中断|（たった今）|  go test ./...')

  // 権限チェックで拒否された呼び出し（実行されていない。error として届く）は記録しない
  const denied = await bash($, 'pytest')
  expect(denied.isError).toBe(true)
  expect(await joined('terminal', $)).toContain('  go test ./...')
  // 人が拒否した（"Exit code" のないエラーで拒否の文言）ものも記録しない
  await bash($, 'cargo test')
  expect(await joined('terminal', $)).toContain('  go test ./...')
})

test('PowerShell のコマンドも数える', async ($, on) => {
  setup(on, { 'dotnet test; Write-Host done': { exit: 1, out: 'Failed!  - Failed:     2, Passed:    10' } })
  await start($)
  await $.tool.call({ tool: 'PowerShell', command: 'dotnet test; Write-Host done' } as unknown as ToolCallInput)
  expect(await joined('terminal', $)).toContain('テスト:|失敗|（たった今）|· 失敗 2 件|  終了コード 1 · dotnet test')
})

test('テストもビルドも実行していなければセクションを出さない', async ($, on) => {
  setup(on)
  await start($)
  await bash($, 'git status')
  await bash($, 'npm install')
  await $.tool.call({ tool: 'Read', file_path: '/work/repo/package.json' } as ToolCallInput)
  for (const surface of SURFACES) expect(await section(surface, $)).toBeNull()

  const input = { data: undefined, local: undefined, viewState: undefined, setViewState: () => {} }
  expect(checksFeature.render({} as never, input, {} as never)).toBeNull()
})

test('git リポジトリの外でも表示する（session スコープ）', async ($, on) => {
  setup(on, { pytest: { ok: '==== 3 passed in 0.1s ====' } }, NOT_GIT)
  await start($)
  await bash($, 'pytest')
  for (const surface of SURFACES) expect(await joined(surface, $)).toContain('テスト:|成功')
})

test('ツール呼び出しの結果は変えずに返す（壊れた入力でも止めない）', async ($, on) => {
  setup(on, { 'npm test': { exit: 1, out: 'Tests: 1 failed' } })
  await start($)
  const failed = await bash($, 'npm test')
  expect(failed).toEqual({ isError: true, result: 'Exit code 1\nTests: 1 failed', text: 'Exit code 1\nTests: 1 failed' })
  const ok = await bash($, 'ls')
  expect(ok).toEqual({ result: { stdout: '', stderr: '', interrupted: false }, text: '' })
  // command が文字列でない呼び出しも素通し
  const odd = await $.tool.call({ tool: 'Bash', command: 42 } as unknown as ToolCallInput)
  expect(odd.text).toBe('')

  // reducer 自体も例外を投げない
  const reducer = checksFeature.reduce!['tool.call']!
  const e = toToolCall({ tool: 'Bash', command: 'npm test' } as ToolCallInput, { result: 'not an object', text: '' })
  expect(() => reducer('broken' as never, e, 0)).not.toThrow()
})

test('コマンドの資格情報は *** にしてから保存・表示する（#19）', async ($, on) => {
  const token = 'npm_' + 'abcdefghijklmnopqrstuvwxyz0123456789'
  setup(on)
  await start($)
  await bash($, `NPM_TOKEN=${token} npm test`)

  for (const surface of SURFACES) {
    const shown = await joined(surface, $)
    expect(shown).toContain(`  NPM_TOKEN=${MASK} npm test`)
    expect(shown).not.toContain('abcdefghij')
  }
})

test('表示するコマンドから出力のリダイレクトを外す', () => {
  expect(displayCommand('claude plugin test . 2>&1')).toBe('claude plugin test .')
  expect(displayCommand('npm test > out.log 2> err.log')).toBe('npm test')
  expect(displayCommand('go test ./... &>/dev/null')).toBe('go test ./...')
  expect(displayCommand('pytest -q < input.txt')).toBe('pytest -q')
  expect(displayCommand('npm run build')).toBe('npm run build')
})
