// /cockpit [refresh | full | issue <番号|clear>]
import type { CommandRunResult, EngineInterface } from 'claude-code'

import { detectIssueScope, loadActiveIssue, parseIssueArg, saveActiveIssue } from './issue'
import { dockColumns, isPaneOpen, openPane, PANE_ID, paneColumns } from './pane'
import { refresh, refreshIfOpen } from './refresh'

const USAGE = [
  '使い方:',
  '  /cockpit          ペインを開く／閉じる',
  '  /cockpit refresh  今すぐ再取得',
  '  /cockpit full     全画面で開く（Esc で元に戻る）',
  '  /cockpit issue <番号>  対応中の issue を指定（#123 も可）',
  '  /cockpit issue clear  対応中の issue を解除',
  '  /cockpit issue        対応中の issue を表示',
].join('\n')

function reply(text: string): CommandRunResult {
  return { text, isTextDisplayOnly: true }
}

export async function runCommand(
  $: EngineInterface,
  args: string,
  terminalColumns?: number,
): Promise<CommandRunResult> {
  const [sub = '', ...rest] = (args ?? '').trim().split(/\s+/).filter(word => word.length > 0)

  switch (sub) {
    case '':
      return toggle($, terminalColumns)
    case 'refresh':
      await refresh($)

      return reply('Cockpit を更新しました。')
    case 'full':
      return openFull($, terminalColumns)
    case 'issue':
      return issue($, rest)
    default:
      return reply(`不明なサブコマンドです: ${sub}\n${USAGE}`)
  }
}

async function toggle($: EngineInterface, terminalColumns?: number): Promise<CommandRunResult> {
  if (await isPaneOpen($)) {
    await $.ui.close({ id: PANE_ID })

    return reply('Cockpit を閉じました。')
  }

  const opened = await openPane($, { terminalColumns })
  await refresh($)

  if (!opened.isPlaced) return reply(`Cockpit を開きました（まだ表示されていません: ${opened.reason}）`)

  return reply(`Cockpit を開きました。${widthNote(terminalColumns)}`)
}

/** 幅の確認用（#14、一時的）：求めた幅と、実際に描いた本文の幅。 */
function widthNote(terminalColumns: number | undefined): string {
  const asked = dockColumns(terminalColumns)
  const drawn = paneColumns()
  if (asked === undefined || drawn === null) return ''

  return `（幅: ターミナル ${terminalColumns} 桁の 40% = ${asked} 桁を要求 → 本文 ${drawn} 桁）`
}

async function openFull($: EngineInterface, terminalColumns?: number): Promise<CommandRunResult> {
  const wasOpen = await isPaneOpen($)
  await openPane($, { full: true, terminalColumns })
  if (!wasOpen) await refresh($)

  return reply('Cockpit を全画面で開きました（Esc で元の位置に戻ります）。')
}

async function issue($: EngineInterface, args: readonly string[]): Promise<CommandRunResult> {
  const arg = args.join(' ')
  const number = arg === '' || arg === 'clear' ? null : parseIssueArg(arg)
  if (arg !== '' && arg !== 'clear' && number === null) {
    return reply(`issue 番号を指定してください（例: /cockpit issue 123）: ${arg}\n${USAGE}`)
  }

  const scope = await detectIssueScope($)
  if (scope.kind === 'not-github') return reply('git/GitHub リポジトリではないため、対応中の issue は使えません。')
  if (scope.kind === 'no-branch') return reply('ブランチがない（detached HEAD）ため、対応中の issue は保存できません。')

  if (arg === '') {
    const current = await loadActiveIssue($, scope.slug, scope.branch)

    return reply(current === null ? '対応中の issue はありません。' : `対応中の issue: #${current}`)
  }

  const changed = await saveActiveIssue($, scope.slug, scope.branch, number)
  if (changed) await refreshIfOpen($)

  return reply(number === null ? '対応中の issue を解除しました。' : `対応中の issue を #${number} にしました。`)
}
