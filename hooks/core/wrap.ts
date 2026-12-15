// ターミナル向けの折り返し：全角を 2 セルとして、列の幅に収まるよう先に改行しておく。
// ターミナルの折り返しはスペース単位なので、スペースのない日本語の長い文が丸ごと次の行に送られ、
// 「- gh」だけの行ができるなど表示が寄ってしまう。Desktop は自分で折り返すので使わない。

/** 1 文字の表示幅（セル）。結合文字・ゼロ幅は 0、全角は 2。 */
export function charWidth(char: string): number {
  const code = char.codePointAt(0) ?? 0
  if (code === 0) return 0
  if ((code >= 0x0300 && code <= 0x036f) || (code >= 0x200b && code <= 0x200f) || (code >= 0xfe00 && code <= 0xfe0f)) return 0
  if (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0x303e) ||
    (code >= 0x3041 && code <= 0x33ff) ||
    (code >= 0x3400 && code <= 0x4dbf) ||
    (code >= 0x4e00 && code <= 0x9fff) ||
    (code >= 0xa000 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe4f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  ) {
    return 2
  }

  return 1
}

export function textWidth(text: string): number {
  let width = 0
  for (const char of text) width += charWidth(char)

  return width
}

// 行頭に来てはいけない文字（前の行の最後の 1 文字と一緒に次の行へ送る）。
const NO_LINE_START = new Set([...'、。，．,.）)」』】〕〉》］]｝}！？!?ー・：:；;ゃゅょっぁぃぅぇぉャュョッァィゥェォ'])

/** 英数字の語・空白・それ以外の 1 文字に分ける。 */
function tokens(line: string): string[] {
  return line.match(/[\x21-\x7e]+|[ \t]+|[\s\S]/gu) ?? []
}

/** 1 行を幅 width 以内の行に分ける。英数字の語はなるべく途中で切らない。 */
function wrapLine(line: string, width: number): string[] {
  const rows: string[] = []
  let row = ''
  let used = 0
  const flush = () => {
    rows.push(row.replace(/[ \t]+$/u, ''))
    row = ''
    used = 0
  }

  for (const token of tokens(line)) {
    const size = textWidth(token)
    if (used + size <= width) {
      row += token
      used += size
      continue
    }
    if (/^[ \t]+$/u.test(token)) {
      // 行末の空白は捨てて改行する。
      flush()
      continue
    }
    if (size > width) {
      // 1 行に収まらない長い語は文字ごとに切る。
      for (const char of token) {
        const w = charWidth(char)
        if (used + w > width && row !== '') flush()
        row += char
        used += w
      }
      continue
    }
    if (row !== '' && NO_LINE_START.has(token)) {
      // 行頭禁則：前の行の最後の 1 文字（全角）と一緒に送る。
      const chars = [...row]
      const last = chars.pop()!
      if (chars.length > 0 && charWidth(last) === 2) {
        row = chars.join('')
        flush()
        row = last + token
        used = textWidth(row)
        continue
      }
    }
    if (row !== '') flush()
    row = token
    used = size
  }
  if (row !== '' || rows.length === 0) rows.push(row.replace(/[ \t]+$/u, ''))

  return rows
}

/** 文章を幅 width のセルに収まるよう改行する（元の改行は残す）。 */
export function wrapCells(text: string, width: number): string {
  if (width <= 0) return text

  return text
    .split(/\r?\n/u)
    .flatMap(line => wrapLine(line, width))
    .join('\n')
}

/** ターミナルなら先に折り返し、それ以外（Desktop など）はそのまま返す関数を作る。 */
export function fitter(surface: string, columns: number): (text: string) => string {
  return surface === 'terminal' ? text => wrapCells(text, columns) : text => text
}
