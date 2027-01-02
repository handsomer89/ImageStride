import { blendLayer, type LayerPatch } from './composite.ts'
import { withBackgroundMaster } from '../masks/backgroundMaster.ts'
import TileWorker from './noiseParallelWorker?worker&inline'
import { parallelDevelop } from './noiseParallel.ts'
import { networkInput, type NoiseLink } from './noiseNetwork.ts'
import type { Edit } from '../../core/model.ts'
import { fromPrecisionSource, type PrecisionSource, type LinearSurface, type Rgb16 } from './surface.ts'
import { renderPrecision } from './pipeline.ts'
import { prepareGrade } from './cpu.ts'
import { createGpuSession, type GpuSession } from './webgpu.ts'
import type { GpuBlock } from './gpuBudget.ts'
import { displayBitmap, displayCanvas } from './display.ts'
import { embedJpegSrgb, encodeRgb16 } from './encode.ts'

export type Job = {
  domain?: LinearSurface['domain']
  prepared?: boolean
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
  save?: 'noise' | 'grade'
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
async function prepare({ source, domain, prepared, edit, width, height, maxEdge, hardware, background, noise, save, blocked, probe, present }: Job) {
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
  const next = prepared ? ready : prepareGrade(parallel ?? ready)
  const { image, backend } = await withBackgroundMaster(next.edit.background, background, async () => {
    if (cancelled) throw Error('已取消')
    const gpu = hardware && !blocked && !revoked
    if (gpu) session ??= createGpuSession(domain ? next.input : undefined, probe)
    if (gpu && present) session?.selectPreview(next.input)
    const result = await renderPrecision(next.input, next.edit, maxEdge, gpu, session, {
      direct: !!present, permitted: () => !revoked,
    })
    // Retouch can temporarily run on CPU. Release the tiles, but keep the
    // compiled reader for the next compatible edit (including a reset).
    if (domain && gpu && (result.backend.kind === 'webgpu' || result.backend.reason === 'effects')) {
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
  if (hardware && backend.kind === 'cpu' && (revoked || blocked)) backend.reason = blocked ?? 'memory'
  output = image
  const base = save === 'noise' ? ready.input : next.input
  const data = base.data.buffer as ArrayBuffer
  const pixels: PrecisionSource | undefined = !save ? undefined : base.transfer === 'srgb'
    ? { width: base.width, height: base.height, data, transfer: 'srgb' }
    : { ...source, data }
  return { result: { width: output.width, height: output.height, backend }, prepared: pixels }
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
      // A foreground loan returns the unchanged sensor. An automatic view
      // can retain one completed pass from its private copy instead.
      const { result, prepared } = await prepare(data)
      const pixels = original ?? prepared
      self.postMessage({ result, original, prepared }, { transfer: pixels ? [pixels.data] : [] })
    } else self.postMessage({ result: await compress(data) })
  } catch (error) {
    // Do not leak backend messages, paths or untranslated browser diagnostics.
    const message = error instanceof Error ? error.message : ''
    const failure = /[\u4e00-\u9fff]/.test(message) ? message : '高精度处理失败，请检查原片或使用普通导出'
    self.postMessage({ error: failure, original }, { transfer: original ? [original.data] : [] })
  }
}
