import { limit, type Size } from './geometry.ts'
import type { Placement, Workflow } from './workflow.ts'

export type LayerKind = 'native' | 'bounded' | 'selection'
type Pixels = Size & { data: Uint8ClampedArray }

// Qwen can emit very low opacity noise on a clear background. Only remove
// quantization-level noise. Keep real translucent edges and fine shadows.
export function normalizeOpacity(alpha: number) {
  return alpha <= 3 ? 0 : alpha >= 252 ? 255 : alpha
}

// The decoder sometimes returns a little alpha noise even on a solid photo.
// Only repair an otherwise fully opaque frame. Never threshold individual
// strands, or turn a requested translucent image into an opaque one.
export function sealPhoto(data: Uint8ClampedArray, w: Workflow, source?: Uint8Array) {
  if (w.mode === 'insert' || w.mode === 'background' || /透明|镂空|alpha|rgba|transparen/i.test(w.prompt))
    return
  if (w.mode === 'edit' && w.region !== 'all') return
  if (source && w.mode !== 'extend') for (let p = 3; p < source.length; p += 4) if (source[p] !== 255) return
  let solid = 0
  for (let p = 3; p < data.length; p += 4) {
    if (data[p] < 244) return
    if (data[p] === 255) solid++
  }
  if (solid < data.length / 8) return
  for (let p = 3; p < data.length; p += 4) data[p] = 255
}

export function materialBounds(img: Pixels) {
  const { width, height, data } = img
  const size = width * height
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    data.length !== size * 4
  )
    throw Error('透明物件尺寸不匹配')
  const empty = '这次没有得到独立的透明物件。请简化描述，写清物件名称后重新生成。'
  const histogram = new Uint32Array(18)
  let clear = 0
  for (let i = 3; i < data.length; i += 4) {
    const a = (data[i] = normalizeOpacity(data[i]))
    if (a < histogram.length) {
      clear++
      histogram[a]++
    }
  }
  if (clear < size * 0.035 || size - clear < 9) throw Error(empty)

  // Permit shadows well below the solid core's threshold. Estimate the
  // transparent floor so a faint haze cannot connect every speck to it.
  let floor = 0
  let below = histogram[0]
  while (below < clear / 2) below += histogram[++floor]
  const support = Math.max(8, floor + 4)
  const seen = new Uint8Array(size)
  const queue = new Uint32Array(size)
  let x = width,
    y = height,
    r = 0,
    b = 0,
    largest = 0,
    count = 0
  // Grow each 8-connected island, including thin diagonals and soft edges.
  // Only its bounds are filtered; never erase detail inside the final crop.
  function collect(seed: number, shadow: boolean) {
    let left = width,
      top = height,
      right = 0,
      bottom = 0,
      strong = 0,
      end = 1
    seen[seed] = 1
    queue[0] = seed
    for (let k = 0; k < end; k++) {
      const i = queue[k]
      const u = i % width,
        v = Math.floor(i / width)
      if (data[i * 4 + 3] >= 40) strong++
      left = Math.min(left, u)
      top = Math.min(top, v)
      right = Math.max(right, u + 1)
      bottom = Math.max(bottom, v + 1)
      for (let j = Math.max(v - 1, 0); j <= Math.min(v + 1, height - 1); j++)
        for (let a = Math.max(u - 1, 0); a <= Math.min(u + 1, width - 1); a++) {
          const next = j * width + a
          if (seen[next] || data[next * 4 + 3] < support) continue
          seen[next] = 1
          queue[end++] = next
        }
    }
    if (shadow ? end < 9 : strong < 4) {
      // A soft shadow might have just one peak above 40. Only reconsider
      // the soft samples if they are near a confirmed object.
      if (!shadow && end >= 9)
        for (let k = 0; k < end; k++) if (data[queue[k] * 4 + 3] < 40) seen[queue[k]] = 0
      return
    }
    largest = Math.max(largest, strong)
    count += strong
    x = Math.min(x, left)
    y = Math.min(y, top)
    r = Math.max(r, right)
    b = Math.max(b, bottom)
  }
  for (let i = 0; i < size; i++) if (!seen[i] && data[i * 4 + 3] >= 40) collect(i, false)
  // A coherent tiny object is valid even on a large otherwise empty canvas.
  if (count < 9 || (largest < 9 && count < size * 0.0002) || r - x < 2 || b - y < 2) throw Error(empty)

  // Detached cast shadows can start just beyond the object. Only seed near
  // the original bounds, so an unrelated faint island cannot enlarge them.
  const pad = Math.max(2, Math.round(Math.max(width, height) / 64))
  const reach = Math.max(pad * 2, Math.ceil(Math.max(r - x, b - y) / 5))
  const x0 = Math.max(0, x - reach),
    x1 = Math.min(width, r + reach),
    y0 = Math.max(0, y - reach),
    y1 = Math.min(height, b + reach)
  for (let v = y0; v < y1; v++)
    for (let u = x0; u < x1; u++) {
      const i = v * width + u
      if (!seen[i] && data[i * 4 + 3] >= support) collect(i, true)
    }
  x = Math.max(0, x - pad)
  y = Math.max(0, y - pad)
  return { x, y, width: Math.min(width, r + pad) - x, height: Math.min(height, b + pad) - y }
}

export function layerBox(frame: Size, material: Size, p: Placement) {
  const width = Math.max(1, frame.width * p.size)
  const height = Math.max(1, (width * material.height) / material.width)
  return { x: frame.width * p.x - width / 2, y: frame.height * p.y - height / 2, width, height }
}

// Compare the returned alpha with the region sent to the model. Never infer
// opacity from RGB. In particular, green clothing and foliage are valid pixels.
export function inspectLayer(data: Uint8Array, expected: Uint8Array) {
  if (data.length !== expected.length || !data.length || data.length % 4) throw Error('图层尺寸不一致')
  let outside = 0,
    leak = 0,
    target = 0,
    inside = 0,
    clear = 0
  for (let i = 3; i < data.length; i += 4) {
    const a = data[i]
    if (expected[i] > 127) {
      target++
      if (a > 127) inside++
    } else if (expected[i] < 4) {
      outside++
      if (a > 127) leak++
      if (a < 32) clear++
    }
  }
  if (!target || inside / target < 0.62) throw Error('生成图层与选区位置不匹配。请调整选区或重新生成。')
  const kind: LayerKind =
    clear < Math.max(1, outside * 0.1)
      ? 'selection'
      : leak > Math.max(10, target * 0.01)
        ? 'bounded'
        : 'native'
  return { kind, inside, target, leak }
}

// The alpha already carries edge coverage. Multiplying by the same alpha
// twice would thin out hair and leave the original background as a halo.
export function constrainAlpha(data: Uint8ClampedArray, limitAlpha: Uint8Array) {
  if (data.length !== limitAlpha.length * 4) throw Error('图层与保护范围尺寸不匹配')
  for (let i = 0; i < limitAlpha.length; i++) {
    const p = i * 4 + 3
    data[p] = Math.min(normalizeOpacity(data[p]), limitAlpha[i])
    if (!data[p]) data[p - 3] = data[p - 2] = data[p - 1] = 0
  }
}

export function sanitizePlacement(p: Placement): Placement {
  return { x: limit(p.x, 0, 1), y: limit(p.y, 0, 1), size: limit(p.size, 0.04, 1) }
}
