import type { Library } from '../src/core/model'

export type AssetTransfer = Library & { editAssetsV1?: [string, string][] }
export function assetId(digest: string): string
export function isAssetId(value: string): boolean
export function mapAssets(
  library: Library,
  visit: (value: string) => string,
  savedPhotos?: Set<string>,
): Library
export function expandTransfer(packet: AssetTransfer, committed?: Map<string, string>): Library
