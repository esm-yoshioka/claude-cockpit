// 部分だけ定期的に描き直す部品（ticker）の、描く中身（#22）。
//
// ペイン全体は $.state が変わったときにしか描き直されない。経過時間のように時間で変わる部分だけを、
// ClientModule（client/ticker.tsx）の surface.every で定期的に描き直す。
//
//   core/ticker.ts     部品の種類と、ある時刻の 1 行の文字列（純関数。フックとサーフェスモジュールの両方が使う）
//   view/ticker.tsx    フック側：Client を置くか、描画したときの値で止まった Text を置くかを決める
//   client/ticker.tsx  サーフェスモジュール：surface.every で時刻を進めて描き直す。失敗したら止まった表示に戻す
//
// 種類を足すとき（#27 の区切り線など）は TickerSpec と TICKER_KINDS に足すだけで、
// 置き方（view/ticker.tsx）と動かし方・失敗時の扱い（client/ticker.tsx）はそのまま使える。
// ここは $ も要素も使わない（サーフェスモジュールから読み込むため）。
import { formatElapsed } from './format'

/**
 * 経過時間（#22）：`before + 経過時間 + after` の 1 行。
 * endedAt があれば止まった時計（endedAt - startedAt）で、タイマーで描き直さない。
 */
export type ElapsedTicker = {
  kind: 'elapsed'
  startedAt: number
  endedAt: number | null
  before: string
  after: string
}

/**
 * 区切り線（#27）：まとまりの間の 1 本の線。作業中（running）は濃い線の一続きが左から右へ流れる。
 * running でなければ、動きを減らす設定の面でも、止まった細い線。
 */
export type FlowTicker = {
  kind: 'flow'
  running: boolean
}

/** 部品の種類（kind で見分ける）。種類を足すときはここに足す。値は JSON にできる形だけにする（Client の props で渡す）。 */
export type TickerSpec = ElapsedTicker | FlowTicker

/** 区切り線の細い線と、流れる部分の濃い線（どちらも 1 桁の罫線）。 */
export const FLOW_LINE = '─'
export const FLOW_HEAD = '━'
/** 流れる部分の長さ（桁）と、1 コマで進む桁数・1 コマの間隔（ms）。 */
export const FLOW_LENGTH = 8
export const FLOW_STEP = 2
export const FLOW_INTERVAL_MS = 120

/**
 * 区切り線の 1 行。now が null なら止まった線。
 * 流れる位置は時刻から決める（ペインを描き直しても位置が飛ばず、2 本の線は同じ位置で揃って流れる）。
 */
export function flowLine(columns: number, now: number | null): string {
  const width = Math.max(1, Math.floor(columns))
  if (now === null || !Number.isFinite(now)) return FLOW_LINE.repeat(width)
  const span = width + FLOW_LENGTH
  const head = ((Math.floor(now / FLOW_INTERVAL_MS) * FLOW_STEP) % span) - FLOW_LENGTH
  let line = ''
  for (let i = 0; i < width; i++) line += i >= head && i < head + FLOW_LENGTH ? FLOW_HEAD : FLOW_LINE

  return line
}

/** 1 行の見た目（Text にそのまま渡す）。 */
export type TickerStyle = {
  color?: string
  bold?: boolean
  dimColor?: boolean
}

/** ある時点で描く 1 コマの条件。 */
export type TickerFrame = {
  /** その時点の時刻（epoch ms）。 */
  now: number
  /** 描く領域の幅（セル数）。 */
  columns: number
  /** 見る人が動きを減らすよう求めているか（surface.isMotionReduced。止まった表示では false）。 */
  isMotionReduced: boolean
  /** 描き直しの回数（動きのコマ送りに使う。止まった表示では 0）。 */
  ticks: number
}

type TickerKind<S> = {
  /** 描き直しの間隔（ms）。 */
  intervalMs: number
  /** 時間で変わるか。false なら Client を置かず、止まった Text だけを描く。 */
  isRunning: (spec: S) => boolean
  /** そのコマの 1 行。 */
  text: (spec: S, frame: TickerFrame) => string
}

type KindsOf<T extends { kind: string }> = { [K in T['kind']]: TickerKind<Extract<T, { kind: K }>> }

export const TICKER_KINDS: KindsOf<TickerSpec> = {
  elapsed: {
    intervalMs: 1000,
    isRunning: spec => spec.endedAt === null,
    text: (spec, frame) => `${spec.before}${formatElapsed((spec.endedAt ?? frame.now) - spec.startedAt)}${spec.after}`,
  },
  flow: {
    intervalMs: FLOW_INTERVAL_MS,
    isRunning: spec => spec.running,
    // 止まった表示（stillFrame は ticks 0）と、動きを減らす設定の面では止まった線。
    text: (spec, frame) =>
      flowLine(frame.columns, spec.running && !frame.isMotionReduced && frame.ticks > 0 ? frame.now : null),
  },
}

function kindOf(spec: TickerSpec): TickerKind<TickerSpec> {
  return TICKER_KINDS[spec.kind] as TickerKind<TickerSpec>
}

export function tickerInterval(spec: TickerSpec): number {
  return kindOf(spec).intervalMs
}

export function isTickerRunning(spec: TickerSpec): boolean {
  return kindOf(spec).isRunning(spec)
}

export function tickerText(spec: TickerSpec, frame: TickerFrame): string {
  return kindOf(spec).text(spec, frame)
}

/** 止まった表示（描画したときの値）の 1 コマ。 */
export function stillFrame(now: number, columns: number): TickerFrame {
  return { now, columns, isMotionReduced: false, ticks: 0 }
}

/** Client（client/ticker.tsx）に渡す props。 */
export type TickerProps = {
  spec: TickerSpec
  style: TickerStyle
  /** ペインを描画したときの時刻（$.clock.now()）。部品はここから時刻を進める。 */
  at: number
  /** 描画したときの値の 1 行。部品が失敗したらこれを描く。 */
  still: string
  /** ペインを描画したときの領域の幅（部品の領域の幅がまだ分からない最初の描画で使う）。 */
  columns: number
}

/**
 * 部品の中の時刻：描画したときの時刻 at に、props を受け取ってからの経過を足す。
 * 経過は「タイマーが進んだ回数 × 間隔」と「実際の経過（Date.now() の差）」の大きいほう
 * （タイマーが遅れても実際の時刻に追いつき、時計が止まった環境でもタイマーの分は進む）。
 * 時刻そのものではなく差を使うので、フックと描画側の時計がずれていても影響しない。
 */
export function tickerNow(at: number, ticks: number, intervalMs: number, sinceMs: number): number {
  return at + Math.max(ticks * intervalMs, Number.isFinite(sinceMs) ? sinceMs : 0, 0)
}
