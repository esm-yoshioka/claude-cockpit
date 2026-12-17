// 取得の流れ：リポジトリ判定 → gh 判定 → 各 feature の collect → $.state に書く。
import type { EngineInterface } from 'claude-code'

import type { CockpitSectionResult } from '../../types'
import { enabledFeatures } from '../features'
import { isApplicable } from './feature'
import type { CollectContext, Feature } from './feature'
import { readActiveIssue } from './issue'
import { isPaneOpen } from './pane'
import { detectGh, detectRepo } from './repo'
import { errorMessage, run, shortError } from './run'
import { saveSnapshot, setRefreshing } from './state'

// 取得中に重ねて呼ばれたら、今の取得が終わったあとにもう 1 回だけ取得する
// （取得中に /cockpit issue などで値が変わっても、最新の状態で終わるように）。
let inFlight: Promise<void> | undefined
let again: Promise<void> | undefined

export function refresh($: EngineInterface): Promise<void> {
  if (inFlight) {
    again ??= inFlight.then(() => {
      again = undefined

      return refresh($)
    })

    return again
  }
  inFlight = collectAll($).finally(() => {
    inFlight = undefined
  })

  return inFlight
}

/** ペインを閉じている間は取得しない（2 分ごとの定期取得・ターン終了時に使う）。 */
export async function refreshIfOpen($: EngineInterface): Promise<void> {
  if (await isPaneOpen($)) await refresh($)
}

async function collectAll($: EngineInterface): Promise<void> {
  await setRefreshing($, true)
  try {
    const repo = await detectRepo($)
    const [gh, activeIssue] =
      repo.kind === 'github'
        ? await Promise.all([detectGh($), readActiveIssue($, repo)])
        : (['unchecked', null] as const)
    const ctx: CollectContext = {
      repo,
      gh,
      activeIssue,
      run: (argv, options) => run($, argv, options),
      session: {
        usage: () => $.session.usage({ breakdown: 'summary' }),
        model: () => $.session.model(),
        effortSetting: () => $.settings.read({ key: 'effortLevel' }),
      },
    }

    // 設定（sections）で表示しないセクションは取得もしない。
    const targets = enabledFeatures().filter(feature => feature.collect && isApplicable(feature, repo, gh))
    const entries = await Promise.all(
      targets.map(async feature => [feature.id, await collectOne(feature, ctx)] as const),
    )
    const updatedAt = await $.clock.now()

    await saveSnapshot($, { repo, gh, sections: Object.fromEntries(entries), updatedAt })
  } catch (err) {
    // 判定自体が想定外に失敗しても、ペイン全体は落とさずエラー 1 行にする。
    const updatedAt = await $.clock.now()
    await saveSnapshot($, {
      repo: { kind: 'error', message: shortError(errorMessage(err)) },
      gh: 'unchecked',
      sections: {},
      updatedAt,
    })
  } finally {
    await setRefreshing($, false)
  }
}

async function collectOne(
  feature: Feature,
  ctx: CollectContext,
): Promise<CockpitSectionResult> {
  try {
    const data = await feature.collect!(ctx)

    return { ok: true, data }
  } catch (err) {
    return { ok: false, error: shortError(errorMessage(err)) || '取得に失敗しました' }
  }
}
