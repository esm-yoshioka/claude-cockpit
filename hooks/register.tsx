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
import { PANE_ID } from './core/pane'
import { refreshIfOpen } from './core/refresh'
import { applyEvent } from './core/state'
import { renderPane } from './view/pane'

const COMMAND = 'cockpit'
const REFRESH_INTERVAL_MS = 2 * 60 * 1000

// 再読み込みでは every が止まるので、ここで持つのは同じ読み込み内の二重登録よけ。
let timer: Timer | undefined

function refreshInBackground($: EngineInterface): void {
  refreshIfOpen($).catch(() => {
    // 取得の失敗は refresh 側で表示に反映済み。
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: 'Cockpit ペインを開く／閉じる（refresh で今すぐ再取得）',
      argumentHint: '[refresh]',
    })
    timer?.cancel()
    timer = $.clock.every(REFRESH_INTERVAL_MS, () => refreshInBackground($))

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => runCommand($, e.args)).catch(() => ({
    text: 'Cockpit: コマンドを実行できませんでした。',
    isTextDisplayOnly: true,
  }))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await applyEvent($, 'turn.complete', e)
    // 取得はフックの外（タイマー）で走らせ、ターンの終了を待たせない。
    if (e.agentId === undefined) $.clock.after(0, () => refreshInBackground($))

    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e) => renderPane($, e))
}
