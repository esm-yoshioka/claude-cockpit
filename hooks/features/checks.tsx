// テスト・ビルド（#13）：Claude が実行したテスト／ビルドの直近の結果。
//
// 値はすべて tool.call（Bash / PowerShell）から組み立てる（collect なし）。
//   コマンドを &&・||・;・| と改行で区切り、区切りごとに先頭の単語をパターンと比べる。
//   パターンはテスト → ビルドの順に比べ、最初に合ったほうの種類にする。
//   種類ごとに直近の 1 回だけを覚える。
//
// 結果の決め方（tool.call には終了コードの欄がない）：
//   outcome ok                                  成功（終了コード 0）
//   outcome error                               失敗（text の "Exit code N" から終了コード）
//   結果の interrupted、または error で終了コードがなく "interrupt" を含む   中断
//   run_in_background、または結果に backgroundTaskId（自動でバックグラウンドに回ったものを含む）
//                                               結果不明（終わったときの通知は tool.call に来ないため）
//   outcome denied、権限チェックで拒否（tool.check の deny を toolUseId で覚える）、
//   人が拒否したなど "Exit code" のないエラーで拒否の文言を含む       実行されていないので数えない
//   （権限チェックの拒否は outcome denied ではなく、理由を text にした error として届く）
// 出力から失敗件数が読めて 1 件以上なら、終了コードが 0 でも失敗にする（`npm test | tail` のように
// パイプの後ろの終了コードしか返らない場合があるため）。
//
// パターンは plugin の設定（userConfig の testCommands / buildCommands）で変えられる。
// reducer には設定を渡せないので、register.tsx が読み込み時に configureChecks(options) を呼び、
// このモジュールに持たせる（設定を変えるとモジュールごと読み込み直される。同じ設定なら reducer は純関数のまま）。
import type { ElementTable, PluginOptions, RenderElement } from 'claude-code'

import type { CockpitJson } from '../../types'
import type { CockpitToolCall, Feature, ViewContext } from '../core/feature'
import { formatAgo } from '../core/format'
import { maskSecrets } from '../core/mask'
import { ROLE } from '../core/theme'

export type CheckKind = 'test' | 'build'
/** passed: 成功、failed: 失敗、interrupted: 中断、background: バックグラウンドで開始（結果不明）。 */
export type CheckStatus = 'passed' | 'failed' | 'interrupted' | 'background'

export type CheckRun = {
  /** パターンに合った区切り（例 "npm test -- --watch=false"。資格情報らしき文字列はマスク済み）。 */
  command: string
  status: CheckStatus
  /** 実行が終わった（結果が届いた）時刻。 */
  at: number
  /** 終了コード。読めなければ null。 */
  exitCode: number | null
  /** 出力から読んだ失敗件数（テスト）／エラー件数（ビルド）。読めなければ null。 */
  failures: number | null
}

export type ChecksLocal = { [K in CheckKind]?: CheckRun } & {
  /** 権限チェックで拒否された呼び出しの toolUseId（新しいものが後ろ、最大 MAX_DENIED 件）。 */
  denied?: string[]
}

export const CHECKS_TITLE = 'CHECKS'
export const KIND_LABEL: Record<CheckKind, string> = { test: 'テスト', build: 'ビルド' }
export const STATUS_LABEL: Record<CheckStatus, string> = {
  passed: '成功',
  failed: '失敗',
  interrupted: '中断',
  background: '結果不明',
}
const STATUS_COLOR = { passed: ROLE.ok, failed: ROLE.fail, interrupted: ROLE.attention, background: ROLE.running } as const
/** 件数の言い方（テストは失敗したテスト、ビルドはエラー）。 */
const FAILURE_LABEL: Record<CheckKind, string> = { test: '失敗', build: 'エラー' }

/** コマンドを実行するツール。PowerShell は Windows のセッションで Bash の代わりに使われる。 */
const SHELL_TOOLS = new Set(['Bash', 'PowerShell'])
const MAX_COMMAND = 200
/** 覚えておく拒否された呼び出しの数（拒否のすぐ後に tool.call が届くので少しでよい）。 */
const MAX_DENIED = 20
/** "Exit code" のないエラーのうち、実行されなかったことを表す文言（拒否・取りやめ）。 */
const NOT_RUN_PATTERN = /doesn't want to proceed|rejected|denied|not allowed|permission/i

// ---- パターン ----

/**
 * 既定のテストのコマンド。単語ごとに比べ、* は任意の文字列。先頭の単語はパスと .exe などを除いて比べる。
 * 2 語目以降の前にある -x / --flag は読み飛ばす（"npm --silent test" も "npm test" に合う）。
 * npx・bunx・pnpm exec・uv run・poetry run・bundle exec・python -m などの前置きと、
 * 先頭の環境変数の代入（CI=1）・env・time は取り除いてから比べる（"npx jest" も "python -m pytest" も合う）。
 */
export const DEFAULT_TEST_COMMANDS: readonly string[] = [
  'npm test',
  'npm t',
  'npm run test*',
  'pnpm test*',
  'pnpm run test*',
  'yarn test*',
  'yarn run test*',
  'bun test',
  'bun run test*',
  'jest',
  'vitest',
  'mocha',
  'playwright test',
  'deno test',
  'pytest',
  'tox',
  'go test',
  'cargo test',
  'cargo nextest',
  'mvn test',
  'mvn clean test',
  'gradle test',
  'gradle clean test',
  'gradle check',
  'gradlew test',
  'gradlew clean test',
  'gradlew check',
  'dotnet test',
  'make test',
  'make check',
  'ctest',
  'rspec',
  'phpunit',
  'claude plugin test',
]

/** 既定のビルドのコマンド（テストに合わなかったものだけ比べる。"mvn test" はテスト、"mvn package" はビルド）。 */
export const DEFAULT_BUILD_COMMANDS: readonly string[] = [
  'npm run build*',
  'pnpm build*',
  'pnpm run build*',
  'yarn build*',
  'yarn run build*',
  'bun run build*',
  'bun build',
  'go build',
  'cargo build',
  'mvn',
  'gradle',
  'gradlew',
  'dotnet build',
  'msbuild',
  'make build',
  'make all',
  'tsc',
  'vite build',
  'next build',
]

/** 設定の値で「既定のパターン」を表す語。 */
const DEFAULT_TOKEN = 'default'

type Pattern = readonly RegExp[]
type Patterns = Record<CheckKind, readonly Pattern[]>

function compile(commands: readonly string[]): Pattern[] {
  return commands
    .map(command => normalizeWords(splitWords(command)))
    .filter(words => words.length > 0)
    .map(words => words.map(word => new RegExp(`^${word.split('*').map(escapeRegExp).join('.*')}$`, 'i')))
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 設定の値（カンマ・改行区切りの文字列。配列でも可）をコマンドの一覧にする。
 * 空なら既定。"default" があればそこに既定を入れる（既定に追加するとき用）。
 */
export function parseCommands(value: unknown, defaults: readonly string[]): string[] {
  const items = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : typeof value === 'string'
      ? value.split(/[,\n]/)
      : []
  const commands = items.map(item => item.trim()).filter(item => item.length > 0)
  if (commands.length === 0) return [...defaults]

  return commands.flatMap(command => (command.toLowerCase() === DEFAULT_TOKEN ? defaults : [command]))
}

// ---- コマンドの判定 ----

/** シェルの区切り（&&・||・;・|・改行）で分ける。引用符の中は気にしない（多少の誤判定は許す）。 */
function splitSegments(command: string): string[] {
  return command
    .split(/&&|\|\||[|;\r\n]/)
    .map(segment => segment.trim())
    .filter(segment => segment.length > 0)
}

function splitWords(segment: string): string[] {
  return segment
    .split(/\s+/)
    .map(word => word.replace(/^['"(]+|['")]+$/g, ''))
    .filter(word => word.length > 0)
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/
/** 先頭にあれば取り除く前置き（1 語）。& は PowerShell の呼び出し演算子。 */
const PREFIX_ONE = new Set(['env', 'time', 'command', 'exec', 'nohup', 'npx', 'bunx', 'pnpx', '&'])
/** 先頭にあれば取り除く前置き（2 語）。 */
const PREFIX_TWO = new Set(['pnpm exec', 'pnpm dlx', 'yarn exec', 'yarn dlx', 'uv run', 'poetry run', 'pipenv run', 'bundle exec'])

/** 実行ファイル名：パスと .exe / .cmd / .bat / .ps1 を除き、小文字にする（"./gradlew" → "gradlew"）。 */
function programName(word: string): string {
  const base = word.split(/[\\/]/).pop() ?? word

  return base.replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase()
}

/** 前置き（環境変数の代入・npx・python -m など）を取り除き、先頭の単語を実行ファイル名にする。 */
function normalizeWords(input: readonly string[]): string[] {
  let words = [...input]
  for (;;) {
    const first = words[0]
    if (first === undefined) return words
    const name = programName(first)
    if (ASSIGNMENT.test(first) || PREFIX_ONE.has(name)) {
      words = words.slice(1)
    } else if (words.length > 1 && PREFIX_TWO.has(`${name} ${words[1]!.toLowerCase()}`)) {
      words = words.slice(2)
    } else if (/^(python[\d.]*|py)$/.test(name) && words[1] === '-m') {
      words = words.slice(2)
    } else {
      return [name, ...words.slice(1)]
    }
  }
}

const INFO_FLAGS = new Set(['--version', '--help'])

function matches(words: readonly string[], pattern: Pattern): boolean {
  let i = 0
  for (let j = 0; j < pattern.length; j++) {
    const re = pattern[j]!
    // 2 語目以降は、その前のオプション（-x / --flag）を読み飛ばす。
    while (j > 0 && i < words.length && words[i]!.startsWith('-') && !re.test(words[i]!)) i++
    if (i >= words.length || !re.test(words[i]!)) return false
    i++
  }

  return true
}

// 読み込み時に既定のパターンで初期化する（ASSIGNMENT などの定義より後に置く）。
let patterns: Patterns = {
  test: compile(DEFAULT_TEST_COMMANDS),
  build: compile(DEFAULT_BUILD_COMMANDS),
}

/** 設定（userConfig の testCommands / buildCommands）からパターンを読み込む。register から呼ぶ。 */
export function configureChecks(options: PluginOptions): void {
  patterns = {
    test: compile(parseCommands(options.testCommands, DEFAULT_TEST_COMMANDS)),
    build: compile(parseCommands(options.buildCommands, DEFAULT_BUILD_COMMANDS)),
  }
}

/** コマンドの中のテスト／ビルドの区切りを探す（種類ごとに最初のもの）。 */
export function detectChecks(command: string): Partial<Record<CheckKind, string>> {
  const found: Partial<Record<CheckKind, string>> = {}
  for (const segment of splitSegments(command)) {
    const words = normalizeWords(splitWords(segment))
    // バージョン・ヘルプの表示（"mvn --version" など）は実行に数えない。
    if (words.length === 0 || words.some(word => INFO_FLAGS.has(word))) continue
    const kind = (['test', 'build'] as const).find(k => patterns[k].some(pattern => matches(words, pattern)))
    if (kind !== undefined && found[kind] === undefined) found[kind] = segment
  }

  return found
}

// ---- 出力の読み取り ----

type CountRule = { pattern: RegExp; pick: 'last' | 'sum'; count?: (m: RegExpExecArray) => number }

/** テストの失敗件数の読み方（上から順に試し、最初に読めたもの）。 */
const TEST_RULES: readonly CountRule[] = [
  // jest "Tests:       2 failed, 10 passed, 12 total" / vitest "Tests  2 failed | 10 passed (12)"
  { pattern: /^\s*Tests:?\s+(\d+) failed/gm, pick: 'last' },
  // cargo "test result: FAILED. 3 passed; 2 failed; ..."（テストのバイナリごとに出るので合計）
  { pattern: /test result: FAILED\. \d+ passed; (\d+) failed/g, pick: 'sum' },
  // maven "Tests run: 12, Failures: 2, Errors: 1, Skipped: 0"（最後が合計）
  {
    pattern: /Tests run: \d+, Failures: (\d+), Errors: (\d+)/g,
    pick: 'last',
    count: m => Number(m[1]) + Number(m[2]),
  },
  // gradle "12 tests completed, 2 failed"
  { pattern: /\d+ tests? completed, (\d+) failed/g, pick: 'last' },
  // dotnet "Failed!  - Failed:     2, Passed:    10" / "Failed: 2"
  { pattern: /\bFailed:\s+(\d+)/g, pick: 'last' },
  // deno "FAILED | 10 passed | 2 failed"
  { pattern: /FAILED \| \d+ passed \| (\d+) failed/g, pick: 'last' },
  // pytest "==== 2 failed, 10 passed in 0.12s ===="
  { pattern: /^=+ (?:[^=\n]*?, )?(\d+) failed\b/gm, pick: 'last' },
  // bun / claude plugin test " 2 fail"
  { pattern: /^\s*(\d+) fail$/gm, pick: 'last' },
  // mocha "  2 failing"
  { pattern: /^\s*(\d+) failing$/gm, pick: 'last' },
  // rspec "12 examples, 2 failures"
  { pattern: /\d+ examples?, (\d+) failures?/g, pick: 'last' },
  // node --test / TAP "# fail 2"
  { pattern: /^# fail (\d+)$/gm, pick: 'last' },
  // go "--- FAIL: TestX"（トップレベルのテストの数。サブテストは字下げされる）
  { pattern: /^--- FAIL: /gm, pick: 'sum', count: () => 1 },
]

/** ビルドのエラー件数の読み方。 */
const BUILD_RULES: readonly CountRule[] = [
  // tsc "Found 3 errors in 2 files."
  { pattern: /Found (\d+) errors?\b/g, pick: 'last' },
  // cargo "could not compile `x` (lib) due to 3 previous errors"
  { pattern: /due to (\d+) previous errors?/g, pick: 'sum' },
  // dotnet / msbuild "    3 Error(s)"
  { pattern: /^\s*(\d+) Error\(s\)/gm, pick: 'last' },
]

/** 出力から失敗（エラー）件数を読む。読めなければ null。 */
export function parseFailures(kind: CheckKind, output: string): number | null {
  for (const rule of kind === 'test' ? TEST_RULES : BUILD_RULES) {
    const counts: number[] = []
    for (const m of output.matchAll(rule.pattern)) counts.push(rule.count ? rule.count(m) : Number(m[1]))
    if (counts.length === 0) continue

    return rule.pick === 'sum' ? counts.reduce((a, b) => a + b, 0) : counts[counts.length - 1]!
  }

  return null
}

// ---- reducer ----

function asRecord(value: CockpitJson | undefined): Record<string, CockpitJson> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, CockpitJson>)
    : {}
}

/** 出力の文字列（text と、切り詰められたときの末尾。無ければ結果の stdout / stderr）。 */
function outputOf(e: CockpitToolCall): string {
  const result = asRecord(e.result)
  const parts = [e.text, e.tail ?? '']
  if (e.text.length === 0) {
    for (const key of ['stdout', 'stderr']) {
      const value = result[key]
      if (typeof value === 'string') parts.push(value)
    }
  }

  return parts.join('\n')
}

/** 結果の種類と終了コード（数えない呼び出しなら null）。 */
export function judge(e: CockpitToolCall): { status: CheckStatus; exitCode: number | null } | null {
  if (e.outcome === 'denied') return null
  const input = asRecord(e.input)
  const result = asRecord(e.result)
  if (e.outcome === 'error') {
    const code = /Exit code (-?\d+)/.exec(e.text)
    if (code) return { status: 'failed', exitCode: Number(code[1]) }
    if (/interrupt/i.test(e.text)) return { status: 'interrupted', exitCode: null }
    if (NOT_RUN_PATTERN.test(e.text)) return null

    return { status: 'failed', exitCode: null }
  }
  if (result.interrupted === true) return { status: 'interrupted', exitCode: null }
  if (input.run_in_background === true || typeof result.backgroundTaskId === 'string') {
    return { status: 'background', exitCode: null }
  }

  return { status: 'passed', exitCode: 0 }
}

function toLocal(prev: CockpitJson | undefined): ChecksLocal {
  return asRecord(prev) as unknown as ChecksLocal
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function isDenied(local: ChecksLocal, toolUseId: string | null): boolean {
  return toolUseId !== null && Array.isArray(local.denied) && local.denied.includes(toolUseId)
}

const reduce: Feature['reduce'] = {
  // 権限チェックで拒否された呼び出しを覚える（その tool.call は error として届くが、実行はされていない）。
  'tool.check': (prev, e) => {
    if (e.decision !== 'deny' || e.toolUseId === null || !SHELL_TOOLS.has(e.tool)) return undefined
    const command = asRecord(e.input).command
    if (typeof command !== 'string' || Object.keys(detectChecks(command)).length === 0) return undefined
    const local = toLocal(prev)
    const denied = [...(Array.isArray(local.denied) ? local.denied : []), e.toolUseId].slice(-MAX_DENIED)

    return { ...local, denied } as unknown as CockpitJson
  },
  'tool.call': (prev, e, now) => {
    if (!SHELL_TOOLS.has(e.tool)) return undefined
    const command = asRecord(e.input).command
    if (typeof command !== 'string') return undefined
    const found = detectChecks(command)
    const kinds = (['test', 'build'] as const).filter(kind => found[kind] !== undefined)
    if (kinds.length === 0) return undefined
    if (isDenied(toLocal(prev), e.toolUseId)) return undefined
    const judged = judge(e)
    if (judged === null) return undefined

    const output = judged.status === 'background' ? '' : outputOf(e)
    const next: ChecksLocal = { ...toLocal(prev) }
    for (const kind of kinds) {
      const failures = output.length > 0 ? parseFailures(kind, output) : null
      // 件数が読めて 1 件以上なら、終了コードが 0 でも失敗（パイプの後ろの終了コードしか返らない場合）。
      const status = judged.status === 'passed' && failures !== null && failures > 0 ? 'failed' : judged.status
      next[kind] = {
        // 環境変数で渡したトークン（NPM_TOKEN=… npm test など）を $.state に載せない（#19）。
        command: clip(maskSecrets(found[kind]!), MAX_COMMAND),
        status,
        at: now,
        exitCode: judged.exitCode,
        failures,
      }
    }

    return next as unknown as CockpitJson
  },
}

// ---- 描画 ----

/** 状態の後ろに付ける "（12 分前）" / "（3 分前にバックグラウンドで開始）"。 */
export function whenText(run: CheckRun, now: number): string {
  const ago = formatAgo(run.at, now)

  return run.status === 'background' ? `（${ago}にバックグラウンドで開始）` : `（${ago}）`
}

/** "失敗 2 件"（テスト）/ "エラー 3 件"（ビルド）。読めない・0 件なら null。 */
export function failuresText(kind: CheckKind, run: CheckRun): string | null {
  return run.failures !== null && run.failures > 0 ? `${FAILURE_LABEL[kind]} ${run.failures} 件` : null
}

/** 1 行目「テスト: 失敗（3 分前） · 失敗 2 件」、2 行目にコマンド（薄く）。 */
function runRow(ui: ElementTable, kind: CheckKind, run: CheckRun, now: number): RenderElement {
  const { Box, Text } = ui
  const failures = failuresText(kind, run)
  const exit = run.exitCode !== null && run.exitCode !== 0 ? `終了コード ${run.exitCode} · ` : ''

  return (
    <Box key={kind} flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Box flexShrink={0}>
          <Text>{`${KIND_LABEL[kind]}:`}</Text>
        </Box>
        <Box flexDirection="row" flexShrink={1} minWidth={0}>
          <Box flexShrink={0}>
            <Text color={STATUS_COLOR[run.status]}>{STATUS_LABEL[run.status]}</Text>
          </Box>
          <Box flexShrink={1} minWidth={0}>
            <Text wrap="truncate">{whenText(run, now)}</Text>
          </Box>
        </Box>
        {failures !== null && (
          <Box flexShrink={0}>
            <Text color={ROLE.fail}>{`· ${failures}`}</Text>
          </Box>
        )}
      </Box>
      <Text dimColor wrap="truncate">{`  ${exit}${displayCommand(run.command)}`}</Text>
    </Box>
  )
}

/** 表示用：出力のリダイレクト（2>&1・> file・>> file・&> file・< file）を外す。 */
export function displayCommand(command: string): string {
  return command
    .replace(/\s*(?:\d*|&)>>?\s*(?:&\d+|[^\s]+)/g, '')
    .replace(/\s*<\s*[^\s]+/g, '')
    .trim()
}

function render(ui: ElementTable, local: CockpitJson | undefined, view: ViewContext): RenderElement | null {
  const { Box } = ui
  const runs = toLocal(local)
  const kinds = (['test', 'build'] as const).filter(kind => runs[kind] !== undefined)
  // テストもビルドもまだ実行していなければ出さない。
  if (kinds.length === 0) return null

  return <Box flexDirection="column">{kinds.map(kind => runRow(ui, kind, runs[kind]!, view.now))}</Box>
}

export const checksFeature: Feature = {
  id: 'checks',
  title: CHECKS_TITLE,
  scope: 'session',
  reduce,
  render: (ui, { local }, view) => render(ui, local, view),
}
