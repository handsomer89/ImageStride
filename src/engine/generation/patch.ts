import { diffusionSize, entire, limit, maskBounds, type Box, type Size } from './geometry.ts'
import { normalizeOpacity } from './alpha.ts'
import type { RegionTask } from './workflow.ts'

// Coordinates here always refer to the final, rotated and cropped photograph.
// Keep the two edges independently rounded. Rounding the length of an already
// rounded origin can displace a tiny target by a whole destination pixel.
export function patchBounds(box: Box, frame: Size) {
  const left = limit(Math.round(frame.width * box.x), 0, frame.width - 1)
  const top = limit(Math.round(frame.height * box.y), 0, frame.height - 1)
  const width = limit(Math.round(frame.width * (box.x + box.w)) - left, 1, frame.width - left)
  const height = limit(Math.round(frame.height * (box.y + box.h)) - top, 1, frame.height - top)
  return { left, top, width, height }
}

// A patch has its own registration, relative to the crop at creation time.
// The layer renderer later transforms that rectangle along with the photo.
export function patchArea(crop: Box | null, box: Box): Box {
  const c = crop ?? entire
  return { x: c.x + box.x * c.w, y: c.y + box.y * c.h, w: box.w * c.w, h: box.h * c.h }
}

export function patchReferenceSize(ref: Size, compact: boolean) {
  // The main process checks the third image separately (max 300,000 pixels).
  return diffusionSize(ref.width / ref.height, compact ? 384 : 512)
}

// A fill is conditioned on a black/white map, never a coloured overlay. The
// guide is allowed to be sharp. The editable mask retains its soft boundary.
export function prepareGuide(guide: Uint8Array, size?: Size) {
  if (
    size &&
    (!Number.isInteger(size.width) ||
      !Number.isInteger(size.height) ||
      size.width <= 0 ||
      size.height <= 0 ||
      guide.length !== size.width * size.height * 4)
  )
    throw Error('局部引导图尺寸不匹配')
  let count = 0
  for (let i = 0; i < guide.length; i += 4) {
    const v = guide[i] >= 24 ? 255 : 0
    guide[i] = guide[i + 1] = guide[i + 2] = v
    guide[i + 3] = 255
    if (v) count++
  }
  if (!count) throw Error('选区在当前生成尺寸下太小，请适当扩大涂抹范围。')
  if (!size || count * 4 === guide.length) return

  // Flood the exterior black pixels from the frame. Four-way connectivity
  // keeps even a diagonally enclosed one-pixel cutout out of the margin.
  const { width, height } = size
  const pixels = width * height
  const outside = new Uint8Array(pixels)
  const queue = new Uint32Array(pixels - count)
  let end = 0
  function visit(i: number, add: (index: number) => void) {
    const x = i % width
    if (x > 0) add(i - 1)
    if (x + 1 < width) add(i + 1)
    if (i >= width) add(i - width)
    if (i + width < pixels) add(i + width)
  }
  function flood(i: number) {
    if (guide[i * 4] || outside[i]) return
    outside[i] = 1
    queue[end++] = i
  }
  for (let x = 0; x < width; x++) {
    flood(x)
    flood(pixels - width + x)
  }
  for (let i = width; i < pixels - width; i += width) {
    flood(i)
    flood(i + width - 1)
  }
  for (let k = 0; k < end; k++) visit(queue[k], flood)

  // Give the model a small overdraw allowance. Only the conditioning image
  // changes; clipPatch still uses the original, unexpanded selection.
  const margin = limit(Math.round(Math.sqrt(pixels) / 512), 1, 3)
  end = 0
  function grow(i: number) {
    if (!outside[i]) return
    outside[i] = 0
    queue[end++] = i
  }
  for (let i = 0; i < pixels; i++) if (guide[i * 4]) visit(i, grow)
  for (let ring = 1, start = 0; ring < margin; ring++) {
    const stop = end
    while (start < stop) visit(queue[start++], grow)
  }
  for (let k = 0; k < end; k++) {
    const p = queue[k] * 4
    guide[p] = guide[p + 1] = guide[p + 2] = 255
  }
}

// Reconcile small mismatches in illumination at the join. Adjacent cells
// sample only *unselected*, opaque pixels. A large difference usually means
// changed structure, so do not learn a colour offset from that pixel. Decay
// towards the interior rather than tinting the entire replacement object.
export function matchPatch(
  source: Uint8Array,
  result: Uint8ClampedArray,
  guide: Uint8Array,
  size: Size,
  task?: RegionTask,
) {
  const { width, height } = size
  if (
    source.length !== width * height * 4 ||
    result.length !== source.length ||
    guide.length !== source.length
  )
    throw Error('局部结果与取景尺寸不一致')
  const cell = Math.round(limit(Math.min(width, height) / 52, 5, 24))
  const cols = Math.ceil(width / cell) + 1,
    rows = Math.ceil(height / cell) + 1
  const grid = new Float32Array(cols * rows * 4)
  const delta = new Float32Array(grid.length)
  let support = 0,
    visible = false
  for (let y = 0, p = 0; y < height; y++)
    for (let x = 0; x < width; x++, p += 4) {
      if (guide[p]) {
        if (result[p + 3] > 11) visible = true
        continue
      }
      if (source[p + 3] < 250 || result[p + 3] < 250) continue
      const dr = source[p] - result[p],
        dg = source[p + 1] - result[p + 1],
        db = source[p + 2] - result[p + 2]
      const difference = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db))
      if (difference >= 56) continue
      const weight = Math.min(1, (56 - difference) / 35)
      const k = 4 * (Math.round(y / cell) * cols + Math.round(x / cell))
      grid[k] += weight * dr
      grid[k + 1] += weight * dg
      grid[k + 2] += weight * db
      grid[k + 3] += weight
      support++
    }
  if (!visible) throw Error('这次结果在选区内完全透明，请调整指令或扩大选区后重试。')
  if (!support) return
  const strength = task === 'replace' ? 0.64 : 0.92
  for (let v = 0; v < rows; v++)
    for (let u = 0; u < cols; u++) {
      const k = 4 * (v * cols + u)
      for (let j = Math.max(0, v - 2); j <= Math.min(rows - 1, v + 2); j++)
        for (let i = Math.max(0, u - 2); i <= Math.min(cols - 1, u + 2); i++) {
          const q = 4 * (j * cols + i),
            weight = (3 - Math.abs(j - v)) * (3 - Math.abs(i - u))
          for (let c = 0; c < 4; c++) delta[k + c] += grid[q + c] * weight
        }
      const norm = strength / Math.max(delta[k + 3], cell * cell * 18)
      for (let c = 0; c < 3; c++) delta[k + c] = limit(delta[k + c] * norm, -24, 24)
    }
  for (let y = 0, p = 0; y < height; y++) {
    const v = Math.floor(y / cell),
      fy = y / cell - v
    for (let x = 0; x < width; x++, p += 4) {
      if (!guide[p] || !result[p + 3]) continue
      const u = Math.floor(x / cell),
        fx = x / cell - u
      const i = 4 * (v * cols + u),
        j = i + 4 * cols
      for (let c = 0; c < 3; c++) {
        const top = delta[i + c] * (1 - fx) + delta[i + 4 + c] * fx
        const bottom = delta[j + c] * (1 - fx) + delta[j + 4 + c] * fx
        result[p + c] += top * (1 - fy) + bottom * fy
      }
    }
  }
}

export type PatchMask = Size & { alpha: Uint8Array }

// Trim the context from an editable photograph-registered layer. At normal
// selection sizes one stored pixel then maps to one exported photo pixel.
// Only interactive inspection uses the smaller proxy. The layer saved into
// a project follows the same 64 MP budget as the final composition.
export function stampLayout(mask: PatchMask, frame: Size, proxy = false) {
  const { x, y, r, b } = maskBounds(mask.alpha, mask)
  const left = Math.max(0, Math.floor((x * frame.width) / mask.width) - 2)
  const top = Math.max(0, Math.floor((y * frame.height) / mask.height) - 2)
  const width = Math.min(frame.width, Math.ceil((r * frame.width) / mask.width) + 2) - left
  const height = Math.min(frame.height, Math.ceil((b * frame.height) / mask.height) + 2) - top
  const maxEdge = proxy ? 2048 : 16384
  const pixels = proxy ? 2560000 : 64000000
  const scale = Math.min(1, maxEdge / Math.max(width, height), Math.sqrt(pixels / (width * height)))
  return {
    left,
    top,
    area: { x: left / frame.width, y: top / frame.height, w: width / frame.width, h: height / frame.height },
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
    reduced: scale < 1,
  }
}

// Sample exactly once at the centres of the final output pixels. Ordinary
// image resampling of a mask can bring paint into a fully erased pixel.
// Restrict interpolated opacity by the cell beneath this pixel. A hard
// exclusion always wins, including holes surrounded by opaque paint.
export function clipPatch(
  image: ImageData,
  box: Box,
  mask: PatchMask,
  softened: Uint8Array,
  nativeAlpha = false,
) {
  const { width: w, height: h, alpha } = mask
  const { width, height, data } = image
  if (softened.length !== w * h || alpha.length !== softened.length || data.length !== width * height * 4)
    throw Error('局部补片与选区尺寸不一致')
  const sx = (box.w * w) / width,
    sy = (box.h * h) / height
  const horizontal = new Int32Array(width * 2),
    fractions = new Float32Array(width)
  for (let x = 0; x < width; x++) {
    const u = limit(box.x * w + (x + 0.5) * sx, 0, w - 0.5)
    horizontal[x] = Math.floor(u + 1e-9)
    horizontal[x + width] = Math.floor(Math.max(0, u - 0.5))
    fractions[x] = Math.max(0, u - 0.5) - horizontal[x + width]
  }
  for (let y = 0, p = 0; y < height; y++) {
    const v = limit(box.y * h + (y + 0.5) * sy, 0, h - 0.5)
    const at = Math.floor(v + 1e-9) * w
    const row = Math.floor(Math.max(0, v - 0.5))
    const fy = Math.max(0, v - 0.5) - row
    const top = row * w,
      bottom = Math.min(row + 1, h - 1) * w
    for (let x = 0; x < width; x++, p += 4) {
      const bound = alpha[at + horizontal[x]]
      let coverage = 0
      if (bound && data[p + 3]) {
        const left = horizontal[x + width]
        const right = Math.min(w - 1, left + 1),
          fx = fractions[x]
        const a = softened[top + left] * (1 - fx) + softened[top + right] * fx
        const b = softened[bottom + left] * (1 - fx) + softened[bottom + right] * fx
        const soft = a * (1 - fy) + b * fy
        // An RGBA clothing result already carries coverage. Cap it instead
        // of squaring its alpha, but still enforce every erased source cell.
        coverage = nativeAlpha
          ? Math.min(bound, Math.round(soft), normalizeOpacity(data[p + 3]))
          : Math.min(bound, Math.round((soft * data[p + 3]) / 255))
      }
      data[p + 3] = coverage
      if (!coverage) data[p] = data[p + 1] = data[p + 2] = 0
    }
  }
}
