// 対応中の issue（#6）：番号だけを出す。#7 で gh issue view の内容（タイトル・コメントなど）を足す。
import type { CockpitJson } from '../../types'
import type { Feature } from '../core/feature'

export const NO_ISSUE_TEXT = '対応中の issue なし'

/** collect の結果。#7 で詳細のフィールドを足す。 */
export type IssueData = { number: number | null }

function isIssueData(data: CockpitJson | undefined): data is IssueData & CockpitJson {
  return typeof data === 'object' && data !== null && !Array.isArray(data) && 'number' in data
}

export const issueFeature: Feature = {
  id: 'issue',
  title: '対応中の issue',
  scope: 'repo',

  async collect(ctx) {
    const data: IssueData = { number: ctx.activeIssue }

    return data
  },

  render(ui, { data }) {
    const { Text } = ui
    if (!isIssueData(data)) return null
    if (data.number === null) return <Text dimColor>{NO_ISSUE_TEXT}</Text>

    return <Text bold>{`#${data.number}`}</Text>
  },
}
