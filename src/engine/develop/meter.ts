import type { DevelopPixels } from './chroma.ts'
import { type DevelopSettings } from './settings.ts'

export type NoiseMeasurement = { y: number; color: number }

// Robust estimate from the diagonal wavelet of flat 2×2 areas. Estimate the
// noise before lifting shadows. Chroma and luminance have separate scales.
export function estimateNoise({ width, height, data }: DevelopPixels): NoiseMeasurement {
  if (width < 2 || height < 2) return { y: 0, color: 0 }
  const step = Math.max(2, Math.round(Math.sqrt((width * height) / 18000)))
  const capacity = Math.ceil((width - 1) / step) * Math.ceil((height - 1) / step)
  const lum = new Float64Array(capacity)
  const chroma = new Float64Array(capacity)
  let count = 0
  for (let y = 0; y + 1 < height; y += step) {
    for (let x = 0; x + 1 < width; x += step) {
      const i = (y * width + x) * 4,
        k = i + width * 4
      if (Math.min(data[i + 3], data[i + 7], data[k + 3], data[k + 7]) < 220) continue
      const red = (data[i] + data[k + 4] - data[i + 4] - data[k]) * 0.5
      const green = (data[i + 1] + data[k + 5] - data[i + 5] - data[k + 1]) * 0.5
      const blue = (data[i + 2] + data[k + 6] - data[i + 6] - data[k + 2]) * 0.5
      const l = red * 0.299 + green * 0.587 + blue * 0.114
      lum[count] = Math.abs(l)
      chroma[count++] = (Math.abs(red - l) + Math.abs(blue - l)) * 0.5
    }
  }
  const robust = (items: Float64Array) => 1.4826 * (items.subarray(0, count).sort()[count >> 1] ?? 0)
  return { y: robust(lum), color: robust(chroma) }
}

export function autoNoise(data: ImageData, v: DevelopSettings, iso = 0): DevelopSettings {
  return measuredNoise(estimateNoise(data), v, iso)
}

export function measuredNoise(noise: NoiseMeasurement, v: DevelopSettings, iso = 0): DevelopSettings {
  const stops = Number.isFinite(iso) ? Math.max(0, Math.min(8, Math.log2(Math.max(100, iso) / 100))) : 0
  const luma = Math.min(85, Math.round(10 + 4.5 * stops + noise.y * 3.65))
  const chroma = Math.min(85, Math.round(18 + 4 * stops + noise.color * 3.9))
  return {
    ...v,
    luminance: luma,
    luminanceDetail: 52,
    luminanceContrast: 12,
    colorNoise: chroma,
    colorDetail: 48,
    colorSmoothness: 55,
  }
}

export function sampleBalance(image: ImageData) {
  const sum = [0, 0, 0],
    d = image.data
  let n = 0
  for (let i = 0; i < d.length; i += 4) {
    if (!d[i + 3] || Math.max(d[i], d[i + 1], d[i + 2]) >= 254 || Math.min(d[i], d[i + 1], d[i + 2]) < 5)
      continue
    for (let j = 0; j < 3; j++) {
      const c = d[i + j] / 255
      sum[j] += c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    }
    n++
  }
  if (!n) throw Error('请选取没有过曝或死黑的中性灰区域')
  const [r, g, b] = sum
  const bound = (v: number) => Math.round(Math.min(100, Math.max(-100, v))) || 0
  const temp = bound(Math.log2(b / r) / 0.014)
  return { temp, tint: bound((Math.log2(g / r) - 0.006 * temp) / 0.007) }
}
// Legacy ImageData-only callers have no access to the decoded source.
// Interactive comparisons use the source-level measurement in reference.ts.
export function classicNoise(input: ImageData, v: DevelopSettings, iso?: number): DevelopSettings {
  const params = { ...v, neural: 0 }
  if (v.luminance || v.colorNoise || v.blotches) return params
  const { width, height } = input
  const w = Math.min(width, 896),
    h = Math.min(height, 896)
  if (w === width && h === height) return autoNoise(input, params, iso)
  const patch = new ImageData(w, h)
  const start = (Math.floor((height - h) / 2) * width + Math.floor((width - w) / 2)) * 4
  for (let y = 0; y < h; y++) {
    const i = start + y * width * 4
    patch.data.set(input.data.subarray(i, i + w * 4), y * w * 4)
  }
  return autoNoise(patch, params, iso)
}
