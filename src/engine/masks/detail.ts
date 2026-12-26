import type { StrengthMap } from '../../platform/modelTypes'
import { unpack, type Raster } from './raster.ts'

export type DetailRegions = { face: number; body: number; background: number }
export type DetailSettings = {
  strength: number
  regions?: DetailRegions
  model?: 'detail' | 'quick' | 'bicubic'
}
export const classicDetail: DetailSettings = { strength: 0, model: 'bicubic' }
export function detailFor(model: string): DetailSettings {
  if (model === 'quick') return { strength: 35, model }
  if (model === 'bicubic') return { ...classicDetail }
  return { ...defaultDetail }
}
export const defaultDetail: DetailSettings = { strength: 65 }
export const defaultRegions: DetailRegions = { face: 40, body: 70, background: 30 }
export const supportsDetail = (width: number, height: number) =>
  width > 0 && height > 0 && width * height <= 8388608 && Math.max(width, height) <= 5120
export function scaledDetail(value: DetailSettings, percent: number): DetailSettings {
  const adjust = (x: number) => Math.round((x * percent) / 100)
  const r = value.regions
  return {
    ...(value.model ? { model: value.model } : {}),
    strength: adjust(value.strength),
    regions: r && {
      face: adjust(r.face),
      body: adjust(r.body),
      background: adjust(r.background),
    },
  }
}

// Blend the two classes retained by the six-class segmentation. The face is
// controlled separately from hair, clothes, accessories and other skin.
export function detailStrength(map: Raster, regions: DetailRegions, area?: StrengthMap['area']): StrengthMap {
  const { w: width, h: height } = map
  const raw = unpack(map),
    n = width * height
  if (raw.length !== n * 2) throw Error('智能选区数据无效')
  const { face, body, background } = regions
  const values = [background, body, body, face, body, body]
  const data = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const a = values[Math.floor(raw[i] / 6)],
      b = values[raw[i] % 6]
    data[i] = Math.round(b + ((a - b) * raw[i + n]) / 255)
  }
  return { width, height, data, area }
}
