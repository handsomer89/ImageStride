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

// Trace the same inverse field for packed RGB16 stripes and legacy RGBA.
export function warpField(width: number, height: number, warps: Warp[]) {
  const strokes = stamps(width, height, warps).reverse()
  if (!strokes.length) return
  const tile = 32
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
