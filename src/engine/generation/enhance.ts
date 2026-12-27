import { upscale } from '../detail'
import { inferenceStats } from '../../platform/models'
import { canvas } from '../render'
import {
  area,
  detailStrength,
  detailTiles,
  modelTitle,
  protectAlpha,
  transparentCorner,
  type SuperModel,
  type UpscalePlan,
} from './quality'
import type { Size } from './geometry'
import type { RunEvent } from '../../platform/generation'

export type Enhanced = {
  image: HTMLCanvasElement
  model: SuperModel
  passes: number
  seconds: number
  backend: string
  preserve: boolean
}
export function fitResult(source: HTMLCanvasElement, size: Size) {
  if (source.width === size.width && source.height === size.height) return source
  if (size.width > source.width || size.height > source.height) throw Error('超分结果不足以覆盖请求尺寸')
  const result = canvas(size.width, size.height)
  const ctx = result.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, result.width, result.height)
  return result
}

function alphaOf(source: HTMLCanvasElement) {
  const { width, height } = source
  const rgba = source.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, width, height).data
  let alpha: Uint8Array | undefined
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] === 255) continue
    alpha ??= new Uint8Array(area(source)).fill(255)
    alpha[i >>> 2] = rgba[i]
  }
  return alpha
}

async function restoreAlpha(
  output: HTMLCanvasElement,
  source: Size,
  alpha: Uint8Array | undefined,
  signal: AbortSignal,
) {
  if (!alpha) return
  const { width, height } = output
  const ctx = output.getContext('2d', { willReadFrequently: true })!
  for (let top = 0; top < height; top += 256) {
    signal.throwIfAborted()
    const tile = ctx.getImageData(0, top, width, Math.min(256, height - top))
    protectAlpha(tile.data, width, top, height, source, alpha)
    ctx.putImageData(tile, 0, top)
    if (top % 1024 === 0) await new Promise((resolve) => setTimeout(resolve, 0))
  }
}

async function neuralPass(
  input: HTMLCanvasElement,
  model: SuperModel,
  gpu: boolean,
  signal: AbortSignal,
  strength: number,
  hasAlpha: boolean,
  progress: (done: number, total: number) => void,
) {
  if (area(input) <= 2400000 && Math.max(input.width, input.height) <= 2048)
    return upscale(input, { gpu, signal, model, strength, progress })
  const tiles = detailTiles(input, model)
  const output = canvas(input.width * 2, input.height * 2)
  const dest = output.getContext('2d', { willReadFrequently: true })!
  try {
    for (const [i, tile] of tiles.entries()) {
      signal.throwIfAborted()
      const { x, y } = tile
      const sample = canvas(x.input, y.input)
      let result: HTMLCanvasElement | undefined
      try {
        const ctx = sample.getContext('2d', { willReadFrequently: true })!
        ctx.drawImage(input, x.origin, y.origin, x.input, y.input, 0, 0, x.input, y.input)
        const anchor = hasAlpha && transparentCorner(tile)
        if (anchor) ctx.clearRect(anchor.x, anchor.y, 1, 1)
        result = await upscale(sample, {
          gpu,
          signal,
          model,
          strength,
          progress: (done, total) => progress(Math.round((i + done / total) * 100), tiles.length * 100),
        })
        signal.throwIfAborted()
        dest.drawImage(
          result,
          (x.start - x.origin) * 2,
          (y.start - y.origin) * 2,
          x.length * 2,
          y.length * 2,
          x.start * 2,
          y.start * 2,
          x.length * 2,
          y.length * 2,
        )
      } finally {
        sample.width = sample.height = 1
        if (result) result.width = result.height = 1
      }
    }
    return output
  } catch (error) {
    output.width = output.height = 1
    throw error
  }
}

// Work only on generated pixels. Reuse the existing bounded overlapping-tile
// implementation, its cancellation and local CPU fallback. Never run an
// upscaler on the unmodified camera frame or keep full outputs in history.
export async function enhance(
  source: HTMLCanvasElement,
  plan: UpscalePlan,
  model: SuperModel,
  preserve: boolean,
  gpu: boolean,
  signal: AbortSignal,
  progress: (info: Omit<RunEvent, 'id' | 'stage'>) => void,
): Promise<Enhanced> {
  signal.throwIfAborted()
  const start = performance.now()
  const alpha = alphaOf(source)
  const temporary = new Set<HTMLCanvasElement>()
  function discard(value: HTMLCanvasElement) {
    if (temporary.delete(value)) value.width = value.height = 1
  }
  let frame = source
  const devices = new Set<string>()
  try {
    for (const [index, step] of plan.steps.entries()) {
      signal.throwIfAborted()
      const part = fitResult(frame, step)
      if (part !== frame) {
        temporary.add(part)
        discard(frame)
      }
      const descriptor = modelTitle(model) + ' · ' + (index + 1) + '/' + plan.steps.length
      progress({ device: descriptor })
      const strength = detailStrength(model, index, preserve)
      const out = await neuralPass(part, model, gpu, signal, strength, !!alpha, (done, total) =>
        progress({ device: descriptor, step: done, steps: total }),
      )
      temporary.add(out)
      discard(part)
      const backend = inferenceStats.detail?.backend
      if (backend) devices.add(backend)
      frame = out
      await restoreAlpha(frame, source, alpha, signal)
    }
    signal.throwIfAborted()
    const image = fitResult(frame, plan.result)
    if (image !== frame) {
      temporary.add(image)
      discard(frame)
      await restoreAlpha(image, source, alpha, signal)
    }
    signal.throwIfAborted()
    temporary.delete(image)
    return {
      image,
      model,
      preserve,
      passes: plan.steps.length,
      seconds: Math.round((performance.now() - start) / 100) / 10,
      backend: [...devices].join(' / '),
    }
  } finally {
    for (const owned of temporary) discard(owned)
  }
}
