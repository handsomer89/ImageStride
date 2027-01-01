import { copyPortrait, type PortraitData, type PortraitImage } from './pixels.ts'
import { finishKeys, skinColourKeys, type Point, type Skin } from './types.ts'
import { separateSkin } from './frequency.ts'
import {
  BROW,
  EYE,
  LID,
  LIP,
  NOSE,
  SKIN,
  TEETH,
  faceContext,
  type Area as Region,
} from './skinFinish/area.ts'
import { softenRelief } from './skinFinish/relief.ts'
import { refineFeatures } from './skinFinish/features.ts'
import { correctColour } from './skinFinish/colour.ts'
import { retouchNeck } from './skinFinish/neck.ts'

// MediaPipe Face Landmarker 的轮廓、眼睑、眉毛及唇缘索引。左右均按画面顺序。
const oval = [10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109]
const ovalOrder = oval.map((_, i) => i)
const eyes = [
  [33, 160, 159, 158, 133, 153, 145, 144],
  [263, 387, 386, 385, 362, 380, 374, 373],
]
const brows = [
  [70, 63, 105, 66, 107, 55, 65, 52, 53, 46],
  [300, 293, 334, 296, 336, 285, 295, 282, 283, 276],
]
const lips = [61, 40, 37, 0, 267, 270, 291, 321, 314, 17, 84, 91]
const mouth = [78, 80, 13, 310, 308, 318, 14, 88]
const lipContour = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146]
const mouthContour = [
  78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95,
]
const nostrils = [98, 5, 327, 326, 2, 97]
const clamp = (v: number) => Math.min(1, Math.max(0, v))
const light = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b
const warm = (r: number, g: number, b: number) =>
  r > 40 && g > 21 && r > g - 4 && g > b - 21 && r - b > 4 && r - b < 147 && r - g < 94

// 扫描线只覆盖脸部外接框。五官外侧留出缓冲，避免皮肤修饰擦掉眼线、眉毛或唇线。
function polygon(region: Region, ids: number[], scale: number, label: number) {
  const { points, w, h, mask } = region
  const vertices = ids.map((i) => points[i])
  if (vertices.some((p) => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))) return
  const cx = vertices.reduce((v, p) => v + p.x, 0) / vertices.length
  const cy = vertices.reduce((v, p) => v + p.y, 0) / vertices.length
  const shape = vertices.map((p) => ({ x: cx + (p.x - cx) * scale, y: cy + (p.y - cy) * scale }))
  const rows = shape.map((p) => p.y)
  const last = Math.min(h, Math.ceil(Math.max(...rows)))
  const xs: number[] = []
  for (let y = Math.max(0, Math.floor(Math.min(...rows))); y < last; y++) {
    xs.length = 0
    const row = y + 0.5
    let a = shape[shape.length - 1]
    for (const b of shape) {
      if (a.y > row !== b.y > row) xs.push(a.x + ((row - a.y) * (b.x - a.x)) / (b.y - a.y))
      a = b
    }
    xs.sort((l, r) => l - r)
    for (let i = 1; i < xs.length; i += 2) {
      const x0 = Math.max(0, Math.ceil(xs[i - 1] - 0.5))
      const x1 = Math.min(w, Math.ceil(xs[i] - 0.5))
      if (x1 > x0) mask.fill(label, y * w + x0, y * w + x1)
    }
  }
}

export function faceBounds(input: Pick<PortraitImage, 'width' | 'height'>, landmarks: Point[]) {
  if (!landmarks || landmarks.length < 468) return null
  const { width, height } = input
  const points = landmarks.map((p) => p && { x: p.x * width, y: p.y * height, visibility: p.visibility })
  const required = [...oval, ...lips, ...eyes.flat(), ...brows.flat(), ...nostrils]
  if (required.some((i) => !Number.isFinite(points[i]?.x) || !Number.isFinite(points[i]?.y))) return null
  const size = Math.hypot(points[454].x - points[234].x, points[454].y - points[234].y)
  if (size < 18 || size > 3 * Math.max(width, height)) return null
  const x = oval.map((i) => points[i].x),
    y = oval.map((i) => points[i].y)
  const left = Math.max(0, Math.floor(Math.min(...x))),
    top = Math.max(0, Math.floor(Math.min(...y)))
  const w = Math.min(width, Math.ceil(Math.max(...x))) - left
  const h = Math.min(height, Math.ceil(Math.max(...y))) - top
  if (w < 8 || h < 8) return null
  for (const p of points) {
    if (!p) continue
    p.x -= left
    p.y -= top
  }
  return { points, left, top, w, h, size }
}

function faceRegion(input: PortraitImage, landmarks: Point[], outline = 0.96): Region | null {
  const bounds = faceBounds(input, landmarks)
  if (!bounds) return null
  const region = { ...bounds, mask: new Uint8Array(bounds.w * bounds.h) }
  polygon(region, oval, outline, SKIN)
  polygon(region, lips, 1.17, 0)
  polygon(region, nostrils, 1.14, 0)
  for (const brow of brows) polygon(region, brow, 1.22, 0)
  for (const eye of eyes) {
    polygon(region, eye, 1.22, 0)
    polygon(region, eye, 0.91, EYE)
  }
  polygon(region, mouth, 0.91, TEETH)
  return region
}

// Restrict learned inpainting to the same protected skin region as the
// classic repair, even when the detector also proposes hair or makeup.
export function skinArea(input: PortraitImage, points: Point[]) {
  // The trained map already localizes blemishes. Reach the lower jaw without sampling outside the face.
  const area = faceRegion(input, points, 0.998)
  const mask = new Uint8Array(input.width * input.height)
  if (area)
    for (let y = 0; y < area.h; y++)
      for (let x = 0; x < area.w; x++) {
        if (area.mask[y * area.w + x] === SKIN) mask[(area.top + y) * input.width + area.left + x] = 1
      }
  return mask
}

function possibleMark(data: PortraitData, i: number, red: number, lum: number) {
  const r = data[i], g = data[i + 1]
  return red - (r - g) > 10 || light(r, g, data[i + 2]) - lum > 13
}

// 红色色差和暗色斑点分别检测。八个方向中至少六个必须呈现同向变化，
// 使明暗交界、脸部阴影与孤立瑕疵得到不同处理。
function blemishes(
  input: PortraitImage,
  output: () => PortraitData,
  region: Region,
  acne: number,
  spots: number,
  keep: number,
) {
  const { data, width } = input
  const { mask, w, h, top, left, size } = region
  // Probe beyond the shoulders of a soft mark. Scale with the face even
  // on small previews, while keeping the actual donor ring local below.
  const radius = Math.max(3, Math.round(size * 0.05))
  const d = Math.round(radius * 0.707)
  const offsets = [radius, -radius, radius * w, -radius * w, d * w + d, d * w - d, -d * w + d, -d * w - d]
  const samples = offsets.map((n) => (Math.round(n / w) * (width - w) + n) * 4)
  const flags = new Int8Array(w * h)
  let candidates = 0
  for (let y = radius; y < h - radius; y++) {
    let i = ((top + y) * width + left + radius) * 4
    for (let x = radius; x < w - radius; x++, i += 4) {
      const k = y * w + x
      if (mask[k] !== SKIN || !data[i + 3]) continue
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      if (r < 33 || r < g - 7 || r < b || g < b - 26 || r - g > 154) continue
      const lum = light(r, g, b)
      // Three misses leave at most five votes, even before checking the mask.
      const redness = r - g
      if (!possibleMark(data, i + samples[0], redness, lum) &&
        !possibleMark(data, i + samples[1], redness, lum) &&
        !possibleMark(data, i + samples[2], redness, lum)) continue
      let red = 0,
        dark = 0
      for (let j = 0; j < 8; j++) {
        // Red takes precedence. Stop as soon as the result is certain.
        if (red >= 6 || Math.max(red, dark) + (8 - j) < 6) break
        const s = i + samples[j]
        if (mask[k + offsets[j]] !== SKIN || !data[s + 3]) continue
        const rr = data[s],
          gg = data[s + 1],
          bb = data[s + 2]
        if (!warm(rr, gg, bb)) continue
        if (r - g - (rr - gg) > 10 && r - b - (rr - bb) > 2) red++
        if (light(rr, gg, bb) - lum > 13) dark++
      }
      if (red < 6 && dark < 6) continue
      flags[k] = red >= 6 ? 1 : 2
      candidates++
    }
  }
  if (!candidates) return

  // 连通区域筛掉细线和大块阴影，保留紧凑的小斑点。只在局部可靠肤色上取样。
  const queue = new Int32Array(candidates)
  const neighbors = [1, -1, w, -w, w + 1, w - 1, 1 - w, -w - 1]
  const at = (k: number) => ((top + Math.floor(k / w)) * width + left + (k % w)) * 4
  for (let start = 0; start < flags.length; start++) {
    if (flags[start] <= 0) continue
    let count = 1,
      red = 0,
      x0 = w,
      y0 = h,
      x1 = 0,
      y1 = 0,
      darkest = 255,
      reddest = -255,
      sum = 0
    queue[0] = start
    if (flags[start] === 1) red++
    flags[start] = -1
    for (let n = 0; n < count; n++) {
      const k = queue[n]
      const x = k % w,
        y = Math.floor(k / w),
        i = at(k)
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
      const lum = light(data[i], data[i + 1], data[i + 2])
      darkest = Math.min(darkest, lum)
      reddest = Math.max(reddest, data[i] - data[i + 1])
      sum += lum
      for (const step of neighbors) {
        const next = k + step
        if (flags[next] <= 0) continue
        if (flags[next] === 1) red++
        queue[count++] = next
        flags[next] = -1
      }
    }
    const isRed = red >= count * 0.4
    const amount = isRed ? acne : spots
    const dx = x1 - x0 + 1,
      dy = y1 - y0 + 1,
      longest = Math.max(dx, dy)
    if (!amount || longest > 1.6 * radius || longest > 2.4 * Math.min(dx, dy) || count < dx * dy * 0.42)
      continue
    const cx = 0.5 * (x0 + x1),
      cy = 0.5 * (y0 + y1)
    const ring = Math.min(radius, 0.65 * longest + 1)
    let hits = 0,
      sr = 0,
      sg = 0,
      sb = 0,
      sy2 = 0
    for (let n = 0; n < 16; n++) {
      const angle = (n * Math.PI) / 8
      const k = Math.round(cy + ring * Math.sin(angle)) * w + Math.round(cx + ring * Math.cos(angle))
      if (mask[k] !== SKIN) continue
      const i = at(k)
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      if (!data[i + 3] || !warm(r, g, b)) continue
      sr += r
      sg += g
      sb += b
      sy2 += light(r, g, b) ** 2
      hits++
    }
    if (hits < 12) continue
    const mean = light(sr, sg, sb) / hits
    const variance = Math.max(0, sy2 / hits - mean * mean)
    // A soft border must not dilute a mole's dark centre.
    if (variance > 400 || mean - darkest > 110) continue
    const skinRed = (sr - sg) / hits
    const peak = isRed ? reddest - skinRed : mean - darkest
    // Taper the outer colour change on broad marks. Small points and
    // uniform marks still get the full slider response at their centres.
    const fullContrast = Math.max(1, Math.min(peak, 24 * Math.min(1, longest / radius)))
    const strength = (amount * 0.94 * 256) / (256 + variance)
    sr /= hits
    sg /= hits
    sb /= hits
    const out = output()
    // 已访问的八邻点必在同一个连通域内，直接用访问标记取高频。
    const retain = keep > 0 && count >= 4
    for (let n = 0; n < count; n++) {
      const k = queue[n],
        i = at(k)
      const lum = light(data[i], data[i + 1], data[i + 2])
      const residual = lum - sum / count
      let texture = 0.65 * Math.max(-5, Math.min(5, residual))
      if (retain && Math.abs(residual) < 13) {
        let nearby = 0,
          countNear = 0,
          support = 0
        for (const step of neighbors) {
          if (flags[k + step] !== -1) continue
          const j = at(k + step)
          const other = light(data[j], data[j + 1], data[j + 2])
          nearby += other
          countNear++
          if (Math.abs(lum - other) <= 3) support++
        }
        // 孤立噪点不增强，保留量不超过原始局部起伏，且不回填红色色差。
        const high = lum - (lum + nearby) / (1 + countNear)
        if (support >= 2 && high * residual > 0) {
          const available = Math.min(7, Math.abs(residual)) - Math.abs(texture)
          const signal = Math.min(available, Math.abs(high)) * clamp((13 - Math.abs(residual)) / 5)
          texture += keep * Math.sign(high) * signal
        }
      }
      const contrast = isRed ? data[i] - data[i + 1] - skinRed : mean - lum
      const mix = strength * clamp(contrast / fullContrast)
      out[i] += (sr + texture - data[i]) * mix
      out[i + 1] += (sg + texture - data[i + 1]) * mix
      out[i + 2] += (sb + texture - data[i + 2]) * mix
    }
  }
}

function features(
  input: PortraitImage,
  out: PortraitData,
  region: Region,
  teeth: number,
  eyesLight: number,
) {
  const { top, left, mask, w } = region
  const { data, width } = input
  for (let k = 0; k < mask.length; k++) {
    const tooth = mask[k] === TEETH
    if (tooth ? !teeth : mask[k] !== EYE || !eyesLight) continue
    const i = ((top + Math.floor(k / w)) * width + left + (k % w)) * 4
    if (!data[i + 3]) continue
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2],
      y = light(r, g, b)
    // 口腔阴影、舌头和牙龈不参与美白。保留瞳孔暗部及已有高光。
    const amount = tooth
      ? teeth * clamp((y - 81) / 66) * clamp((50 - Math.abs(r - g)) / 32) * clamp((98 - Math.abs(g - b)) / 42)
      : eyesLight * clamp((y - 15) / 38)
    const lift = amount * Math.min(tooth ? 36 : 28, (255 - y) * 0.48)
    const neutral = amount * (tooth ? 0.68 : 0.16 * clamp((y - 80) / 60))
    out[i] = r + lift + neutral * (y - r)
    out[i + 1] = g + lift + neutral * (y - g)
    out[i + 2] = b + lift + neutral * (y - b)
  }
}

// 眼下和双颊区域随头部倾角旋转，淡化眼圈时用下方皮肤估计明暗落差。
function tint(input: PortraitImage, out: PortraitData, region: Region, darkCircles: number, rosy: number) {
  const { w, h, left, top, points, mask, size } = region
  const { data, width } = input
  const ux = (points[454].x - points[234].x) / size
  const uy = (points[454].y - points[234].y) / size
  const direction = ux * (points[152].y - points[10].y) - uy * (points[152].x - points[10].x) > 0 ? 1 : -1
  const vx = -uy * direction,
    vy = ux * direction
  const sx = Math.round(vx * size * 0.095),
    sy = Math.round(vy * size * 0.095)
  for (const eye of eyes) {
    const lid = points[eye[6]],
      outer = points[eye[0]],
      inner = points[eye[4]]
    const span = Math.hypot(outer.x - inner.x, outer.y - inner.y)
    if (span < 3 || span > size * 0.46) continue
    for (const cheek of [false, true]) {
      const amount = cheek ? rosy : darkCircles
      if (!amount) continue
      const cx = lid.x + vx * size * (cheek ? 0.18 : 0.046) + (cheek ? (outer.x - inner.x) * 0.17 : 0)
      const cy = lid.y + vy * size * (cheek ? 0.18 : 0.046) + (cheek ? (outer.y - inner.y) * 0.17 : 0)
      const rx = span * (cheek ? 0.94 : 0.71),
        ry = size * (cheek ? 0.134 : 0.072)
      const bound = Math.max(rx, ry)
      for (let y = Math.max(0, Math.floor(cy - bound)); y < Math.min(h, cy + bound); y++) {
        for (let x = Math.max(0, Math.floor(cx - bound)); x < Math.min(w, cx + bound); x++) {
          if (mask[y * w + x] !== SKIN) continue
          const dx = x + 0.5 - cx,
            dy = y + 0.5 - cy
          const d2 = ((dx * ux + dy * uy) / rx) ** 2 + ((dx * vx + dy * vy) / ry) ** 2
          if (d2 >= 1) continue
          const i = ((y + top) * width + x + left) * 4
          if (!data[i + 3]) continue
          const r = data[i],
            g = data[i + 1],
            b = data[i + 2]
          const weight = amount * (1 - d2) ** 2
          if (cheek) {
            if (!warm(r, g, b)) continue
            out[i] += 21 * weight
            out[i + 1] -= 6 * weight
            out[i + 2] += 2 * weight
          } else {
            if (r < 43 || r < b - 14 || g < b - 43 || r - g > 95) continue
            if (x + sx < 0 || x + sx >= w || mask[(y + sy) * w + x + sx] !== SKIN) continue
            const j = i + (sx + sy * width) * 4
            if (!data[j + 3] || !warm(data[j], data[j + 1], data[j + 2])) continue
            const gap = light(data[j], data[j + 1], data[j + 2]) - light(r, g, b)
            const lift = weight * Math.max(0, Math.min(32, gap * 0.5 + 4))
            out[i] += lift
            out[i + 1] += lift * 1.08
            out[i + 2] += lift * 0.82
          }
        }
      }
    }
  }
}

function fineMasks(region: Region, params: Partial<Skin>) {
  if (params.browColor || params.browEyeDetail || params.flashReflection)
    for (const brow of brows) polygon(region, brow, 0.99, BROW)
  // Restore only the thin ring inside the existing eye exclusion. The
  // neighbouring-face mask is applied again after these labels are drawn.
  if (params.browEyeDetail || params.flashReflection)
    for (const eye of eyes) {
      polygon(region, eye, 1.22, LID)
      polygon(region, eye, 0.91, EYE)
    }
  if (params.lipColor || params.lipGloss || params.lipLines || params.toothDetail || params.toothTone) {
    const p = region.points
    // Prefer the full contour for the tint. A partial older mesh can still
    // supply the coarser ring used for the original repair exclusions.
    const contour = (ids: number[], fallback: number[]) =>
      ids.every((id, i) => {
        const a = p[id],
          b = p[ids[(i + 1) % ids.length]]
        return a && b && Math.hypot(a.x - b.x, a.y - b.y) < 0.14 * region.size
      })
        ? ids
        : fallback
    const inner = contour(mouthContour, mouth)
    polygon(region, contour(lipContour, lips), 0.976, LIP)
    polygon(region, inner, 1.06, 0)
    polygon(region, inner, 0.91, TEETH)
  }
}

function noseMask(region: Region) {
  // Allow only the central highlight back in, leaving the nostrils
  // alone. Other skin guides must see the same support at every strength.
  const p = region.points
  const tip = p[1]
  if (tip && Math.hypot(tip.x - p[5].x, tip.y - p[5].y) < 0.2 * region.size) {
    polygon(region, [5, 45, 48, 1, 278, 275], 0.9, NOSE)
  }
}

type SkinFace = { points: Point[]; params: Partial<Skin> }

// Keep the same exclusion polygons for texture and colour, including people
// who have no adjustments of their own.
function faceProtection(input: PortraitImage, faces: SkinFace[], face: SkinFace, region: Region) {
  const others: Point[][] = []
  for (const other of faces) {
    if (!other?.points || other.points === face.points || other.points.length < 468) continue
    // Only the other silhouette is needed, not all 478 points per pair.
    others.push(
      oval.map((key) => {
        const p = other.points[key]
        return (
          p && {
            x: p.x * input.width - region.left,
            y: p.y * input.height - region.top,
          }
        )
      }),
    )
  }
  return (area: Region) => {
    for (const points of others) polygon({ ...area, points }, ovalOrder, 1.02, 0)
  }
}

/** 每张脸只分析自己的局部像素。无参数或没有可定位的人脸时复用原图。 */
export function enhanceSkin(input: PortraitImage, faces: SkinFace[]): PortraitImage {
  return finishSkinColour(input, faces, classicSkin(input, faces))
}

// The repair stage can mix a learned result into the classic pass before
// colour balancing. A red mark that has already vanished must not be removed
// a second time by subtracting its original chroma from the healed pixel.
export function classicSkin(input: PortraitImage, faces: SkinFace[]): PortraitImage {
  let result: PortraitImage | undefined
  const output = () => (result ??= copyPortrait(input)).data
  for (const face of faces ?? []) {
    if (!face?.params) continue
    const level = (key: keyof Skin) => clamp((face.params[key] || 0) / 100)
    const acne = level('acne'),
      spots = level('spots'),
      dark = level('darkCircles')
    const teeth = level('teeth'),
      eyesLight = level('eyesLight'),
      rosy = level('rosy')
    const frequency =
      level('frequency') ||
      level('lowFrequency') ||
      level('neutralGray') ||
      Math.abs(face.params.highFrequency || 0)
    const finish = finishKeys.some((key) => level(key) > 0)
    if (!(acne || spots || dark || teeth || eyesLight || rosy || frequency || finish)) continue
    const region = faceRegion(input, face.points)
    if (!region) continue
    if (acne || spots) blemishes(input, output, region, acne, spots, level('textureKeep'))
    if (dark || rosy) tint(input, output(), region, dark, rosy)
    if (teeth || eyesLight) features(input, output(), region, teeth, eyesLight)
    if (frequency || finish) {
      const protect = faceProtection(input, faces, face, region)
      if (frequency) {
        // The narrower makeup contours must never change a frequency
        // average. Otherwise switching a brow slider from 0 to 1 can
        // change unrelated forehead and eyelid pixels.
        const texture = finish ? { ...region, mask: region.mask.slice() } : region
        polygon(texture, [6, 98, 97, 2, 326, 327], 1.08, 0)
        protect(texture)
        separateSkin(output(), input.width, texture, face.params)
      }
      if (finish) {
        const context = faceContext(input, output(), region, face.params)
        noseMask(region)
        protect(region)
        softenRelief(context)
        fineMasks(region, face.params)
        protect(region)
        refineFeatures(context)
      }
    }
  }
  return result ?? input
}

export function finishSkinColour(input: PortraitImage, faces: SkinFace[], result: PortraitImage): PortraitImage {
  for (const face of faces ?? []) {
    if (!face?.params) continue
    const colour = skinColourKeys.some((key) => (face.params[key] || 0) > 0)
    if (!colour && !face.params.neckLines && !face.params.jawContour && !face.params.doubleChin) continue
    const area = faceRegion(input, face.points)
    if (!area || area.size < 28) continue
    polygon(area, [6, 98, 97, 2, 326, 327], 1.08, 0)
    faceProtection(input, faces, face, area)(area)
    result = retouchNeck(input, result, area, face, faces)
    if (!colour) continue
    if (result === input) {
      result = copyPortrait(input)
    }
    correctColour(result, area, face.params)
  }
  return result
}
