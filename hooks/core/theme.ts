// 色の役割（#31）。色は意味ごとにここで決め、セクションからはテーマの色名を直接書かずに ROLE を使う。
//
// 色だけで状態を伝えない：どの色にも、文字か記号（● 実行中・✓・✗・+12/-3 など）を添える。
// 薄い文字（補足・終わったもの）は色ではなく dimColor で描く。
// ここは $ も要素も使わない（サーフェスモジュールからも読み込めるように）。

/** 意味ごとの色（値はエンジンのテーマの色名）。 */
export const ROLE = {
  /** 見出し・選んでいるもの・Claude による編集やプロンプト。 */
  accent: 'claude',
  /** 成功・済んだ・追加。 */
  ok: 'success',
  /** 失敗・エラー・拒否・削除。 */
  fail: 'error',
  /** 実行中・待っている途中（注意の黄と分ける）。 */
  running: 'suggestion',
  /** 注意：承認待ち・中断・未 push・変更あり・制限に近い。 */
  attention: 'warning',
  /** マージ済み・クローズ済み。 */
  closed: 'merged',
  /** 名前の変更・コピーなど、中立の補足の印。 */
  info: 'permission',
  /** 下書き・未追跡など、目立たせないもの。 */
  subtle: 'subtle',
} as const

export type Role = keyof typeof ROLE
export type RoleColor = (typeof ROLE)[Role]

/**
 * まとまり（今の状況・作業の中身・コード）の見出しの行の色。
 * 成功・失敗・注意・実行中の色と重ならないテーマの色にする。
 */
export const GROUP_COLOR = {
  status: 'claude',
  work: 'planMode',
  code: 'merged',
} as const

/** まとまりの見出しの行に出す名前（色が無くても見分けられるように、必ず文字を添える）。 */
export const GROUP_LABEL = {
  status: 'STATUS',
  work: 'WORK',
  code: 'CODE',
} as const

/** 1 行に 1 色だけ付けるときの重さ（大きいほうを残す）。ここに無い色は 0。 */
const SEVERITY: Readonly<Record<string, number>> = { [ROLE.running]: 1, [ROLE.attention]: 2, [ROLE.fail]: 3 }

/** 重いほうの色（失敗 > 注意 > 実行中 > そのほか）。同じ重さなら先の色のまま。 */
export function severest<T extends string>(current: T | undefined, next: T | undefined): T | undefined {
  if (next === undefined) return current
  if (current === undefined) return next

  return (SEVERITY[next] ?? 0) > (SEVERITY[current] ?? 0) ? next : current
}
