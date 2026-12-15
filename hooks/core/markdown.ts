// issue の本文・コメントの Markdown を、ターミナルでも読みやすい行に整える（簡易版）。
// 見出しは太字、チェック項目は ☐ / ☑、箇条書きは ・、引用は │。強調・コード・リンクの記号は外す。
// コードブロックの中は書き換えず薄く出す。HTML コメントは消す。

export type MarkdownLine = { text: string; style: 'heading' | 'code' | 'text' }

function inline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replace(/(\*\*|__)(.+?)\1/gu, '$2')
    .replace(/`([^`]+)`/gu, '$1')
    .replace(/<br\s*\/?>/giu, '')
}

export function formatMarkdown(source: string): MarkdownLine[] {
  // HTML コメント（複数行も）を消す。
  // 行まるごとのコメントは行ごと、行の途中のものはその部分だけ消す。
  const text = source
    .replace(/^[ \t]*<!--[\s\S]*?(?:-->|(?![\s\S]))[ \t]*(?:\r?\n|(?![\s\S]))/gmu, '')
    .replace(/<!--[\s\S]*?(?:-->|$)/gu, '')
  const lines: MarkdownLine[] = []
  let fence: string | null = null

  for (const raw of text.split(/\r?\n/u)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/u.exec(raw)
    if (fence !== null) {
      if (fenceMatch && fenceMatch[1]![0] === fence[0] && fenceMatch[1]!.length >= fence.length) {
        fence = null
      } else {
        lines.push({ text: raw, style: 'code' })
      }
      continue
    }
    if (fenceMatch) {
      fence = fenceMatch[1]!
      continue
    }

    const heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/u.exec(raw)
    if (heading) {
      lines.push({ text: inline(heading[1]!), style: 'heading' })
      continue
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/u.test(raw)) continue

    const line = raw
      .replace(/^(\s*)(?:[-*+]|\d+[.)])\s+\[[xX]\]\s+/u, '$1☑ ')
      .replace(/^(\s*)(?:[-*+]|\d+[.)])\s+\[ \]\s+/u, '$1☐ ')
      .replace(/^(\s*)[-*+]\s+/u, '$1・')
      .replace(/^(\s*)>\s?/u, '$1│ ')
    lines.push({ text: inline(line).replace(/\s+$/u, ''), style: 'text' })
  }

  // 空行の連続は 1 行に、先頭と末尾の空行は消す。
  const out: MarkdownLine[] = []
  for (const line of lines) {
    const isBlank = line.text.trim() === '' && line.style !== 'code'
    if (isBlank && (out.length === 0 || out[out.length - 1]!.text.trim() === '')) continue
    out.push(isBlank ? { text: '', style: 'text' } : line)
  }
  while (out.length > 0 && out[out.length - 1]!.text.trim() === '') out.pop()

  return out
}
