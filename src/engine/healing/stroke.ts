export type HealingMode = 'clone' | 'patch' | 'remove'
export type HealingPoint = { x: number; y: number }
export type HealingStroke = {
  mode: HealingMode
  points: HealingPoint[]
  lasso?: boolean
  // Relative to the shorter, uncropped edge. Rotation leaves this unchanged.
  radius: number
  feather: number
  opacity: number
  // Corresponds to points[0]. Omitted for auto-search, null for interpolation.
  source?: HealingPoint | null
}
export const healingLimits = { strokes: 512, perStroke: 2048, total: 32768, radius: 0.35 }
const fields = new Set(['mode', 'points', 'source', 'radius', 'feather', 'opacity', 'lasso'])
function unit(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1
}
function point(value: unknown): value is HealingPoint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const p = value as HealingPoint
  return Object.keys(p).every((k) => k === 'x' || k === 'y') && unit(p.x) && unit(p.y)
}
export function validHealing(value: unknown): value is HealingStroke[] {
  if (!Array.isArray(value) || value.length > healingLimits.strokes) return false
  let count = 0
  for (const s of value) {
    if (!s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).some((k) => !fields.has(k)))
      return false
    if (s.mode !== 'clone' && s.mode !== 'patch' && s.mode !== 'remove') return false
    if (
      !unit(s.radius) ||
      !s.radius ||
      s.radius > healingLimits.radius ||
      !unit(s.feather) ||
      !unit(s.opacity)
    )
      return false
    if (s.lasso !== undefined && typeof s.lasso !== 'boolean') return false
    if (s.lasso && s.mode === 'clone') return false
    if ((!s.lasso && s.mode !== 'remove') || s.source != null) {
      if (!point(s.source)) return false
    }
    if (
      !Array.isArray(s.points) ||
      s.points.length < (s.lasso ? 3 : 1) ||
      s.points.length > healingLimits.perStroke
    )
      return false
    count += s.points.length
    if (count > healingLimits.total) return false
    for (const p of s.points) if (!point(p)) return false
  }
  return true
}
export function transformHealing(strokes: HealingStroke[], rotate: boolean): HealingStroke[] {
  const move = ({ x, y }: HealingPoint) => (rotate ? { x: 1 - y, y: x } : { x: 1 - x, y })
  return strokes.map((s) => {
    const next = { ...s, points: s.points.map(move) }
    if (s.source) next.source = move(s.source)
    return next
  })
}
