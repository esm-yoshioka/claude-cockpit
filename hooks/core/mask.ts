// 資格情報のマスク（#10 で permissions に作り、#19 で core に移した）。
// トークン・パスワード・API キーなど、外から来た文字列に混じる秘密を *** に置き換える純関数。
// $.state に載せる前（reducer の中）で使う。普通のコマンド・パス・URL は変えない。
import type { CockpitJson } from '../../types'

/** マスクした部分の表記。 */
export const MASK = '***'

/** 値がまるごと秘密になるキー（JSON のキー・KEY=value の名前の末尾）。 */
const SECRET_NAME = String.raw`(?:password|passwd|passphrase|secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credentials?)`
/** この名前なら値の長さに関係なくマスクする（token などは 8 文字以上のときだけ）。 */
const ALWAYS_MASKED_NAME = /(?:password|passwd|passphrase|secret|credentials?)$/i

type Rule = { pattern: RegExp; replace: string | ((...groups: string[]) => string) }

/** 値（引用符つきでもよい）が、変数の参照（$TOKEN など）でなく、秘密として扱う長さか。 */
function looksSecret(name: string, raw: string): boolean {
  const value = raw.replace(/^["']|["']$/g, '')
  if (value.length === 0 || value === MASK || value.startsWith('$')) return false
  if (ALWAYS_MASKED_NAME.test(name)) return true

  return value.length >= 8 && !/^\d+$/.test(value)
}

function quoteLike(raw: string): string {
  const quote = raw.startsWith('"') ? '"' : raw.startsWith("'") ? "'" : ''

  return `${quote}${MASK}${quote}`
}

const MASK_RULES: readonly Rule[] = [
  // 秘密鍵（PEM）
  {
    pattern: /-----BEGIN ([A-Z ]*)PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    replace: (_m, kind) => `-----BEGIN ${kind}PRIVATE KEY-----${MASK}`,
  },
  // Authorization などのヘッダー（"Authorization": "..." の形も）：値をまるごと
  {
    pattern: /\b((?:proxy-)?authorization|x-api-key|x-auth-token|api-key|private-token|cookie|set-cookie)(["']?\s*[:=]\s*["']?)([^\r\n"'`]+)/gi,
    replace: (_m, name, sep) => `${name}${sep}${MASK}`,
  },
  // Bearer / Basic 認証
  { pattern: /\b([Bb]earer|Basic)(\s+)[A-Za-z0-9._~+/=-]{6,}/g, replace: (_m, scheme, space) => `${scheme}${space}${MASK}` },
  // URL の userinfo（https://user:pass@host → https://user:***@host、https://<長いトークン>@host）
  {
    pattern: /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/:@'"]+):([^\s/@'"]+)@/gi,
    replace: (_m, scheme, user) => `${scheme}${user}:${MASK}@`,
  },
  { pattern: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s/:@'"]{20,}@/gi, replace: (_m, scheme) => `${scheme}${MASK}@` },
  // curl -u user:pass / --user user:pass
  {
    pattern: /(\s-u\s*|--user[=\s]+)(["']?)([^\s:"']+):([^\s"']+)/g,
    replace: (_m, flag, quote, user) => `${flag}${quote}${user}:${MASK}`,
  },
  // --token xxx / --password=xxx / --api-key "xxx"（--with-token < file のような入力の指定は除く）
  {
    pattern: new RegExp(
      String.raw`(--?(?:[a-z0-9]+-)*(?:password|passwd|passphrase|secret|token|api-?key|apikey|access-key|private-key))(=|\s+)(?![-<>|])("[^"]*"|'[^']*'|[^\s"']+)`,
      'gi',
    ),
    replace: (m, flag, sep, value) => (looksSecret(flag, value) ? `${flag}${sep}${quoteLike(value)}` : m),
  },
  // KEY=value / "key": "value" / key: value（名前が password・token・api_key などで終わるもの）
  {
    pattern: new RegExp(String.raw`\b([A-Za-z0-9_.-]*?${SECRET_NAME})(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s"'&;,]+)`, 'gi'),
    replace: (m, name, sep, value) => (looksSecret(name, value) ? `${name}${sep}${quoteLike(value)}` : m),
  },
  // 形でわかるトークン（先頭の種類だけ残す）
  { pattern: /\b(gh[pousr]_)[A-Za-z0-9]{20,}/g, replace: `$1${MASK}` },
  { pattern: /\b(github_pat_)[A-Za-z0-9_]{20,}/g, replace: `$1${MASK}` },
  { pattern: /\b(glpat-)[A-Za-z0-9_-]{20,}/g, replace: `$1${MASK}` },
  { pattern: /\b(sk-)[A-Za-z0-9_-]{16,}/g, replace: `$1${MASK}` },
  { pattern: /\b([sr]k_(?:live|test)_)[A-Za-z0-9]{10,}/g, replace: `$1${MASK}` },
  { pattern: /\b(xox[abposr]-)[A-Za-z0-9-]{10,}/g, replace: `$1${MASK}` },
  { pattern: /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g, replace: `$1${MASK}` },
  { pattern: /\b(AIza)[A-Za-z0-9_-]{30,}/g, replace: `$1${MASK}` },
  { pattern: /\b(npm_)[A-Za-z0-9]{30,}/g, replace: `$1${MASK}` },
  // JWT
  { pattern: /\beyJ[A-Za-z0-9_-]{5,}\.eyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g, replace: `eyJ${MASK}` },
]

/** 資格情報らしき文字列（トークン・パスワード・API キーなど）を *** に置き換える（純関数）。 */
export function maskSecrets(text: string): string {
  let out = text
  for (const rule of MASK_RULES) {
    out =
      typeof rule.replace === 'string'
        ? out.replace(rule.pattern, rule.replace)
        : out.replace(rule.pattern, rule.replace as (substring: string, ...args: string[]) => string)
  }

  return out
}

const SECRET_KEY = new RegExp(`${SECRET_NAME}$|^(?:authorization|cookie|pass|pwd)$`, 'i')

/** JSON の値の中の文字列をすべてマスクする。キーが password・token などなら値をまるごと伏せる。 */
export function maskJson(value: CockpitJson): CockpitJson {
  if (typeof value === 'string') return maskSecrets(value)
  if (Array.isArray(value)) return value.map(maskJson)
  if (typeof value !== 'object' || value === null) return value
  const out: Record<string, CockpitJson> = {}
  for (const [key, item] of Object.entries(value as Record<string, CockpitJson>)) {
    out[key] = typeof item === 'string' && item.length > 0 && SECRET_KEY.test(key) ? MASK : maskJson(item)
  }

  return out
}
