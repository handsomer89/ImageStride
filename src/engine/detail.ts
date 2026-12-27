import { classicResize } from './bicubic'
import { desktop } from '../platform/desktop'
import { infer, installed } from '../platform/models'
import { hardwareEnabled } from './pipeline'
import { separate } from './masks/prepare'
import { detailStrength, supportsDetail, type DetailSettings } from './masks/detail'
import type { StrengthMap } from '../platform/modelTypes'

export { supportsDetail }

export type DetailOptions = DetailSettings & {
  gpu?: boolean
  preview?: { source: HTMLCanvasElement; area: NonNullable<StrengthMap['area']> }
  signal: AbortSignal
  progress?: (done: number, total: number) => void
}
export async function upscale(
  input: HTMLCanvasElement,
  { strength, regions, preview, signal, progress, model = 'detail', gpu = hardwareEnabled() }: DetailOptions,
) {
  if (!supportsDetail(input.width, input.height)) throw Error('超出 AI 超清输入上限，请先裁剪照片')
  signal.throwIfAborted()
  if (model === 'bicubic' || (!strength && !regions)) return classicResize(input, signal, progress)
  if (!desktop || !installed(model)) throw Error('请先在模型中心安装这张照片使用的超清模型')
  const strengthMap = regions
    ? detailStrength(await separate(preview?.source ?? input, gpu), regions, preview?.area)
    : undefined
  signal.throwIfAborted()
  const pixels = input.getContext('2d')!.getImageData(0, 0, input.width, input.height)
  const result = await infer('detail', pixels, gpu, {
    strength,
    strengthMap,
    variant: model,
    progress,
    signal,
  })
  signal.throwIfAborted()
  if (
    result.width !== input.width * 2 ||
    result.height !== input.height * 2 ||
    result.rgba.length !== result.width * result.height * 4
  )
    throw Error('AI 超清输出尺寸错误')
  const out = document.createElement('canvas')
  out.width = result.width
  out.height = result.height
  const bytes = new Uint8ClampedArray(
    result.rgba.buffer as ArrayBuffer,
    result.rgba.byteOffset,
    result.rgba.byteLength,
  )
  out.getContext('2d')!.putImageData(new ImageData(bytes, result.width, result.height), 0, 0)
  return out
}
