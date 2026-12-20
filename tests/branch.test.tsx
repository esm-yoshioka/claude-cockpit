import { expect, test } from 'claude-code/testing'

import { parseBranchHeader } from '../hooks/features/branch'
import { cockpit, engine, GITHUB, SURFACES, texts } from './helpers'
import type { World } from './helpers'

const CURRENT = 'git branch --show-current'
const STATUS = 'git status --porcelain=v1 --branch'

/** ブランチ名と git status の 1 行目を返す world。 */
function branchWorld(current: string, header: string): World {
  return {
    ...GITHUB,
    [CURRENT]: { exitCode: 0, stdout: `${current}\n` },
    [STATUS]: { exitCode: 0, stdout: `${header}\n M README.md\n` },
  }
}

async function open($: Parameters<typeof cockpit>[0]) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

test('ahead/behind を矢印で出す', async ($, on) => {
  engine(on, branchWorld('main', '## main...origin/main [ahead 1, behind 2]'))
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('BRANCH')
    expect(shown).toContain('main')
    expect(shown).toContain('↑1 ↓2')
  }
})

test('ahead だけなら ↑ だけを出す', async ($, on) => {
  engine(on, branchWorld('feat/x', '## feat/x...origin/feat/x [ahead 3]'))
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('feat/x')
    expect(shown).toContain('↑3')
    expect(shown.some(text => text?.includes('↓'))).toBe(false)
  }
})

test('upstream と一致していれば「最新」', async ($, on) => {
  engine(on, branchWorld('main', '## main...origin/main'))
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('main')
    expect(shown).toContain('最新')
  }
})

test('upstream がなければ「upstream なし」', async ($, on) => {
  engine(on, branchWorld('topic', '## topic'))
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('topic')
    expect(shown).toContain('upstream なし')
  }
})

test('upstream が消えていれば「upstream 削除済み」', async ($, on) => {
  engine(on, branchWorld('old', '## old...origin/old [gone]'))
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('old')
    expect(shown).toContain('upstream 削除済み')
  }
})

test('detached HEAD は「(detached HEAD)」', async ($, on) => {
  engine(on, branchWorld('', '## HEAD (no branch)'))
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('(detached HEAD)')
    expect(shown).not.toContain('upstream なし')
  }
})

test('git が失敗したらこのセクションだけにエラーを出す', async ($, on) => {
  engine(on, {
    ...GITHUB,
    [CURRENT]: { exitCode: 0, stdout: 'main\n' },
    [STATUS]: { exitCode: 128, stderr: 'fatal: index file corrupt\n' },
  })
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('BRANCH')
    expect(shown).toContain('fatal: index file corrupt')
    // ペインの見出しは出たまま
    expect(shown).toContain('octo/hello')
  }
})

test('git status の 1 行目を読む', async () => {
  expect(parseBranchHeader('## main...origin/main [ahead 1, behind 2]')).toEqual({
    branch: 'main',
    upstream: 'origin/main',
    ahead: 1,
    behind: 2,
    isGone: false,
    isUnborn: false,
  })
  expect(parseBranchHeader('## main...origin/main [behind 5]')).toMatchObject({ ahead: 0, behind: 5 })
  expect(parseBranchHeader('## main...origin/main [gone]')).toMatchObject({ upstream: 'origin/main', isGone: true })
  expect(parseBranchHeader('## main')).toMatchObject({ branch: 'main', upstream: null })
  expect(parseBranchHeader('## HEAD (no branch)')).toMatchObject({ branch: null, upstream: null })
  expect(parseBranchHeader('## No commits yet on main')).toMatchObject({ branch: 'main', isUnborn: true })
  expect(parseBranchHeader('## No commits yet on main...origin/main')).toMatchObject({
    branch: 'main',
    upstream: 'origin/main',
    isUnborn: true,
  })
})
