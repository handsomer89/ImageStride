import { estimateNoise } from '../develop/meter.ts'
import { noiseWindows } from '../develop/reference.ts'
import { blotchRadius, blotchesInto } from '../develop/chroma.ts'
import { microInto, noiseInto } from '../develop/noise.ts'
import { hasNoise, hasMicro, noiseParams, developPad, type DevelopSettings } from '../develop/settings.ts'
import { detailTile, type DetailTile } from './detailSimd.ts'
import type { LinearSurface } from './surface.ts'
import { code16, display16 } from '../../../desktop/ai/denoise/transfer.mjs'

export const developBlock = 512
export type TileScratch = { tile?: DetailTile }

// Each stage reads the previous stage, so the margins must be added.
export function developMargin(v: DevelopSettings) {
  return (hasNoise(v) ? (v.colorNoise ? noiseParams(v).step : 2) : 0)
    + (v.blotches ? blotchRadius : 0) + (hasMicro(v) ? developPad : 0)
}

// Match the classic filters' range and distance coefficients in continuous
// perceptual RGB. Only the completed chain is rounded to the original 16-bit
// encoding. Never apply WB, EV, a profile or a highlight shoulder here. A
// two-stop-range fixture keeps its scale on both sides of this normalized pass.
export function developPrecision(
  input: LinearSurface, v?: DevelopSettings, tileSize = developBlock, borrowedTile?: TileScratch,
): LinearSurface {
  if (!v || !(hasNoise(v) || hasMicro(v) || v.blotches)) return input
  if (!Number.isSafeInteger(tileSize) || tileSize < 1 || tileSize > 1024)
    throw RangeError('Invalid develop tile size')
  const { width, height, data, transfer } = input
  // Only a private transferred tile can be overwritten, and only after
  // reading its entire footprint. Whole-source callers retain the original.
  if (borrowedTile && (width > tileSize || height > tileSize)) throw RangeError('Expected a single tile')
  const result = borrowedTile ? data : new Uint16Array(data.length)
  const noise = hasNoise(v), micro = hasMicro(v)
  const margin = developMargin(v)
  const padded = tileSize + 2 * margin
  const maxW = Math.min(width, padded), maxH = Math.min(height, padded)
  const scratch = borrowedTile ?? {}
  if (!scratch.tile || scratch.tile.a.length < 4 * maxW * maxH)
    scratch.tile = detailTile(maxW, maxH, noise || (micro && !v.brightDetail))
  const { a, b, run } = scratch.tile
  const display = display16(transfer ?? 'linear')
  const encode = code16(transfer ?? 'linear')
  for (let y = 0; y < height; y += tileSize) {
    const top = Math.max(0, y - margin)
    const bottom = Math.min(height, y + tileSize + margin)
    const h = bottom - top
    for (let x = 0; x < width; x += tileSize) {
      const left = Math.max(0, x - margin)
      const right = Math.min(width, x + tileSize + margin)
      const w = right - left
      const first = { width: w, height: h, data: a.subarray(0, 4 * w * h) }
      const second = { width: w, height: h, data: b.subarray(0, 4 * w * h) }
      for (let row = top, i = 0; row < bottom; row++) {
        let p = 3 * (row * width + left)
        for (let col = left; col < right; col++) {
          a[i++] = display[data[p++]]
          a[i++] = display[data[p++]]
          a[i++] = display[data[p++]]
          a[i++] = 255
        }
      }
      let src = first
      if (noise) {
        if (!run?.('noise', w, h, v)) noiseInto(first, second, v)
        src = second
      }
      if (v.blotches) {
        const dst = src === first ? second : first
        blotchesInto(src, dst, v.blotches)
        src = dst
      }
      if (micro) {
        const dst = src === first ? second : first
        if (!run?.('micro', w, h, v, src === second)) microInto(src, dst, v)
        src = dst
      }
      const stop = Math.min(x + tileSize, width)
      for (let row = y; row < Math.min(y + tileSize, height); row++) {
        let i = 4 * ((row - top) * w + x - left)
        let p = 3 * (row * width + x)
        for (let col = x; col < stop; col++, i += 4) {
          result[p++] = encode(src.data[i])
          result[p++] = encode(src.data[i + 1])
          result[p++] = encode(src.data[i + 2])
        }
      }
    }
  }
  return { ...input, data: result }
}

// Measure up to nine small full-resolution patches once per RAW variant.
// Adjacent atlas seams are even-aligned with the 2×2 diagonal estimator.
export function measureLinearNoise(input: LinearSurface) {
  const windows = noiseWindows(input.width, input.height)
  const last = windows.at(-1)
  if (!last) return { y: 0, color: 0 }
  const width = last.dx + last.sw
  const height = last.dy + last.sh
  const data = new Float32Array(4 * width * height)
  const display = display16(input.transfer ?? 'linear')
  for (const { sx, sy, sw, sh, dx, dy } of windows) {
    for (let y = 0; y < sh; y++) {
      let i = 3 * ((y + sy) * input.width + sx)
      let j = 4 * ((y + dy) * width + dx)
      for (let x = 0; x < sw; x++) {
        data[j++] = display[input.data[i++]]
        data[j++] = display[input.data[i++]]
        data[j++] = display[input.data[i++]]
        data[j++] = 255
      }
    }
  }
  return estimateNoise({ data, width, height })
}
