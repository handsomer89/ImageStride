import { blendLayer, type LayerPatch } from './composite.ts'
import { withBackgroundMaster } from '../masks/backgroundMaster.ts'
import TileWorker from './noiseParallelWorker?worker&inline'
import { parallelDevelop } from './noiseParallel.ts'
import { networkInput, type NoiseLink } from './noiseNetwork.ts'
import type { Edit } from '../../core/model.ts'
import { fromRawFrame, type RawLinearFrame, type Rgb16 } from './surface.ts'
import { readPng16 } from './png.ts'
import { renderPrecision } from './pipeline.ts'
import { makeProxy } from './proxy.ts'
import { displayCanvas } from './display.ts'
import { embedJpegSrgb, encodeRgb16 } from './encode.ts'

export type Job = {
  source: RawLinearFrame | Blob
  edit: Edit
  width: number
  height: number
  maxEdge: number
  hardware: boolean
  returnInput?: boolean
  saveNoise?: boolean
  background?: Blob
  noise?: NoiseLink
}
export type Display = { display: true; edge?: number }
export type Compression = { format: 'image/png' | 'image/jpeg' | 'image/tiff'; quality: number }

// One worker per active output frame. Keep only the packed RGB16 result for
// subsequent proof formats. No input or full floating-point raster is pinned.
let output: Rgb16 | undefined
let jpeg: OffscreenCanvas | undefined
async function prepare({ source, edit, width, height, maxEdge, hardware, background, noise, saveNoise }: Job) {
  const input = source instanceof Blob ? await readPng16(source, width, height) : fromRawFrame(source)
  if (input.width !== width || input.height !== height) throw Error('原片尺寸已变化')
  const ready = await networkInput(input, edit, noise)
  const parallel = import.meta.env.MODE === 'desktop' && typeof Worker === 'function'
    ? await parallelDevelop(ready.input, ready.edit, navigator.hardwareConcurrency, () => new TileWorker())
    : undefined
  // A stack with classical detail is always graded on CPU. Keep that
  // choice even after the parallel pass has consumed the filter settings.
  const next = parallel ?? ready
  const { image, backend } = await withBackgroundMaster(next.edit.background, background, () =>
    renderPrecision(next.input, next.edit, maxEdge, hardware && !parallel))
  if (hardware && parallel && backend.kind === 'cpu') backend.reason = 'effects'
  output = image
  // networkInput creates a new packed array only after all model windows
  // have succeeded. Downstream passes read it and write separate surfaces.
  const denoised = saveNoise && noise && edit.develop?.neural && ready.input !== input
    ? ready.input.data : undefined
  return { result: { width: image.width, height: image.height, backend }, denoised }
}

async function compress({ format, quality }: Compression) {
  if (!output) throw Error('高精度像素格式无效')
  if (format === 'image/jpeg') {
    jpeg ??= displayCanvas(output)
    return embedJpegSrgb(await jpeg.convertToBlob({ type: format, quality: quality / 100 }))
  }
  jpeg = undefined
  return encodeRgb16(output, format === 'image/png' ? 'png' : 'tiff')
}

self.onmessage = async ({ data }: { data: Job | LayerPatch | Compression | Display }) => {
  const original = 'source' in data && data.returnInput && !(data.source instanceof Blob) ? data.source : undefined
  try {
    if ('patch' in data) {
      if (!output || jpeg) throw Error('高精度像素格式无效')
      blendLayer(output, data)
      self.postMessage({ result: true })
    } else if ('display' in data) {
      if (!output) throw Error('高精度像素格式无效')
      // This is the final, output-referred image, including layer patches.
      const image = data.edge ? makeProxy({ ...output, scale: 1, transfer: 'srgb' }, data.edge) : output
      const result = displayCanvas(image).transferToImageBitmap()
      self.postMessage({ result }, { transfer: [result] })
    } else if ('source' in data) {
      const { result, denoised } = await prepare(data)
      const transfer: Transferable[] = original ? [original.data] : []
      if (denoised) transfer.push(denoised.buffer)
      self.postMessage({ result, original, denoised }, { transfer })
    } else self.postMessage({ result: await compress(data) })
  } catch (error) {
    // Do not leak backend messages, paths or untranslated browser diagnostics.
    const message = error instanceof Error ? error.message : ''
    const failure = /[\u4e00-\u9fff]/.test(message) ? message : '高精度处理失败，请检查原片或使用普通导出'
    self.postMessage({ error: failure, original }, { transfer: original ? [original.data] : [] })
  }
}
