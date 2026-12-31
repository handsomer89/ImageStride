import type { Spot } from '../../core/model.ts'
import { brushMask, eachEdge, type BrushMask } from './mask.ts'
import { heal, read, type HealingImage } from './pixels.ts'
import { nearest, replayStroke } from './replay.ts'
import { findHealingSource } from './search.ts'
import type { HealingStroke } from './stroke.ts'

function dab(image: HealingImage, { x, y, r, source, tight }: Spot): HealingStroke {
  return {
    mode: 'remove', points: [{ x, y }], source,
    radius: r * image.width / Math.min(image.width, image.height), opacity: 1, feather: tight ? 0.11 : 0.3,
  }
}

type DonorGuard = { filter?: (rgb: Float32Array) => void }

// The general patch search matches borders. Check the *inside* of its finalists
// too: a smooth donor can win a least-squares edge match on grainy skin, and
// another mole can fit between the five probes. Measure local contrast in
// display units without rounding the RGB16 samples.
function judge(image: HealingImage, mask: BrushMask, guard?: DonorGuard) {
  const { width, height } = image
  const { x, y, w, h, ink } = mask
  const mean = [0, 0, 0]
  const edge: number[] = []
  let n = 0, sum = 0, texture = 0
  eachEdge(image, mask, (u, v, i) => {
    edge.push(i)
    if (read(image, i + 3) < 128) return
    const a = u - x - (w - 1) / 2, b = v - y - (h - 1) / 2
    const j = i + 4 * (Math.abs(a) > Math.abs(b) ? Math.sign(a) : Math.sign(b) * width)
    if (!u || !v || u >= width - 1 || v >= height - 1 || read(image, j + 3) < 128) return
    for (let c = 0; c < 3; c++) {
      const level = read(image, i + c)
      mean[c] += level
      sum += level * level
      texture += Math.abs(level - read(image, j + c))
    }
    n++
  })
  if (n < 4) return
  for (let c = 0; c < 3; c++) mean[c] /= n
  texture /= 3 * n
  const spread = Math.sqrt(Math.max(0, (sum / n - mean.reduce((s, a) => s + a * a, 0)) / 3))
  const tolerance = Math.min(85, 25 + 3.5 * spread)
  return (dx: number, dy: number) => {
    if (x + dx < 0 || y + dy < 0 || x + w + dx > width || y + h + dy > height) return Infinity
    // A sharp feature is transferable only if it meets the same feature
    // on the target rim. Also check the outer donor ring used by the field.
    const shift = (dx + dy * width) * 4
    let worst = 0, extent = 0
    for (const i of edge) {
      if (read(image, i + shift + 3) < 250) return Infinity
      for (let c = 0; c < 3; c++) {
        const level = read(image, i + shift + c)
        worst = Math.max(worst, Math.abs(level - read(image, i + c)))
        extent = Math.max(extent, Math.abs(level - mean[c]))
      }
    }
    const aligned = spread > 24 && worst < 25
    if (!aligned && extent > tolerance) return Infinity
    // During replay only, measure the selected donor at the actual pixel
    // depth. A small mark can be invisible in the working preview.
    const checkPeaks = spread < 24 ? guard : undefined
    let dark = 255, bright = 0, sumLight = 0, sumSq = 0
    let count = 0, contrast = 0, diff = 0
    for (let v = 0, k = 0; v < h; v++) {
      let i = 4 * ((y + dy + v) * width + x + dx)
      for (let u = 0; u < w; u++, k++, i += 4) {
        if (!ink[k]) continue
        if (read(image, i + 3) < 250) return Infinity
        let light = 0
        const j = i + (u + 1 < w ? 4 : -4)
        const k2 = i + (v + 1 < h ? 4 : -4) * width
        for (let c = 0; c < 3; c++) {
          const level = read(image, i + c)
          const d = level - mean[c]
          if (Math.abs(d) > (aligned ? extent + 15 : tolerance)) return Infinity
          contrast += (Math.abs(level - read(image, j + c)) + Math.abs(level - read(image, k2 + c))) / 2
          diff += d * d
          if (checkPeaks) light += level * (c === 1 ? 0.5 : 0.25)
        }
        if (checkPeaks) {
          dark = Math.min(dark, light)
          bright = Math.max(bright, light)
          sumLight += light
          sumSq += light * light
        }
        count++
      }
    }
    if (!count) return Infinity
    contrast /= 3 * count
    const distance = Math.sqrt(diff / (3 * count))
    if (distance > spread + 22 || (!aligned && contrast > 2.5 * texture + 6)) return Infinity
    if (checkPeaks) {
      // Keep the ordinary grain and the RGB differences. Only suppress the
      // anomalous tail, with a soft onset as lighting changes. Larger dabs
      // naturally contain more extremes. Leave high-contrast edges alone.
      const avg = sumLight / count
      const variance = Math.max(0, sumSq / count - avg * avg)
      const threshold = Math.max(30, Math.sqrt(Math.max(9, 2 * Math.log(count)) * variance))
      const strength = (peak: number) => Math.min(0.85, Math.max(0, (peak - threshold + 4) / 6))
      const light = strength(bright - avg), shadow = strength(avg - dark)
      if (light || shadow) checkPeaks.filter = rgb => {
        const delta = (rgb[0] + 2 * rgb[1] + rgb[2]) / 4 - avg
        const tail = Math.min(1, Math.max(0, 2 * Math.abs(delta) / threshold - 1))
        const adjust = delta * (delta > 0 ? light : shadow) * tail
        for (let c = 0; c < 3; c++) rgb[c] -= adjust
      }
    }
    return 8 * (contrast - texture) ** 2 + 1.5 * (distance - spread) ** 2
  }
}

// When a small, isolated mark sits in a much larger brush, stop at the
// surrounding skin instead of erasing a hair or borrowing the collar colour.
// Keep the full brush on low contrast, ambiguous or clipped marks.
function refine(image: HealingImage, spot: Spot): Spot {
  const { width, height } = image
  const x = spot.x * width - 0.5, y = spot.y * height - 0.5, r = spot.r * width
  if (r < 3 || x < r || y < r || x + r >= width - 1 || y + r >= height - 1) return spot
  const light = (angle: number, d: number) => {
    const i = (Math.round(y + Math.sin(angle) * d) * width + Math.round(x + Math.cos(angle) * d)) * 4
    return read(image, i + 3) < 128 ? NaN : (read(image, i) + 2 * read(image, i + 1) + read(image, i + 2)) / 4
  }
  const angles = Array.from({ length: 24 }, (_, i) => i * Math.PI / 12)
  const rim = angles.map(a => light(a, r)).sort((a, b) => a - b)
  const center = light(0, 0), bg = rim[12], delta = center - bg
  if (!rim.every(Number.isFinite) || !Number.isFinite(center) || Math.abs(delta) < Math.max(24, 2 * (rim[17] - rim[6]))) return spot
  const ends = angles.map(a => {
    for (let d = 1; d < r; d += 0.5)
      if ((light(a, d) - bg) / delta < 0.35) return d
    return r
  }).sort((a, b) => a - b)
  // A broad mark would still show through the ordinary feather. The
  // median detects that case without reacting to one isolated hair.
  if (ends[12] > 0.75 * r) return { ...spot, tight: true }
  const radius = Math.max(ends[21] * 1.25, 0.45 * r)
  return radius < r ? { ...spot, r: radius / width } : spot
}

export function chooseSpot(image: HealingImage, spot: Spot, previous: Spot[] = []): Spot {
  spot = refine(image, spot)
  const stroke = dab(image, spot)
  const mask = brushMask(image, stroke)
  const penalty = judge(image, mask)
  const avoid = previous.flatMap(p => p.source ? [p, { ...p.source, r: p.r }] : [p])
  const source = penalty && findHealingSource(image, stroke, avoid, mask, { range: 4 * mask.r + 6, penalty })
  return { ...spot, source: source ?? null }
}

// Read only the local neighbourhood of the current uncropped workspace.
// Persist the translation once, never a resized patch or an extra frame.
export function planSpot(
  canvas: HTMLCanvasElement, spot: Spot, previous: Spot[],
  preview?: (patch: ImageData, x: number, y: number) => void,
): Spot {
  const { width, height } = canvas
  const r = spot.r * width
  const reach = Math.ceil(5 * r + 10)
  const x = Math.max(0, Math.floor(spot.x * width) - reach)
  const y = Math.max(0, Math.floor(spot.y * height) - reach)
  const w = Math.min(width, Math.ceil(spot.x * width) + reach) - x
  const h = Math.min(height, Math.ceil(spot.y * height) + reach) - y
  // Bound the search for oversized brushes. Only the locator is reduced;
  // replay always reads the original pixels under the selected translation.
  let context = canvas.getContext('2d')
  let region: ImageData
  if (r > 32 || !context) {
    const tile = document.createElement('canvas')
    const scale = Math.min(1, 32 / r)
    tile.width = Math.max(1, Math.round(w * scale))
    tile.height = Math.max(1, Math.round(h * scale))
    context = tile.getContext('2d')!
    context.drawImage(canvas, x, y, w, h, 0, 0, tile.width, tile.height)
    region = context.getImageData(0, 0, tile.width, tile.height)
  } else region = context.getImageData(x, y, w, h)
  const local = (p: { x: number; y: number }) => ({ x: (p.x * width - x) / w, y: (p.y * height - y) / h })
  const chosen = chooseSpot(region, { ...local(spot), r: r / w },
    previous.map(p => ({ ...local(p), r: p.r * width / w, source: p.source && local(p.source) })))
  if (preview && w === region.width && h === region.height) {
    replaySpot(region, chosen)
    preview(region, x, y)
  }
  const { source } = chosen
  return {
    ...spot,
    r: chosen.r * w / width,
    ...(chosen.tight && { tight: true }),
    source: source ? { x: (x + source.x * w) / width, y: (y + source.y * h) / height } : null,
  }
}

export function replaySpot(image: HealingImage, spot: Spot) {
  if (spot.source === undefined) return heal(image, spot)
  const stroke = dab(image, spot)
  const mask = brushMask(image, stroke)
  const guard: DonorGuard = {}
  if (spot.source) {
    // A proxy may hide a speck or transparency. Validate the actual donor
    // at this resolution. Never silently search again after a slider edit.
    const dx = nearest((spot.source.x - spot.x) * image.width)
    const dy = nearest((spot.source.y - spot.y) * image.height)
    if (Math.hypot(dx, dy) < 2 * mask.r || !Number.isFinite(judge(image, mask, guard)?.(dx, dy)))
      stroke.source = null
  }
  replayStroke(image, stroke, mask, guard.filter)
}
