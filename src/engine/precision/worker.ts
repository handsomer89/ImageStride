import { blendLayer, type LayerPatch } from './composite.ts'
import { withBackgroundMaster } from '../masks/backgroundMaster.ts'
import TileWorker from './noiseParallelWorker?worker&inline'
import { parallelDevelop } from './noiseParallel.ts'
import { networkInput, type NoiseLink } from './noiseNetwork.ts'
import type { Edit } from '../../core/model.ts'
import { fromPrecisionSource, type PrecisionSource, type LinearSurface, type Rgb16 } from './surface.ts'
import { renderPrecision } from './pipeline.ts'
import { prepareGrade } from './cpu.ts'
import { createGpuSession, gpuSupports, type GpuSession } from './webgpu.ts'
import type { GpuBlock } from './gpuBudget.ts'
import { displayBitmap, displayCanvas } from './display.ts'
import { embedJpegSrgb, encodeRgb16 } from './encode.ts'

export type Job = {
  domain?: LinearSurface['domain']
  source: PrecisionSource
  edit: Edit
  width: number
  height: number
  maxEdge: number
  hardware: boolean
  present?: boolean
  blocked?: GpuBlock
  probe?: boolean
  returnInput?: boolean
  saveNoise?: boolean
  background?: Blob
  noise?: NoiseLink
}
export type Display = { display: true; edge: number; discard: boolean }
export type Compression = { format: 'image/png' | 'image/jpeg' | 'image/tiff'; quality: number }

// One worker per active output frame. Keep only the packed RGB16 result for
// subsequent proof formats. No input or full floating-point raster is pinned.
let output: Rgb16 | ImageBitmap | undefined
let jpeg: OffscreenCanvas | undefined
let session: GpuSession | undefined
let revoked = false
let cancelled = false
async function prepare({ source, domain, edit, width, height, maxEdge, hardware, background, noise, saveNoise, blocked, probe, present }: Job) {
  const input = fromPrecisionSource(source)
  if (input.width !== width || input.height !== height) throw Error('原片尺寸已变化')
  if (domain) {
    input.domain = domain
    revoked = false
  }
  const ready = await networkInput(input, edit, noise)
  const parallel = import.meta.env.MODE === 'desktop' && typeof Worker === 'function'
    ? await parallelDevelop(ready.input, ready.edit, navigator.hardwareConcurrency, () => new TileWorker())
    : undefined
  // A stack with classical detail is always graded on CPU. Keep that
  // choice even after the parallel pass has consumed the filter settings.
  const next = parallel ?? (hardware && !blocked ? prepareGrade(ready) : ready)
  const supported = !parallel && gpuSupports(next.edit, next.input)
  const { image, backend } = await withBackgroundMaster(next.edit.background, background, async () => {
    if (cancelled) throw Error('已取消')
    const gpu = hardware && supported && !blocked && !revoked
    if (gpu) session ??= createGpuSession(domain ? next.input : undefined, probe)
    if (gpu && present) session?.selectPreview(next.input)
    const screen = gpu && present && session?.displayReady() ? await session.run(next.input, next.edit, 0, false, true) : undefined
    if (revoked && screen && 'bitmap' in screen) screen.bitmap.close()
    const result = !revoked && screen && 'bitmap' in screen
      ? { image: screen.bitmap, backend: { kind: 'webgpu' as const, adapter: screen.adapter, intermediate: screen.intermediate } }
      : await renderPrecision(next.input, next.edit, maxEdge, gpu && !revoked, session)
    // Retouch can temporarily run on CPU. Release the tiles, but keep the
    // compiled reader for the next compatible edit (including a reset).
    if (domain && hardware && !blocked && (!gpu || result.backend.kind === 'webgpu')) {
      session?.releaseTiles()
      session?.releaseDisplay()
      if (present) session?.prepareDisplay()
    } else {
      session?.dispose()
      session = undefined
    }
    return result
  })
  if (cancelled) throw Error('已取消')
  if (hardware && backend.kind === 'cpu') {
    if (!supported) backend.reason = 'effects'
    else if (revoked || blocked) backend.reason = blocked ?? 'memory'
  }
  output = image
  // networkInput creates a new packed array only after all model windows
  // have succeeded. Downstream passes read it and write separate surfaces.
  const denoised = saveNoise && noise && edit.develop?.neural && ready.input !== input
    ? ready.input.data : undefined
  return { result: { width: output.width, height: output.height, backend }, denoised }
}

async function compress({ format, quality }: Compression) {
  if (!output || !('data' in output)) throw Error('高精度像素格式无效')
  if (format === 'image/jpeg') {
    jpeg ??= displayCanvas(output)
    return embedJpegSrgb(await jpeg.convertToBlob({ type: format, quality: quality / 100 }))
  }
  jpeg = undefined
  return encodeRgb16(output, format === 'image/png' ? 'png' : 'tiff')
}

self.onmessage = async ({ data }: { data: Job | LayerPatch | Compression | Display | { revoke: 'cancel' | 'memory' } }) => {
  if ('revoke' in data) {
    revoked = true
    cancelled ||= data.revoke === 'cancel'
    session?.dispose()
    session = undefined
    return
  }
  const original = 'source' in data && data.returnInput ? data.source : undefined
  try {
    if ('patch' in data) {
      if (!output || !('data' in output) || jpeg) throw Error('高精度像素格式无效')
      blendLayer(output, data)
      self.postMessage({ result: true })
    } else if ('display' in data) {
      if (!output) throw Error('高精度像素格式无效')
      const result = 'data' in output ? displayBitmap(output, data.edge) : output
      if (data.discard) output = undefined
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
