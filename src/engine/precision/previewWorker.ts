import { measureLinearNoise } from './noise.ts'
import { previewNoise, type CachedNoise } from './noisePreview.ts'
import type { NoiseLink } from './noiseNetwork.ts'
import { blank, type Edit } from '../../core/model.ts'
import { checkSurface, fromPrecisionSource, type LinearSurface, type PrecisionSource, type PngLinearFrame } from './surface.ts'
import { readPng16 } from './png.ts'
import { makeProxy } from './proxy.ts'
import { interactivePreview } from './interactive.ts'
import type { SkinCache, ManualWarpCache } from './cpu.ts'
import { manualLiquifyPreview } from '../liquifyPreview.ts'
import { renderPrecision } from './pipeline.ts'
import { displayCanvas } from './display.ts'
import { tileBytes, presentationBytes, type GpuBlock } from './gpuBudget.ts'
import { createGpuSession, gpuSupports, type GpuSession } from './webgpu.ts'

type Init = {
  source: PrecisionSource | Blob
  width: number
  height: number
  edge: number
  draft: number
  retain: boolean
}
export type SavedPixels = { stable: LinearSurface; denoised?: CachedNoise }
export type PreviewJob = Init | { effects: number | undefined } | { cancel: true } | { park: true } | { resume: SavedPixels; draft: number; edge: number } |
  { edit: Edit; display?: number; draft: boolean; hardware: boolean; blocked?: GpuBlock; probe?: boolean; adapter?: string; base: boolean; noise?: NoiseLink }

let prepareNoise = previewNoise()
let skin: SkinCache[] = [{}, {}]
const manual: ManualWarpCache = { limit: 0 }
let effects: number | undefined
let generation = 0
let tile = 0
let screen = 0
let session: GpuSession | undefined
let stable: LinearSurface
let interactive: ReturnType<typeof interactivePreview>
function resetGpu() {
  generation++
  session?.dispose()
  session = undefined
  interactive?.reset()
}
function setGrid(input: LinearSurface, draft: number, edge: number) {
  stable = input
  interactive = interactivePreview(input, draft, edge)
  tile = tileBytes(input.width, input.height)
  screen = presentationBytes(input.width, input.height)
}
function canDisplay() {
  return stable.width * stable.height <= 8 * 1024 ** 2 && (effects ?? 0) >= tile + screen
}
const MiB = 1024 ** 2
function trimEffects(reserve = 0) {
  const gpu = Math.max(reserve, session?.allocated() ? tile + (session.presenting() ? screen : 0) : 0)
  const budget = Math.max(0, (effects ?? 0) - gpu)
  if (budget < 80 * MiB) skin[1] = {}
  if (budget < 40 * MiB) skin[0] = {}
  const used = skin.reduce((n, item) => n + (item.last?.result.data.byteLength ?? 0), 0)
  let warpBytes = manual.entry ? manual.entry.base.byteLength + manual.entry.image.data.byteLength : 0
  if (used + warpBytes > budget) {
    manual.entry = undefined
    warpBytes = 0
  }
  prepareNoise.resize(Math.max(0, budget - used - warpBytes))
  manual.limit = Math.max(0, budget - used - prepareNoise.bytes())
  return used + warpBytes + prepareNoise.bytes() + gpu
}
async function load({ source, width, height, edge, draft, retain }: Init) {
  const input = source instanceof Blob ? await readPng16(source, width, height) : fromPrecisionSource(source)
  if (input.width !== width || input.height !== height) throw Error('原片尺寸已变化')
  setGrid(makeProxy(input, edge), draft, edge)
  const original: PrecisionSource | undefined = retain ? source instanceof Blob
    ? { width, height, data: input.data.buffer as ArrayBuffer, transfer: 'srgb' } satisfies PngLinearFrame
    : source : undefined
  return { original, noise: measureLinearNoise(input) }
}

self.onmessage = async ({ data }: MessageEvent<PreviewJob>) => {
  // A pressure notification has no reply and cannot resolve an active job.
  if ('effects' in data) {
    effects = data.effects
    if (effects !== undefined && effects < tile) resetGpu()
    else if (session && !canDisplay()) session.releaseDisplay()
    trimEffects()
    return
  }
  if ('cancel' in data) {
    resetGpu()
    return
  }
  let original: ImageBitmap | undefined
  try {
    // Return ownership of the stable RGB16 source before the workspace
    // terminates this worker. No device or temporary pass survives parking.
    if ('park' in data) {
      resetGpu()
      const denoised = prepareNoise.denoised()
      prepareNoise = previewNoise()
      skin = [{}, {}]
      manual.entry = undefined
      const transfer: Transferable[] = [stable.data.buffer]
      if (denoised) transfer.push(denoised.input.data.buffer)
      self.postMessage({ stable, denoised } satisfies SavedPixels, { transfer })
      return
    }
    // The next edit follows on this same message queue and owns the reply.
    if ('resume' in data) {
      resetGpu()
      manual.entry = undefined
      checkSurface(data.resume.stable)
      setGrid(data.resume.stable, data.draft, data.edge)
      prepareNoise = previewNoise(data.resume.denoised)
      trimEffects()
      return
    }
    if ('source' in data) {
      resetGpu()
      manual.entry = undefined
      trimEffects()
      const { original, noise } = await load(data)
      self.postMessage({ original, noise }, { transfer: original ? [original.data] : [] })
      return
    }
    const { edit, draft, base, hardware, blocked } = data
    if ((!hardware || blocked) && session) resetGpu()
    const ticket = generation
    const permitted = () => hardware && !blocked && ticket === generation && (effects === undefined || effects >= tile)
    if (!draft) interactive.finish()
    const input = draft ? interactive.select(edit, permitted(), data.display,
      canDisplay() && session?.displayReady()) : stable
    // A gesture on the stable grid shares its committed slot, including on release.
    const slot = input === stable ? 0 : 1
    if (!slot) skin[1] = {}
    if (slot || !manualLiquifyPreview(edit)) manual.entry = undefined
    // Viewer applies the crop in display coordinates. The actual output
    // renderer crops once, after all edits in the full oriented domain.
    const { rotation, mirror } = edit
    original = base ? displayCanvas((await renderPrecision(
      stable, { ...blank(), rotation, mirror }, 0, false,
    )).image).transferToImageBitmap() : undefined
    const start = performance.now()
    const ready = await prepareNoise(input, edit, hardware, draft, data.noise)
    const grade = { ...ready.edit, crop: null, layers: undefined }
    // A pressure message can interrupt noise preparation, adapter/device
    // creation or mapAsync. Only the current admission may present a frame.
    const supported = gpuSupports(grade)
    const gpu = permitted() && input === stable && supported
    if (gpu) session ??= createGpuSession(stable, data.probe)
    const direct = gpu && draft && input === ready.input && canDisplay() &&
      session?.displayReady() && interactive.canPresent(input, edit)
    if (!direct) session?.releaseDisplay()
    trimEffects(gpu ? tile + (direct ? screen : 0) : 0)
    const target = direct ? await session!.run(input, grade, 0, false, true) : undefined
    if (target && 'bitmap' in target && !permitted()) target.bitmap.close()
    if (target && ('reason' in target || !canDisplay())) session?.releaseDisplay()
    const cpu = () => renderPrecision(ready.input, grade, 0, false, undefined,
      (effects ?? 0) >= (slot ? 80 : 40) * MiB ? skin[slot] : undefined, !slot ? manual : undefined)
    let result = target && 'bitmap' in target && permitted()
      ? { image: target.bitmap, backend: { kind: 'webgpu' as const, adapter: target.adapter, intermediate: target.intermediate } }
      : gpu && session && permitted() && (!target || ('reason' in target && target.reason === 'limits'))
        ? await renderPrecision(ready.input, grade, 0, true, session) : await cpu()
    if (result.backend.kind === 'webgpu' && !permitted()) result = await cpu()
    const { image, backend } = result
    if (backend.kind === 'cpu' && hardware) {
      if (!supported) backend.reason = 'effects'
      else if (!permitted()) backend.reason = blocked ?? 'memory'
      else if (target && 'reason' in target) backend.reason = target.reason
      else if (slot) backend.reason = 'proxy'
      if (effects !== undefined && (backend.reason === 'device' || backend.reason === 'unavailable')) resetGpu()
    }
    const edited = 'close' in image ? image : displayCanvas(image).transferToImageBitmap()
    interactive.record(draft, input, backend.kind === 'webgpu', performance.now() - start)
    if (!draft && backend.kind === 'webgpu' && input === ready.input && canDisplay() && interactive.canPresent(input, edit))
      session?.prepareDisplay()
    self.postMessage({ original, edited, backend, gpu: !!session?.allocated(), retained: trimEffects(), hasSelected: !!prepareNoise.denoised() },
      { transfer: original ? [original, edited] : [edited] })
  } catch (error) {
    resetGpu()
    original?.close()
    manual.entry = undefined
    const message = error instanceof Error ? error.message : ''
    const safe = ['不支持此 PNG 的色彩信息，请使用普通导出', '可用内存不足', 'AI 降噪失败']
    self.postMessage({ error: safe.includes(message) ? message : '无法读取或处理高精度原片' })
  } finally {
    trimEffects()
  }
}
