// git / gh を $.process.run で実行する共通処理。失敗しても例外を投げず、
// セクションに出せる短いエラー文にして返す。
import type { EngineInterface } from 'claude-code'

export type RunResult =
  | { ok: true; stdout: string }
  | {
      ok: false
      /** セクションに出す 1 行のエラー文。 */
      error: string
      /** 終了コード。起動できなかった／タイムアウトしたときは null。 */
      exitCode: number | null
      stderr: string
      /** コマンドが見つからない（起動できない）とき true。 */
      isMissing: boolean
    }

export type RunOptions = { timeoutMs?: number }

/** 対話プロンプトや色付けを止め、ユーザーの git 操作とロックを奪い合わないようにする。 */
const ENV = {
  GIT_TERMINAL_PROMPT: '0',
  GIT_OPTIONAL_LOCKS: '0',
  GH_PROMPT_DISABLED: '1',
  GH_NO_UPDATE_NOTIFIER: '1',
  NO_COLOR: '1',
}

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_ERROR_LENGTH = 120

export async function run(
  $: EngineInterface,
  argv: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  try {
    const result = await $.process.run(argv, {
      env: ENV,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    })
    if (result.exitCode === 0) return { ok: true, stdout: result.stdout }

    return {
      ok: false,
      error: shortError(result.stderr) || `${argv[0]} が終了コード ${result.exitCode} で失敗`,
      exitCode: result.exitCode,
      stderr: result.stderr,
      isMissing: false,
    }
  } catch (err) {
    const message = errorMessage(err)
    const isTimeout = /time(d)?\s*out|timeout/i.test(message)

    return {
      ok: false,
      error: isTimeout ? `${argv[0]} がタイムアウトしました` : `${argv[0]} を実行できません: ${shortError(message)}`,
      exitCode: null,
      stderr: '',
      isMissing: !isTimeout,
    }
  }
}

/** 複数行のエラー出力から、最初の意味のある 1 行を短くして返す。 */
export function shortError(text: string): string {
  const line =
    text
      .split(/\r?\n/)
      .map(part => part.trim())
      .find(part => part.length > 0) ?? ''

  return line.length > MAX_ERROR_LENGTH ? `${line.slice(0, MAX_ERROR_LENGTH - 1)}…` : line
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  if (typeof err === 'string') return err

  return String(err)
}
