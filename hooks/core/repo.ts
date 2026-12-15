// 作業ディレクトリが「git リポジトリで origin が GitHub」かの判定と、gh のログイン状態。
import type { EngineInterface } from 'claude-code'

import type { CockpitGh, CockpitRepo } from '../../types'
import { run } from './run'

// git@github.com:o/r.git / https://github.com/o/r(.git) / ssh://git@github.com/o/r.git
const GITHUB_REMOTE = /^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:[^@/\s]+@)?github\.com(?::\d+)?[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i

/** origin の URL から "owner/name" を取り出す。GitHub でなければ null。 */
export function parseGithubSlug(url: string): string | null {
  const match = GITHUB_REMOTE.exec(url.trim())
  if (!match) return null

  return `${match[1]}/${match[2]}`
}

export async function detectRepo($: EngineInterface): Promise<CockpitRepo> {
  const top = await run($, ['git', 'rev-parse', '--show-toplevel'])
  if (!top.ok) {
    if (top.isMissing) return { kind: 'error', message: top.error }

    return { kind: 'none', reason: 'not-git' }
  }

  const origin = await run($, ['git', 'remote', 'get-url', 'origin'])
  if (!origin.ok) return { kind: 'none', reason: 'no-origin' }

  const slug = parseGithubSlug(origin.stdout)
  if (slug === null) return { kind: 'none', reason: 'not-github' }

  return { kind: 'github', root: top.stdout.trim(), slug }
}

export async function detectGh($: EngineInterface): Promise<CockpitGh> {
  const status = await run($, ['gh', 'auth', 'status', '--hostname', 'github.com'])
  if (status.ok) return 'ok'
  if (status.isMissing) return 'missing'
  if (status.exitCode !== null) return 'unauthenticated'

  return 'error'
}
