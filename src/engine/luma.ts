import { floatCurve, orderedPoints, type CurvePoint } from './curveSpline.ts'
import { fromDisplay, toDisplay, lookup, prepareTransfer } from './srgb.ts'

const luminance = (r: number, g: number, b: number) => Math.fround(0.2126 * r + 0.7152 * g + 0.0722 * b)

// X and Y on the graph use the sRGB code of the equally bright neutral.
// For grey, a point at (128,160) therefore sends 128 to 160.
export function lumaCode(r: number, g: number, b: number) {
  prepareTransfer()
  return toDisplay(luminance(fromDisplay(r), fromDisplay(g), fromDisplay(b)))
}

export function isLumaIdentity(points?: CurvePoint[]) {
  if (!points?.length) return true
  const nodes = orderedPoints(points)
  return nodes[0][0] === 0 && nodes[nodes.length - 1][0] === 255 && nodes.every(([x, y]) => x === y)
}

// Workers receive structured clones. Keep just the most recent spline per
// worker, keyed by small integer knots rather than the photo or edit object.
let previous: { key: string; table: Float32Array<ArrayBuffer> } | undefined
export function lumaCurve(points?: CurvePoint[]) {
  if (isLumaIdentity(points)) return
  const key = JSON.stringify(points)
  if (previous?.key === key) return previous.table
  prepareTransfer()
  const table = floatCurve(points)
  for (let i = 0; i < table.length; i++) table[i] = fromDisplay(table[i])
  previous = { key, table }
  return table
}

// After RGB master and the three individual channel curves. In gamut the
// multiplier T/Y preserves linear RGB ratios and hence chromaticity.
// Protect lifted blacks by limiting chroma gain, then reduce chroma toward
// neutral at fixed target Y only as far as necessary to fit all channels.
export function mapLuma(
  table: Float32Array, red: number, green: number, blue: number,
  dst: Uint8ClampedArray | Float32Array, i: number,
) {
  mapLinearLuma(table, fromDisplay(red), fromDisplay(green), fromDisplay(blue), dst, i)
}

export function mapLinearLuma(
  table: Float32Array, r: number, g: number, b: number,
  dst: Uint8ClampedArray | Float32Array, i: number,
) {
  const y = luminance(r, g, b)
  const target = lookup(table, Math.min(65535, toDisplay(y) * 257))
  let gain = target > y ? Math.min(4, 1 + (target - y) / Math.max(y, 0.0031308)) : y > 0 ? target / y : 1
  const peak = Math.max(r, g, b)
  if (peak > y) gain = Math.min(gain, (1 - target) / (peak - y))
  dst[i] = toDisplay(Math.max(0, target + gain * (r - y)))
  dst[i + 1] = toDisplay(Math.max(0, target + gain * (g - y)))
  dst[i + 2] = toDisplay(Math.max(0, target + gain * (b - y)))
}
