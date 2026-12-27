import type { Point } from './types'

export type ReviewRules = {
  sensitivity: '弱' | '标准' | '强'
  ignoreLaughter: boolean
  groupLimit: number
  oneClear: boolean
}

export const defaultRules: ReviewRules = {
  sensitivity: '标准',
  ignoreLaughter: true,
  groupLimit: 0,
  oneClear: false,
}

export type FaceReading = {
  // Position is relative to the uncropped, oriented photo. Size uses its width.
  x: number
  y: number
  size: number
  widthPx: number
  opening: number | null
  singleEye: boolean
  laughing: boolean
  luma: number | null
  shadows: number
  highlights: number
  detail: number | null
}

export type FaceFlag = '疑似闭眼' | '面部偏暗' | '面部过亮' | '面部细节少'
const thresholds = {
  弱: { opening: 0.095, dark: 31, bright: 230, clipping: 0.28, detail: 3.5 },
  标准: { opening: 0.14, dark: 43, bright: 220, clipping: 0.17, detail: 5.8 },
  强: { opening: 0.19, dark: 57, bright: 208, clipping: 0.09, detail: 8.5 },
}

type Pixel = { x: number; y: number }
const distance = (a: Pixel, b: Pixel) => Math.hypot(a.x - b.x, a.y - b.y)
const midpoint = (a: Pixel, b: Pixel) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

// Three lid pairs projected onto the eye's normal. Avoid an EAR estimate
// when a short, occluded or strongly foreshortened eye is unreliable.
function eye(points: (Pixel | undefined)[], ids: number[]) {
  const [a, b, p, q, r, s, t, u] = ids.map((i) => points[i])
  if (!a || !b || !p || !q || !r || !s || !t || !u) return
  const width = distance(a, b)
  if (width < 12) return
  const gap = (hi: Pixel, lo: Pixel) =>
    Math.abs((hi.x - lo.x) * (a.y - b.y) - (hi.y - lo.y) * (a.x - b.x)) / (width * width)
  const ratio = (gap(p, q) + gap(r, s) + gap(t, u)) / 3
  if (ratio > 0.7) return
  return { width, ratio }
}

// Sample an inner ellipse aligned with the cheeks. Bound the sampling cost for
// large faces and never estimate sharpness by enlarging a tiny crop.
function facePixels(image: ImageData, center: Pixel, cheek: Pixel, span: number, height: number) {
  const unavailable = { luma: null, shadows: 0, highlights: 0, detail: null }
  if (span < 24 || height < 24) return unavailable
  const n = Math.min(96, Math.floor(Math.min(span, height) * 0.77))
  const levels = new Float32Array(n * n).fill(NaN)
  let count = 0,
    sum = 0,
    dark = 0,
    bright = 0
  const { data } = image
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n - 0.5,
        v = (y + 0.5) / n - 0.5
      if (u * u + v * v > 0.25) continue
      const dx = u * span * 0.77,
        dy = v * height * 0.75
      const px = Math.floor(center.x + dx * cheek.x - dy * cheek.y)
      const py = Math.floor(center.y + dx * cheek.y + dy * cheek.x)
      if (px < 0 || px >= image.width || py < 0 || py >= image.height) continue
      const i = 4 * (py * image.width + px)
      if (data[i + 3] < 128) continue
      const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
      levels[y * n + x] = luma
      sum += luma
      if (luma < 18) dark++
      if (luma > 244) bright++
      count++
    }
  if (count < 0.55 * n * n) return unavailable
  let energy = 0,
    valid = 0
  if (span >= 72 && height >= 72) {
    for (let y = 1; y < n - 1; y++)
      for (let x = 1; x < n - 1; x++) {
        const k = y * n + x
        const lap = 4 * levels[k] - levels[k - 1] - levels[k + 1] - levels[k - n] - levels[k + n]
        if (!Number.isFinite(lap)) continue
        energy += Math.min(48 * 48, lap * lap)
        valid++
      }
  }
  return {
    luma: sum / count,
    shadows: dark / count,
    highlights: bright / count,
    detail: valid > 0.45 * n * n ? Math.sqrt(energy / valid) : null,
  }
}

/** Keep aggregate metrics for the dialog only, never persist full face meshes. */
export function measureFaces(image: ImageData, faces: Point[][]): FaceReading[] {
  const { width: w, height: h } = image
  const result: FaceReading[] = []
  for (const face of faces) {
    const points = face.map((p) =>
      p && p.x >= 0 && p.y >= 0 && p.x <= 1 && p.y <= 1 && (p.visibility ?? 1) >= 0.6
        ? { x: p.x * w, y: p.y * h }
        : undefined,
    )
    const left = points[234],
      right = points[454],
      top = points[10],
      chin = points[152]
    if (!left || !right || !top || !chin) continue
    const span = distance(left, right),
      height = distance(top, chin)
    if (span < 8 || height < 8 || span > height * 1.6 || height > span * 5) continue
    const cheek = { x: (right.x - left.x) / span, y: (right.y - left.y) / span }
    const center = midpoint(midpoint(left, right), midpoint(top, chin))
    const a = eye(points, [33, 133, 160, 144, 159, 145, 158, 153])
    const b = eye(points, [362, 263, 385, 380, 386, 374, 387, 373])
    let opening: number | null = null,
      singleEye = false
    if (span >= 68 && points[33] && points[133] && points[362] && points[263]) {
      const aw = distance(points[33], points[133]),
        bw = distance(points[362], points[263])
      const larger = Math.max(aw, bw),
        smaller = Math.min(aw, bw)
      // One foreshortened eye on a profile can be much noisier. Consult only the
      // larger eye when its corners are well separated, and label this explicitly.
      if (larger < span * 0.36) {
        if (a && b && smaller >= 0.6 * larger) opening = Math.max(a.ratio, b.ratio)
        else if (larger >= 18 && smaller < 0.5 * larger && smaller > 2) {
          opening = (aw > bw ? a : b)?.ratio ?? null
          singleEye = opening !== null
        }
      }
    }
    const p = points[61],
      q = points[291],
      hi = points[13],
      lo = points[14]
    let laughing = false
    if (p && q && hi && lo) {
      const lips = distance(p, q)
      const corners = midpoint(p, q),
        middle = midpoint(hi, lo)
      const lift =
        ((middle.x - corners.x) * (chin.x - top.x) + (middle.y - corners.y) * (chin.y - top.y)) / height
      const gap = distance(hi, lo) / lips
      laughing =
        lips > 0.34 * span &&
        gap > 0.17 &&
        (lift > 0.03 * lips || (gap > 0.25 && lips > 0.4 * span && lift >= 0))
    }
    result.push({
      x: center.x / w,
      y: center.y / h,
      size: Math.max(span, height) / w,
      widthPx: span,
      opening,
      singleEye,
      laughing,
      ...facePixels(image, center, cheek, span, height),
    })
  }
  return result
}

/** Reclassify stored measurements immediately when rules change. */
export function classifyFaces(faces: FaceReading[], rules: ReviewRules = defaultRules) {
  const t = thresholds[rules.sensitivity]
  const checkEyes = rules.groupLimit === 0 || faces.length <= rules.groupLimit
  const oneClear = rules.oneClear && faces.some((face) => face.detail !== null && face.detail >= t.detail)
  const people = faces.map((face) => {
    const flags: FaceFlag[] = []
    if (
      checkEyes &&
      !(rules.ignoreLaughter && face.laughing) &&
      face.opening !== null &&
      face.opening < t.opening
    )
      flags.push('疑似闭眼')
    if (face.luma !== null) {
      if (face.luma < t.dark || (face.luma < 95 && face.shadows >= t.clipping)) flags.push('面部偏暗')
      if (face.luma > t.bright || (face.luma > 165 && face.highlights >= t.clipping)) flags.push('面部过亮')
    }
    if (!oneClear && face.detail !== null && face.detail < t.detail) flags.push('面部细节少')
    return { ...face, flags }
  })
  return { people, flags: [...new Set(people.flatMap((p) => p.flags))] }
}
