import type { Preset } from '../core/model.ts'

// Patch eligibility is measured on this canvas. Use the same long edge for
// a cached editor preview, another frame in a batch, and an export-time look.
export const previewEdge = (compact = true) => (compact ? 2048 : 3072)

export function analysisEdge(params: Pick<Preset, 'repair' | 'complexion'>, compact = true) {
  return params.repair || params.complexion ? previewEdge(compact) : 1600
}
