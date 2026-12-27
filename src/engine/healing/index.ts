import { type HealingStroke, validHealing } from './stroke.ts'
import { replayStroke } from './replay.ts'

export { validHealing, transformHealing, healingLimits } from './stroke.ts'
export { findHealingSource } from './search.ts'
export { brushRadius } from './mask.ts'
export type { HealingPoint, HealingStroke, HealingMode } from './stroke.ts'

export function applyHealing(src: ImageData, strokes: HealingStroke[]): ImageData {
  if (!validHealing(strokes) || !strokes.some((s) => s.opacity > 0)) return src
  const result = new ImageData(src.width, src.height)
  result.data.set(src.data)
  for (const stroke of strokes) replayStroke(result, stroke)
  return result
}
