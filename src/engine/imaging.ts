import type { Rgb16 } from './precision/surface.ts'
import { code, delayedRows, level } from './precision/retouchSurface.ts'

/** Canvas 的 8 位 sRGB 像素。曝光以 EV 计，其余参数以百分比计。 */
export const defaults = {
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  temp: 0,
  tint: 0,
  vibrance: 0,
  saturation: 0,
  vignette: 0,
  sharpness: 0,
  grain: 0,
  smooth: 0,
  even: 0,
  brighten: 0,
}
export type Adjustments = typeof defaults

export function histogram(image: ImageData): number[][] {
  const red = new Array<number>(256).fill(0)
  const green = new Array<number>(256).fill(0)
  const blue = new Array<number>(256).fill(0)
  const pixels = image.data
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue
    red[pixels[i]]++
    green[pixels[i + 1]]++
    blue[pixels[i + 2]]++
  }
  return [red, green, blue]
}

const clamp = (x: number) => Math.min(1, Math.max(0, x))
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b

// 线性光中调整曝光和色平衡。查表避免为每个像素重复做幂运算。
export function gains(stops: number) {
  const table = new Float32Array(256)
  const gain = 2 ** stops
  for (let i = 0; i < 256; i++) {
    const x = i / 255
    const y = gain * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
    table[i] = 255 * Math.min(1, y <= 0.0031308 ? y * 12.92 : 1.055 * y ** (1 / 2.4) - 0.055)
  }
  return table
}

// 在近似线性亮度 x² 上平滑增减明暗比 x²/(1-x²)。黑白端点不动，
// 中灰附近的变化接近日常调色的曝光步幅，负档是正档的逆变换。
// 在查表阶段计算，避免每个像素多做开方或提前量化白平衡结果。
const softScale = 1.6
export function softResponse(stops: number) {
  const gain = 2 ** (softScale * stops)
  return (level: number) => level * Math.sqrt(gain / (1 + (gain - 1) * (level / 255) ** 2))
}

/** 软曝光在这一坐标中的平移量即曝光档数。测光时只取非剪切的像素。 */
export function softCoordinate(level: number) {
  const y = (level / 255) ** 2
  return Math.log2(y / (1 - y)) / softScale
}

/** 基础调色的 CPU、WebGL 和导出共享同一组 256 阶浮点查找表。 */
export function colorGains(a: Adjustments, softExposure = false) {
  const soft = softExposure && a.exposure !== 0
  const ev = soft ? 0 : a.exposure
  const red = gains(ev + a.temp * 0.006 + a.tint * 0.003)
  const green = gains(ev - a.tint * 0.004)
  const blue = gains(ev - a.temp * 0.008 + a.tint * 0.003)
  if (soft) {
    const apply = softResponse(a.exposure)
    for (const channel of [red, green, blue])
      for (let i = 0; i < channel.length; i++) channel[i] = apply(channel[i])
  }
  return { red, green, blue }
}

// 两端使用单调曲线，过渡点处斜率为 1，避免在灰阶渐变中造成断层。
export function tonalDelta(a: Adjustments) {
  const table = new Float32Array(4096)
  const shadowGain = 2 ** (a.shadows / 55) - 1
  const lightGain = 2 ** (-a.highlights / 55) - 1
  const contrast = a.contrast / 100
  for (let i = 0; i < table.length; i++) {
    const x = i / 4080
    let tone = x
    const dark = Math.max(0, 1 - x / 0.68)
    const light = Math.max(0, 1 - (1 - x) / 0.68)
    tone += (x * dark * dark * shadowGain) / (1 + (1 - dark) * shadowGain)
    tone -= ((1 - x) * light * light * lightGain) / (1 + (1 - light) * lightGain)
    tone += contrast * (tone - 0.5) * (contrast < 0 ? 0.65 : 2 * tone * (1 - tone))
    tone += 0.002 * (a.blacks * (1 - tone) ** 3 + a.whites * tone ** 3)
    table[i] = (tone - x) * 255
  }
  return table
}

// 按原图的暖色相、色度、亮度生成软权重。这里没有人脸检测，暖色物体也可能受影响。
function skinWeight(y: number, r: number, b: number) {
  const red = r - y
  const yellow = y - b
  if (red <= 3 || yellow <= -5) return 0
  const chroma = red + yellow
  return (
    clamp(Math.min((red - 3) / 10, 80 - red)) *
    clamp(Math.min((yellow + 5) / 15, 100 - yellow)) *
    clamp((y - 12) / 36) *
    clamp((250 - y) / 32) *
    clamp((135 - chroma) / 53) *
    clamp((100 - Math.abs(red - yellow)) / 75)
  )
}

/**
 * 滑动窗口只保存每一列的 RGB、亮度平方与权重之和。内存随宽度增长，
 * 不需要为原尺寸照片保留多张浮点模糊图。透明邻居不参与均值计算。
 */
type Region = { x: number; y: number; size: number; smooth: number; even: number; brighten: number }
export const portraitRadius = (width: number, height: number) => Math.max(2, Math.round(Math.max(width, height) / 300))
export function portrait(source: ImageData | Rgb16, out: Uint8ClampedArray | Uint16Array, a: Adjustments, people: Region[],
  domain?: import('./nativeWindow.ts').Domain) {
  const { data, width, height } = source
  const packed = data instanceof Uint16Array
  const stride = packed ? 3 : 4
  const channel = packed ? (i: number) => level(data[i]) : (i: number) => data[i]
  if (!a.smooth && !a.even && !people.length) {
    for (let i = 0; i < data.length; i += stride) {
      if (!packed && !data[i + 3]) continue
      const y = luma(channel(i), channel(i + 1), channel(i + 2))
      const mask = skinWeight(y, channel(i), channel(i + 2))
      const lift = mask * a.brighten * 0.36 * (1 - (y / 127.5 - 1) ** 2)
      if (packed) {
        if (lift) for (let c = i; c < i + 3; c++) out[c] = code(channel(c) + lift)
      } else {
        out[i] += lift
        out[i + 1] += lift
        out[i + 2] += lift
      }
    }
    return
  }
  const full = domain ?? { width, height, x: 0, y: 0 }
  const radius = portraitRadius(full.width, full.height)
  const faces = people.map(p => ({ ...p, size: p.size * full.width,
    x: p.x * full.width - full.x, y: p.y * full.height - full.y }))
  // A row leaves the running sum one iteration after its final use.
  const ring = packed ? delayedRows({ width, height, data }, 0, height, 1, radius + 1) : undefined
  const columns = new Float64Array(width * 5)
  function addRow(row: number, sign: number) {
    if (row < 0 || row >= height) return
    let i = row * width * stride
    for (let j = 0; j < columns.length; j += 5, i += stride) {
      const r = channel(i),
        g = channel(i + 1),
        b = channel(i + 2)
      const weight = packed ? sign : data[i + 3] * sign
      const y = luma(r, g, b)
      columns[j] += r * weight
      columns[j + 1] += g * weight
      columns[j + 2] += b * weight
      columns[j + 3] += y * y * weight
      columns[j + 4] += weight
    }
  }
  for (let row = 0; row < radius && row < height; row++) addRow(row, 1)
  for (let row = 0; row < height; row++) {
    addRow(row + radius, 1)
    addRow(row - radius - 1, -1)
    ring?.start(row, row + 1)
    let sr = 0,
      sg = 0,
      sb = 0,
      sy2 = 0,
      sw = 0
    for (let x = -radius; x < width; x++) {
      const left = (x - radius - 1) * 5,
        right = (x + radius) * 5
      if (right < columns.length) {
        sr += columns[right]
        sg += columns[right + 1]
        sb += columns[right + 2]
        sy2 += columns[right + 3]
        sw += columns[right + 4]
      }
      if (left >= 0) {
        sr -= columns[left]
        sg -= columns[left + 1]
        sb -= columns[left + 2]
        sy2 -= columns[left + 3]
        sw -= columns[left + 4]
      }
      if (x < 0) continue
      const i = (row * width + x) * stride
      if (!packed && !data[i + 3]) continue
      const r = channel(i),
        g = channel(i + 1),
        b = channel(i + 2)
      const y = luma(r, g, b)
      const mask = skinWeight(y, r, b)
      if (!mask) continue
      const mean = luma(sr, sg, sb) / sw
      const delta = mean - y
      const variance = Math.max(0, sy2 / sw - mean * mean)
      // 在高反差轮廓附近减弱柔肤和匀肤。最大强度仍保留一部分细节。
      const weight = (mask * 196) / (196 + variance + delta * delta * 0.25)
      let strength = a.smooth,
        balance = a.even,
        light = a.brighten,
        nearest = 1
      for (const person of faces) {
        const dist =
          ((x - person.x) / (person.size * 0.61)) ** 2 + ((row - person.y) / (person.size * 0.74)) ** 2
        if (dist >= nearest) continue
        nearest = dist
        const blend = clamp((1 - dist) * 2.5)
        strength = a.smooth + (person.smooth - a.smooth) * blend
        balance = a.even + (person.even - a.even) * blend
        light = a.brighten + (person.brighten - a.brighten) * blend
      }
      const smooth = weight * strength * 0.0078
      const even = weight * balance * 0.009
      const lift = mask * light * 0.36 * (1 - (y / 127.5 - 1) ** 2)
      const offset = lift + delta * (smooth - even)
      const red = r + offset + even * (sr / sw - r)
      const green = g + offset + even * (sg / sw - g)
      const blue = b + offset + even * (sb / sw - b)
      if (ring) {
        const p = ring.offset(row) + 3 * x
        ring.output[p] = code(red)
        ring.output[p + 1] = code(green)
        ring.output[p + 2] = code(blue)
      } else {
        out[i] = red
        out[i + 1] = green
        out[i + 2] = blue
      }
    }
    ring?.commit(row + 1)
  }
}

function pixelLuma(pixels: Uint8ClampedArray, i: number) {
  return luma(pixels[i], pixels[i + 1], pixels[i + 2])
}

/** 所有效果都从原始像素计算。无调整时直接返回原对象，调用方应视为只读。 */
export function processImage(
  source: ImageData,
  adjustments: Adjustments,
  people: Region[] = [],
  softExposure = false,
  domain?: import('./nativeWindow.ts').Domain,
): ImageData {
  const a = { ...defaults, ...adjustments }
  const { smooth, even, brighten, exposure, temp, tint, ...effects } = a
  const withSkin = smooth || even || brighten || people.length
  const withEffects = Object.values(effects).some(Boolean)
  const withGlobal = exposure || temp || tint || withEffects
  if (!withSkin && !withGlobal) return source
  const { data, width, height } = source
  const result = new ImageData(width, height)
  const out = result.data
  if (withSkin) {
    out.set(data)
    portrait(source, out, a, people)
    if (!withGlobal) return result
  }
  const colors = withSkin ? out : data
  const { red, green, blue } = colorGains(a, softExposure)
  // 仅曝光和白平衡时三个通道独立。用与写入目标相同的取整规则
  // 预量化查找表，跳过逐像素的亮度计算。透明像素保留原始 RGB。
  if (!withEffects) {
    const r = new Uint8ClampedArray(red)
    const g = new Uint8ClampedArray(green)
    const b = new Uint8ClampedArray(blue)
    for (let i = 0; i < data.length; i += 4) {
      const alpha = data[i + 3]
      out[i] = alpha ? r[colors[i]] : data[i]
      out[i + 1] = alpha ? g[colors[i + 1]] : data[i + 1]
      out[i + 2] = alpha ? b[colors[i + 2]] : data[i + 2]
      out[i + 3] = alpha
    }
    return result
  }
  const tone = tonalDelta(a)
  const sat = 1 + a.saturation / 100,
    vibrance = a.vibrance / 100
  const { x: ox, y: oy, width: fullWidth, height: fullHeight } = domain ?? { x: 0, y: 0, width, height }
  const vignette = a.vignette * 0.0065
  const grain = a.grain * 0.0012
  let noise = 0x7a61bcd
  const stride = width * 4
  for (let row = 0; row < height; row++) {
    const dy2 = ((2 * (row + oy) + 1) / fullHeight - 1) ** 2
    for (let x = 0; x < width; x++) {
      const i = row * stride + 4 * x
      out[i + 3] = data[i + 3]
      if (!data[i + 3]) {
        out[i] = data[i]
        out[i + 1] = data[i + 1]
        out[i + 2] = data[i + 2]
        continue
      }
      const r = red[colors[i]],
        g = green[colors[i + 1]],
        b = blue[colors[i + 2]]
      const y = luma(r, g, b)
      let light = y + tone[(y * 16 + 0.5) | 0]
      let saturation = sat
      if (vibrance) {
        const chroma = (Math.max(r, g, b) - Math.min(r, g, b)) / 255
        saturation *= 1 + vibrance * (1 - chroma) ** 2
      }
      if (
        a.sharpness &&
        row &&
        x &&
        x + 1 < width &&
        row + 1 < height &&
        data[i - 1] &&
        data[i + 7] &&
        data[i + 3 - stride] &&
        data[i + 3 + stride]
      ) {
        const detail =
          pixelLuma(data, i) -
          (pixelLuma(data, i - 4) +
            pixelLuma(data, i + 4) +
            pixelLuma(data, i - stride) +
            pixelLuma(data, i + stride)) *
            0.25
        light += (a.sharpness * 0.018 * detail) / (1 + Math.abs(detail) / 24)
      }
      if (vignette) {
        const d2 = dy2 + ((2 * (x + ox) + 1) / fullWidth - 1) ** 2
        const shade = 1 - vignette * d2 * (0.24 + d2 * 0.13)
        light *= shade
        saturation *= shade
      }
      if (grain) {
        // 固定种子使同一分辨率重复渲染时颗粒稳定。
        noise ^= noise << 13
        noise ^= noise >>> 17
        noise ^= noise << 5
        light += ((noise & 255) - ((noise >>> 8) & 255)) * grain
      }
      out[i] = light + (r - y) * saturation
      out[i + 1] = light + (g - y) * saturation
      out[i + 2] = light + (b - y) * saturation
    }
  }
  return result
}
