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
 * 区切り線（#27）：まとまりの見出しの行（#31）。「━━ STATUS ━━━·•●━━」のように、見出しの後ろに線を引く。
 * 作業中（running）は彗星（·•●）が左から右へ流れる。running でなければ、動きを減らす設定の面でも、止まった線。
 */
export type FlowTicker = {
  kind: 'flow'
  running: boolean
  /** 線の頭に出すまとまりの名前（無ければ線だけ）。 */
  label?: string
  /** 線・見出し・彗星の色（テーマの色名。無ければ線は薄い既定の色、彗星は claude）。 */
  color?: string
}

/** 部品の種類（kind で見分ける）。種類を足すときはここに足す。値は JSON にできる形だけにする（Client の props で渡す）。 */
export type TickerSpec = ElapsedTicker | FlowTicker

/** 1 行の見た目（Text にそのまま渡す）。 */
export type TickerStyle = {
  color?: string
  bold?: boolean
  dimColor?: boolean
}

/** 1 行の中で見た目を分けた一続き（左から順に横に並べる）。style が無ければ行の見た目のまま。 */
export type TickerSegment = { text: string; style?: TickerStyle }

/** 区切り線の線と、流れる彗星（尾 · • と頭 ●。どれも 1 桁）。 */
export const FLOW_LINE = '━'
export const FLOW_MARK = '·•●'
/** 1 コマの間隔（ms）。1 コマで 1 桁進む。 */
export const FLOW_INTERVAL_MS = 60
/** 彗星を並べる間隔（桁）。この間隔で並んだ彗星がまとめて流れる（幅が変わっても密度は同じ）。 */
export const FLOW_SPACING = 24
/** 線は薄く、彗星は濃い色で描く（色を指定しないとき）。 */
export const FLOW_LINE_STYLE: TickerStyle = { dimColor: true }
export const FLOW_MARK_STYLE: TickerStyle = { color: 'claude', bold: true }

/**
 * 線の見た目：線・彗星・見出し。color が無ければ線は薄く、彗星は claude の太字。
 * color があれば、線と見出しをその色で描く（見出しは太字）。dimColor はテーマの薄い色（灰色）で描かれて
 * 指定した色が消えるので、色つきの線には付けない。彗星は線に埋もれないよう、太字の通常の文字色にする。
 */
export function flowStyles(color?: string): { line: TickerStyle; mark: TickerStyle; label: TickerStyle } {
  if (color === undefined) return { line: FLOW_LINE_STYLE, mark: FLOW_MARK_STYLE, label: { bold: true } }

  return { line: { color }, mark: { bold: true }, label: { color, bold: true } }
}

/** 見出しの行の頭（「━━ STATUS 」）。label が無ければ空。 */
export function flowPrefix(label?: string): string {
  return label ? `${FLOW_LINE.repeat(2)} ${label} ` : ''
}

type FlowCell = { char: string; kind: 'line' | 'mark' | 'label' }

/**
 * 区切り線を見た目ごとに分ける。now が null なら止まった線。
 * 彗星は FLOW_SPACING 桁ごとに並び、1 コマに 1 桁ずつ右へ進む（端では一部だけ見える）。
 * 位置は時刻と行の頭からの桁で決める（ペインを描き直しても位置が飛ばず、どの線も同じ桁で揃って流れる）。
 * label があれば、行の頭を「━━ label 」にする（見出しは ASCII の 1 桁の文字だけ）。彗星は見出しの上には出さない。
 */
export function flowSegments(columns: number, now: number | null, label?: string, color?: string): TickerSegment[] {
  const width = Math.max(1, Math.floor(columns))
  const styles = flowStyles(color)
  const prefix = flowPrefix(label)
  const tick = now !== null && Number.isFinite(now) ? Math.floor(now / FLOW_INTERVAL_MS) % FLOW_SPACING : null
  const length = FLOW_MARK.length
  const cells: FlowCell[] = []
  for (let i = 0; i < width; i++) {
    if (i < prefix.length) {
      const char = prefix[i]!
      cells.push({ char, kind: char === FLOW_LINE || char === ' ' ? 'line' : 'label' })
      continue
    }
    // 頭（●）からの距離。0 が頭、1・2 が尾（•・·）。
    const back = tick === null ? FLOW_SPACING : (((tick - i) % FLOW_SPACING) + FLOW_SPACING) % FLOW_SPACING
    const isMark = back < length
    cells.push({ char: isMark ? FLOW_MARK[length - 1 - back]! : FLOW_LINE, kind: isMark ? 'mark' : 'line' })
  }

  const segments: (TickerSegment & { kind: FlowCell['kind'] })[] = []
  for (const cell of cells) {
    const last = segments.at(-1)
    if (last && last.kind === cell.kind) {
      last.text += cell.char
    } else {
      segments.push({ text: cell.char, style: styles[cell.kind], kind: cell.kind })
    }
  }

  return segments.map(({ text, style }) => ({ text, style }))
}

/** 区切り線の 1 行（見た目を分けずにつないだ文字列）。 */
export function flowLine(columns: number, now: number | null, label?: string): string {
  return flowSegments(columns, now, label)
    .map(segment => segment.text)
    .join('')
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
  /** そのコマの 1 行を見た目ごとに分けたもの（部品が描く）。無ければ text をそのまま 1 つで描く。 */
  segments?: (spec: S, frame: TickerFrame) => TickerSegment[]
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
    text: (spec, frame) => flowLine(frame.columns, flowNow(spec, frame), spec.label),
    segments: (spec, frame) => flowSegments(frame.columns, flowNow(spec, frame), spec.label, spec.color),
  },
}

/** 区切り線を流す時刻。止まった表示（stillFrame は ticks 0）と、動きを減らす設定の面では null（止まった線）。 */
function flowNow(spec: FlowTicker, frame: TickerFrame): number | null {
  return spec.running && !frame.isMotionReduced && frame.ticks > 0 ? frame.now : null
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

/** 部品が描く 1 コマ（見た目ごとに分けたもの）。 */
export function tickerSegments(spec: TickerSpec, frame: TickerFrame): TickerSegment[] {
  const kind = kindOf(spec)

  return kind.segments ? kind.segments(spec, frame) : [{ text: kind.text(spec, frame) }]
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
