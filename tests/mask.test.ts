// 資格情報のマスク（core/mask.ts）のテスト。#10 で permissions のテストに書いたものを移した（#19）。
import { expect, test } from 'claude-code/testing'

import { MASK, maskJson, maskSecrets } from '../hooks/core/mask'

const GH_TOKEN = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'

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

test('maskJson：文字列はすべてマスクし、キーが password・token などなら値ごと伏せる', () => {
  expect(
    maskJson({ command: `echo ${GH_TOKEN}`, password: 'p', apiKey: 'k', nested: [{ client_secret: 'x', n: 1 }], max_tokens: 10 }),
  ).toEqual({
    command: `echo ghp_${MASK}`,
    password: MASK,
    apiKey: MASK,
    nested: [{ client_secret: MASK, n: 1 }],
    max_tokens: 10,
  })
})
