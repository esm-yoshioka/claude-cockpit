// 権限チェック（#10）のテスト。
import { expect, test } from 'claude-code/testing'
import type { On, PermissionRequestDecision } from 'claude-code'

import { runReducers } from '../hooks/core/feature'
import type { CockpitToolCall, CockpitToolCheck } from '../hooks/core/feature'
import {
  describeInput,
  isRejection,
  MASK,
  maskJson,
  maskSecrets,
  PERMISSIONS_TITLE,
  permissionsFeature,
  RECENT_DENIALS,
} from '../hooks/features/permissions'
import type { PermissionsLocal } from '../hooks/features/permissions'
import { cockpit, engine, GITHUB, PANE, SURFACES } from './helpers'
import type { TestEngine } from './helpers'

const GH_TOKEN = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'
const REJECTED = 'Permission to use Bash has been denied.'

// ---- 資格情報のマスク ----

test('maskSecrets：形でわかるトークンは種類の接頭辞だけ残す', () => {
  expect(maskSecrets(`git push https://github.com ${GH_TOKEN}`)).toBe(`git push https://github.com ghp_${MASK}`)
  expect(maskSecrets('gho_' + 'abcdefghijklmnopqrstuvwxyz0123')).toBe(`gho_${MASK}`)
  expect(maskSecrets('github_pat_' + '11ABCDEFG0123456789_abcdefghijklmnop')).toBe(`github_pat_${MASK}`)
  expect(maskSecrets('glpat-' + 'abcdefghij0123456789')).toBe(`glpat-${MASK}`)
  expect(maskSecrets('key sk-ant-' + 'api03-AbCdEfGhIjKlMnOpQrStUv')).toBe(`key sk-${MASK}`)
  expect(maskSecrets('OPENAI sk-proj-' + 'abcdefghijklmnop1234')).toBe(`OPENAI sk-${MASK}`)
  expect(maskSecrets('sk_live_' + 'abcdefghij1234567890')).toBe(`sk_live_${MASK}`)
  expect(maskSecrets('slack xoxb-' + '1234567890-abcdefghij')).toBe(`slack xoxb-${MASK}`)
  expect(maskSecrets('xoxp-' + '1234-5678-abcdefghijkl')).toBe(`xoxp-${MASK}`)
  expect(maskSecrets('aws AKIA' + 'IOSFODNN7EXAMPLE end')).toBe(`aws AKIA${MASK} end`)
  expect(maskSecrets('ASIA' + 'ABCDEFGHIJKLMNOP')).toBe(`ASIA${MASK}`)
  expect(maskSecrets('AIza' + 'SyA-abcdefghijklmnopqrstuvwxyz012345')).toBe(`AIza${MASK}`)
  expect(maskSecrets('npm_' + 'abcdefghijklmnopqrstuvwxyz0123456789')).toBe(`npm_${MASK}`)
  expect(maskSecrets('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U')).toBe(
    `jwt eyJ${MASK}`,
  )
})

test('maskSecrets：ヘッダー・Bearer・URL の userinfo・curl -u', () => {
  expect(maskSecrets(`curl -H "Authorization: Bearer abc.def-123456" https://api.example.com`)).toBe(
    `curl -H "Authorization: ${MASK}" https://api.example.com`,
  )
  expect(maskSecrets(`curl -H 'X-Api-Key: 0123456789abcdef' url`)).toBe(`curl -H 'X-Api-Key: ${MASK}' url`)
  expect(maskSecrets('{"authorization": "token abc"}')).toBe(`{"authorization": "${MASK}"}`)
  expect(maskSecrets('Cookie: session=abcdef0123456789')).toBe(`Cookie: ${MASK}`)
  expect(maskSecrets('wget --header=x Bearer abcdef0123456789')).toBe(`wget --header=x Bearer ${MASK}`)
  expect(maskSecrets('Basic dXNlcjpwYXNzd29yZA==')).toBe(`Basic ${MASK}`)
  expect(maskSecrets('git clone https://octo:hunter2@github.com/octo/hello.git')).toBe(
    `git clone https://octo:${MASK}@github.com/octo/hello.git`,
  )
  expect(maskSecrets('psql postgres://app:s3cr3t@db.local:5432/app')).toBe(`psql postgres://app:${MASK}@db.local:5432/app`)
  expect(maskSecrets(`git clone https://${'x'.repeat(4)}${GH_TOKEN.slice(4)}@github.com/o/r`)).toBe(
    `git clone https://${MASK}@github.com/o/r`,
  )
  expect(maskSecrets('curl -u admin:hunter2 https://example.com')).toBe(`curl -u admin:${MASK} https://example.com`)
  expect(maskSecrets('curl --user=admin:hunter2 x')).toBe(`curl --user=admin:${MASK} x`)
})

test('maskSecrets：--token などのフラグと KEY=value / key: value', () => {
  expect(maskSecrets('gh auth login --token abcdef0123456789')).toBe(`gh auth login --token ${MASK}`)
  expect(maskSecrets('tool --password=hunter2 --verbose')).toBe(`tool --password=${MASK} --verbose`)
  expect(maskSecrets(`deploy --api-key "abc def ghi jkl"`)).toBe(`deploy --api-key "${MASK}"`)
  expect(maskSecrets('vault --client-secret s')).toBe(`vault --client-secret ${MASK}`)
  // 入力の指定・変数の参照・次のフラグは値ではない
  expect(maskSecrets('gh auth login --with-token < token.txt')).toBe('gh auth login --with-token < token.txt')
  expect(maskSecrets('cmd --token $GITHUB_TOKEN')).toBe('cmd --token $GITHUB_TOKEN')
  expect(maskSecrets('cmd --password --other')).toBe('cmd --password --other')
  // --token-file のパスは秘密ではない
  expect(maskSecrets('cmd --token-file ./secret.txt')).toBe('cmd --token-file ./secret.txt')

  expect(maskSecrets('GITHUB_TOKEN=abcdef0123456789 gh pr list')).toBe(`GITHUB_TOKEN=${MASK} gh pr list`)
  expect(maskSecrets('export AWS_SECRET_ACCESS_KEY="' + 'wJalrXUtnFEMI' + '/K7MDENG/bPxRfiCYEXAMPLEKEY"')).toBe(
    `export AWS_SECRET_ACCESS_KEY="${MASK}"`,
  )
  expect(maskSecrets('DB_PASSWORD=pw mysql')).toBe(`DB_PASSWORD=${MASK} mysql`)
  expect(maskSecrets('{"password": "hunter2", "user": "octo"}')).toBe(`{"password": "${MASK}", "user": "octo"}`)
  expect(maskSecrets('api_key: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08')).toBe(`api_key: ${MASK}`)
  expect(maskSecrets('curl "https://x.test/?access_token=abcdef0123456789&page=2"')).toBe(
    `curl "https://x.test/?access_token=${MASK}&page=2"`,
  )
  // 数字だけ・短いもの・変数の参照・秘密でない名前はそのまま
  expect(maskSecrets('max_tokens=4096')).toBe('max_tokens=4096')
  expect(maskSecrets('token=abc')).toBe('token=abc')
  expect(maskSecrets('TOKEN="$GITHUB_TOKEN" gh api')).toBe('TOKEN="$GITHUB_TOKEN" gh api')
  expect(maskSecrets('PASSWORD_FILE=/run/secrets/db')).toBe('PASSWORD_FILE=/run/secrets/db')
  expect(maskSecrets('tokenizer=cl100k_base')).toBe('tokenizer=cl100k_base')
})

test('maskSecrets：秘密鍵のブロック', () => {
  const pem = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----'
  expect(maskSecrets(`echo '${pem}' > id`)).toBe(`echo '-----BEGIN OPENSSH PRIVATE KEY-----${MASK}' > id`)
  // 途中で切れていても
  expect(maskSecrets('-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQ')).toBe(`-----BEGIN RSA PRIVATE KEY-----${MASK}`)
})

test('maskSecrets：普通のコマンド・パス・URL は変えない', () => {
  for (const text of [
    'npm test',
    'git push origin feat/10-permissions',
    'rm -rf build/',
    '/work/repo/hooks/features/permissions.tsx',
    'https://github.com/octo/hello/pull/12',
    'git@github.com:octo/hello.git',
    'ls: cannot open directory /root: Permission denied',
    'risk-assessment-framework-documents',
    'author: octo',
    '',
  ]) {
    expect(maskSecrets(text)).toBe(text)
  }
})

// マスクは tool.check のフック（ツール呼び出しが待つ場所）で動く。始点の多い文字の並びで二乗の時間に
// ならないことを、各パターンが反応しそうな形を繰り返した 20 万字ほどの入力で確かめる（#21）。
test('maskSecrets：長い入力でも処理時間が入力の長さに比例する範囲に収まる', () => {
  const LENGTH = 200_000
  const units = [
    'a.',
    'a-',
    'a:',
    '-a',
    'x://a:',
    'x://a:b@',
    ' -u a:',
    '--token-',
    'token=',
    'password: "',
    'Authorization: ',
    'Bearer a.',
    'eyJa.',
    'ghp_a',
    '-----BEGIN PRIVATE KEY-----',
  ]
  for (const unit of units) {
    const text = unit.repeat(Math.ceil(LENGTH / unit.length))
    const startedAt = Date.now()
    maskSecrets(text)
    expect(Date.now() - startedAt).toBeLessThan(500)
  }
})

test('maskJson / describeInput：キーで値ごと伏せ、要約はマスクしてから作る', () => {
  expect(
    maskJson({ command: `echo ${GH_TOKEN}`, password: 'p', apiKey: 'k', nested: [{ client_secret: 'x', n: 1 }], max_tokens: 10 }),
  ).toEqual({
    command: `echo ghp_${MASK}`,
    password: MASK,
    apiKey: MASK,
    nested: [{ client_secret: MASK, n: 1 }],
    max_tokens: 10,
  })
  expect(describeInput({ command: `GITHUB_TOKEN=${GH_TOKEN} gh pr merge` })).toBe(`GITHUB_TOKEN=${MASK} gh pr merge`)
  expect(describeInput({ file_path: '/work/repo/.env', content: `TOKEN=${GH_TOKEN}` })).toBe('/work/repo/.env')
  // 要約のキーが無いツール（MCP など）は JSON の 1 行
  expect(describeInput({ channel: 'C1', token: 'xoxb-' + '1234567890-abcdefghij' })).toBe(`{"channel":"C1","token":"${MASK}"}`)
  expect(describeInput({})).toBe('')
  // 長いコマンドは切り詰めるが、切る前にマスクする
  const long = describeInput({ command: `${'a'.repeat(110)} ${GH_TOKEN}` })
  expect(long).not.toContain('a1B2c3')
})

test('isRejection：人が承認しなかった結果だけ（実行したツールのエラーは含めない）', () => {
  expect(isRejection('denied', 'だめ')).toBe(true)
  expect(isRejection('error', REJECTED)).toBe(true)
  expect(isRejection('error', "The user doesn't want to proceed with this tool use. The tool use was rejected")).toBe(true)
  expect(isRejection('error', 'Permission for this action has been denied. Reason: risky')).toBe(true)
  expect(isRejection('error', 'ls: /root: Permission denied')).toBe(false)
  expect(isRejection('error', 'Exit code 1')).toBe(false)
  expect(isRejection('ok', REJECTED)).toBe(false)
})

// ---- reducer（純関数） ----

function check(over: Partial<CockpitToolCheck> = {}): CockpitToolCheck {
  return {
    tool: 'Bash',
    toolUseId: 'toolu_1',
    agentId: null,
    input: { command: 'rm -rf build' },
    decision: 'ask',
    reason: null,
    rule: null,
    ...over,
  }
}

function call(over: Partial<CockpitToolCall> = {}): CockpitToolCall {
  return {
    tool: 'Bash',
    toolUseId: 'toolu_1',
    agentId: null,
    input: { command: 'rm -rf build' },
    outcome: 'ok',
    text: '',
    result: null,
    ...over,
  }
}

type Step =
  | ['tool.check', CockpitToolCheck]
  | ['tool.call', CockpitToolCall]
  | ['turn.complete', { agentId?: string }]

function play(steps: Step[]): PermissionsLocal | undefined {
  let state = {}
  steps.forEach(([name, e], i) => {
    if (name === 'turn.complete') {
      const done = { answer: '', durationMs: 1, isAborted: false, reason: 'answer', turnId: 't', ...e } as const
      state = runReducers([permissionsFeature], state, name, done, i)
    } else if (name === 'tool.check') {
      state = runReducers([permissionsFeature], state, name, e, i)
    } else {
      state = runReducers([permissionsFeature], state, name, e, i)
    }
  })

  return (state as { permissions?: PermissionsLocal }).permissions
}

test('reducer：ask → 承認待ち、tool.call が来たら外す（承認されて実行・エラー）', () => {
  expect(play([['tool.check', check()]])!.pending).toHaveLength(1)
  // 同じ呼び出しの 2 回目の判定は 1 件のまま
  expect(play([['tool.check', check()], ['tool.check', check()]])!.pending).toHaveLength(1)
  expect(play([['tool.check', check()], ['tool.call', call()]])).toEqual(
    expect.objectContaining({ pending: [], denied: 0, recent: [] }),
  )
  expect(play([['tool.check', check()], ['tool.call', call({ outcome: 'error', text: 'Exit code 1' })]])).toEqual(
    expect.objectContaining({ pending: [], denied: 0 }),
  )
})

test('reducer：allow と toolUseId の無い判定（問い合わせ）は数えず、状態も作らない', () => {
  expect(play([['tool.check', check({ decision: 'allow' })], ['tool.call', call()]])).toBe(undefined)
  expect(play([['tool.check', check({ toolUseId: null })], ['tool.check', check({ toolUseId: null, decision: 'deny' })]])).toBe(
    undefined,
  )
  // 状態が無いうちの tool.call / turn.complete も何もしない
  expect(play([['tool.call', call({ outcome: 'error', text: REJECTED })], ['turn.complete', {}]])).toBe(undefined)
})

test('reducer：deny は拒否として数え、同じ呼び出しの tool.call で二重に数えない', () => {
  const local = play([
    ['tool.check', check({ decision: 'deny', reason: 'ルールで拒否', rule: 'Bash(rm:*)' })],
    ['tool.call', call({ outcome: 'error', text: 'ルールで拒否' })],
    ['tool.check', check({ decision: 'deny', reason: 'ルールで拒否', rule: 'Bash(rm:*)' })],
  ])!
  expect(local.denied).toBe(1)
  expect(local.recent).toEqual([
    { tool: 'Bash', summary: 'rm -rf build', reason: 'ルールで拒否', rule: 'Bash(rm:*)', by: 'check', agentId: null, at: 0 },
  ])
})

test('reducer：ask のあと人が承認しなかった（拒否の結果）は拒否として数える', () => {
  const local = play([
    ['tool.check', check({ reason: '確認が必要', agentId: 'a1' })],
    ['tool.call', call({ outcome: 'error', text: REJECTED, agentId: 'a1' })],
  ])!
  expect(local.pending).toEqual([])
  expect(local.denied).toBe(1)
  expect(local.recent[0]).toEqual(expect.objectContaining({ by: 'person', reason: '確認が必要', agentId: 'a1', at: 1 }))
  // ask から deny に変わったら承認待ちから拒否へ
  const moved = play([['tool.check', check()], ['tool.check', check({ decision: 'deny' })]])!
  expect(moved.pending).toEqual([])
  expect(moved.denied).toBe(1)
})

test('reducer：ターンの終了で、そのループの残った承認待ちだけを消す', () => {
  const local = play([
    ['tool.check', check({ toolUseId: 'main' })],
    ['tool.check', check({ toolUseId: 'sub', agentId: 'a1' })],
    ['turn.complete', { agentId: 'a1' }],
  ])!
  expect(local.pending.map(ask => ask.toolUseId)).toEqual(['main'])
  expect(play([['tool.check', check()], ['turn.complete', {}]])!.pending).toEqual([])
  // 消えたあとに届いた tool.call では数えない
  expect(play([['tool.check', check()], ['turn.complete', {}], ['tool.call', call({ outcome: 'error', text: REJECTED })]])!.denied).toBe(0)
})

test('reducer：直近の拒否は 5 件まで、件数は全部。資格情報は $.state に載る前にマスク', () => {
  const steps: Step[] = []
  for (let i = 0; i < 7; i += 1) {
    steps.push(['tool.check', check({ toolUseId: `t${i}`, decision: 'deny', input: { command: `curl -H "Authorization: Bearer ${GH_TOKEN}" n${i}` }, reason: `token ${GH_TOKEN}` })])
  }
  const local = play(steps)!
  expect(local.denied).toBe(7)
  expect(local.recent).toHaveLength(RECENT_DENIALS)
  expect(local.recent.map(record => record.summary.endsWith(`n${record.at}`))).toEqual([true, true, true, true, true])
  expect(local.recent[0]!.at).toBe(2)
  expect(JSON.stringify(local)).not.toContain(GH_TOKEN.slice(4, 16))
})

// ---- 表示（エンジン経由） ----

/** エンジンの代わり：tool.check は decide の判定、ツールは成功。 */
function setup(on: On, decide: (command: string) => { decision: 'allow' | 'ask' | 'deny'; reason?: string; rule?: string }) {
  const base = engine(on, GITHUB)
  on('tool.check', (_, e) => decide(String((e.input as { command?: unknown }).command ?? '')))
  on('tool.call', () => ({ result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' }))
  on('turn.complete', (_, e) => ({ text: e.answer }))

  return base
}

/**
 * 人の代わり：ask の答え（classic.PermissionRequest）を、テストが release を呼ぶまで待たせる。
 * asked はダイアログが出た（答えを待ち始めた）ときに解決する。
 */
function person(on: On) {
  let release: (decision: PermissionRequestDecision) => void = () => undefined
  let entered: () => void = () => undefined
  const asked = new Promise<void>(resolve => {
    entered = resolve
  })
  const answer = new Promise<PermissionRequestDecision>(resolve => {
    release = resolve
  })
  on('classic.PermissionRequest', async () => {
    entered()

    return { decision: await answer }
  })

  return { asked, release: (decision: PermissionRequestDecision) => release(decision) }
}

async function start($: TestEngine) {
  await $.session.start({ cwd: '/work/repo', surface: 'terminal', isInteractive: true })
  await cockpit($)
}

async function mounted($: TestEngine, surface: (typeof SURFACES)[number]) {
  const ui = await $.ui.mount({ ...PANE, surface })
  const found = await ui.findAll({ type: 'Text' })
  await ui.unmount()

  return found
}

async function shownTexts($: TestEngine, surface: (typeof SURFACES)[number]) {
  return (await mounted($, surface)).map(node => node.text)
}

test('ask も deny も無ければセクションを出さない（allow と $.tool.check の問い合わせだけ）', async ($, on) => {
  setup(on, command => (command === 'rm' ? { decision: 'deny' } : { decision: 'allow' }))
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  expect((await $.tool.check({ tool: 'Bash', input: { command: 'rm' } })).decision).toBe('deny')

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(shown).not.toContain(PERMISSIONS_TITLE)
    expect(shown.some(text => text.startsWith('承認待ち'))).toBe(false)
  }
})

test('承認待ち：ダイアログが出ている間は 1 件（目立つ色）、承認されたら 0 件に戻る', async ($, on) => {
  setup(on, () => ({ decision: 'ask', reason: '確認が必要' }))
  const { asked, release } = person(on)
  await start($)

  const pending = $.tool.call({ tool: 'Bash', command: 'npm publish' })
  await asked
  for (const surface of SURFACES) {
    const found = await mounted($, surface)
    const texts = found.map(node => node.text)
    expect(texts).toContain(PERMISSIONS_TITLE)
    const count = found.find(node => node.text === '承認待ち 1 件')
    expect(count?.props.color).toBe('warning')
    expect(texts).toContain(' / 拒否 0 件')
  }
  release({ behavior: 'allow' })
  // 結果は変えずに返す
  expect(await pending).toEqual({ result: { stdout: 'ok', stderr: '', interrupted: false }, text: 'ok' })

  for (const surface of SURFACES) {
    const found = await mounted($, surface)
    const count = found.find(node => node.text === '承認待ち 0 件')
    expect(count).toBeDefined()
    expect(count?.props.color).toBe(undefined)
    expect(found.map(node => node.text)).toContain(' / 拒否 0 件')
  }
})

test('拒否：設定のルールで拒否・人が承認しなかったものを数え、直近の拒否に種類・内容・理由を出す', async ($, on) => {
  setup(on, command =>
    command.startsWith('rm')
      ? { decision: 'deny', reason: 'Permission rule denies this', rule: 'Bash(rm:*)' }
      : { decision: 'ask', reason: '外部に送信します' },
  )
  const { asked, release } = person(on)
  await start($)

  // ルールで拒否：結果（拒否のエラー）はそのまま返す
  const denied = await $.tool.call({ tool: 'Bash', command: 'rm -rf /' })
  expect(denied).toEqual(expect.objectContaining({ isError: true, text: 'Permission rule denies this' }))

  // ask → 人が承認しなかった
  const rejected = $.tool.call({ tool: 'Bash', command: `curl -H "Authorization: Bearer ${GH_TOKEN}" https://api.example.com` })
  await asked
  release({ behavior: 'deny', message: REJECTED })
  expect(await rejected).toEqual(expect.objectContaining({ isError: true, text: REJECTED }))

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(shown).toContain('承認待ち 0 件')
    expect(shown).toContain(' / 拒否 2 件')
    // 新しい順
    const first = shown.indexOf('✗ Bash')
    expect(shown.slice(first, first + 6)).toEqual([
      '✗ Bash',
      `curl -H "Authorization: ${MASK}" https://api.example.com`,
      '  承認されず · 確認の理由: 外部に送信します',
      '✗ Bash',
      'rm -rf /',
      '  判定で拒否 · ルール Bash(rm:*) · Permission rule denies this',
    ])
    expect(shown.join('\n')).not.toContain(GH_TOKEN.slice(4, 16))
  }
})

test('拒否：誰にも聞けない ask（拒否になる）も数え、直近は 5 件まで', async ($, on) => {
  setup(on, () => ({ decision: 'ask' }))
  await start($)
  for (let i = 1; i <= 7; i += 1) {
    const result = await $.tool.call({ tool: 'Bash', command: `deploy --token abcdef0123456789 step${i}` })
    expect(result).toEqual(expect.objectContaining({ isError: true }))
  }

  for (const surface of SURFACES) {
    const shown = await shownTexts($, surface)
    expect(shown).toContain(' / 拒否 7 件')
    const rows = shown.filter(text => text.startsWith('deploy '))
    expect(rows).toEqual([7, 6, 5, 4, 3].map(i => `deploy --token ${MASK} step${i}`))
  }
})

test('ターンが終わったら、結果の届かなかった承認待ちを消す', async ($, on) => {
  setup(on, () => ({ decision: 'ask' }))
  const { asked, release } = person(on)
  await start($)

  const pending = $.tool.call({ tool: 'Bash', command: 'npm publish' })
  await asked
  expect(await shownTexts($, 'terminal')).toContain('承認待ち 1 件')
  // サブエージェントのターンの終了では消さない
  await $.turn.complete({ agentId: 'a9', answer: '', durationMs: 1, isAborted: false, reason: 'answer', turnId: 't-a9' })
  expect(await shownTexts($, 'terminal')).toContain('承認待ち 1 件')
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: true, reason: 'aborted', turnId: 't1' })
  for (const surface of SURFACES) {
    expect(await shownTexts($, surface)).toContain('承認待ち 0 件')
  }
  release({ behavior: 'allow' })
  expect((await pending).text).toBe('ok')
})
