import type { Preset } from '../core/model.ts'

// Detection uses the same long edge for editing, batch and temporary looks.
// For large cameras the actual repair crop is measured on the native source.
export const previewEdge = (compact = true) => (compact ? 2048 : 3072)

export function analysisEdge(params: Pick<Preset, 'repair' | 'complexion'>, compact = true) {
  return params.repair || params.complexion ? previewEdge(compact) : 1600
}
