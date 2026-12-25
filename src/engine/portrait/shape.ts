import type { Body, Point, Shape } from './types'

type Portrait<T> = { points: Point[]; params: T }
type XY = { x: number; y: number }
type Landmarks = (XY | undefined)[]
type Region = {
  center: XY
  axis: XY
  rx: number
  ry: number
  half: number
  left: number
  right: number
  top: number
  bottom: number
}
type Field = Region & {
  dx: number
  dy: number
  sx: number
  sy: number
  lengthen: boolean
  guards: Region[]
}
type Subject = { face: boolean; fields: Field[]; guards: Region[] }

const clamp = (t: number) => Math.min(1, Math.max(0, t))
const amount = (v: number) => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v / 100)) : 0)
const smooth = (t: number) => t * t * (3 - 2 * t)
const midpoint = (a: XY, b: XY, t = 0.5) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
const distance = (a: XY, b: XY) => Math.hypot(b.x - a.x, b.y - a.y)
const along = (a: XY, b: XY, axis: XY) => (b.x - a.x) * axis.x + (b.y - a.y) * axis.y
const normal = (a: XY, b: XY, len: number) => ({ x: (b.y - a.y) / len, y: (a.x - b.x) / len })

function pixels(points: Point[], width: number, height: number): Landmarks {
  return points.map((p) => {
    if (p && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 && (p.visibility ?? 1) >= 0.6)
      // Normalized coordinates start at the image edge, pixel addresses at the
      // first pixel's centre. Thus a flip maps x to width - 1 - x exactly.
      return { x: p.x * width - 0.5, y: p.y * height - 0.5 }
  })
}

// Local x points across a feature (cheek to cheek, or perpendicular to a limb).
// A nonzero half-length extends the ellipse into a capsule along local y.
function region(center: XY, axis: XY, rx: number, ry: number, half = 0): Region {
  const ex = Math.hypot(axis.x * rx, axis.y * ry) + half * Math.abs(axis.y)
  const ey = Math.hypot(axis.y * rx, axis.x * ry) + half * Math.abs(axis.x)
  return {
    center,
    axis,
    rx,
    ry,
    half,
    left: center.x - ex,
    right: center.x + ex,
    top: center.y - ey,
    bottom: center.y + ey,
  }
}

function field(subject: Subject, area: Region, dx: number, dy: number, sx = 0, sy = 0, lengthen = false) {
  if (!(dx || dy || sx || sy) || Math.min(area.rx, area.ry) < 1.5) return
  subject.fields.push({ ...area, dx, dy, sx, sy, lengthen, guards: [] })
}

function face(p: Landmarks, a: Shape): Subject | undefined {
  // MediaPipe Face Landmarker: oval, eye corners, nasal alae and lip corners.
  const left = p[234],
    right = p[454],
    top = p[10],
    chin = p[152]
  if (!left || !right || !top || !chin) return
  const w = distance(left, right),
    h = distance(top, chin)
  if (w < 14 || w < 0.43 * h || w > 1.45 * h) return
  const axis = { x: (right.x - left.x) / w, y: (right.y - left.y) / w }
  const vertical = along(top, chin, { x: -axis.y, y: axis.x })
  const center = midpoint(top, chin)
  const cheeks = midpoint(left, right)
  if (Math.abs(vertical) < 0.72 * h || distance(center, cheeks) > 0.33 * h) return
  const group: Subject = { face: true, fields: [], guards: [region(center, axis, 0.69 * w, 0.7 * h)] }
  // Ignore landmarks that are detached from the face or on the wrong side.
  const sidePoint = (i: number, side: number) => {
    const q = p[i]
    if (q && distance(q, center) < 0.73 * h && along(cheeks, q, axis) * side > 0.12 * w) return q
  }
  for (const [sign, cheekIndex, jawIndex, outerIndex, innerIndex] of [
    [-1, 132, 172, 33, 133],
    [1, 361, 397, 263, 362],
  ]) {
    // Side follows the landmark index, even when the image is mirrored.
    const side = (base: number, override?: number) => amount(sign > 0 ? (override ?? base) : base)
    const cheek = sidePoint(cheekIndex, sign),
      jaw = sidePoint(jawIndex, sign)
    if (cheek)
      field(
        group,
        region(cheek, axis, 0.28 * w, 0.32 * h),
        -sign * 0.052 * w * side(a.slimFace, a.slimFaceRight),
        0,
      )
    if (jaw)
      field(group, region(jaw, axis, 0.24 * w, 0.21 * h), -sign * 0.046 * w * side(a.jaw, a.jawRight), 0)
    const outer = sidePoint(outerIndex, sign),
      inner = p[innerIndex]
    if (!outer || !inner) continue
    const eye = distance(inner, outer)
    if (eye < 0.06 * w || eye > 0.33 * w || sign * along(inner, outer, axis) < 0.65 * eye) continue
    const expand = 0.21 * side(a.eyeSize, a.eyeSizeRight)
    field(
      group,
      region(midpoint(inner, outer), axis, 1.02 * eye, 0.7 * eye),
      sign * 0.14 * eye * amount(a.eyeDistance),
      0,
      expand,
      expand,
    )
    field(
      group,
      region(outer, axis, 0.59 * eye, 0.55 * eye),
      0,
      -0.115 * eye * side(a.eyeTilt, a.eyeTiltRight),
    )
  }
  field(group, region(chin, axis, 0.33 * w, 0.24 * h), 0, 0.045 * h * amount(a.chin))
  field(group, region(top, axis, 0.57 * w, 0.31 * h), 0, -0.047 * h * amount(a.forehead))
  const nose = p[1],
    wingL = p[98],
    wingR = p[327]
  if (nose && wingL && wingR && distance(nose, center) < 0.33 * w) {
    const span = along(wingL, wingR, axis)
    if (span > 0.065 * w && span < 0.36 * w && distance(midpoint(wingL, wingR), nose) < span) {
      field(
        group,
        region(midpoint(wingL, wingR), axis, span, 0.15 * h),
        0,
        0.024 * h * amount(a.noseLength),
        -0.23 * amount(a.noseWidth),
      )
    }
  }
  const lipL = p[61],
    lipR = p[291]
  if (lipL && lipR && distance(center, midpoint(lipL, lipR)) < 0.42 * h) {
    const mouth = along(lipL, lipR, axis)
    if (mouth > 0.12 * w && mouth < 0.6 * w) {
      const expand = 0.17 * amount(a.mouthSize)
      field(group, region(midpoint(lipL, lipR), axis, 0.92 * mouth, 0.51 * mouth), 0, 0, expand, expand)
      for (const corner of [lipL, lipR])
        field(group, region(corner, axis, 0.41 * mouth, 0.38 * mouth), 0, -0.085 * mouth * amount(a.smile))
    }
  }
  // Reflection reverses the normal to the eye axis. Restore chin/forehead,
  // nose, smile and eye tilt directions without swapping the subject's sides.
  if (vertical < 0) for (const f of group.fields) f.dy = -f.dy
  return group
}

function body(p: Landmarks, a: Body): Subject | undefined {
  // MediaPipe Pose: the two shoulders and hips determine torso scale and lean.
  const l = p[11],
    r = p[12],
    hipL = p[23],
    hipR = p[24]
  if (!l || !r) return
  const upper = midpoint(l, r)
  const lower = hipL && hipR ? midpoint(hipL, hipR) : undefined
  const shoulderSpan = distance(l, r)
  // A half-length portrait still has meaningful shoulders and upper arms.
  // Never extrapolate a waist or legs below missing hips.
  const h = lower ? distance(upper, lower) : shoulderSpan * 1.35
  if (h < 15) return
  const axis = lower
    ? normal(upper, lower, h)
    : { x: (r.x - l.x) / shoulderSpan, y: (r.y - l.y) / shoulderSpan }
  const span = along(l, r, axis)
  const projected = Math.abs(span)
  if (projected < 0.16 * h || projected > 1.6 * h || projected < 0.65 * shoulderSpan) return
  // Three-quarter views foreshorten the shoulder line. Keep the falloff beyond
  // the torso contour while requiring a consistent shoulder and hip direction.
  const w = Math.max(projected, 0.56 * h)
  const group: Subject = { face: false, fields: [], guards: [] }
  const slim = amount(a.slimBody)
  if (lower && hipL && hipR) {
    const hips = along(hipL, hipR, axis)
    if (Math.abs(hips) < 0.13 * h || Math.abs(hips) > 1.5 * w || span * hips <= 0) return
    const center = midpoint(upper, lower)
    group.guards.push(region(center, axis, 0.84 * w, 0.34 * h, 0.48 * h))
    field(group, region(center, axis, 0.84 * w, 0.56 * h, 0.22 * h), 0, 0, -0.14 * slim)
    field(
      group,
      region(midpoint(upper, lower, 0.64), axis, 0.77 * w, 0.38 * h),
      0,
      0,
      -0.19 * amount(a.waist),
    )
  } else {
    group.guards.push(region(upper, axis, 0.85 * w, 0.4 * h))
  }
  function limb(start: XY | undefined, end: XY | undefined, radius: number, shrink: number) {
    if (!start || !end) return
    const length = distance(start, end)
    if (length < 0.16 * h || length > 1.7 * h) return
    const capsule = region(
      midpoint(start, end),
      normal(start, end, length),
      Math.min(radius, length * 0.6),
      0.36 * length,
      0.22 * length,
    )
    group.guards.push(capsule)
    field(group, capsule, 0, 0, -shrink)
  }
  for (const side of [0, 1]) {
    const shoulder = side ? r : l,
      hip = side ? hipR : hipL
    const elbow = p[13 + side],
      wrist = p[15 + side],
      knee = p[25 + side],
      ankle = p[27 + side]
    const sign = Math.sign(along(upper, shoulder, axis))
    field(
      group,
      region(shoulder, axis, 0.4 * w, 0.32 * h),
      -sign * w * (0.065 * amount(a.shoulders) + 0.019 * slim),
      0,
    )
    const arm = 0.28 * amount(a.arms) + 0.055 * slim
    limb(shoulder, elbow, 0.235 * w, arm)
    limb(elbow, wrist, 0.175 * w, arm)
    if (!hip || !lower) continue
    const leg = 0.26 * amount(a.legs) + 0.065 * slim
    limb(hip, knee, 0.31 * w, leg)
    limb(knee, ankle, 0.235 * w, leg)
    if (!knee || !ankle || !a.legLength) continue
    const length = distance(hip, ankle)
    const bend = distance(knee, midpoint(hip, ankle))
    // Avoid stretching across a seated subject, a folded knee or a missing foot.
    if (
      length < 0.78 * h ||
      length > 2.95 * h ||
      bend > 0.34 * w ||
      along(hip, ankle, { x: -axis.y, y: axis.x }) < 0.63 * length
    )
      continue
    const radius = Math.min(0.41 * w, length * 0.22)
    const support = region(midpoint(hip, ankle), normal(hip, ankle, length), radius, radius, 0.5 * length)
    field(group, support, 0, 0.22 * radius * amount(a.legLength), 0, 0, true)
  }
  return group
}

// Reuse the actual geometric guards for controls and batch synchronization.
export function supportedBody(points: Point[], width: number, height: number, key: keyof Body) {
  const params: Body = { slimBody: 0, waist: 0, shoulders: 0, arms: 0, legs: 0, legLength: 0, [key]: 100 }
  return !!body(pixels(points, width, height), params)?.fields.length
}

// Unit squared distance in a rotated ellipse or capsule.
function distance2(area: Region, u: number, v: number) {
  const dy = Math.max(0, Math.abs(v) - area.half)
  return (u * u) / (area.rx * area.rx) + (dy * dy) / (area.ry * area.ry)
}

function protection(areas: Region[], x: number, y: number) {
  let weight = 1
  for (const area of areas) {
    const dx = x - area.center.x,
      dy = y - area.center.y
    const { x: ax, y: ay } = area.axis
    const q = distance2(area, dx * ax + dy * ay, dy * ax - dx * ay)
    if (q < 0.62) return 0
    if (q < 1) weight *= smooth((q - 0.62) / 0.38)
  }
  return weight
}

// Evaluate only the local support of each field. Falloff and its first
// derivative vanish at the boundary, including the ends of bent limbs.
function displacements(row: Float32Array, y: number, step: number, origin: number, fields: Field[]) {
  row.fill(0)
  for (const f of fields) {
    if (y < f.top || y > f.bottom) continue
    const start = Math.max(0, Math.ceil((f.left - origin) / step))
    const end = Math.min(row.length / 2 - 1, Math.floor((f.right - origin) / step))
    const { x: ax, y: ay } = f.axis
    const dy = y - f.center.y
    for (let i = start; i <= end; i++) {
      const x = origin + i * step,
        dx = x - f.center.x
      const u = dx * ax + dy * ay,
        v = dy * ax - dx * ay
      const q = distance2(f, u, v)
      if (q >= 1) continue
      const weight = smooth(1 - q) * protection(f.guards, x, y)
      const du = f.dx + f.sx * u
      const dv = f.lengthen ? f.dy * smooth(clamp(0.5 + v / (2 * f.half))) : f.dy + f.sy * v
      row[2 * i] += (du * ax - dv * ay) * weight
      row[2 * i + 1] += (du * ay + dv * ax) * weight
    }
  }
}

// Bilinear interpolation with premultiplied alpha prevents colour fringes on
// transparent images. All active controls are combined before this single sample.
function sample(src: ImageData, dst: Uint8ClampedArray, i: number, x: number, y: number) {
  const { width, height, data } = src
  x = Math.max(0, Math.min(width - 1, x))
  y = Math.max(0, Math.min(height - 1, y))
  const ix = Math.floor(x),
    iy = Math.floor(y)
  x -= ix
  y -= iy
  const a = 4 * (iy * width + ix)
  const b = ix + 1 < width ? a + 4 : a
  const stride = iy + 1 < height ? 4 * width : 0
  const c = a + stride,
    d = b + stride
  const wa = (1 - x) * (1 - y) * data[a + 3],
    wb = x * (1 - y) * data[b + 3]
  const wc = (1 - x) * y * data[c + 3],
    wd = x * y * data[d + 3]
  const alpha = wa + wb + wc + wd
  dst[i + 3] = alpha
  for (let k = 0; k < 3; k++) {
    dst[i + k] = alpha
      ? (data[a + k] * wa + data[b + k] * wb + data[c + k] * wc + data[d + k] * wd) / alpha
      : 0
  }
}

/** Pass unedited neighbours too. Their landmarks define protected regions. */
export function sculpt(input: ImageData, faces: Portrait<Shape>[], bodies: Portrait<Body>[]): ImageData {
  const { width, height } = input
  const subjects: Subject[] = []
  for (const f of faces) {
    const s = face(pixels(f.points, width, height), f.params)
    if (s) subjects.push(s)
  }
  for (const b of bodies) {
    const s = body(pixels(b.points, width, height), b.params)
    if (s) subjects.push(s)
  }
  const fields: Field[] = []
  for (const subject of subjects) {
    for (const f of subject.fields) {
      for (const other of subjects) {
        if (subject === other || (subject.face && !other.face)) continue
        for (const g of other.guards) {
          if (f.left < g.right && f.right > g.left && f.top < g.bottom && f.bottom > g.top) f.guards.push(g)
        }
      }
      fields.push(f)
    }
  }
  if (!fields.length) return input
  // Stream two rows of the deformation mesh instead of allocating full-size
  // displacement maps. Small eyes/lips need closer samples than a whole torso.
  const step = Math.max(1, Math.min(12, Math.floor(Math.min(...fields.map((f) => Math.min(f.rx, f.ry))) / 8)))
  // Centre the mesh on both axes so partially filled edge cells are symmetric.
  const offset = (n: number) => (n - 1 - Math.ceil((n - 1) / step) * step) / 2
  const x0 = offset(width),
    y0 = offset(height)
  const first = y0 + Math.max(0, Math.floor((Math.min(...fields.map((f) => f.top)) - y0) / step)) * step
  const last = Math.min(height, y0 + Math.ceil((Math.max(...fields.map((f) => f.bottom)) - y0) / step) * step)
  let row = new Float32Array((Math.ceil((width - x0) / step) + 1) * 2)
  let next = new Float32Array(row.length)
  let result: ImageData | undefined
  displacements(row, first, step, x0, fields)
  for (let y = first; y < last; y += step) {
    displacements(next, y + step, step, x0, fields)
    for (let x = x0, k = 0; x < width; x += step, k += 2) {
      if (
        !(
          row[k] ||
          row[k + 1] ||
          row[k + 2] ||
          row[k + 3] ||
          next[k] ||
          next[k + 1] ||
          next[k + 2] ||
          next[k + 3]
        )
      )
        continue
      if (!result) {
        result = new ImageData(width, height)
        result.data.set(input.data)
      }
      const right = Math.min(x + step, width),
        bottom = Math.min(y + step, height)
      for (let py = Math.max(0, Math.ceil(y)); py < bottom; py++) {
        const s = (py - y) / step
        const dx = row[k] + (next[k] - row[k]) * s
        const dy = row[k + 1] + (next[k + 1] - row[k + 1]) * s
        const slopeX = (row[k + 2] + (next[k + 2] - row[k + 2]) * s - dx) / step
        const slopeY = (row[k + 3] + (next[k + 3] - row[k + 3]) * s - dy) / step
        for (let px = Math.max(0, Math.ceil(x)); px < right; px++) {
          const u = dx + slopeX * (px - x),
            v = dy + slopeY * (px - x)
          if (u || v) sample(input, result.data, (py * width + px) * 4, px - u, py - v)
        }
      }
    }
    const old = row
    row = next
    next = old
  }
  return result ?? input
}
