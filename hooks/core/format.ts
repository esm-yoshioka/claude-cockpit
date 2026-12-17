// 表示用の書式。時刻はローカル時刻で表す。

const pad = (n: number) => String(n).padStart(2, '0')

/** "19:05" */
export function formatClock(epochMs: number): string {
  const date = new Date(epochMs)

  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** "12/15 19:05" */
export function formatDateTime(epochMs: number): string {
  const date = new Date(epochMs)

  return `${date.getMonth() + 1}/${date.getDate()} ${formatClock(epochMs)}`
}

/** "たった今" / "12 分前" / "3 時間前" / "2 日前"（now より後の時刻は "たった今"）。 */
export function formatAgo(epochMs: number, now: number): string {
  const minutes = Math.floor((now - epochMs) / 60_000)
  if (minutes < 1) return 'たった今'
  if (minutes < 60) return `${minutes} 分前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 時間前`

  return `${Math.floor(hours / 24)} 日前`
}

/** "45秒" / "1分23秒" / "1時間2分"（経過時間。ペインの描画と時計の部品 client/ticker.tsx の両方で使う）。 */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}秒`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}分${seconds % 60}秒`

  return `${Math.floor(minutes / 60)}時間${minutes % 60}分`
}
