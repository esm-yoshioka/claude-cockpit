// cockpit: ブランチ・変更ファイル・PR/CI・対応中 issue とセッション状況を 1 つのペインにまとめる。
//
// 構成（イベント → 状態 → 描画）
//   core/run.ts      git / gh を $.process.run で実行（失敗は短いエラー文に）
//   core/repo.ts     git リポジトリ／GitHub origin／gh ログインの判定
//   core/refresh.ts  取得して $.state に書く
//   core/state.ts    $.state の定義と読み書き、イベントを各 feature の reducer に通す
//   core/startup.ts  セッションの開始時にペインを開く（設定 openOnStart）
//   core/events.ts   エンジンのイベントを reducer に渡す形（CockpitEvents）に変換する
//   features/        セクション本体（各 issue で追加）
//   view/pane.tsx    $.state を読んで描画
import type { EngineInterface, Register, Timer } from 'claude-code'

import { runCommand } from './core/command'
import {
  readAgentUsage,
  toAgentEnd,
  toAgentStart,
  toToolCall,
  toToolCheck,
  toTurnComplete,
  toTurnStart,
  toVcsIsolate,
} from './core/events'
import { detectIssueScope, findIssueNumber, isPersonPrompt, saveActiveIssue } from './core/issue'
import { isPaneOpen, PANE_ID } from './core/pane'
import { refreshIfOpen } from './core/refresh'
import {
  applyEvent,
  readCarriedState,
  readPaneShown,
  restoreCarriedState,
  saveSessionEffort,
  setPaneShown,
} from './core/state'
import { isOpenOnStart, openOnStart, refreshWhenPlaced, resetStartup } from './core/startup'
import { configureSections } from './features'
import { configureMotion } from './view/divider'
import { configureChecks } from './features/checks'
import { renderPane } from './view/pane'

const COMMAND = 'cockpit'
const REFRESH_INTERVAL_MS = 2 * 60 * 1000

// 再読み込みでは every が止まるので、ここで持つのは同じ読み込み内の二重登録よけ。
let timer: Timer | undefined
/** ペインの描画が拒否された面（#22）。以後この読み込みの間は、時計を部品（Client）で描かない。 */
const noTickSurfaces = new Set<string>()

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

/**
 * 観測だけのフック用：イベントを reducer に通す処理の失敗は握りつぶし、
 * ツール呼び出し・権限チェック・エージェントなど本体には影響させない。
 */
async function observe(work: () => Promise<void>): Promise<void> {
  try {
    await work()
  } catch {
    // ペインの表示が更新されないだけ。
  }
}

/** サブエージェントのモデルとトークン数を $.agent.list() から読んで reducer に通す。 */
async function applyAgentUsage($: EngineInterface, agentId: string): Promise<void> {
  const usage = await readAgentUsage($, agentId)
  if (usage) await applyEvent($, 'agent.usage', usage)
}

export const register: Register = (on, options) => {
  // テスト・ビルド（#13）：設定（userConfig）のコマンドのパターンを読み込む（設定を変えると読み込み直される）。
  configureChecks(options)
  // 表示するセクションと順番（#24）：設定（userConfig の sections）を読み込む。
  configureSections(options)
  // 作業中だけ区切り線を流す（#27）：設定（userConfig の motion）。既定はオン。
  configureMotion(options)
  // セッションの開始時にペインを開く（#28）：設定（userConfig の openOnStart）。既定はオン。
  const shouldOpenOnStart = isOpenOnStart(options)
  resetStartup()

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: 'Cockpit ペインを開く／閉じる（refresh で再取得、issue で対応中の issue を指定）',
      argumentHint: '[refresh | full | issue <番号|clear>]',
    })
    timer?.cancel()
    timer = $.clock.every(REFRESH_INTERVAL_MS, () => refreshInBackground($))
    // open はタイマーで後から行い、セッションの開始を待たせない。
    if (shouldOpenOnStart) {
      $.clock.after(0, () => {
        openOnStart($).catch(() => {
          // 開けなくても /cockpit で開ける。
        })
      })
    }

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => runCommand($, e.args, e.presentation?.columns)).catch(() => ({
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

  // ここから下は各セクションの reducer にイベントを届けるための観測だけのフック。
  // どれも next(e) の結果をそのまま返し、拒否・書き換えはしない（失敗しても .catch で next の結果を返す）。
  on('turn.start', async ($, e, next) => {
    const result = await next(e)
    await observe(() => applyEvent($, 'turn.start', toTurnStart(e)))

    return result
  })

  on('tool.check', async ($, e, next) => {
    const verdict = await next(e)
    await observe(() => applyEvent($, 'tool.check', toToolCheck(e, verdict)))

    return verdict
  }).catch(($, e, next) => next(e))

  on('tool.call', async ($, e, next) => {
    const result = await next(e)
    await observe(() => applyEvent($, 'tool.call', toToolCall(e, result)))
    // サブエージェントのツール呼び出しのたびに、そのエージェントのトークン数を読み直す。
    const { agentId } = e
    if (agentId !== undefined) await observe(() => applyAgentUsage($, agentId))

    return result
  }).catch(($, e, next) => next(e))

  on('agent.spawn', async ($, e, next) => {
    const result = await next(e)
    const started = toAgentStart(e, result)
    if (started) await observe(() => applyEvent($, 'agent.start', started))

    return result
  }).catch(($, e, next) => next(e))

  on('vcs.isolate', async ($, e, next) => {
    const result = await next(e)
    await observe(() => applyEvent($, 'vcs.isolate', toVcsIsolate(e, result)))

    return result
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    await observe(() => applyEvent($, 'turn.complete', toTurnComplete(e)))
    // サブエージェントのターンの終了 = そのエージェントの終了（トークン数が読めなくても終了は届ける）。
    const ended = toAgentEnd(e)
    if (ended) {
      await observe(() => applyAgentUsage($, ended.agentId))
      await observe(() => applyEvent($, 'agent.end', ended))
    }
    // 取得はフックの外（タイマー）で走らせ、ターンの終了を待たせない。
    if (e.agentId === undefined) $.clock.after(0, () => refreshInBackground($))

    return result
  })

  on('ui.render', { component: 'Pane', requestId: PANE_ID }, async ($, e) => {
    // セッションの開始時に開いて待っていたペインが描かれたら、1 回取得する。
    refreshWhenPlaced($)

    return renderPane($, e, { canTick: !noTickSurfaces.has(e.surface) })
  }).catch(async ($, e) => {
    // 描いたツリーが拒否されたら（時計の部品 Client を受け付けない Claude Code など）、その面では部品を使わず、
    // 描画したときの値で止まった表示で描き直す（#22）。この読み込みの間は覚えておき、毎回拒否されないようにする。
    noTickSurfaces.add(e.surface)

    return renderPane($, e, { canTick: false })
  })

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

  // 会話の入れ替え（/clear・再開・分岐・巻き戻し、#29）：$.state はセッションごとなので、/clear で新しいセッションに
  // なると取得結果なども初期値に戻り、次の取得（ターンの終了か 2 分ごと）まで表示が空になる。
  // 入れ替えの前に持ち越す値を読み、入れ替えのあとで書き戻して、ペインが開いていれば取り直す（タイマーで後から）。
  on('session.load', async ($, e, next) => {
    const carried = await readCarriedState($).catch(() => null)
    const result = await next(e)
    if (result.skip === undefined) {
      $.clock.after(0, async () => {
        try {
          if (carried) await restoreCarriedState($, carried)
          await refreshIfOpen($)
        } catch {
          // 取り直せなくても、次のターンの終了か 2 分ごとの取得で戻る。
        }
      })
    }

    return result
  })

  // ペインの開閉を $.state に記録する（フッターの描き直しのきっかけ）。記録の失敗で開閉は止めない。
  on('ui.open', { id: PANE_ID }, async ($, e, next) => {
    const result = await next(e)
    await setPaneShown($, true).catch(() => undefined)

    return result
  }).catch(($, e, next) => next(e))
  on('ui.close', { id: PANE_ID }, async ($, e, next) => {
    const result = await next(e)
    await setPaneShown($, false).catch(() => undefined)

    return result
  }).catch(($, e, next) => next(e))

  // ターミナルでは、ペインが開いている間フッター右側のモードラベル（focus・memory paused など）を消す（ペイン側に集約）。
  // ヒント行の権限モード（⏵⏵ auto mode on など）は PromptHint なので、ここでは消えない。
  on('ui.render', { component: 'SessionMode' }, async ($, e, next) => {
    if (e.surface === 'terminal' && (await readPaneShown($)) && (await isPaneOpen($))) {
      const { Box } = $.ui.resolve(e)

      return <Box />
    }

    return next(e)
  }).catch(($, e, next) => next(e))
}
