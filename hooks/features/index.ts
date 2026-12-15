// ペインに並ぶセクション（表示順）。各 issue で実装したものをここに足す。
import type { Feature } from '../core/feature'
import { agentsFeature } from './agents'
import { branchFeature } from './branch'
import { checksFeature } from './checks'
import { commitsFeature } from './commits'
import { filesFeature } from './files'
import { issueFeature } from './issue'
import { permissionsFeature } from './permissions'
import { prFeature } from './pr'
import { sessionFeature } from './session'
import { tasksFeature } from './tasks'
import { turnFeature } from './turn'
import { worktreesFeature } from './worktrees'

export const FEATURES: readonly Feature[] = [
  sessionFeature,
  turnFeature,
  tasksFeature,
  branchFeature,
  filesFeature,
  commitsFeature,
  worktreesFeature,
  prFeature,
  checksFeature,
  agentsFeature,
  permissionsFeature,
  issueFeature,
]
