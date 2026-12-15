import { expect, test } from 'claude-code/testing'

import { BASE_UNKNOWN_ERROR, LOG_FORMAT, parseCommitLog, UNPUSHED_MARK } from '../hooks/features/commits'
import { formatDateTime } from '../hooks/core/format'
import { cockpit, engine, GITHUB, SURFACES, texts } from './helpers'
import type { World } from './helpers'

const ORIGIN_HEAD = 'git symbolic-ref --quiet --short refs/remotes/origin/HEAD'
const log = (base: string) => `git log --no-merges ${base}..HEAD -n 8 ${LOG_FORMAT}`
const count = (base: string) => `git rev-list --no-merges --count ${base}..HEAD`
const UPSTREAM = 'git rev-list --no-merges @{u}..HEAD'

const T1 = 1_765_854_000 // 秒
const commit = (n: number) => ({ hash: `abc${n}`, full: `${String(n).padStart(40, '0')}`, time: T1 - n * 60, subject: `変更 ${n}` })
const record = (c: ReturnType<typeof commit>) => `${c.hash}\x1f${c.full}\x1f${c.time}\x1f${c.subject}\x1e\n`

/** base..HEAD に commits があり、unpushed（full hash）が未 push の world。unpushed が null なら upstream なし。 */
function commitsWorld(commits: ReturnType<typeof commit>[], unpushed: string[] | null, total = commits.length): World {
  const world: World = {
    ...GITHUB,
    [ORIGIN_HEAD]: { exitCode: 0, stdout: 'origin/main\n' },
    [log('origin/main')]: { exitCode: 0, stdout: commits.map(record).join('') },
    [count('origin/main')]: { exitCode: 0, stdout: `${total}\n` },
  }
  if (unpushed !== null) world[UPSTREAM] = { exitCode: 0, stdout: unpushed.map(full => `${full}\n`).join('') }

  return world
}

async function open($: Parameters<typeof cockpit>[0]) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

const marks = (shown: (string | undefined)[]) => shown.filter(text => text === UNPUSHED_MARK).length

test('新しい順に並べ、未 push のものに印を付ける', async ($, on) => {
  const list = [commit(1), commit(2), commit(3)]
  engine(on, commitsWorld(list, [list[0]!.full, list[1]!.full]))
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('このブランチのコミット')
    expect(shown).toContain('origin/main から 3 件（未 push 2）')
    expect(shown).toContain('abc1')
    expect(shown).toContain('変更 1')
    expect(shown).toContain(formatDateTime(list[0]!.time * 1000))
    expect(marks(shown)).toBe(2)
    expect(shown.indexOf('変更 1')).toBeLessThan(shown.indexOf('変更 3'))
  }
})

test('upstream が無ければ全件を未 push とする', async ($, on) => {
  engine(on, commitsWorld([commit(1), commit(2)], null))
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('origin/main から 2 件（未 push・upstream なし）')
    expect(marks(shown)).toBe(2)
  }
})

test('20 件を超えた分は「他 N 件」', async ($, on) => {
  const list = Array.from({ length: 20 }, (_, i) => commit(i + 1))
  engine(on, commitsWorld(list, [], 25))
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('他 5 件')
    expect(marks(shown)).toBe(0)
  }
})

test('範囲が空ならセクションごと出さない', async ($, on) => {
  engine(on, commitsWorld([], [], 0))
  await open($)

  for (const surface of SURFACES) {
    expect(await texts(surface, $)).not.toContain('このブランチのコミット')
  }
})

test('origin/HEAD が無ければ origin/main を分岐元にする', async ($, on) => {
  const world = commitsWorld([commit(1)], [])
  delete world[ORIGIN_HEAD]
  world['git rev-parse --verify --quiet origin/main'] = { exitCode: 0, stdout: 'deadbeef\n' }
  engine(on, world)
  await open($)

  expect(await texts('desktop', $)).toContain('origin/main から 1 件（未 push 0）')
})

test('分岐元が分からなければ、このセクションだけにエラーを出す', async ($, on) => {
  engine(on, GITHUB)
  await open($)

  for (const surface of SURFACES) {
    const shown = await texts(surface, $)
    expect(shown).toContain('このブランチのコミット')
    expect(shown).toContain(BASE_UNKNOWN_ERROR)
    expect(shown).toContain('octo/hello')
  }
})

test('git log の出力を読む', async () => {
  const parsed = parseCommitLog(`a1\x1ffull1\x1f100\x1f件名\x1fつづき\x1e\nbroken\x1e\na2\x1ffull2\x1f\x1fno time\x1e\n`)
  expect(parsed).toEqual([{ hash: 'a1', fullHash: 'full1', time: 100_000, subject: '件名\x1fつづき' }])
  expect(parseCommitLog('')).toEqual([])
})
