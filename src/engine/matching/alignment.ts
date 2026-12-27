import type { Crop } from '../../core/model'
import type { Face } from '../faces'
import type { Point } from '../portrait/types'

// Five pixel-center coordinates from the OpenCV FaceRecognizerSF alignment.
// The similarity transform below is a closed-form least-squares fit.
const template = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
] as const

export type Alignment = {
  a: number
  b: number
  tx: number
  ty: number
  eyeDistance: number
  error: number
  side: boolean
  reflected: boolean
}
export const edge = 112
const finite = (p?: Point): p is Point => !!p && Number.isFinite(p.x) && Number.isFinite(p.y)

export function alignFive(five: Point[]): Alignment | undefined {
  if (five.length !== 5 || !five.every(finite)) return
  const [l, r, n, u, v] = five
  const dx = r.x - l.x,
    dy = r.y - l.y
  const distance = Math.hypot(dx, dy)
  if (distance < 6) return
  const span = dx * ((u.y + v.y) / 2 - l.y) - dy * ((u.x + v.x) / 2 - l.x)
  // A mirror applied after detection keeps the old landmark indices. Restore
  // left-to-right image order without turning an upside-down face sideways.
  const reflected = span < 0
  const src = reflected ? [r, l, n, v, u] : five
  const floor = distance * distance
  if (Math.abs(span) < 0.28 * floor || Math.abs(span) > 4 * floor) return
  let cx = 0,
    cy = 0,
    ox = 0,
    oy = 0
  for (let i = 0; i < 5; i++) {
    cx += src[i].x / 5
    cy += src[i].y / 5
    ox += template[i][0] / 5
    oy += template[i][1] / 5
  }
  let aa = 0,
    bb = 0,
    w = 0
  for (let i = 0; i < 5; i++) {
    const x = src[i].x - cx,
      y = src[i].y - cy
    const X = template[i][0] - ox,
      Y = template[i][1] - oy
    aa += x * X + y * Y
    bb += x * Y - y * X
    w += x * x + y * y
  }
  const a = aa / w,
    b = bb / w
  const tx = ox - a * cx + b * cy,
    ty = oy - b * cx - a * cy
  let residual = 0
  for (let i = 0; i < 5; i++) {
    const { x, y } = src[i]
    residual += (a * x - b * y + tx - template[i][0]) ** 2 + (b * x + a * y + ty - template[i][1]) ** 2
  }
  const error = Math.sqrt(residual / 5)
  if (!Number.isFinite(error) || error > 15) return
  const offset = ((n.x - l.x) * dx + (n.y - l.y) * dy) / floor - 0.5
  return { a, b, tx, ty, eyeDistance: distance, error, side: Math.abs(offset) > 0.37 || error > 6, reflected }
}

export function alignment(face: Point[], width: number, height: number) {
  const midpoint = (i: number, j: number) => {
    const a = face[i],
      b = face[j]
    return { x: ((a?.x + b?.x) / 2) * width - 0.5, y: ((a?.y + b?.y) / 2) * height - 0.5 }
  }
  // Eye corners are stable when looking to one side. Mouth corners are on
  // the outer lip contour. The nose tip is landmark 1 in the face mesh.
  return alignFive([
    midpoint(33, 133),
    midpoint(362, 263),
    midpoint(1, 1),
    midpoint(61, 61),
    midpoint(291, 291),
  ])
}

// Use exactly the same coordinate convention as PortraitPanel's manual edits.
export function faceArea(face: Point[], aspect: number): Face | undefined {
  if (![234, 454, 10, 152].every((i) => finite(face[i])) || !Number.isFinite(aspect) || aspect <= 0) return
  const x = (face[234].x + face[454].x) / 2
  const y = (face[10].y + face[152].y) / 2
  const size = Math.hypot(face[10].x - face[152].x, (face[10].y - face[152].y) / aspect)
  if (!Number.isFinite(size) || size <= 0 || size > 4) return
  return { x, y, size }
}

export type Caution = '脸部过小' | '侧脸角度大' | '面部不完整' | '定位不足' | '超出裁剪' | '特征不可用'

// Inverse warp from integer pixel centers like OpenCV warpAffine. Pixels
// beyond the image are transparent black, never repeated edge fragments.
export function alignedPixels(image: Pick<ImageData, 'width' | 'height' | 'data'>, fit: Alignment) {
  const { width, height, data } = image
  const { a, b, tx, ty } = fit
  const scale = a * a + b * b
  if (!Number.isFinite(scale) || scale <= 0 || data.length !== 4 * width * height)
    throw Error('人脸对齐参数无效')
  const output = new Uint8ClampedArray(4 * edge * edge)
  for (let j = 0; j < edge; j++)
    for (let i = 0; i < edge; i++) {
      const x = ((i - tx) * a + (j - ty) * b) / scale
      const y = ((j - ty) * a - (i - tx) * b) / scale
      const x0 = Math.floor(x),
        y0 = Math.floor(y)
      if (x0 < 0 || y0 < 0 || x0 >= width || y0 >= height) continue
      const fx = x - x0,
        fy = y - y0
      const p = (y0 * width + x0) * 4,
        q = Math.min(width - 1, x0 + 1) * 4 + y0 * width * 4
      const r = p + (y0 + 1 < height ? width * 4 : 0),
        s = r + q - p
      // Premultiply before interpolation so transparent RGB never contributes.
      const p0 = data[p + 3] * (1 - fy) * (1 - fx),
        p1 = data[q + 3] * (1 - fy) * fx
      const p2 = data[r + 3] * fy * (1 - fx),
        p3 = data[s + 3] * fy * fx
      const k = (i + j * edge) * 4
      output[k + 3] = 255
      for (let c = 0; c < 3; c++)
        output[k + c] = (p0 * data[p + c] + p1 * data[q + c] + p2 * data[r + c] + p3 * data[s + c]) / 255
    }
  return output
}

export function caution(
  fit: Alignment | undefined,
  area: Face,
  aspect: number,
  crop: Crop | null,
): Caution | undefined {
  const { x, y, size } = area
  if (crop && (x < crop.x || x > crop.x + crop.w || y < crop.y || y > crop.y + crop.h)) return '超出裁剪'
  if (!fit) return '定位不足'
  if (
    x - size * 0.28 < 0 ||
    x + size * 0.28 > 1 ||
    y - size * aspect * 0.35 < 0 ||
    y + size * aspect * 0.35 > 1
  )
    return '面部不完整'
  if (fit.eyeDistance < 22) return '脸部过小'
  if (fit.side) return '侧脸角度大'
}
