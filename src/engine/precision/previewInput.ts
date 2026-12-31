import type { Crop } from '../../core/model.ts'
import type { PrecisionSource } from './surface.ts'

export const automaticPixels = 48_000_000
export const automaticRegion = 8_000_000
export const residentRegion = 10_000_000

// The larger route can only copy from an already resident sensor. Recheck
// this at the read itself, since the display can outlive the RAW buffer.
export function needsResidentRegion(source: { width: number; height: number }, pixels: number) {
  return source.width * source.height > automaticPixels || pixels > automaticRegion
}

// A disposable preview worker must never own the only copy of the sensor.
// Pointwise edits need just the overscanned rectangle, in native RGB16.
// Whole-image effects copy in strips so pointer events can preempt the job.
export async function previewInput(source: PrecisionSource, signal: AbortSignal, area?: Crop): Promise<PrecisionSource> {
  signal.throwIfAborted()
  const { x, y, w, h } = area ?? { x: 0, y: 0, w: source.width, h: source.height }
  const sourceStride = source.width * 6
  if (![x, y, w, h].every(Number.isSafeInteger) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
    x + w > source.width || y + h > source.height || (source.transfer !== 'srgb' && source.stride !== sourceStride) ||
    source.data.byteLength !== sourceStride * source.height) throw Error('RAW 线性数据与请求不符')
  const stride = w * 6
  const data = new Uint8Array(stride * h)
  const input = new Uint8Array(source.data)
  let start = performance.now()
  for (let row = 0; row < h; row++) {
    const offset = (y + row) * sourceStride + x * 6
    data.set(input.subarray(offset, offset + stride), row * stride)
    if ((row & 63) === 63 && performance.now() - start >= 6 && row + 1 < h) {
      await new Promise<void>(done => setTimeout(done, 0))
      signal.throwIfAborted()
      if (!input.byteLength) throw Error('当前资源不足')
      start = performance.now()
    }
  }
  return source.transfer === 'srgb' ? { ...source, width: w, height: h, data: data.buffer }
    : { ...source, width: w, height: h, stride, data: data.buffer }
}
