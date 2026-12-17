// 部分だけ定期的に描き直す部品（#22）のサーフェスモジュール（ClientModule）。描画側のスレッドで動き、$ は無い。
//
// view/ticker.tsx が、時間で変わる 1 行だけをこの部品（Client）として置く。部品は surface.every で
// 一定の間隔で自分だけを描き直す（ペイン全体は描き直さない）。中身は core/ticker.ts の純関数で作る。
//
//   - 時間で変わらないもの（終了した時計など）ではタイマーを動かさない（ふつうは view 側で Client を置かない）
//   - 時刻は props の at（ペインを描画したときの時刻）から、受け取ってからの経過で進める（core/ticker.ts の tickerNow）
//   - 例外が出たら props の still（描画したときの値）を描き、タイマーでの描き直しをやめる
//
// 考え方は scasella/claude-flightdeck（MIT）の「時計の部分だけを ClientModule で描き直す」を参考にした。
// ソースは流用していない。
import type { ClientModule, JsonValue } from 'claude-code'

import { isTickerRunning, tickerInterval, tickerNow, tickerSegments } from '../core/ticker'
import type { TickerProps } from '../core/ticker'

type TickerState = {
  /** 受け取った props の at（変わったら経過を数え直す）。 */
  at: number
  /** at を受け取ったときの Date.now()。 */
  since: number
  /** at を受け取ってからタイマーが進んだ回数。 */
  ticks: number
  /** 時間で変わるか（false ならタイマーは何もしない）。 */
  running: boolean
  /** 一度失敗したら true（止まった表示のまま）。 */
  failed: boolean
}

function wallClock(): number {
  try {
    return Date.now()
  } catch {
    return Number.NaN
  }
}

// props は hooks 側（view/ticker.tsx の tickerLine）が作った TickerProps。型の上では JSON の値として受け取る。
const Ticker: ClientModule<JsonValue, TickerState> = (raw, surface) => {
  const props = raw as unknown as TickerProps
  const { Box, Text } = surface.elements
  const still = () => (
    <Text {...props.style} wrap="truncate">
      {props.still}
    </Text>
  )
  const prev = surface.state
  if (prev?.failed === true) return still()

  try {
    const { spec } = props
    const intervalMs = tickerInterval(spec)
    const running = isTickerRunning(spec)

    // 初回だけタイマーを始める（state が undefined の間に 1 回）。止まったものでは始めない。
    if (prev === undefined && running) {
      const stop = surface.every(intervalMs, () => {
        const current = surface.state
        if (current === undefined || !current.running || current.failed) {
          stop()

          return
        }
        surface.setState({ ...current, ticks: current.ticks + 1 })
      })
    }

    // props（at）が変わったら経過を数え直す。setState は props が変わったときの 1 回だけ（描き直しの繰り返しにしない）。
    const isNew = prev === undefined || prev.at !== props.at || prev.running !== running
    const state: TickerState = isNew
      ? { at: props.at, since: wallClock(), ticks: 0, running, failed: false }
      : prev
    if (isNew) surface.setState(state)

    const now = running ? tickerNow(props.at, state.ticks, intervalMs, wallClock() - state.since) : props.at
    // 領域の幅は最初の配置まで 0。それまではペインを描画したときの幅を使う。
    const columns = surface.columns > 0 ? surface.columns : props.columns
    const segments = tickerSegments(spec, { now, columns, isMotionReduced: surface.isMotionReduced, ticks: state.ticks })
    if (segments.length === 1 && segments[0]!.style === undefined) {
      return (
        <Text {...props.style} wrap="truncate">
          {segments[0]!.text}
        </Text>
      )
    }

    // 見た目を分けた一続きは、横に並べた Text で描く（区切り線の彗星など）。
    return (
      <Box flexDirection="row">
        {segments.map((segment, i) => (
          <Text key={String(i)} {...props.style} {...segment.style} wrap="truncate">
            {segment.text}
          </Text>
        ))}
      </Box>
    )
  } catch {
    // この部品だけ、描画したときの値で止める（タイマーは次に来たときに止まる）。
    try {
      surface.setState({ at: props.at, since: 0, ticks: 0, running: false, failed: true })
    } catch {
      // 止められなくても still は描く。
    }

    return still()
  }
}

export default Ticker
