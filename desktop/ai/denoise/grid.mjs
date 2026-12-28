// Pure geometry shared by the renderer, IPC validator and utility process.
// Only the trusted memory profile selects the tile size.
export const halo = 32
const overlap = 64
const ease = (t) => t * t * (3 - 2 * t)

function reflect(p, n) {
  if (n === 1) return 0
  const j = Math.abs(p) % (2 * n - 2)
  return j < n ? j : 2 * n - 2 - j
}

export function validPhotoSize(width, height) {
  return (
    [width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 12000) && width * height <= 64000000
  )
}

// Larger photos are only accepted as coordinates of bounded windows. Keep
// the previous ceiling on actual RGBA buffers, including legacy callers.
export function validSize(width, height) {
  return validPhotoSize(width, height) && width * height <= 48000000
}

// 7×7 export windows in the normal profile are at most 2816².
// Always require the exact, non-shared, fixed backing store on both sides
// of the utility-process boundary. The grid itself is checked separately.
export function validRgb16Window({ width, height, rgba, rgb16, transfer, denoiseWindow }) {
  return validSize(width, height) && width <= 2816 && height <= 2816 &&
    rgba === undefined && !!denoiseWindow && (transfer === 'linear' || transfer === 'srgb') &&
    rgb16 instanceof Uint16Array && rgb16.length === width * height * 3 &&
    rgb16.buffer instanceof ArrayBuffer && !rgb16.buffer.resizable &&
    !rgb16.byteOffset && rgb16.buffer.byteLength === rgb16.byteLength
}

export function validRect(width, height, rect) {
  if (!rect || typeof rect !== 'object' || Array.isArray(rect)) return false
  const { x, y, w, h } = rect
  return (
    [x, y, w, h].every(Number.isSafeInteger) &&
    x >= 0 &&
    y >= 0 &&
    w > 0 &&
    h > 0 &&
    x + w <= width &&
    y + h <= height
  )
}

function axis(length, compact, start, span) {
  const size = Math.min(compact ? 384 : 512, Math.max(160, Math.ceil((length + 2 * halo) / 16) * 16))
  const inner = size - 2 * halo
  const step = inner - overlap
  const count = Math.ceil(Math.max(0, length - inner) / step) + 1
  const segments = []
  let min = length,
    max = -1
  for (let i = 0; i < count; i++) {
    const origin = i * step
    const from = Math.max(0, start - origin)
    const end = Math.min(inner, start + span - origin)
    if (from >= end) continue
    const weights = new Float32Array(inner)
    for (let j = from; j < end; j++) {
      if (i && j < overlap) weights[j] = ease((j + 0.5) / overlap)
      else if (i + 1 < count && j >= step) weights[j] = 1 - ease((j - step + 0.5) / overlap)
      else weights[j] = 1
    }
    // The last, partly empty tile may reflect far back into the image. Its
    // minimum source coordinate can be smaller than origin minus the halo.
    const lookup = new Int32Array(size)
    for (let j = 0; j < size; j++) {
      const p = reflect(origin + j - halo, length)
      lookup[j] = p
      min = Math.min(min, p)
      max = Math.max(max, p)
    }
    segments.push({ origin, from, end, weights, lookup })
  }
  return { size, inner, step, segments, min, max }
}

export function tileGrid(width, height, rect, compact) {
  if (!validPhotoSize(width, height)) throw new RangeError('降噪原图尺寸无效')
  const roi = rect === undefined ? { x: 0, y: 0, w: width, h: height } : rect
  if (!validRect(width, height, roi)) throw new RangeError('降噪预览范围无效')
  const xs = axis(width, compact, roi.x, roi.w)
  const ys = axis(height, compact, roi.y, roi.h)
  const box = { x: xs.min, y: ys.min, w: xs.max - xs.min + 1, h: ys.max - ys.min + 1 }
  return { roi, xs, ys, box }
}

function localize(axis, offset) {
  for (const segment of axis.segments) {
    segment.origin -= offset
    const lookup = segment.lookup
    for (let j = 0; j < lookup.length; j++) lookup[j] -= offset
  }
}

// The compact packet's width/height are its physical buffer dimensions.
// rect always uses full-image coordinates, just as with a full-frame request.
export function denoisePlan({ width, height, compact, rect, model, denoiseWindow: source }) {
  if (!validSize(width, height)) throw new RangeError('降噪输入尺寸无效')
  if (source === undefined) return tileGrid(width, height, rect, compact)
  const invalid = () => new RangeError('降噪局部数据与原图不匹配')
  if (
    !source ||
    typeof source !== 'object' ||
    Array.isArray(source) ||
    !rect ||
    !['denoise', 'drunet'].includes(model)
  )
    throw invalid()
  if (Object.keys(source).some((key) => !['fullWidth', 'fullHeight', 'x', 'y', 'noiseBin'].includes(key)))
    throw invalid()
  const { fullWidth, fullHeight, x, y, noiseBin } = source
  if (model === 'drunet') {
    if (!Number.isSafeInteger(noiseBin) || noiseBin < 0 || noiseBin > 2040) throw invalid()
  } else if (noiseBin !== undefined) throw invalid()
  const { box, xs, ys } = tileGrid(fullWidth, fullHeight, rect, compact)
  if (box.x !== x || box.y !== y || box.w !== width || box.h !== height) throw invalid()
  localize(xs, x)
  localize(ys, y)
  return { xs, ys, box, roi: { x: rect.x - x, y: rect.y - y, w: rect.w, h: rect.h } }
}
