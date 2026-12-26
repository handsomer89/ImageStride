import { desktop } from '../../platform/desktop'
import { readPreview, invalidateNoise, networkCapable } from '../../../desktop/ai/denoise/preview.mjs'
import { infer, installed } from '../../platform/models'
import type { PixelRect } from '../../platform/modelTypes'
import type { NoiseModel } from './settings'
import { hardwareEnabled } from '../pipeline'
// Full is the immutable decode kept by the 100% viewer for its lifetime.
export type NetworkReview = { full: HTMLCanvasElement; rect: PixelRect }
export type NetworkOptions = { signal?: AbortSignal; progress?: (done: number, total: number) => void }

export { networkCapable }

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
  if (!desktop || !installed(model)) throw Error('请先在模型中心安装 AI 降噪')
  const src = region?.full
  if (!networkCapable(src?.width ?? input.width, src?.height ?? input.height))
    throw Error('AI 降噪支持长边不超过 12000 像素且不超过 4800 万像素的照片')
  signal?.throwIfAborted()
  if (region && (region.rect.w !== input.width || region.rect.h !== input.height))
    throw Error('降噪预览尺寸与选区不一致')
  const preview = region && readPreview(region.full, region.rect, model, desktop.compact, signal)
  const raw = preview?.image ?? input
  signal?.throwIfAborted()
  const result = await infer('denoise', raw, gpu, {
    strength,
    variant: model,
    rect: region?.rect,
    denoiseWindow: preview?.denoiseWindow,
    signal,
    progress,
  })
  signal?.throwIfAborted()
  if (
    result.width !== input.width ||
    result.height !== input.height ||
    result.rgba.length !== input.data.length
  )
    throw Error('AI 降噪输出尺寸错误')
  const bytes = new Uint8ClampedArray(
    result.rgba.buffer as ArrayBuffer,
    result.rgba.byteOffset,
    result.rgba.byteLength,
  )
  return new ImageData(bytes, input.width, input.height)
}

export async function prepareNetwork(
  canvas: HTMLCanvasElement,
  strength: number,
  options?: NetworkOptions,
  model?: NoiseModel,
) {
  if (!strength) return
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height)
  const result = await applyNetwork(
    pixels,
    strength,
    options?.signal,
    undefined,
    options?.progress,
    hardwareEnabled(),
    model,
  )
  context.putImageData(result, 0, 0)
  invalidateNoise(canvas)
}
