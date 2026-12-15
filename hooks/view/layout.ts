// ペインの配置（#14）：広い表示は 3 段（上段・中段・下段）、狭い表示はタブで切り替える。
// どのセクションをどこに置くかはここだけで決める。新しいセクションはここにも足す（足し忘れは下段／概要タブの末尾に出る）。

/** 1 つの列：上から順に積むセクションの id。 */
export type LayoutColumn = readonly string[]

/** 広い表示の 3 段。各段は横に並べる列の並び。 */
export const TIERS: readonly (readonly LayoutColumn[])[] = [
  // 上段：セッション情報 + ブランチ
  [['session'], ['branch']],
  // 中段：issue / 変更ファイル / コミット・PR/CI / サブエージェント
  [['issue'], ['files', 'worktrees'], ['commits', 'pr'], ['agents']],
  // 下段：作業計画 / テスト・ビルド結果 / 権限チェック / ターンのまとめ
  [['tasks'], ['checks'], ['permissions'], ['turn']],
]

export type LayoutTab = { id: string; label: string; features: readonly string[] }

/** 狭い表示のタブ（左から順）。 */
export const TABS: readonly LayoutTab[] = [
  { id: 'overview', label: '概要', features: ['session', 'branch', 'turn', 'permissions'] },
  { id: 'issue', label: 'issue', features: ['issue'] },
  { id: 'code', label: 'ファイル・コミット', features: ['files', 'commits', 'worktrees'] },
  { id: 'pr', label: 'PR', features: ['pr'] },
  { id: 'agents', label: 'エージェント', features: ['agents'] },
  { id: 'plan', label: '計画・テスト', features: ['tasks', 'checks'] },
]

/**
 * ターミナルでこの幅（セル）以上なら広い表示。Desktop は幅によらず広い表示（狭ければ列が縦に積まれる）。
 * dock はターミナル幅の 45% までなので、フル HD で最大化したターミナル（およそ 180〜210 桁）の dock でも届く値にする。
 */
export const WIDE_MIN_COLUMNS = 80
/** 横に並べる列の最小の幅。これより狭くなるなら次の行に送る。 */
export const MIN_COLUMN_WIDTH = 34
/** 列と列の間の空き。 */
export const COLUMN_GAP = 2

export function isWide(surface: string, columns: number): boolean {
  return surface !== 'terminal' || columns >= WIDE_MIN_COLUMNS
}

/** 配置に載っていないセクションを最後の段（の新しい列）に足した 3 段。 */
export function tiersFor(ids: readonly string[]): LayoutColumn[][] {
  const placed = new Set(TIERS.flat(2))
  const extra = ids.filter(id => !placed.has(id))
  const tiers = TIERS.map(tier => tier.map(column => [...column]))
  if (extra.length > 0) tiers[tiers.length - 1]!.push(...extra.map(id => [id]))

  return tiers
}

/** 配置に載っていないセクションを概要タブの末尾に足したタブ。 */
export function tabsFor(ids: readonly string[]): LayoutTab[] {
  const placed = new Set(TABS.flatMap(tab => tab.features))
  const extra = ids.filter(id => !placed.has(id))

  return TABS.map((tab, i) => (i === 0 && extra.length > 0 ? { ...tab, features: [...tab.features, ...extra] } : tab))
}

/**
 * 1 つの段の列を、幅 width に収まるよう行に分ける。
 * 1 行に並べる数は「各列が MIN_COLUMN_WIDTH 以上」になる最大の数。返すのは行ごとの列と、その行での列の幅。
 */
export function packColumns<T>(columns: readonly T[], width: number): { columns: T[]; width: number }[] {
  if (columns.length === 0) return []
  const fit = Math.floor((width + COLUMN_GAP) / (MIN_COLUMN_WIDTH + COLUMN_GAP))
  const perRow = Math.max(1, Math.min(columns.length, fit))
  const rows: { columns: T[]; width: number }[] = []
  for (let i = 0; i < columns.length; i += perRow) {
    const row = columns.slice(i, i + perRow)
    const each = Math.max(1, Math.floor((width - COLUMN_GAP * (row.length - 1)) / row.length))
    rows.push({ columns: row, width: row.length === 1 ? width : each })
  }

  return rows
}

/** 選ばれているタブ：保存した id が中身のあるタブならそれ、でなければ中身のある最初のタブ。 */
export function pickTab(visible: readonly LayoutTab[], saved: unknown): LayoutTab | null {
  return visible.find(tab => tab.id === saved) ?? visible[0] ?? null
}

/** viewState に保存するときのキー（セクションの id と重ならない名前）。 */
export const LAYOUT_STATE_KEY = '_layout'

/** viewState['_layout'] から選択中のタブの id を読む。 */
export function savedTab(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const tab = (value as Record<string, unknown>).tab

  return typeof tab === 'string' ? tab : null
}
