// ペインの配置（#14）：上から「今の状況」→「作業の中身」→「コード」の順に行を積む。
// 短い要約のセクションは左右 2 列（各列 36 桁以上取れるとき）、中身の長いセクションは全幅で列に分けない。
// 40 桁未満のターミナルはタブで切り替える。どのセクションをどこに置くかはここだけで決める。
// 新しいセクションはここにも足す（足し忘れは最後に全幅で出る）。

/** 1 行：全幅か、左右の 2 列。各側は上から積むセクションの id。 */
export type LayoutRow =
  | { kind: 'full'; ids: readonly string[] }
  | { kind: 'pair'; left: readonly string[]; right: readonly string[] }

export const ROWS: readonly LayoutRow[] = [
  // 今の状況
  { kind: 'pair', left: ['session', 'branch'], right: ['pr', 'permissions'] },
  { kind: 'pair', left: ['turn'], right: ['checks'] },
  // 作業の中身
  { kind: 'full', ids: ['tasks'] },
  { kind: 'full', ids: ['agents'] },
  // ログ（#26）：カードを選ぶとそのエージェントの行に絞られるので、サブエージェントのすぐ下に置く。
  { kind: 'full', ids: ['log'] },
  // コード
  { kind: 'pair', left: ['files'], right: ['commits'] },
  { kind: 'full', ids: ['worktrees'] },
  { kind: 'full', ids: ['issue'] },
]

export type LayoutTab = { id: string; label: string; features: readonly string[] }

/**
 * 狭いターミナルのタブ（左から順）。名前はセクションの見出しと揃えて英語の大文字にする（#32）。
 * セクションが 1 つのタブはその見出しのまま、複数入るタブはまとめた短い名前（OVERVIEW・CODE・PLAN）。
 */
export const TABS: readonly LayoutTab[] = [
  { id: 'overview', label: 'OVERVIEW', features: ['session', 'branch', 'turn', 'permissions'] },
  { id: 'issue', label: 'ISSUE', features: ['issue'] },
  { id: 'code', label: 'CODE', features: ['files', 'commits', 'worktrees'] },
  { id: 'pr', label: 'PR/CI', features: ['pr'] },
  { id: 'agents', label: 'AGENTS', features: ['agents'] },
  // ログ（#26）：長くなるので別のタブにする（カードで選んだエージェントの絞り込みはタブを替えても続く）。
  { id: 'log', label: 'LOG', features: ['log'] },
  { id: 'plan', label: 'PLAN', features: ['tasks', 'checks'] },
]

/**
 * 1 列の最小の幅。2 列にするのは、各列がこれ以上取れるとき（ペイン 74 桁以上）。
 * フル HD で最大化したターミナル（約 190 桁）の 40% でも 2 列になる値。
 */
export const MIN_COLUMN_WIDTH = 36
/** ターミナルでペインがこれ未満ならタブ表示。 */
export const TAB_MAX_COLUMNS = 40
/** 列と列の間の空き。 */
export const COLUMN_GAP = 2

/** 段の表示（行を積む）か。狭いターミナルだけタブ表示にする。Desktop は狭くても段の表示（1 列）。 */
export function isWide(surface: string, columns: number): boolean {
  return surface !== 'terminal' || columns >= TAB_MAX_COLUMNS
}

/** この幅で左右 2 列にできるか。 */
export function canPair(columns: number): boolean {
  return columns >= MIN_COLUMN_WIDTH * 2 + COLUMN_GAP
}

/** 2 列にしたときの 1 列の幅（半々）。 */
export function pairWidth(columns: number): number {
  return Math.floor((columns - COLUMN_GAP) / 2)
}

/**
 * 2 列にしたときの左が取る割合。右（PR・権限チェック、テスト・ビルド、コミット）は短いので狭くし、
 * 左（セッションのゲージ・ブランチなど）に幅を回す。右の列の位置を段で揃えるため、2 列の段はすべて同じ割合にする（#30）。
 */
export const PAIR_LEFT_SHARE = 0.6

/** 2 列にしたときの左右の幅（どの段も同じ）。右が MIN_COLUMN_WIDTH を割るなら半々。 */
export function pairWidths(columns: number): [number, number] {
  const inner = columns - COLUMN_GAP
  const left = Math.floor(inner * PAIR_LEFT_SHARE)
  if (inner - left < MIN_COLUMN_WIDTH || left < MIN_COLUMN_WIDTH) {
    const half = pairWidth(columns)

    return [half, half]
  }

  return [left, inner - left]
}

/** 段のまとまり（#27）：今の状況・作業の中身・コード。まとまりが変わる段の間に区切り線を引く。 */
export type LayoutGroup = 'status' | 'work' | 'code'

const GROUP_OF: Readonly<Record<string, LayoutGroup>> = {
  session: 'status',
  branch: 'status',
  pr: 'status',
  permissions: 'status',
  turn: 'status',
  checks: 'status',
  tasks: 'work',
  agents: 'work',
  log: 'work',
  files: 'code',
  commits: 'code',
  worktrees: 'code',
  issue: 'code',
}

/** 段のまとまり（中の最初のセクションで決める）。配置に無いセクションだけの段は null（前の段と同じまとまりとみなす）。 */
export function rowGroup(row: LayoutRow): LayoutGroup | null {
  const first = rowIds(row)[0]

  return first === undefined ? null : (GROUP_OF[first] ?? null)
}

/**
 * 配置に載っていないセクションを最後に全幅で足した行。
 * order（設定の sections。書いた順の id）があれば、その順に並べ替える（sortRows）。
 */
export function rowsFor(ids: readonly string[], order: readonly string[] | null = null): LayoutRow[] {
  const placed = new Set(ROWS.flatMap(rowIds))
  const extra = ids.filter(id => !placed.has(id))
  const rows: LayoutRow[] = extra.length > 0 ? [...ROWS, { kind: 'full', ids: extra }] : [...ROWS]

  return order === null ? rows : sortRows(rows, order)
}

/**
 * 配置に載っていないセクションをOVERVIEW タブの末尾に足したタブ。
 * order（設定の sections）があれば、その順に並べ替える（sortTabs）。
 */
export function tabsFor(ids: readonly string[], order: readonly string[] | null = null): LayoutTab[] {
  const placed = new Set(TABS.flatMap(tab => tab.features))
  const extra = ids.filter(id => !placed.has(id))
  const tabs = TABS.map((tab, i) => (i === 0 && extra.length > 0 ? { ...tab, features: [...tab.features, ...extra] } : tab))

  return order === null ? tabs : sortTabs(tabs, order)
}

// ---- 設定の順番（#24） ----
// 段の組み合わせ（どのセクションが同じ段か・左右のどちらか）とタブの組み合わせは変えず、並びだけを変える。
//   段・タブ：中のセクションのうち、設定で最も前に書かれたものの位置の順（同じなら今の順）。
//   同じ列・同じタブの中：設定に書いた順。
// 書かれていないセクションは表示しないので、空いた列・段・タブは描画側で詰める。

function rowIds(row: LayoutRow): readonly string[] {
  return row.kind === 'full' ? row.ids : [...row.left, ...row.right]
}

/** 設定の中の位置（書かれていなければ最後）。 */
function rankOf(order: readonly string[]): (id: string) => number {
  const rank = new Map(order.map((id, i) => [id, i]))

  return id => rank.get(id) ?? order.length
}

/** 位置の小さい順に並べる（同じ位置なら元の順のまま）。 */
function sortBy<T>(items: readonly T[], key: (item: T) => number): T[] {
  return items
    .map((item, i) => ({ item, i, k: key(item) }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map(({ item }) => item)
}

/** 段を設定の順に並べ替える。左右は固定で、各列の中だけ書いた順にする。 */
export function sortRows(rows: readonly LayoutRow[], order: readonly string[]): LayoutRow[] {
  const rank = rankOf(order)
  const ids = (list: readonly string[]) => sortBy(list, rank)
  const sorted = rows.map((row): LayoutRow =>
    row.kind === 'full' ? { ...row, ids: ids(row.ids) } : { ...row, left: ids(row.left), right: ids(row.right) },
  )

  return sortBy(sorted, row => Math.min(...rowIds(row).map(rank)))
}

/** タブを設定の順に並べ替える。タブの中も書いた順にする。 */
export function sortTabs(tabs: readonly LayoutTab[], order: readonly string[]): LayoutTab[] {
  const rank = rankOf(order)
  const sorted = tabs.map(tab => ({ ...tab, features: sortBy(tab.features, rank) }))

  return sortBy(sorted, tab => Math.min(...tab.features.map(rank)))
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
