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
