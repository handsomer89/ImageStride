import { desktop } from '../../platform/desktop'
import { readPreview, networkCapable } from '../../../desktop/ai/denoise/preview.mjs'
import { streamDenoise } from '../../../desktop/ai/denoise/stream.mjs'
import { infer, installed } from '../../platform/models'
import type { DenoiseWindow, PixelRect } from '../../platform/modelTypes'
import type { NoiseModel } from './settings'
import { hardwareEnabled } from '../pipeline'
// Full is the immutable decode kept by the 100% viewer for its lifetime.
export type NetworkReview = { full: HTMLCanvasElement; rect: PixelRect }
export type NetworkOptions = { signal?: AbortSignal; progress?: (done: number, total: number) => void }

export { networkCapable }

function check(source: { width: number; height: number }, model: NoiseModel) {
  if (!desktop || !installed(model)) throw Error('请先在模型中心安装 AI 降噪')
  if (!networkCapable(source.width, source.height))
    throw Error('AI 降噪支持长边不超过 12000 像素且不超过 6400 万像素的照片')
  return desktop.compact
}

export async function applyNetwork(
  input: ImageData,
  strength: number,
  signal?: AbortSignal,
  region?: NetworkReview,
  progress?: NetworkOptions['progress'],
  gpu = hardwareEnabled(),
  model: NoiseModel = 'denoise',
) {
  if (!strength) return input
  const compact = check(region?.full ?? input, model)
  signal?.throwIfAborted()
  if (region && (region.rect.w !== input.width || region.rect.h !== input.height))
    throw Error('降噪预览尺寸与选区不一致')
  const packet = region ? readPreview(region.full, region.rect, model, compact, signal) : { image: input }
  return runPacket(packet, region?.rect, strength, model, gpu, signal, progress)
}

async function runPacket(
  { image, denoiseWindow }: { image: ImageData; denoiseWindow?: DenoiseWindow },
  rect: PixelRect | undefined,
  strength: number,
  model: NoiseModel,
  gpu: boolean,
  signal?: AbortSignal,
  progress?: NetworkOptions['progress'],
) {
  signal?.throwIfAborted()
  const result = await infer('denoise', image, gpu, {
    strength,
    variant: model,
    rect,
    denoiseWindow,
    signal,
    progress,
  })
  signal?.throwIfAborted()
  const width = rect?.w ?? image.width
  const height = rect?.h ?? image.height
  if (result.width !== width || result.height !== height || result.rgba.length !== width * height * 4)
    throw Error('AI 降噪输出尺寸错误')
  const bytes = new Uint8ClampedArray(
    result.rgba.buffer as ArrayBuffer,
    result.rgba.byteOffset,
    result.rgba.byteLength,
  )
  return new ImageData(bytes, width, height)
}

export async function prepareNetwork(
  canvas: HTMLCanvasElement,
  strength: number,
  options?: NetworkOptions,
  model: NoiseModel = 'denoise',
) {
  if (!strength) return
  const compact = check(canvas, model)
  const gpu = hardwareEnabled()
  await streamDenoise(
    canvas,
    model,
    compact,
    (packet, rect, progress) => runPacket(packet, rect, strength, model, gpu, options?.signal, progress),
    options,
  )
}
