export const colorNames = ['红', '橙', '黄', '绿', '青', '蓝', '紫', '洋红'] as const
export type Mix = { hue: number; sat: number; lum: number }
export type Mixer = Mix[]

// 色相单位为 60°。末尾的 6 和开头的 0 为同一个红色。
const centers = [0, 0.5, 1, 2, 3, 4, 4.5, 5, 6]
const resolution = 512
const clamp = (x: number) => Math.min(1, Math.max(0, x))
const smooth = (x: number) => x * x * (3 - 2 * x)

// 根据调整前的色相查表，防止前一组色相偏移后再次受到相邻组调节。
export function buildTable(mixer: Mixer) {
  const bands = colorNames.map((_, i) => {
    const { hue, sat, lum } = mixer[i] ?? { hue: 0, sat: 0, lum: 0 }
    const distance = hue < 0 ? centers[i] - (centers[i - 1] ?? -1) : centers[i + 1] - centers[i]
    return { hue: (hue * distance) / 100, sat: sat / 100, lum: lum / 100 }
  })
  const table = new Float32Array(6 * resolution * 3)
  for (let i = 0; i < bands.length; i++) {
    const a = bands[i],
      b = bands[(i + 1) % bands.length]
    const start = centers[i] * resolution,
      end = centers[i + 1] * resolution
    for (let j = start; j < end; j++) {
      const t = (j - start) / (end - start)
      table[j * 3] = a.hue + (b.hue - a.hue) * t
      table[j * 3 + 1] = a.sat + (b.sat - a.sat) * smooth(t)
      table[j * 3 + 2] = a.lum + (b.lum - a.lum) * smooth(t)
    }
  }
  return table
}

export function mixColors(source: ImageData, mixer: Mixer): ImageData {
  if (!mixer.some((m) => m && (m.hue || m.sat || m.lum))) return source
  const table = buildTable(mixer)
  const output = new ImageData(source.width, source.height)
  const dst = output.data
  dst.set(source.data)
  for (let i = 0; i < dst.length; i += 4) {
    if (dst[i + 3]) mixPixel(dst, i, table, false)
  }
  return output
}

// Keep the legacy hue bins for existing edits. Interpolate between bins for
// floating-point RGB so subtle gradients do not acquire hue steps.
export function mixPixel(dst: Uint8ClampedArray | Float32Array, i: number, table: Float32Array, precise: boolean) {
  const r = dst[i],
    g = dst[i + 1],
    b = dst[i + 2]
  const hi = Math.max(r, g, b),
    lo = Math.min(r, g, b),
    range = hi - lo
  if (range <= 4) return
  let h = hi === r ? (g - b) / range : hi === g ? 2 + (b - r) / range : 4 + (r - g) / range
  if (h < 0) h += 6
  const position = h * resolution
  const j = Math.floor(position) * 3
  let hueShift = table[j], satShift = table[j + 1], lumShift = table[j + 2]
  if (precise) {
    const next = (j + 3) % table.length
    const fraction = position - Math.floor(position)
    hueShift += fraction * (table[next] - hueShift)
    satShift += fraction * (table[next + 1] - satShift)
    lumShift += fraction * (table[next + 2] - lumShift)
  }
  if (!(hueShift || satShift || lumShift)) return

  // 降低灰阶和近白、近黑区域的权重，避免放大中性色中的色噪。
  const weight = smooth(clamp((range - 4) / 28))
  const sat = range / (255 - Math.abs(hi + lo - 255))
  const lum = (hi + lo) / 2
  const dl = lumShift * weight * 0.6
  const light = lum + dl * (dl > 0 ? 255 - lum : lum)
  const chroma = (255 - Math.abs(2 * light - 255)) * clamp(sat * (1 + satShift * weight))
  const base = light - chroma / 2
  h += hueShift * weight
  if (h < 0) h += 6
  if (h >= 6) h -= 6
  dst[i] = base + chroma * clamp(Math.abs(h - 3) - 1)
  dst[i + 1] = base + chroma * clamp(2 - Math.abs(h - 2))
  dst[i + 2] = base + chroma * clamp(2 - Math.abs(h - 4))
}
