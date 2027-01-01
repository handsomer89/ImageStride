import { gains } from './imaging.ts'

/** 位置、半径、亮度范围和羽化使用百分数。角度从向右开始，顺时针为正。 */
export type LocalAdjust = {
  kind: 'radial' | 'linear' | 'luminance'
  x: number
  y: number
  rx: number
  ry: number
  angle: number
  low: number
  high: number
  feather: number
  invert: boolean
  exposure: number
  temp: number
  saturation: number
}

export const localDefaults: LocalAdjust = {
  kind: 'radial',
  x: 50,
  y: 50,
  rx: 28,
  ry: 37,
  angle: 0,
  low: 35,
  high: 70,
  feather: 45,
  invert: false,
  exposure: 0,
  temp: 0,
  saturation: 0,
}

function smooth(t: number) {
  return t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
}

// 以像素中心为采样点，避免预览缩放或翻转造成半像素偏移。
export function maskFor(w: number, h: number, local: LocalAdjust) {
  const feather = local.feather / 100
  const angle = (local.angle * Math.PI) / 180
  const cos = Math.abs(local.angle) === 90 ? 0 : Math.cos(angle)
  const sin = local.angle % 180 ? Math.sin(angle) : 0
  if (local.kind === 'linear') {
    // 将全幅投影到渐变的法线。位置沿该方向移动，羽化控制过渡宽度。
    const length = w * Math.abs(cos) + h * Math.abs(sin)
    const center = (local.x / 100 - 0.5) * length
    return (x: number, y: number) => {
      const d = (x + 0.5 - w / 2) * cos + (y + 0.5 - h / 2) * sin - center
      return feather ? smooth(0.5 + d / (feather * length)) : Number(d >= 0)
    }
  }
  if (local.kind === 'luminance') {
    const lo = local.low / 100,
      hi = local.high / 100
    return (_x: number, _y: number, r: number, g: number, b: number) => {
      const level = (299 * r + 587 * g + 114 * b) / 255000
      const outside = Math.max(lo - level, level - hi)
      return outside <= 0 ? 1 : feather ? smooth(1 - (2 * outside) / feather) : 0
    }
  }
  const cx = (w * local.x) / 100,
    cy = (h * local.y) / 100
  const rx = (w * Math.max(1, local.rx)) / 100,
    ry = (h * Math.max(1, local.ry)) / 100
  const core = (1 - feather) ** 2
  return (x: number, y: number) => {
    const dx = x + 0.5 - cx,
      dy = y + 0.5 - cy
    const u = (dx * cos + dy * sin) / rx,
      v = (dy * cos - dx * sin) / ry
    const d2 = u * u + v * v
    if (d2 <= core) return 1
    return d2 >= 1 ? 0 : smooth((1 - Math.sqrt(d2)) / feather)
  }
}

const limit = (v: number) => Math.max(0, Math.min(255, v))

// Test the same pixel centres as the renderer. A linear ramp reaches both
// extrema at corners, as does the greatest distance from an ellipse centre.
export function hasLocalAdjustment(local: LocalAdjust | undefined, width: number, height: number) {
  if (!local || !(local.exposure || local.temp || local.saturation)) return false
  if (local.kind === 'luminance') return !local.invert || local.low > 0 || local.high < 100
  if (local.kind === 'radial' && !local.invert) return true
  const weight = maskFor(width, height, local)
  for (const x of [0, width - 1]) {
    for (const y of [0, height - 1]) {
      const value = weight(x, y, 0, 0, 0)
      if (local.invert ? value < 1 : value > 0) return true
    }
  }
  return false
}

/** 对未裁剪图像应用局部调色。红色蒙版只在预览时叠加，不保存到编辑参数。 */
export function applyLocal(input: ImageData, local: LocalAdjust, overlay = false, domain?: import('./nativeWindow.ts').Domain): ImageData {
  const { exposure, temp, saturation } = local
  if (!overlay && !exposure && !temp && !saturation) return input
  const { width, height, data } = input
  const weight = maskFor(domain?.width ?? width, domain?.height ?? height, local)
  const output = new ImageData(width, height)
  const out = output.data
  out.set(data)
  const reds = gains(exposure + temp * 0.006)
  const greens = gains(exposure)
  const blues = gains(exposure - temp * 0.008)
  const sat = 1 + saturation / 100
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (!data[i + 3]) continue
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      const mask = weight(x + (domain?.x ?? 0), y + (domain?.y ?? 0), r, g, b)
      const alpha = local.invert ? 1 - mask : mask
      if (alpha <= 0) continue
      const rr = reds[r],
        gg = greens[g],
        bb = blues[b]
      const lum = 0.299 * rr + 0.587 * gg + 0.114 * bb
      out[i] = r + alpha * (limit(lum + sat * (rr - lum)) - r)
      out[i + 1] = g + alpha * (limit(lum + sat * (gg - lum)) - g)
      out[i + 2] = b + alpha * (limit(lum + sat * (bb - lum)) - b)
      if (overlay) {
        const opacity = 0.52 * alpha
        out[i] += opacity * (255 - out[i])
        out[i + 1] += opacity * (42 - out[i + 1])
        out[i + 2] += opacity * (64 - out[i + 2])
      }
    }
  }
  return output
}
