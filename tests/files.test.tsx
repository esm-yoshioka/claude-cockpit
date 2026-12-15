import { expect, test } from 'claude-code/testing'

import { buildFiles, parseNumstat, parseStatus, STAGED_LABEL, UNSTAGED_LABEL } from '../hooks/features/files'
import { cockpit, engine, GITHUB, SURFACES, texts } from './helpers'
import type { World } from './helpers'

const STATUS = 'git status --porcelain=v1 -z'
const STAGED = 'git diff --cached --numstat -z'
const UNSTAGED = 'git diff --numstat -z'

// 実際の git の出力（ステージ済み・未ステージ・未追跡・リネーム・バイナリ・空白入りパス・MM）。
const REAL_STATUS =
  'MM both.txt\0M  img.bin\0D  keep.txt\0R  new.txt\0old.txt\0A  with space.txt\0?? keep.txt\0?? untracked.txt\0'
const REAL_STAGED = '1\t0\tboth.txt\0-\t-\timg.bin\0' + '0\t2\tkeep.txt\0' + '0\t0\t\0old.txt\0new.txt\0' + '1\t0\twith space.txt\0'
const REAL_UNSTAGED = '1\t0\tboth.txt\0'

function filesWorld(status: string, staged = '', unstaged = ''): World {
  return {
    ...GITHUB,
    [STATUS]: { exitCode: 0, stdout: status },
    [STAGED]: { exitCode: 0, stdout: staged },
    [UNSTAGED]: { exitCode: 0, stdout: unstaged },
  }
}

async function open($: Parameters<typeof cockpit>[0]) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

test('ステージ済みと未ステージ／未追跡に分け、増減行数を添える', async ($, on) => {
  engine(on, filesWorld(REAL_STATUS, REAL_STAGED, REAL_UNSTAGED))
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('変更ファイル')
    expect(shown).toContain(STAGED_LABEL)
    expect(shown).toContain(UNSTAGED_LABEL)
    expect(shown).toContain('old.txt → new.txt')
    expect(shown).toContain('with space.txt')
    expect(shown).toContain('bin')
    expect(shown).toContain('untracked.txt')
    expect(shown).toContain('??')
    // MM の both.txt は両方のグループに出る
    expect(shown.filter(text => text === 'both.txt').length).toBe(2)
    expect(shown).toContain('+1')
    expect(shown).toContain('-2')
  }
})

test('変更がなければセクションを出さない', async ($, on) => {
  engine(on, filesWorld(''))
  await open($)

  for (const surface of SURFACES) {
    expect(await texts(surface, $)).not.toContain('変更ファイル')
  }
})

test('20 件を超えた分は「他 N 件」', async ($, on) => {
  const status = Array.from({ length: 23 }, (_, i) => `?? f${i}.txt\0`).join('')
  engine(on, filesWorld(status))
  await open($)

  const shown = await texts('terminal', $)
  expect(shown).toContain('他 3 件')
  expect(shown).not.toContain(STAGED_LABEL)
})

test('git status が失敗したらこのセクションだけにエラーを出す', async ($, on) => {
  engine(on, { ...filesWorld(''), [STATUS]: { exitCode: 128, stderr: 'fatal: index file corrupt' } })
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('変更ファイル')
    expect(shown).toContain('fatal: index file corrupt')
    expect(shown).toContain('octo/hello')
  }
})

test('status / numstat の -z 出力を読む', async () => {
  expect(parseStatus(REAL_STATUS)).toEqual([
    { xy: 'MM', path: 'both.txt', origPath: null },
    { xy: 'M ', path: 'img.bin', origPath: null },
    { xy: 'D ', path: 'keep.txt', origPath: null },
    { xy: 'R ', path: 'new.txt', origPath: 'old.txt' },
    { xy: 'A ', path: 'with space.txt', origPath: null },
    { xy: '??', path: 'keep.txt', origPath: null },
    { xy: '??', path: 'untracked.txt', origPath: null },
  ])

  const staged = parseNumstat(REAL_STAGED)
  expect(staged.get('both.txt')).toEqual({ added: 1, deleted: 0 })
  expect(staged.get('img.bin')).toBe('binary')
  expect(staged.get('new.txt')).toEqual({ added: 0, deleted: 0 })
  expect(staged.get('with space.txt')).toEqual({ added: 1, deleted: 0 })
  expect(staged.has('old.txt')).toBe(false)
})

test('MM は両方、コンフリクトは未ステージ側に XY のまま、!! は出さない', async () => {
  const data = buildFiles(
    parseStatus('MM a\0UU b\0!! c\0'),
    new Map([['a', { added: 2, deleted: 1 }]]),
    new Map([['a', { added: 3, deleted: 0 }]]),
  )
  expect(data.staged).toEqual([{ status: 'M', path: 'a', origPath: null, added: 2, deleted: 1, binary: false }])
  expect(data.unstaged).toEqual([
    { status: 'M', path: 'a', origPath: null, added: 3, deleted: 0, binary: false },
    { status: 'UU', path: 'b', origPath: null, added: null, deleted: null, binary: false },
  ])
})
