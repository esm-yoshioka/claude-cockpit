// 部分だけ定期的に描き直す部品（#22）のフック側：1 行を Client（client/ticker.tsx）で置くか、止まった Text で置くか。
//
// Client で置くのは次のすべてを満たすときだけ。どれかが欠ければ、描画したときの値の Text を置く（今までの表示）。
//   - その面の要素に Client がある（ターミナル・Desktop。VS Code・モバイルには無い）
//   - view.canTick（Client を含むペインが拒否されたあとは、register.tsx の .catch で false にして描き直す）
//   - 時間で変わるもの（実行中の時計など。終わったものはタイマーで描き直さない）
//
// 部品の中身は core/ticker.ts、動かし方と失敗時の扱いは client/ticker.tsx。種類を足すときはここは変えずに使える。
import type { ElementTable, RenderElement } from 'claude-code'

import type { ViewContext } from '../core/feature'
import { isTickerRunning, stillFrame, tickerSegments, tickerText } from '../core/ticker'
import type { TickerProps, TickerSpec, TickerStyle } from '../core/ticker'

/** Client の key（ペインの中で部品ごとに別にする）。Button などの key と重ならないよう前に付ける。 */
export const tickerKey = (id: string) => `tick:${id}`

/** 値が undefined の項目を落とす（Client の props は JSON にできる値だけ）。 */
function cleanStyle(style: TickerStyle): TickerStyle {
  const out: TickerStyle = {}
  if (style.color !== undefined) out.color = style.color
  if (style.bold !== undefined) out.bold = style.bold
  if (style.dimColor !== undefined) out.dimColor = style.dimColor

  return out
}

/**
 * 時間で変わる 1 行を描く。id はペインの中で部品ごとに別にする（同じ id だと Client の key がぶつかる）。
 * 描画したときの値は stillFrame(view.now) で作るので、Client が使えない面でも今までと同じ文字列になる。
 */
export function tickerLine(
  ui: ElementTable,
  view: ViewContext,
  id: string,
  spec: TickerSpec,
  style: TickerStyle = {},
): RenderElement {
  const { Box, Text } = ui
  const frame = stillFrame(view.now, view.columns)
  const still = tickerText(spec, frame)
  const clean = cleanStyle(style)
  // 面は view.surface でも見る（解決した要素の表に Client が入っていても、VS Code・モバイルは描かない）。
  if (
    !view.canTick ||
    !isTickerRunning(spec) ||
    !(view.surface === 'terminal' || view.surface === 'desktop') ||
    !('Client' in ui)
  ) {
    // 見た目を分けた一続きがあれば（区切り線の見出しなど）、止まった表示も横に並べた Text で描く。
    const segments = tickerSegments(spec, frame)
    if (segments.length === 1 && segments[0]!.style === undefined) {
      return (
        <Text key={tickerKey(id)} {...clean} wrap="truncate">
          {still}
        </Text>
      )
    }

    return (
      <Box key={tickerKey(id)} flexDirection="row">
        {segments.map((segment, i) => (
          <Text key={String(i)} {...clean} {...segment.style} wrap="truncate">
            {segment.text}
          </Text>
        ))}
      </Box>
    )
  }
  const { Client } = ui
  const props: TickerProps = { spec, style: clean, at: view.now, still, columns: view.columns }

  return <Client key={tickerKey(id)} module="../client/ticker.tsx" props={props} width="100%" />
}
