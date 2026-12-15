// ペインに並ぶセクション（表示順）。各 issue で実装したものをここに足す。
import type { Feature } from '../core/feature'
import { prFeature } from './pr'

export const FEATURES: readonly Feature[] = [
  prFeature,
]
