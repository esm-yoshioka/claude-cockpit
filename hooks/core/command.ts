// /cockpit [refresh]
import type { CommandRunResult, EngineInterface } from 'claude-code'

import { isPaneOpen, PANE_ID, PANE_TITLE } from './pane'
import { refresh } from './refresh'

const USAGE = [
  '使い方:',
  '  /cockpit          ペインを開く／閉じる',
  '  /cockpit refresh  今すぐ再取得',
].join('\n')

function reply(text: string): CommandRunResult {
  return { text, isTextDisplayOnly: true }
}

export async function runCommand($: EngineInterface, args: string): Promise<CommandRunResult> {
  const [sub = ''] = (args ?? '').trim().split(/\s+/).filter(word => word.length > 0)

  switch (sub) {
    case '':
      return toggle($)
    case 'refresh':
      await refresh($)

      return reply('Cockpit を更新しました。')
    default:
      return reply(`不明なサブコマンドです: ${sub}\n${USAGE}`)
  }
}

async function toggle($: EngineInterface): Promise<CommandRunResult> {
  if (await isPaneOpen($)) {
    await $.ui.close({ id: PANE_ID })

    return reply('Cockpit を閉じました。')
  }

  const opened = await $.ui.open({ id: PANE_ID, title: PANE_TITLE })
  await refresh($)

  return reply(opened.isPlaced ? 'Cockpit を開きました。' : `Cockpit を開きました（まだ表示されていません: ${opened.reason}）`)
}
