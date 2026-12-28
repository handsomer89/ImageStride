import { read, type HealingImage } from './pixels.ts'
import { eachEdge, type BrushMask } from './mask.ts'

type Grid = { w: number; h: number; pixels: Float32Array }
function grid(w: number, h: number): Grid {
  return { w, h, pixels: new Float32Array(w * h * 4) }
}
function accumulate(p: Float32Array, i: number, r: number, g: number, b: number, weight: number) {
  p[i] += r * weight
  p[i + 1] += g * weight
  p[i + 2] += b * weight
  p[i + 3] += weight
}
function interpolate({ pixels: p, w, h }: Grid, x: number, y: number, out: Float32Array, i: number) {
  const x0 = Math.floor(x),
    y0 = Math.floor(y),
    fx = x - x0,
    fy = y - y0
  const a = 4 * (y0 * w + x0),
    b = x0 + 1 < w ? a + 4 : a
  const dy = y0 + 1 < h ? w * 4 : 0
  for (let c = 0; c < 3; c++) {
    const top = p[a + c] * (1 - fx) + p[b + c] * fx,
      bottom = p[a + c + dy] * (1 - fx) + p[b + c + dy] * fx
    out[i + c] = top * (1 - fy) + bottom * fy
  }
}

// Extend the edge residual into the patch. A coarse-to-fine harmonic solve
// transfers the donor's fine structure while following the surrounding light.
// Known boundary colours stay fixed in every relaxation sweep.
function solve(level: Grid) {
  const { w, h, pixels: p } = level
  const coarse = w > 1 || h > 1 ? grid(Math.ceil(w / 2), Math.ceil(h / 2)) : undefined
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i += 4) {
      const weight = p[i + 3]
      if (!weight) continue
      p[i] /= weight
      p[i + 1] /= weight
      p[i + 2] /= weight
      if (coarse)
        accumulate(coarse.pixels, 4 * ((y >> 1) * coarse.w + (x >> 1)), p[i], p[i + 1], p[i + 2], weight)
    }
  if (!coarse) return
  solve(coarse)
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i += 4)
      if (!p[i + 3]) {
        interpolate(coarse, Math.max(0, x * 0.5 - 0.25), Math.max(0, y * 0.5 - 0.25), p, i)
      }
  // Red-black Gauss-Seidel avoids a second grid and does not favour a
  // traversal direction near diagonal strokes.
  for (let pass = 0; pass < 12; pass++) {
    for (let y = 0; y < h; y++)
      for (let x = (y + pass) & 1; x < w; x += 2) {
        const i = (y * w + x) * 4
        if (p[i + 3]) continue
        const l = x ? i - 4 : i,
          r = x + 1 < w ? i + 4 : i,
          t = y ? i - w * 4 : i,
          b = y + 1 < h ? i + w * 4 : i
        for (let c = 0; c < 3; c++) p[i + c] = 0.25 * (p[l + c] + p[r + c] + p[t + c] + p[b + c])
      }
  }
}

export function boundaryField(image: HealingImage, mask: BrushMask, offset?: { dx: number; dy: number }) {
  // Limit working memory independently of the sensor resolution. The field
  // carries only low frequencies, never the texture or the final brush mask.
  const spacing = Math.max(1, Math.ceil(Math.sqrt((mask.w * mask.h) / 160000)), Math.round(mask.r / 20))
  const field = grid(Math.ceil((mask.w - 1) / spacing) + 1, Math.ceil((mask.h - 1) / spacing) + 1)
  const { width, height } = image
  const { pixels: p, w } = field
  let valid = false
  eachEdge(image, mask, (x, y, i) => {
    let red = read(image, i),
      green = read(image, i + 1),
      blue = read(image, i + 2),
      weight = read(image, i + 3) / 255
    if (offset) {
      const u = x + offset.dx,
        v = y + offset.dy
      if (u < 0 || v < 0 || u >= width || v >= height) return
      const j = (v * width + u) * 4
      if (!read(image, j + 3)) return
      red -= read(image, j)
      green -= read(image, j + 1)
      blue -= read(image, j + 2)
      weight *= read(image, j + 3) / 255
    }
    const u = (x - mask.x) / spacing,
      v = (y - mask.y) / spacing
    const ix = Math.floor(u),
      iy = Math.floor(v),
      fx = u - ix,
      fy = v - iy
    const k = (iy * w + ix) * 4
    accumulate(p, k, red, green, blue, weight * (1 - fx) * (1 - fy))
    if (fx) accumulate(p, k + 4, red, green, blue, weight * fx * (1 - fy))
    if (fy) accumulate(p, k + w * 4, red, green, blue, weight * (1 - fx) * fy)
    if (fx && fy) accumulate(p, k + w * 4 + 4, red, green, blue, weight * fx * fy)
    valid = true
  })
  if (!valid) return
  solve(field)
  return (x: number, y: number, result: Float32Array) =>
    interpolate(field, x / spacing, y / spacing, result, 0)
}
