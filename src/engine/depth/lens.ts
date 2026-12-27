import { paint, type BrushStroke } from '../masks/brush.ts'
import { pack, unpack, sampleMap, transformMap, type Raster } from '../masks/raster.ts'

export const apertures = ['round', 'bubble', 'pentagon', 'octagon', 'cat'] as const
export type Aperture = (typeof apertures)[number]
export type LensSettings = {
  enabled: boolean
  strength: number
  aperture: Aperture
  highlights: number
  auto: boolean
  // A user-selected depth rather than a coordinate in a different photo.
  focus: number
  range: number
  foreground: number
  background: number
  protect: boolean
}
export type LensEdit = LensSettings & {
  depth: Raster
  matte?: Raster
  paint?: Raster
  point?: { x: number; y: number }
  plane: number
}
export const lensDefaults: LensSettings = {
  enabled: true,
  strength: 48,
  aperture: 'round',
  highlights: 40,
  auto: true,
  focus: 65,
  range: 14,
  foreground: 75,
  background: 100,
  protect: true,
}
export const lensShapes: Record<Aperture, string> = {
  round: '圆形',
  bubble: '圆形 II',
  pentagon: '五边形',
  octagon: '八边形',
  cat: '猫眼',
}

export function validLens(value: unknown): value is LensSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const candidate = value as Record<string, unknown>
  const keys = Object.keys(lensDefaults)
  return (
    keys.length === Object.keys(candidate).length &&
    keys.every((k) => {
      if (!Object.hasOwn(candidate, k)) return false
      const v = candidate[k]
      if (k === 'aperture') return apertures.includes(v as Aperture)
      if (['auto', 'protect', 'enabled'].includes(k)) return typeof v === 'boolean'
      return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100
    })
  )
}

export function lensConfig(lens: LensSettings): LensSettings {
  const { enabled, strength, aperture, highlights, auto, focus, range, foreground, background, protect } =
    lens
  return { enabled, strength, aperture, highlights, auto, focus, range, foreground, background, protect }
}

const position = (x: number) => Math.round(Math.min(1, Math.max(0, x)) * 1e7) / 1e7
export function transformLens(lens: LensEdit, rotate: boolean): LensEdit {
  const p = lens.point
  return {
    ...lens,
    depth: transformMap(lens.depth, rotate),
    matte: lens.matte && transformMap(lens.matte, rotate),
    paint: lens.paint && transformMap(lens.paint, rotate),
    point: p && (rotate ? { x: position(1 - p.y), y: p.x } : { x: position(1 - p.x), y: p.y }),
  }
}

// Preserve the user's corrections if a new depth pass changes resolution.
function alignPaint(map: Raster, depth: Raster) {
  if (map.w === depth.w && map.h === depth.h) return map
  const { w, h } = depth
  const read = sampleMap(unpack(map), map.w, map.h, w, h)
  const bytes = new Uint8Array(w * h)
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) bytes[i] = Math.round(read(x, y))
  return pack(w, h, 1, bytes)
}

export function paintFocus(lens: LensEdit, stroke: BrushStroke): LensEdit {
  if (!stroke.points.length) return lens
  const { w, h } = lens.depth
  const data = lens.paint
    ? unpack(alignPaint(lens.paint, lens.depth)).slice()
    : new Uint8Array(w * h).fill(128)
  return { ...lens, paint: pack(w, h, 1, paint(data, w, h, stroke)) }
}

export function pickFocus(lens: LensEdit, x: number, y: number): LensEdit {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return lens
  x = position(x)
  y = position(y)
  const { w, h } = lens.depth,
    values = unpack(lens.depth)
  const cx = Math.min(w - 1, Math.max(0, Math.floor(x * w))),
    cy = Math.min(h - 1, Math.max(0, Math.floor(y * h)))
  const data: number[] = []
  for (let j = Math.max(0, cy - 1); j <= Math.min(h - 1, cy + 1); j++) {
    for (let i = Math.max(0, cx - 1); i <= Math.min(w - 1, cx + 1); i++) data.push(values[j * w + i])
  }
  data.sort((a, b) => a - b)
  const focus = Math.round((100 * data[data.length >> 1]) / 255)
  return { ...lens, auto: false, focus, plane: focus, point: { x, y }, protect: false }
}

// With a mask the weighted median follows the subject, even if the centre is
// empty. With depth alone, favour the centre while ignoring a distant sky.
export function autoPlane(depth: Raster, matte?: Raster) {
  const { w, h } = depth
  const data = unpack(depth),
    alpha = matte && unpack(matte)
  const hist = new Float64Array(256)
  let total = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const u = (x + 0.5) / w,
        v = (y + 0.5) / h
      const i = y * w + x
      const mask =
        alpha && matte ? alpha[Math.floor(v * matte.h) * matte.w + Math.floor(u * matte.w)] / 255 : 1
      const center = 1 / (0.08 + (u - 0.5) ** 2 + (v - 0.42) ** 2)
      const weight = mask * mask * center
      hist[data[i]] += weight
      total += weight
    }
  if (total <= 0 && matte) return autoPlane(depth)
  let remaining = total * (matte ? 0.5 : 0.63)
  for (let i = 0; i < 256; i++) {
    remaining -= hist[i]
    if (remaining <= 0) return Math.round((i * 100) / 255)
  }
  return 50
}

export function lensFrom(
  settings: LensSettings,
  depth: Raster,
  matte?: Raster,
  previous?: LensEdit,
): LensEdit {
  if (depth.planes !== 1 || (matte && matte.planes !== 1) || (previous?.paint && previous.paint.planes !== 1))
    throw Error('景深与人物蒙版应为单通道')
  const point = !settings.auto && previous?.focus === settings.focus ? previous.point : undefined
  const next = {
    ...lensConfig(settings),
    depth,
    matte,
    paint: previous?.paint && alignPaint(previous.paint, depth),
    point,
    plane: settings.auto ? autoPlane(depth, matte) : settings.focus,
  }
  if (point && previous?.depth !== depth) {
    const refocused = pickFocus(next, point.x, point.y)
    return { ...refocused, protect: settings.protect }
  }
  return next
}
