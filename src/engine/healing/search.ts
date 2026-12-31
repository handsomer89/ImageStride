import { read, type HealingImage } from './pixels.ts'
import { brushMask, eachEdge, marked } from './mask.ts'
import type { HealingPoint, HealingStroke } from './stroke.ts'

type Candidate = { dx: number; dy: number; score: number }
const limit = 224

// Find a coherent translation rather than filling each pixel independently.
// A single donor preserves weave, film grain and thin lines crossing the mask.
export function findHealingSource(
  image: HealingImage,
  stroke: HealingStroke,
  avoid?: HealingPoint | HealingPoint[],
  mask = brushMask(image, stroke),
  local?: { range: number; penalty: (dx: number, dy: number) => number },
): HealingPoint | undefined {
  const { width, height } = image
  const { r, w, h, ink } = mask
  const edge: number[] = []
  let seen = 0,
    stride = 1
  eachEdge(image, mask, (_x, _y, i) => {
    if (read(image, i + 3) < 96 || seen++ % stride) return
    edge.push(i)
    if (edge.length === limit * 2) {
      for (let j = 0; j < limit; j++) edge[j] = edge[j * 2]
      edge.length = limit
      stride *= 2
    }
  })
  if (!edge.length) return
  const anchor = stroke.points[0]
  const x0 = -mask.x,
    y0 = -mask.y,
    x1 = width - mask.x - w,
    y1 = height - mask.y - h
  const gap = Math.ceil(2 * r) + 3
  const excluded = (Array.isArray(avoid) ? avoid : avoid ? [avoid] : []).map((p) => ({
    x: (p.x - anchor.x) * width,
    y: (p.y - anchor.y) * height,
    clearance: local && 'r' in p && typeof p.r === 'number' ? r + p.r * width : Math.max(3, r),
  }))
  const high = [0, 0, 0],
    low = [255, 255, 255]
  for (const i of edge)
    for (let c = 0; c < 3; c++) {
      low[c] = Math.min(low[c], read(image, i + c))
      high[c] = Math.max(high[c], read(image, i + c))
    }
  const probes: number[] = []
  // A closed selection can have a large interior far from all path vertices.
  // Inspect it too, especially when choosing among flat, similar borders.
  if (stroke.lasso)
    for (let v = 1; v < 10; v++)
      for (let u = 1; u < 10; u++) {
        const x = mask.x + Math.floor((w * u) / 10),
          y = mask.y + Math.floor((h * v) / 10)
        if (marked(mask, x, y)) probes.push(4 * (x + y * width))
      }
  for (let n = 0; n < stroke.points.length; n += Math.ceil(stroke.points.length / 24)) {
    const p = stroke.points[n]
    const x = Math.min(width - 1, Math.floor(p.x * width)),
      y = Math.min(height - 1, Math.floor(p.y * height))
    for (const [u, v] of [
      [x, y],
      [x + Math.round(r * 0.6), y],
      [x - Math.round(r * 0.6), y],
      [x, y + Math.round(r * 0.6)],
      [x, y - Math.round(r * 0.6)],
    ])
      if (marked(mask, u, v)) probes.push(4 * (u + v * width))
  }
  const tried = new Set<number>()
  const choices: Candidate[] = []
  function test(shiftX: number, shiftY: number) {
    const dx = Math.round(shiftX),
      dy = Math.round(shiftY)
    if (local && dx * dx + dy * dy > local.range ** 2) return
    if (dx < x0 || dx > x1 || dy < y0 || dy > y1 || dx * dx + dy * dy < (2 * r + 1) ** 2) return
    if (excluded.some((p) => Math.hypot(dx - p.x, dy - p.y) < p.clearance)) return
    const key = dy * width * 2 + dx
    if (tried.has(key)) return
    tried.add(key)
    const shift = 4 * (dy * width + dx)
    let odd = 0
    for (const i of probes) {
      const k = i + shift
      if (read(image, k + 3) < 128 || marked(mask, (k / 4) % width, Math.floor(k / 4 / width))) return
      // Reject a donor with an unrelated object in its middle even when
      // the border appears to be a perfect match for a plain wall.
      for (let c = 0; c < 3; c++) {
        const t = read(image, k + c)
        odd += Math.max(0, low[c] - t - 12, t - high[c] - 12) ** 2
      }
    }
    let a = 0,
      b = 0,
      c = 0,
      energy = 0
    for (const i of edge) {
      const k = i + shift
      if (read(image, k + 3) < 96 || marked(mask, (k / 4) % width, Math.floor(k / 4 / width))) return
      const dr = read(image, i) - read(image, k),
        dg = read(image, i + 1) - read(image, k + 1),
        db = read(image, i + 2) - read(image, k + 2)
      a += dr
      b += dg
      c += db
      energy += dr * dr + dg * dg + db * db
    }
    const bias = (a * a + b * b + c * c) / edge.length ** 2
    const score =
      energy / edge.length -
      0.92 * bias +
      odd / Math.max(probes.length, 1) +
      (0.34 * Math.hypot(dx, dy)) / gap
    choices.push({ dx, dy, score })
  }
  // Axis-aligned candidates are particularly useful around posts and wires.
  for (const sign of [-1, 1]) {
    for (const d of [gap, w + 1, 2 * w + 1]) test(d * sign, 0)
    for (const d of [gap, h + 1, 2 * h + 1]) test(0, d * sign)
    test(sign < 0 ? x0 : x1, 0)
    test(0, sign < 0 ? y0 : y1)
    for (let d = -2; d <= 16; d++) {
      test((gap + d) * sign, 0)
      test(0, (gap + d) * sign)
    }
  }
  for (const scale of [1, 1.35, 2, 3, 5, 8]) {
    for (let n = 0; n < 32; n++) {
      const a = (n * Math.PI) / 16
      test(gap * scale * Math.cos(a), gap * scale * Math.sin(a))
    }
  }
  const compare = (a: Candidate, b: Candidate) => a.score - b.score
  for (let step = Math.max(1, Math.round(gap / 5)); step >= 1; step = Math.floor(step / 2)) {
    for (const { dx, dy } of choices.sort(compare).slice(0, 4))
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) test(dx + step * i, dy + step * j)
  }
  // Final exact check covers thin diagonal paths and transparent cutouts
  // between the sparse probes. A failed search falls back to interpolation.
  let best: HealingPoint | undefined, cost = Infinity
  candidates: for (const { dx, dy, score } of choices.sort(compare).slice(0, 16)) {
    for (let y = 0, k = 0; y < h; y++) {
      const start = (mask.y + y + dy) * width + mask.x + dx
      for (let x = 0; x < w; x++, k++) {
        if (!ink[k]) continue
        if (!read(image, (start + x) * 4 + 3) || marked(mask, mask.x + x + dx, mask.y + y + dy)) continue candidates
      }
    }
    const total = score + (local?.penalty(dx, dy) ?? 0)
    if (total >= cost) continue
    cost = total
    const x = anchor.x + dx / width,
      y = anchor.y + dy / height
    best = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) }
    if (!local) break
  }
  return best
}
