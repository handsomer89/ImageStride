import { limit, type Size } from './geometry.ts'
import type { Placement } from './workflow.ts'

export type LayerKind = 'native' | 'bounded' | 'selection'
type Pixels = Size & { data: Uint8ClampedArray }

// Qwen can emit very low opacity noise on a clear background. Only remove
// quantization-level noise. Keep real translucent edges and fine shadows.
export function normalizeOpacity(alpha: number) {
  return alpha <= 3 ? 0 : alpha >= 252 ? 255 : alpha
}

export function materialBounds(img: Pixels) {
  const { width, height, data } = img
  let x = width,
    y = height,
    r = 0,
    b = 0,
    clear = 0,
    count = 0
  for (let v = 0, i = 3; v < height; v++)
    for (let u = 0; u < width; u++, i += 4) {
      const a = (data[i] = normalizeOpacity(data[i]))
      if (a < 18) clear++
      if (a < 40) continue
      count++
      x = Math.min(x, u)
      y = Math.min(y, v)
      r = Math.max(r, u + 1)
      b = Math.max(b, v + 1)
    }
  if (
    clear < width * height * 0.035 ||
    count < Math.max(9, width * height * 0.0002) ||
    r - x < 2 ||
    b - y < 2
  )
    throw Error('这次没有得到独立的透明物件。请简化描述，写清物件名称后重新生成。')
  // Leave space for a soft edge just outside the solid material.
  const pad = Math.max(2, Math.round(Math.max(width, height) / 64))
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
