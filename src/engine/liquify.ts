import { sameEdit } from '../core/equality.ts'

/** 起点和位移分别以完整画布宽、高为单位，半径以画布宽度为单位。 */
export type Warp = { x: number; y: number; dx: number; dy: number; r: number }
type Stamp = Warp & { radius2: number; shift2: number }

function stamps(width: number, height: number, warps: Warp[]) {
  const result: Stamp[] = []
  for (const warp of warps) {
    const x = warp.x * width,
      y = warp.y * height
    const r = warp.r * width,
      vx = warp.dx * width,
      vy = warp.dy * height
    const distance = Math.hypot(vx, vy)
    if (!(r > 0 && distance > 0) || ![x, y, r, distance].every(Number.isFinite)) continue
    // 将长拖动拆成连续短步，限制单步位移，避免拉伸时出现折叠。
    const steps = Math.ceil(distance / (r * 0.4))
    if (!Number.isSafeInteger(steps) || steps > 4 * (width + height)) continue
    const dx = vx / steps,
      dy = vy / steps
    for (let n = 0; n < steps; n++) {
      const cx = x + n * dx,
        cy = y + n * dy
      if (cx + r <= 0 || cy + r <= 0 || cx - r >= width - 1 || cy - r >= height - 1) continue
      result.push({ x: cx, y: cy, dx, dy, r, radius2: r * r, shift2: dx * dx + dy * dy })
    }
  }
  return result
}

// 双线性采样前按透明度加权，防止透明区域中的隐藏颜色渗入边缘。
function sample(src: ImageData, out: Uint8ClampedArray, i: number, x: number, y: number) {
  const { data, width, height } = src
  x = Math.min(width - 1, Math.max(0, x))
  y = Math.min(height - 1, Math.max(0, y))
  const left = Math.floor(x),
    top = Math.floor(y)
  const u = x - left,
    v = y - top
  const a = 4 * (top * width + left)
  const b = left + 1 < width ? a + 4 : a
  const row = top + 1 < height ? 4 * width : 0
  const c = a + row,
    d = b + row
  const wa = (1 - u) * (1 - v) * data[a + 3]
  const wb = u * (1 - v) * data[b + 3]
  const wc = (1 - u) * v * data[c + 3]
  const wd = u * v * data[d + 3]
  const alpha = wa + wb + wc + wd
  out[i + 3] = alpha
  for (let k = 0; k < 3; k++) {
    out[i + k] =
      alpha > 0 ? (data[a + k] * wa + data[b + k] * wb + data[c + k] * wc + data[d + k] * wd) / alpha : 0
  }
}

/** 按笔触顺序叠加形变。逆向追踪采样坐标，整组笔触只对原图插值一次。 */
export function liquify(source: ImageData, warps: Warp[], resample = sample): ImageData {
  if (!warps.length) return source
  const { width, height } = source
  const trace = warpField(width, height, warps)
  if (!trace) return source
  const output = new ImageData(width, height)
  output.data.set(source.data)
  trace(0, height, (pixel, x, y) => resample(source, output.data, pixel * 4, x, y))
  return output
}

const fieldTile = 32

// The inverse field visits newly appended stamps first. An output coordinate
// outside all their circles is therefore unchanged, even when older strokes
// subsequently trace across those circles. Align to the original row tiles
// so the spatial culling and sampling arithmetic remain identical.
export function appendedWarpRows(width: number, height: number, previous: Warp[], next: Warp[], rows = fieldTile) {
  if (previous.length > next.length || !previous.every((p, i) => {
    const q = next[i]
    return p.x === q.x && p.y === q.y && p.dx === q.dx && p.dy === q.dy && p.r === q.r
  })) return
  let first = height, end = 0
  for (const stamp of stamps(width, height, next.slice(previous.length))) {
    first = Math.min(first, Math.floor((stamp.y - stamp.r) / rows) * rows)
    end = Math.max(end, Math.ceil((stamp.y + stamp.r) / rows) * rows)
  }
  return end > first ? [Math.max(0, first), Math.min(height, end)] as const : [0, 0] as const
}

// Owned only by a private draft worker. The published bitmap is a snapshot;
// the cache is never transferred or handed to downstream in-place edits.
export function previewLiquify() {
  let source: ImageData | undefined, output: ImageData | undefined, previous: Warp[] = [], state: unknown
  function clear() { source = output = undefined; previous = []; state = undefined }
  return {
    clear,
    // The first ordinary render already owns a correct frame. If a memory
    // sample is available, retain it rather than calculating it a second time.
    remember(input: ImageData, warps: Warp[], frame: ImageData, key?: unknown) {
      if (frame === input) { clear(); return }
      source = input
      output = frame
      previous = warps.map(stroke => ({ ...stroke }))
      state = key
    },
    render(input: ImageData, warps: Warp[], resample = sample, key?: unknown) {
      const { width, height } = input
      const dirty = source === input && output && sameEdit(state, key) ? appendedWarpRows(width, height, previous, warps) : undefined
      if (!dirty) {
        const frame = liquify(input, warps, resample)
        if (frame === input) { clear(); return frame }
        source = input
        output = frame
      } else if (dirty[1] > dirty[0]) {
        const first = dirty[0] * width * 4, end = dirty[1] * width * 4
        // Reset the overwritten rows to the unwarped source, then replay
        // every relevant stroke. Never sample from the cached deformation.
        output!.data.set(input.data.subarray(first, end), first)
        warpField(width, height, warps)?.(dirty[0], dirty[1], (pixel, x, y) =>
          resample(input, output!.data, pixel * 4, x, y))
      }
      previous = warps.map(stroke => ({ ...stroke }))
      state = key
      return output!
    },
    get bytes() { return output?.data.byteLength ?? 0 },
  }
}

// Trace the same inverse field for packed RGB16 stripes and legacy RGBA.
export function warpField(width: number, height: number, warps: Warp[]) {
  const strokes = stamps(width, height, warps).reverse()
  if (!strokes.length) return
  const tile = fieldTile
  const active: Stamp[] = []
  return (start: number, end: number, resample: (pixel: number, sx: number, sy: number) => void) => {
    for (let ty = start; ty < end; ty += tile) {
      for (let tx = 0; tx < width; tx += tile) {
        const stopX = Math.min(width, tx + tile),
          stopY = Math.min(end, ty + tile)
        // 逐步扩展可能访问的区域，跳过无关笔触，同时保留跨分块边界的位移。
        let x0 = tx,
          y0 = ty,
          x1 = stopX - 1,
          y1 = stopY - 1
        active.length = 0
        for (const s of strokes) {
          if (x1 <= s.x - s.r || x0 >= s.x + s.r || y1 <= s.y - s.r || y0 >= s.y + s.r) continue
          active.push(s)
          x0 = Math.min(x0, Math.max(x0, s.x - s.r) - s.dx)
          x1 = Math.max(x1, Math.min(x1, s.x + s.r) - s.dx)
          y0 = Math.min(y0, Math.max(y0, s.y - s.r) - s.dy)
          y1 = Math.max(y1, Math.min(y1, s.y + s.r) - s.dy)
        }
        if (!active.length) continue
        for (let y = ty; y < stopY; y++) {
          for (let x = tx; x < stopX; x++) {
            let px = x,
              py = y
            for (const s of active) {
              const u = px - s.x,
                v = py - s.y
              const inside = s.radius2 - u * u - v * v
              if (inside <= 0) continue
              // 终点处权重恰好为 1，圆周处权重和一阶导数均为 0。
              const t = inside / (s.radius2 + s.shift2 - 2 * (u * s.dx + v * s.dy))
              px -= s.dx * t * t
              py -= s.dy * t * t
            }
            if (px !== x || py !== y) resample(y * width + x, px, py)
          }
        }
      }
    }
  }
}
