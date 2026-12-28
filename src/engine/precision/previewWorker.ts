import { measureLinearNoise } from './noise.ts'
import { previewNoise } from './noisePreview.ts'
import type { NoiseLink } from './noiseNetwork.ts'
import { blank, type Edit } from '../../core/model.ts'
import { fromRawFrame, type LinearSurface, type RawLinearFrame } from './surface.ts'
import { readPng16 } from './png.ts'
import { makeProxy } from './proxy.ts'
import { renderPrecision } from './pipeline.ts'
import { displayCanvas } from './display.ts'
import { createGpuSession, type GpuSession } from './webgpu.ts'

type Init = {
  source: RawLinearFrame | Blob
  width: number
  height: number
  edge: number
  draft: number
  retain: boolean
}
export type PreviewJob = Init | { edit: Edit; draft: boolean; hardware: boolean; base: boolean; noise?: NoiseLink }

const prepareNoise = previewNoise()
const skin = [{}, {}]
let session: GpuSession | undefined
let stable: LinearSurface
let fast: LinearSurface
async function load({ source, width, height, edge, draft, retain }: Init) {
  const input = source instanceof Blob ? await readPng16(source, width, height) : fromRawFrame(source)
  if (input.width !== width || input.height !== height) throw Error('原片尺寸已变化')
  stable = makeProxy(input, edge)
  // Reuse a small RGB16 view throughout a drag. Never rescan the full
  // sensor for interactive updates, or use a display bitmap as input.
  fast = Math.max(stable.width, stable.height) <= draft ? stable : makeProxy(stable, draft)
  return { original: retain && !(source instanceof Blob) ? source : undefined, noise: measureLinearNoise(input) }
}

self.onmessage = async ({ data }: MessageEvent<PreviewJob>) => {
  try {
    if ('source' in data) {
      const { original, noise } = await load(data)
      self.postMessage({ original, noise }, { transfer: original ? [original.data] : [] })
      return
    }
    const { edit, draft, base, hardware } = data
    if (hardware) session ??= createGpuSession()
    else if (session) {
      session.dispose()
      session = undefined
    }
    const input = !draft || base ? stable : fast
    // Viewer applies the crop in display coordinates. The actual output
    // renderer crops once, after all edits in the full oriented domain.
    const { rotation, mirror } = edit
    const original = base ? displayCanvas((await renderPrecision(
      input, { ...blank(), rotation, mirror }, 0, false,
    )).image).transferToImageBitmap() : undefined
    const ready = await prepareNoise(draft ? fast : input, edit, hardware, draft, data.noise)
    const { image, backend } = await renderPrecision(
      ready.input, { ...ready.edit, crop: null, layers: undefined }, 0, !draft && hardware, session, skin[Number(draft)],
    )
    const edited = displayCanvas(image).transferToImageBitmap()
    self.postMessage({ original, edited, backend }, { transfer: original ? [original, edited] : [edited] })
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    const safe = ['不支持此 PNG 的色彩信息，请使用普通导出', '可用内存不足', 'AI 降噪失败']
    self.postMessage({ error: safe.includes(message) ? message : '无法读取或处理高精度原片' })
  }
}
