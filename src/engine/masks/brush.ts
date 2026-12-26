export type MaskPoint = { x: number; y: number; r: number }
export type BrushMode = 'add' | 'remove'
export type BrushStroke = { mode: BrushMode; points: MaskPoint[] }
export type BrushTarget = {
  mode: BrushMode
  layer: number | 'background' | 'guard' | 'freeze' | 'focus' | 'garment'
}

// Coordinates relative to the uncropped frame, radius relative to its width.
// Fill the gaps between pointer events at high zoom, with a soft outer quarter.
export function paint(weights: Uint8Array, width: number, height: number, stroke: BrushStroke) {
  const target = stroke.mode === 'add' ? 255 : 0
  let lastX = 0,
    lastY = 0
  for (const [index, p] of stroke.points.entries()) {
    const x = p.x * width,
      y = p.y * height,
      r = Math.max(0.8, p.r * width)
    const steps = index ? Math.max(1, Math.ceil(Math.hypot(x - lastX, y - lastY) / (r * 0.3))) : 1
    for (let s = 1; s <= steps; s++) {
      const cx = lastX + ((x - lastX) * s) / steps,
        cy = lastY + ((y - lastY) * s) / steps
      const right = Math.min(width, Math.ceil(cx + r)),
        bottom = Math.min(height, Math.ceil(cy + r))
      for (let j = Math.max(0, Math.floor(cy - r)); j < bottom; j++) {
        const dy = (j + 0.5 - cy) ** 2
        for (let i = Math.max(0, Math.floor(cx - r)); i < right; i++) {
          const d = ((i + 0.5 - cx) ** 2 + dy) / (r * r)
          if (d >= 1) continue
          const t = Math.min(1, (1 - d) * 2)
          const at = j * width + i
          weights[at] = Math.round(weights[at] + (target - weights[at]) * (t * t * (3 - 2 * t)))
        }
      }
    }
    lastX = x
    lastY = y
  }
  return weights
}
