import { ratios, type Workflow, type RegionTask } from './workflow.ts'
export type Size = { width: number; height: number }
export type Box = { x: number; y: number; w: number; h: number }
export const entire: Box = { x: 0, y: 0, w: 1, h: 1 }
export const limit = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
export const canComposite = ({ width, height }: Size) =>
  width * height <= 64000000 && Math.max(width, height) <= 16384

export function diffusionSize(aspect: number, resolution: number): Size {
  if (
    !Number.isFinite(aspect) ||
    aspect <= 0 ||
    !Number.isSafeInteger(resolution) ||
    resolution < 128 ||
    resolution > 1536
  )
    throw Error('画幅尺寸无效')
  const ratio = limit(aspect, 1 / 12, 12)
  const w = resolution * Math.sqrt(ratio),
    h = resolution / Math.sqrt(ratio)
  const k = Math.min(1, 2048 / Math.max(w, h))
  const snap = (n: number) => limit(Math.round((n * k) / 32) * 32, 128, 2048)
  let width = snap(w),
    height = snap(h)
  // Rounding both axes upward at once may exceed the transport budget.
  const pixels = resolution > 1280 ? 2400000 : 1700000
  while (width * height > pixels) {
    if (width / height > ratio) width -= 32
    else height -= 32
  }
  return { width, height }
}

// Keep the original centre registered across the preview and the final frame.
export function extended(size: Size, settings: Pick<Workflow, 'extend' | 'side'>) {
  const amount = settings.extend / 100
  const { width, height } = size
  const dx = Math.round(width * amount),
    dy = Math.round(height * amount)
  const all = settings.side === 'all'
  const x = all ? Math.round(dx / 2) : settings.side === 'left' ? dx : 0
  const y = all ? Math.round(dy / 2) : settings.side === 'top' ? dy : 0
  return {
    width: width + x + (all ? dx - x : settings.side === 'right' ? dx : 0),
    height: height + y + (all ? dy - y : settings.side === 'bottom' ? dy : 0),
    x,
    y,
  }
}

export function maskBounds(alpha: Uint8Array, size: Size) {
  const { width: w, height: h } = size
  if (alpha.length !== w * h) throw Error('选区尺寸不匹配')
  let x = w,
    y = h,
    r = 0,
    b = 0
  for (let v = 0, i = 0; v < h; v++)
    for (let u = 0; u < w; u++, i++)
      if (alpha[i]) {
        x = Math.min(x, u)
        y = Math.min(y, v)
        r = Math.max(r, u + 1)
        b = Math.max(b, v + 1)
      }
  if (r <= x || b <= y) throw Error('请用画笔涂抹需要重绘的区域')
  return { x, y, r, b }
}

// Tight brush selections need context. Use a contiguous, in-bounds crop,
// favouring a square region while still covering long objects and corners.
export function focusBox(alpha: Uint8Array, size: Size, task?: RegionTask): Box {
  const { width: w, height: h } = size
  const { x, y, r, b } = maskBounds(alpha, size)
  // Keep a little more of the scene for perspective and occlusion when
  // replacing an item. For a tiny speck, spend more pixels on the defect.
  const minimum = task === 'remove' ? 0.16 : task === 'restore' ? 0.23 : 0.32
  const context = task === 'replace' ? 1.94 : task === 'restore' ? 1.8 : 1.65
  const edge = Math.max(Math.max(r - x, b - y) * context, Math.min(w, h) * minimum, 128)
  const cw = Math.min(w, Math.ceil(edge)),
    ch = Math.min(h, Math.ceil(edge))
  return {
    x: limit(Math.round((x + r - cw) / 2), 0, w - cw) / w,
    y: limit(Math.round((y + b - ch) / 2), 0, h - ch) / h,
    w: cw / w,
    h: ch / h,
  }
}
export function layout(source: Size, w: Workflow, box = entire) {
  // HTMLCanvasElement dimensions live on its prototype. A spread would
  // silently discard them, although the structural type still satisfies Size.
  const extend =
    w.mode === 'extend' ? extended(source, w) : { width: source.width, height: source.height, x: 0, y: 0 }
  const ratio =
    w.mode === 'draw' || w.mode === 'insert'
      ? ratios[w.aspect]
      : (extend.width * box.w) / (extend.height * box.h)
  if (ratio < 1 / 12 || ratio > 12) throw Error('画幅过窄，请先裁剪再生成')
  const inference = diffusionSize(ratio, w.resolution)
  return { inference, extend }
}

// Inward feathering only. A pixel outside a hard mask must never acquire a
// synthetic value, even at a high blend amount or on a tiny selection.
export function soften(alpha: Uint8Array, width: number, height: number, radius: number) {
  if (alpha.length !== width * height) throw Error('选区尺寸不匹配')
  if (radius <= 0) return alpha
  const r = Math.min(128, Math.round(radius))
  const sum = new Uint32Array((width + 1) * (height + 1)),
    stride = width + 1
  for (let y = 0; y < height; y++) {
    let total = 0
    for (let x = 0; x < width; x++) {
      total += alpha[y * width + x]
      sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1] + total
    }
  }
  const out = alpha.slice()
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - r),
      bottom = Math.min(height, y + r + 1)
    for (let x = 0, i = y * width; x < width; x++, i++) {
      if (!alpha[i]) continue
      const left = Math.max(0, x - r),
        right = Math.min(width, x + r + 1)
      const n =
        sum[bottom * stride + right] +
        sum[top * stride + left] -
        sum[bottom * stride + left] -
        sum[top * stride + right]
      const coverage = n / ((bottom - top) * (right - left) * 255)
      const t = limit((coverage - 0.42) / 0.52, 0, 1)
      // A brush narrower than the feather radius still needs a visible core.
      // Never restore any opacity at pixels excluded by the source mask.
      out[i] = Math.min(
        alpha[i],
        Math.max(Math.round(alpha[i] * 0.12), Math.round(255 * t * t * (3 - 2 * t))),
      )
    }
  }
  return out
}
