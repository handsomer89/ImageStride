import type { Edit } from '../core/model'
import { reduceDisplay } from './precision/geometry'
import { displayCanvas } from './precision/display'
import { renderPixels, renderShape, setHardware } from './pipeline'
import { gpuInfo, gpuPortrait, releasePortrait } from './gpu'
import { decodePixels, regionReader, type EncodedSource, type RegionSource } from './sourcePixels'
import { withBackgroundMaster } from './masks/backgroundMaster'

const readRegion = regionReader()
// Only the dedicated interactive instance sends draft jobs. Its lifetime
// is one input and orientation, ending at mouse-up or a source switch.
let draft: ImageData | undefined

self.onmessage = async ({
  data,
}: {
  data: {
    input?: ImageData | EncodedSource | RegionSource
    draft?: boolean
    shape?: boolean
    portraitBudget?: number
    releasePlate?: number
    edit: Edit
    hardware: boolean
    backgroundPng?: Blob
    preview: boolean
    automatic?: boolean
    fitEdge?: number
  }
}) => {
  try {
    if (data.releasePlate) {
      releasePortrait()
      self.postMessage({ released: data.releasePlate })
      return
    }
    setHardware(data.hardware)
    const source = data.input ?? (data.draft ? draft : undefined)
    if (!source) throw Error('未读取图像')
    const input = 'region' in source
      ? await readRegion(source)
      : 'file' in source ? await decodePixels(source, data.edit) : source
    if ('close' in input) {
      self.postMessage({ image: input, accelerated: false }, { transfer: [input] })
      return
    }
    if (data.draft) draft = input
    const frames = data.hardware ? gpuInfo(false).frames : 0
    const draw = () => {
      if (!data.draft || !data.shape) return renderPixels(input, data.edit)
      if (!data.input) {
        const frame = data.hardware && data.portraitBudget ? gpuPortrait(input, data.edit, data.portraitBudget) : null
        return frame ?? renderShape(input, data.edit)
      }
      // Replace the worker's input with the unwarped result. Never reshape
      // a previous frame or keep a second full-size source between messages.
      return renderPixels(input, data.edit, false, base => { draft = base })
    }
    const image = data.preview || data.draft
      ? draw()
      : await withBackgroundMaster(data.edit.background, data.backgroundPng, draw)
    const device = data.hardware && gpuInfo(false)
    const accelerated = device && device.frames > frames
    if ('close' in image) {
      self.postMessage({ image, accelerated, portrait: true }, { transfer: [image] })
    } else if (data.fitEdge) {
      const bitmap = displayCanvas(reduceDisplay(image, data.fitEdge)).transferToImageBitmap()
      self.postMessage({ image: bitmap, accelerated }, { transfer: [bitmap] })
    } else if (data.automatic || data.draft) {
      // Chromium can still deserialize a whole ImageData on the UI thread
      // even with its buffer in the transfer list. Hand over a drawable.
      const surface = new OffscreenCanvas(image.width, image.height)
      surface.getContext('2d', { willReadFrequently: true })!.putImageData(image, 0, 0)
      const bitmap = surface.transferToImageBitmap()
      const portrait = data.portraitBudget && !(device && device.portraitResident) ? false : undefined
      self.postMessage({ image: bitmap, accelerated, portrait }, { transfer: [bitmap] })
    } else self.postMessage({ image, accelerated }, { transfer: [image.data.buffer] })
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : '导出渲染失败' })
  }
}
