// ペインに並ぶセクション（表示順）。各 issue で実装したものをここに足す。
import type { Feature } from '../core/feature'
import { branchFeature } from './branch'
import { commitsFeature } from './commits'
import { prFeature } from './pr'

export const FEATURES: readonly Feature[] = [
  branchFeature,
  commitsFeature,
  prFeature,
]
