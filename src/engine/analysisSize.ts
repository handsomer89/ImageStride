import type { Preset } from '../core/model.ts'

// Detection uses the same long edge for editing, batch and temporary looks.
// For large cameras the actual repair crop is measured on the native source.
export const previewEdge = (compact = true) => (compact ? 2048 : 3072)

export function analysisEdge(params: Pick<Preset, 'repair' | 'complexion'>, compact = true) {
  return params.repair || params.complexion ? previewEdge(compact) : 1600
}

export type Memory = { ramGiB: number; availableGiB: number }

// Charge the whole sensor, even when a crop or a small mask is visible.
export function originalPixelBudget(memory: Memory | undefined, compact: boolean) {
  if (!memory || !(memory.availableGiB >= 4)) return 0
  if (compact || !(memory.ramGiB >= 24) || memory.availableGiB < 7) return 12_000_000
  return memory.availableGiB < 11 ? 32_000_000 : 48_000_000
}
