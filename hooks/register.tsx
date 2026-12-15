// cockpit: ブランチ・変更ファイル・PR/CI・対応中 issue とセッション状況を 1 つのペインにまとめる。
//
// 構成（イベント → 状態 → 描画）
//   core/run.ts      git / gh を $.process.run で実行（失敗は短いエラー文に）
//   core/repo.ts     git リポジトリ／GitHub origin／gh ログインの判定
//   core/refresh.ts  取得して $.state に書く
//   core/state.ts    $.state の定義と読み書き、イベントを各 feature の reducer に通す
//   features/        セクション本体（各 issue で追加）
//   view/pane.tsx    $.state を読んで描画
import type { EngineInterface, Register, Timer } from 'claude-code'

import { runCommand } from './core/command'
import { detectIssueScope, findIssueNumber, isPersonPrompt, saveActiveIssue } from './core/issue'
import { isPaneOpen, PANE_ID } from './core/pane'
import { refreshIfOpen } from './core/refresh'
import { applyEvent, readPaneShown, saveSessionEffort, setPaneShown } from './core/state'
import { renderPane } from './view/pane'

const COMMAND = 'cockpit'
const REFRESH_INTERVAL_MS = 2 * 60 * 1000

// 再読み込みでは every が止まるので、ここで持つのは同じ読み込み内の二重登録よけ。
let timer: Timer | undefined

/** プロンプトで見つけた issue 番号を保存し、変わったらペインを更新する。失敗は無視する。 */
async function rememberIssue($: EngineInterface, number: number): Promise<void> {
  const scope = await detectIssueScope($)
  if (scope.kind !== 'ok') return
  if (await saveActiveIssue($, scope.slug, scope.branch, number)) await refreshIfOpen($)
}

function refreshInBackground($: EngineInterface): void {
  refreshIfOpen($).catch(() => {
    // 取得の失敗は refresh 側で表示に反映済み。
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: 'Cockpit ペインを開く／閉じる（refresh で再取得、issue で対応中の issue を指定）',
      argumentHint: '[refresh | issue <番号|clear>]',
    })
    timer?.cancel()
    timer = $.clock.every(REFRESH_INTERVAL_MS, () => refreshInBackground($))

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => runCommand($, e.args)).catch(() => ({
    text: 'Cockpit: コマンドを実行できませんでした。',
    isTextDisplayOnly: true,
  }))

  // プロンプトの "#123" を対応中の issue として覚える。プロンプトは変えずにそのまま通し、
  // 保存（git と $.store）はタイマーで後から行ってプロンプトを待たせない。
  on('prompt.submit', async ($, e, next) => {
    const number = isPersonPrompt(e) ? findIssueNumber(e.text) : null
    if (number !== null) {
      $.clock.after(0, () => {
        rememberIssue($, number).catch(() => {
          // 保存できなくてもプロンプトには影響させない。
        })
      })
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await applyEvent($, 'turn.complete', e)
    // 取得はフックの外（タイマー）で走らせ、ターンの終了を待たせない。
    if (e.agentId === undefined) $.clock.after(0, () => refreshInBackground($))

    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e) => renderPane($, e))

  // セッション情報（#8）：直近のターンの effort を覚える（メインのターンだけ）。書き込みはタイマーで後から。
  on('classic.Stop', async ($, e, next) => {
    const level = e.agent_id === undefined ? e.effort?.level : undefined
    if (level !== undefined && level.length > 0) {
      $.clock.after(0, () => {
        saveSessionEffort($, level).catch(() => {
          // 覚えられなくても effort が古いままになるだけ。
        })
      })
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // ペインの開閉を $.state に記録する（フッターの描き直しのきっかけ）。記録の失敗で開閉は止めない。
  on('ui.open', { id: PANE_ID }, async ($, e, next) => {
    const result = await next(e)
    await setPaneShown($, true).catch(() => undefined)

    return result
  })
  on('ui.close', { id: PANE_ID }, async ($, e, next) => {
    const result = await next(e)
    await setPaneShown($, false).catch(() => undefined)

    return result
  })

  // ターミナルでは、ペインが開いている間フッターのモード表示（権限モードなど）を消す（ペイン側に集約）。
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    if (e.surface === 'terminal' && (await readPaneShown($)) && (await isPaneOpen($))) {
      const { Box } = $.ui.resolve(e)

      return <Box />
    }

    return next(e)
  }).catch(($, e, next) => next(e))
}
