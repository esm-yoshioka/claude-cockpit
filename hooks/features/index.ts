// ペインに並ぶセクション（表示順）。各 issue で実装したものをここに足す。
import type { Feature } from '../core/feature'
import { agentsFeature } from './agents'
import { branchFeature } from './branch'
import { commitsFeature } from './commits'
import { filesFeature } from './files'
import { issueFeature } from './issue'
import { permissionsFeature } from './permissions'
import { prFeature } from './pr'
import { sessionFeature } from './session'

export const FEATURES: readonly Feature[] = [
  sessionFeature,
  branchFeature,
  filesFeature,
  commitsFeature,
  prFeature,
  agentsFeature,
  permissionsFeature,
  issueFeature,
]
