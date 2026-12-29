import { imageReader } from '../masks/backgroundImage.ts'
import type { BackgroundEdit } from '../masks/backdrop.ts'
import type { Raster } from '../masks/raster.ts'
import { fractional, plateReader, type GuardPlate, type ReadAlpha } from './coverage.ts'
import { unit } from './mask.ts'
import { lineProbe } from './lines.ts'

type Fill = (x: number, y: number, out: Float64Array, local?: number) => boolean

// Four bidirectional rays on the matte grid. Signed steps identify the closest
// visible background along each ray; 0 means there is no reliable donor.
const axes = [
  [1, 0],
  [0, 1],
  [1, 1],
  [-1, 1],
] as const
const lookup = new WeakMap<Uint8Array, Int16Array[]>()
function directions(mask: Uint8Array, w: number, h: number) {
  const previous = lookup.get(mask)
  if (previous) return previous
  const result = axes.map(([dx, dy]) => {
    const d = new Int16Array(w * h)
    const step = dx + w * dy
    const n = d.length
    for (let i = 0; i < n; i++) {
      if (mask[i] <= 5) continue
      const before = i - step
      if (before < 0 || (i % w) - dx < 0 || (i % w) - dx >= w) continue
      if (mask[before] <= 5) d[i] = -1
      else if (d[before] < 0) d[i] = d[before] - 1
    }
    for (let i = n - 1; i >= 0; i--) {
      if (mask[i] <= 5) continue
      const after = i + step
      if (after >= n || (i % w) + dx < 0 || (i % w) + dx >= w) continue
      const distance = mask[after] <= 5 ? 1 : d[after] > 0 ? d[after] + 1 : 0
      if (distance && (!d[i] || distance < -d[i])) d[i] = distance
    }
    return d
  })
  lookup.set(mask, result)
  return result
}

function rgb(s: string) {
  const value = parseInt(s.slice(1), 16)
  return [value >> 16, (value >> 8) & 255, value & 255]
}

// The backdrop engine already knows the colour behind every person for these
// modes. Reuse the same placement convention, even under a scaled image.
function known(width: number, height: number, bg: BackgroundEdit): Fill | undefined {
  if (bg.mode === 'blur' || bg.mode === 'transparent') return
  const first = rgb(bg.color),
    second = rgb(bg.second)
  if (bg.mode === 'image' && bg.image) {
    const read = imageReader(bg.image, bg, width, height, first)
    return (x, y, out) => {
      read(Math.round(x), Math.round(y), out)
      return true
    }
  }
  const angle = (bg.angle * Math.PI) / 180
  const dx = bg.angle % 180 ? -Math.sin(angle) : 0
  const dy = Math.abs(bg.angle) === 90 ? 0 : Math.cos(angle)
  const length = Math.abs(dx) * (width - 1) + Math.abs(dy) * (height - 1) || 1
  return (x, y, out) => {
    const t =
      bg.mode === 'gradient'
        ? unit(0.5 + ((x - (width - 1) / 2) * dx + (y - (height - 1) / 2) * dy) / length)
        : 0
    for (let k = 0; k < 3; k++) out[k] = first[k] + (second[k] - first[k]) * t
    return true
  }
}

// Continue a line across the strip revealed by a narrower contour. Score
// candidate paths by distance, colour drift along the ray and consistent
// transverse contrast. All probes read the untouched plate, never a previous
// fill, so traversal order cannot turn an artefact into a new source.
export function revealBackground(
  input: GuardPlate,
  map: Raster,
  mask: Uint8Array,
  alpha: ReadAlpha,
  bg?: BackgroundEdit,
  reuse = false,
): Fill {
  const { width, height } = input
  const data = plateReader(input)
  const plate = bg && known(width, height, bg)
  if (plate) return plate
  const { w, h } = map
  const sx = width / w,
    sy = height / h
  const step = Math.max(2, Math.min(12, Math.round(Math.min(width, height) / 180)))
  let rays: Int16Array[] | undefined
  function index(x: number, y: number) {
    if (x < 0 || x >= width || y < 0 || y >= height) return -1
    const i = (x + y * width) * 4
    return data(i + 3) === 255 && alpha(x, y) <= 0.03 ? i : -1
  }
  const lum = (i: number) => (data(i) * 3 + data(i + 1) * 6 + data(i + 2)) * 0.1
  const columns = fractional(input) ? new Float64Array(3 * width) : undefined
  const rows = fractional(input) ? new Float64Array(3 * height) : undefined
  const vertical = lineProbe(width, height, step, data, index, true, columns)
  const horizontal = lineProbe(height, width, step, data, index, false, rows)
  const candidate = new Int32Array(4)
  const sign = new Int8Array(4)
  const distance = new Float64Array(4)
  const taps = new Int32Array(5)
  const light = new Float64Array(5)
  // A preview can keep this sampler across slider values.
  // The donor depends on the fixed plate and matte. The blend still uses
  // this frame's displacement, even when it reuses that donor.
  const donors = reuse ? new Map<number, number>() : undefined
  const stride = [0, 1, 2, 3, 4]
  return (x, y, out, local = 0) => {
    const mx = Math.min(w - 1, Math.floor((x + 0.5) / sx))
    const my = Math.min(h - 1, Math.floor((y + 0.5) / sy))
    const m = my * w + mx
    const ix = Math.round(x),
      iy = Math.round(y)
    if (mask[m] <= 5) {
      const i = index(ix, iy)
      if (i >= 0) {
        for (let c = 0; c < 3; c++) out[c] = data(i + c)
        return true
      }
    }
    const v = vertical(ix, iy)
    const row = horizontal(iy, ix)
    if ((v >= 0 || row >= 0) && (v < 0 || row < 0 || v === row)) {
      if (columns && rows) {
        const means = v >= 0 ? columns : rows
        const start = 3 * (v >= 0 ? ix : iy)
        for (let c = 0; c < 3; c++) out[c] = means[start + c]
        return true
      }
      const colour = Math.max(v, row)
      out[0] = colour >> 16
      out[1] = (colour >> 8) & 255
      out[2] = colour & 255
      return true
    }
    if (local === 1) return true
    const key = donors && x === ix && y === iy ? iy * width + ix : -1
    const cached = key >= 0 ? donors?.get(key) : undefined
    if (cached !== undefined) {
      for (let k = 0; k < 3; k++) out[k] = data(cached + k) * (1 - local) + out[k] * local
      return true
    }
    rays ??= directions(mask, w, h)
    candidate.fill(-1)
    let near = Infinity
    for (let j = 0; j < axes.length; j++) {
      const [dx, dy] = axes[j]
      let delta = rays[j][m]
      if (!delta) {
        if (mask[m] > 5) continue
        // Refinement can put a true silhouette just inside a coarse cell
        // labelled background. Such a cell has no precomputed ray.
        const left = index(Math.round(x - dx * sx), Math.round(y - dy * sy))
        const right = index(Math.round(x + dx * sx), Math.round(y + dy * sy))
        if (left < 0 && right < 0) continue
        delta = left >= 0 ? -1 : 1
      }
      sign[j] = Math.sign(delta)
      for (let n = 0; n <= 2; n++) {
        const steps = delta + sign[j] * n
        // The search happens on the matte, but sample the full-resolution
        // image at the pixel's own phase within that cell. Snapping an entire
        // 24 × 16 cell to its centre produces stripes on a textured curtain.
        const xx = Math.round(x + dx * steps * sx)
        const yy = Math.round(y + dy * steps * sy)
        const donor = index(xx, yy)
        if (donor < 0) continue
        candidate[j] = donor
        const d = Math.hypot(xx - x, yy - y)
        distance[j] = d
        near = Math.min(d, near)
        break
      }
    }
    if (!Number.isFinite(near)) return false
    let best = Infinity,
      selected = -1
    for (let j = 0; j < 4; j++) {
      const c = candidate[j]
      const distant = distance[j] > near * 2.4 + step * 3
      if (c < 0 || (distant && (j > 1 || distance[j] > Math.min(width, height) * 0.19))) continue
      const [dx, dy] = axes[j]
      const s = step * sign[j]
      const px = (c / 4) % width,
        py = (c / 4 / width) | 0
      const rx = step * dy,
        ry = -step * dx
      let n = 0,
        bright = 0,
        dark = 0,
        contrast = 0
      let center = 0
      for (const k of stride) {
        const u = px + k * s * dx,
          v = py + k * s * dy
        const p = k ? index(u, v) : c
        if (p < 0) break
        const l = lum(p)
        if (!k) center = l
        let z = n++
        while (z > 0 && light[z - 1] > l) {
          light[z] = light[z - 1]
          taps[z] = taps[z - 1]
          z--
        }
        light[z] = l
        taps[z] = p
        const a = index(u + rx, v + ry),
          b = index(u - rx, v - ry)
        if (a < 0 || b < 0) continue
        const diff1 = lum(a) - l,
          diff2 = lum(b) - l
        if (diff1 * diff2 <= 0) continue
        const d = Math.min(Math.abs(diff1), Math.abs(diff2))
        if (d < 10) continue
        if (diff1 > 0) bright++
        else dark++
        contrast += d
      }
      if (!n) continue
      const donor = taps[(n - 1) >> 1]
      const central = light[(n - 1) >> 1]
      // Ignore up to two samples spoiled by a crossing rail or a nearby
      // pattern when the majority agrees with the nearest visible colour.
      const drift =
        n < 3
          ? 6
          : n < 5
            ? light[n - 1] - light[0]
            : Math.min(light[2] - light[0], light[3] - light[1], light[4] - light[2])
      // A true crossing survives several steps, including both flanks.
      // A chance hit on a tangential rail does not.
      const line =
        Math.max(bright, dark) >= 3 && n >= 4 ? unit(contrast / (n * 55)) * unit(1 - drift / 35) : 0
      if (distant && (line < 0.86 || n < 5)) continue
      const path = distant ? near * 2 + Math.sqrt(distance[j] * step) : distance[j]
      let cost = (path + step) * (1 + Math.min(2, drift / 40)) * (1 - 0.94 * line)
      if (n < 3) cost *= 2.25
      if (j >= 2) cost *= 1.38
      if (Math.abs(center - central) > 32) cost *= 1.22
      if (cost < best) {
        best = cost
        selected = Math.abs(center - central) < 14 ? c : donor
      }
    }
    if (selected < 0) return false
    if (donors && key >= 0 && donors.size < 65536) donors.set(key, selected)
    for (let k = 0; k < 3; k++) out[k] = data(selected + k) * (1 - local) + out[k] * local
    return true
  }
}
