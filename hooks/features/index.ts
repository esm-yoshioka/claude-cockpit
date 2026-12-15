// ペインに並ぶセクション（表示順）。各 issue で実装したものをここに足す。
import type { Feature } from '../core/feature'
import { branchFeature } from './branch'

export const FEATURES: readonly Feature[] = [branchFeature]
