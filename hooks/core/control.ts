// 表示する文字列から制御文字を取り除く（#20）。
// ツール・エージェントの出力や gh の結果に混じった ESC シーケンスなどが、ペインのカーソルを動かしたり
// 表示を崩したりしないようにする純関数。タブと改行は残し、CR（CRLF を含む）は改行にする。
// $.state に保存する入口（core/events.ts の変換、取得結果の保存）で通す。
import type { CockpitJson } from '../../types'

// 文字列を持つシーケンス（OSC・DCS・SOS・PM・APC）：7bit（ESC ] / ESC P / ESC X / ESC ^ / ESC _）と
// 8bit（0x9D / 0x90 / 0x98 / 0x9E / 0x9F）の始まりから、終端（BEL・ESC \・0x9C）までをまとめて消す。
// 中身には ESC・BEL・C1 を含めない（終端の無い始まりが続いても、次の制御文字の手前で探すのをやめる）。
// 終端が無ければここでは消さず、始まりの文字だけが後の規則で消える。
const STRING_SEQUENCE = /(?:\x1b[\]PX^_]|[\x90\x98\x9d\x9e\x9f])[^\x07\x1b\x80-\x9f]*(?:\x07|\x1b\\|\x9c)/g
// CSI（色・カーソル移動・画面の消去など）：ESC [ または 8bit の 0x9B、パラメータ・中間バイト・終端バイト。
const CSI = /(?:\x1b\[|\x9b)[0-?]*[ -/]*[@-~]/g
// そのほかの ESC で始まる列（ESC ( B などの文字集合の指定、ESC 7 / ESC 8、ESC c など）。
const ESCAPE = /\x1b[ -/]*[0-~]/g
const CR = /\r\n?/g
// 残った C0（タブ・改行を除く）・DEL・C1。ESC など、上の規則で消えなかった始まりの文字もここで消える。
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g
// 取り除くものがあるか（ほとんどの文字列はそのまま返すための早道）。CONTROL と同じ範囲で、CR も含む。
const HAS_CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/

/** 制御文字（ESC シーケンス・8bit の CSI・そのほかの C0 / C1）を取り除く。タブと改行は残し、CR は改行にする。 */
export function stripControl(text: string): string {
  if (!HAS_CONTROL.test(text)) return text

  return text
    .replace(STRING_SEQUENCE, '')
    .replace(CSI, '')
    .replace(ESCAPE, '')
    .replace(CR, '\n')
    .replace(CONTROL, '')
}

/** JSON の値の中の文字列（キーは除く）から制御文字を取り除く。 */
export function stripControlJson(value: CockpitJson): CockpitJson {
  if (typeof value === 'string') return stripControl(value)
  if (Array.isArray(value)) return value.map(stripControlJson)
  if (typeof value !== 'object' || value === null) return value
  const out: Record<string, CockpitJson> = {}
  for (const [key, item] of Object.entries(value as Record<string, CockpitJson>)) out[key] = stripControlJson(item)

  return out
}
