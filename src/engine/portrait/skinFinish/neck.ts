import { copyPortrait, type PortraitImage } from '../pixels.ts'
import type { Point, Skin } from '../types.ts'
import { brightness, clamp, fade, luma, SKIN, type Area } from './area.ts'
import { blur } from './grid.ts'
import { jawFrame, type JawFrame } from './jaw.ts'
import { softenChin } from './underChin.ts'

// Estimate the illumination and chroma of this person's skin. Use the
// protected facial mask, not the collar or a colour chosen for all faces.
function plausible(y: number, u: number, v: number) {
  return (
    y > 19 &&
    y < 242 &&
    u > -8 &&
    v > -14 &&
    u + v > 5 &&
    u < 105 &&
    v < 89 &&
    u + v < 147 &&
    u < 0.68 * y + 16
  )
}

function reference(image: PortraitImage, area: Area) {
  const { width, data } = image
  const stride = Math.max(1, Math.round(area.size / 80))
  const light: number[] = [],
    red: number[] = [],
    yellow: number[] = []
  for (let y = 0; y < area.h; y += stride)
    for (let x = 0; x < area.w; x += stride) {
      if (area.mask[y * area.w + x] !== SKIN) continue
      const i = ((area.top + y) * width + area.left + x) * 4
      if (data[i + 3] !== 255) continue
      const Y = luma(data[i], data[i + 1], data[i + 2]),
        u = data[i] - data[i + 1],
        v = data[i + 1] - data[i + 2]
      if (!plausible(Y, u, v)) continue
      light.push(Y)
      red.push(u / (Y + 36))
      yellow.push(v / (Y + 36))
    }
  if (light.length < Math.max(48, (0.085 * area.size ** 2) / stride ** 2)) return
  const median = (arr: number[]) => arr.sort((a, b) => a - b)[arr.length >> 1]
  const mid = median(light),
    r = median(red),
    b = median(yellow)
  if (r + b < 0.048 || r + b > 0.83) return
  function weight(Y: number, u: number, v: number) {
    if (!plausible(Y, u, v)) return 0
    const norm = 1 / (Y + 36)
    const error = (u * norm - r) ** 2 + (v * norm - b) ** 2
    return (
      fade((0.073 - error) / 0.055) *
      fade((Y - mid * 0.29) / (mid * 0.21)) *
      fade((Math.min(237, mid * 1.5 + 10) - Y) / 22)
    )
  }
  return { mid, weight }
}

type Tone = NonNullable<ReturnType<typeof reference>>

// Unroll a small strip following the measured jaw arc. A long break in
// plausible skin ends that column, preventing a jump across a scarf or hair.
function strip(input: PortraitImage, frame: JawFrame, tone: Tone) {
  const { width, height, data } = input
  const scale = Math.min(480, Math.round(frame.size))
  const half = Math.floor(frame.half * scale),
    w = 2 * half + 1,
    h = Math.ceil(scale * 0.48)
  const guide = new Float32Array(w * h * 4),
    scratch = new Float32Array(guide.length)
  // A single jump across a hard collar, a necklace or a mole can survive
  // ordinary colour gating. Count breaks before blurring, along each column.
  const breaks = new Uint16Array(w * h)
  const threshold = Math.max(20, 0.17 * tone.mid)
  // Isolated high-ISO grain must not punch vertical holes in a continuous
  // crease. Confirm a large jump using neighbouring samples along the face.
  function sharp(a: number, b: number) {
    const diff = brightness(data, a) - brightness(data, b)
    if (Math.abs(diff) <= threshold) return false
    let sum = diff
    for (let k = -2; k <= 2; k++) {
      if (!k) continue
      const dx = Math.round(frame.axis.x * k),
        dy = Math.round(frame.axis.y * k)
      const j = (dx + dy * width) * 4
      const ax = ((a / 4) % width) + dx,
        bx = ((b / 4) % width) + dx
      if (
        ax < 0 ||
        ax >= width ||
        bx < 0 ||
        bx >= width ||
        data[a + j + 3] !== 255 ||
        data[b + j + 3] !== 255
      )
        return true
      sum += brightness(data, a + j) - brightness(data, b + j)
    }
    return Math.abs(sum) > 4.6 * threshold
  }
  const maxGap = Math.max(2, Math.round(scale * 0.031))
  for (let x = 0; x < w; x++) {
    const u = (x - half) / scale,
      jaw = frame.jaw(u)
    let gap = 0,
      edges = 0,
      previous = -1
    for (let y = 0; y < h; y++) {
      const px = frame.X(u, jaw + y / scale),
        py = frame.Y(u, jaw + y / scale)
      if (px < 0 || py < 0 || px >= width - 1 || py >= height - 1 || frame.protectedAt(px, py)) break
      if (++gap > maxGap) break
      const ix = Math.floor(px),
        iy = Math.floor(py)
      const i = 4 * (iy * width + ix),
        j = i + width * 4
      const raw = 4 * (Math.round(py) * width + Math.round(px))
      if (data[raw + 3] !== 255 || (previous >= 0 && sharp(raw, previous))) edges++
      previous = data[raw + 3] === 255 ? raw : -1
      breaks[y * w + x] = edges
      if (data[i + 3] !== 255 || data[i + 7] !== 255 || data[j + 3] !== 255 || data[j + 7] !== 255) continue
      const a = px - ix,
        b = py - iy
      const channel = (k: number) =>
        ((1 - a) * data[i + k] + a * data[i + 4 + k]) * (1 - b) +
        ((1 - a) * data[j + k] + a * data[j + 4 + k]) * b
      const r = channel(0),
        g = channel(1),
        blue = channel(2)
      const Y = luma(r, g, blue),
        R = r - g,
        B = g - blue
      const confidence = tone.weight(Y, R, B)
      if (confidence < 0.2) continue
      gap = 0
      const p = (y * w + x) * 4
      guide[p] = Y * confidence
      guide[p + 1] = R * confidence
      guide[p + 2] = B * confidence
      guide[p + 3] = confidence
    }
  }
  blur(guide, scratch, w, h, Math.max(1, Math.round(scale * 0.005)))
  for (let p = 0; p < guide.length; p += 4) {
    const mass = guide[p + 3]
    if (!mass) continue
    for (let k = 0; k < 3; k++) guide[p + k] /= mass
  }
  scratch.fill(0)
  return { guide, field: scratch, breaks, w, h, scale, half }
}
type Strip = ReturnType<typeof strip>

// Compare two flanks along the face's vertical axis. A main jaw shadow
// close to the arc, a monotone lighting gradient, or a single edge has no
// qualifying pair of brighter flanks. Store corrections, never blurred skin.
function folds(band: Strip, tone: Tone, jaw: number, lines: number) {
  const { guide, field, scale, w, h, half } = band
  const maxLift = Math.min(32, tone.mid * 0.25 + 5)
  // A low chin landmark can place the primary jaw shadow inside the
  // correction strip. Require a separate earlier shadow and a recovery
  // in brightness before attenuating a second valley near the jaw.
  const shadow = new Float32Array(w).fill(Infinity)
  const shadowRow = new Uint16Array(w)
  for (let x = 0; x < w; x++)
    for (let y = 0; y < Math.round(scale * 0.045); y++) {
      const p = 4 * (y * w + x),
        q = p + w * 4
      const value = (guide[p] + guide[q]) * 0.5
      if (guide[p + 3] > 0.55 && guide[q + 3] > 0.55 && value < shadow[x]) {
        shadow[x] = value
        shadowRow[x] = y
      }
    }
  function valley(p: number, radius: number, amount: number) {
    if (amount <= 0 || radius < 2) return
    const a = p - 4 * w * radius,
      b = p + 4 * w * radius
    if (a < 0 || b >= guide.length || band.breaks[a >> 2] !== band.breaks[b >> 2]) return
    const confidence = fade((Math.min(guide[a + 3], guide[b + 3], guide[p + 3]) - 0.62) / 0.33)
    const gap = Math.min(guide[a], guide[b]) - guide[p]
    if (!confidence || gap < 2 || gap > tone.mid * 0.56) return
    const gain = amount * confidence
    const value = gain * Math.min(maxLift, (gap - 1.6) * 0.82)
    if (value <= field[p]) return
    field[p] = value
    // Only a small correction of the two skin colour axes, tied to lift.
    for (let k = 1; k <= 2; k++) {
      const delta = (guide[a + k] + guide[b + k]) * 0.5 - guide[p + k]
      field[p + k] = Math.max(-value * 0.3, Math.min(value * 0.3, delta * gain * 0.38))
    }
  }
  const close = Math.max(2, Math.round(scale * 0.021))
  const medium = Math.max(3, Math.round(scale * 0.035))
  for (let y = 1; y < h - 1; y++) {
    const d = y / scale
    const under = jaw * fade((d - 0.046) / 0.035) * fade((0.225 - d) / 0.065)
    const narrow = lines * fade((d - 0.115) / 0.055) * fade((0.45 - d) / 0.08)
    if (!(under || narrow)) continue
    for (let x = 1; x < w - 1; x++) {
      const p = (y * w + x) * 4
      if (guide[p + 3] < 0.62) continue
      const taper = fade((half - Math.abs(x - half)) / (0.08 * scale))
      const radius = Math.min(Math.round(0.053 * scale), Math.floor((y - 0.024 * scale) * 0.84))
      const recovered = fade((guide[p - radius * w * 4] - shadow[x] - 2) / Math.max(4, tone.mid * 0.045))
      if (under) {
        // The widest pair can land on the main jaw shadow when folds are
        // close together. Only count a narrower pair after a real recovery
        // from that shadow. Keep the best estimate instead of adding lifts.
        for (const r of [radius, medium, close]) {
          if (r > radius || y - r <= shadowRow[x] + 0.008 * scale) continue
          const rise = guide[p - r * w * 4] - shadow[x]
          valley(p, r, under * taper * fade((rise - 2) / Math.max(4, tone.mid * 0.045)))
        }
      }
      valley(
        p,
        Math.max(2, Math.round(scale * 0.024)),
        narrow * taper * Math.max(recovered, fade((d - 0.14) / 0.08)),
      )
    }
  }
  // Require a ridge to continue on both sides. Slight vertical drift lets a
  // neck crease cross the jaw-aligned strip. Reject isolated moles and noise.
  const step = Math.max(2, Math.round(scale * 0.022)),
    slack = Math.max(1, Math.ceil(step * 0.7))
  function peak(x: number, y: number, radius: number) {
    let value = 0
    for (let i = Math.max(0, y - radius); i <= Math.min(h - 1, y + radius); i++)
      value = Math.max(value, field[(i * w + x) * 4])
    return value
  }
  let any = false
  for (let y = 0; y < h; y++)
    for (let x = 2 * step; x < w - 2 * step; x++) {
      const p = (y * w + x) * 4
      if (field[p] < 0.45) continue
      const flanks = Math.min(peak(x - step, y, slack), peak(x + step, y, slack))
      if (!flanks) continue
      const outer = Math.min(peak(x - 2 * step, y, 2 * slack), peak(x + 2 * step, y, 2 * slack))
      field[p + 3] =
        fade(flanks / Math.max(0.9, field[p] * 0.56)) * fade(outer / Math.max(0.7, field[p] * 0.3))
      any ||= field[p] * field[p + 3] > 0.45
    }
  if (!any) {
    field.fill(0)
    return false
  }
  for (let p = 0; p < field.length; p += 4) {
    for (let k = 0; k < 3; k++) field[p + k] *= field[p + 3]
    field[p + 3] = 0
  }
  return true
}

export function retouchNeck(
  input: PortraitImage,
  output: PortraitImage,
  area: Area,
  face: { points: Point[]; params: Partial<Skin> },
  faces: { points: Point[] }[],
) {
  const jaw = clamp((face.params.jawContour || 0) / 100),
    chin = clamp((face.params.doubleChin || 0) / 100),
    lines = clamp((face.params.neckLines || 0) / 100)
  if (!jaw && !lines && !chin) return output
  const frame = jawFrame(input, area, face.points, faces)
  if (!frame) return output
  const tone = reference(input, area)
  if (!tone) return output
  const band = strip(input, frame, tone)
  const found = (jaw || lines) && folds(band, tone, jaw, lines)
  if (!softenChin(band, tone.mid, chin) && !found) return output
  const { axis, down, cx, cy, size } = frame
  const { field, guide, scale, w, h, half } = band
  const { data, width } = input
  for (let y = frame.top; y < frame.bottom; y++)
    for (let x = frame.left; x < frame.right; x++) {
      const u = ((x - cx) * axis.x + (y - cy) * axis.y) / size
      const gx = half + u * scale
      if (gx < 0 || gx >= w - 1) continue
      const depth = ((x - cx) * down.x + (y - cy) * down.y) / size - frame.jaw(u)
      const gy = depth * scale
      if (gy < 0 || gy >= h - 1 || frame.protectedAt(x, y)) continue
      const ix = Math.floor(gx),
        iy = Math.floor(gy),
        a = gx - ix,
        b = gy - iy
      const p = (iy * w + ix) * 4,
        q = p + w * 4
      const sample = (values: Float32Array, k: number) =>
        ((1 - a) * values[p + k] + a * values[p + 4 + k]) * (1 - b) +
        ((1 - a) * values[q + k] + a * values[q + 4 + k]) * b
      let lift = sample(field, 0)
      if (lift < 0.4) continue
      const i = (y * width + x) * 4
      if (data[i + 3] !== 255) continue
      const r = data[i],
        g = data[i + 1],
        blue = data[i + 2]
      const Y = luma(r, g, blue)
      const residual = sample(guide, 0) - Y
      let safe = tone.weight(Y, r - g, g - blue) * fade((32 - Math.abs(residual)) / 18)
      // On a verified double fold, an unsharp mask can turn the very centre
      // into a dark single-pixel line. Inspect chroma against the same local
      // skin, without relaxing the limits for ordinary neck lines.
      const paired = chin && sample(field, 3)
      if (paired && residual > 0 && plausible(Y, r - g, g - blue)) {
        const colour = Math.hypot(r - g - sample(guide, 1), g - blue - sample(guide, 2))
        const weight =
          fade((26 - colour) / 14) * fade((54 - residual) / 16) * fade((Y / tone.mid - 0.36) / 0.13)
        safe = Math.max(safe, weight * fade(paired / 0.28))
        lift = Math.min(lift + residual * 0.67 * paired * weight, Math.max(lift, 0.32 * tone.mid * chin))
      }
      if (safe * lift < 0.4) continue
      const du = sample(field, 1),
        dv = sample(field, 2)
      const dg = lift - 0.299 * du + 0.114 * dv,
        dr = dg + du,
        db = dg - dv
      const gain = Math.min(safe, (255 - r) / dr, (255 - g) / dg, (255 - blue) / db)
      if (gain * Math.max(dr, dg, db) < 0.5) continue
      if (output === input) {
        output = copyPortrait(input)
      }
      output.data[i] += gain * dr
      output.data[i + 1] += gain * dg
      output.data[i + 2] += gain * db
    }
  return output
}
