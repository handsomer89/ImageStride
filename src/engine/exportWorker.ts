import type { Edit } from '../core/model'
import { renderPixels, setHardware } from './pipeline'
import { gpuInfo } from './gpu'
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
    edit: Edit
    hardware: boolean
    backgroundPng?: Blob
    preview: boolean
    automatic?: boolean
  }
}) => {
  try {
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
    const frames = data.hardware ? gpuInfo().frames : 0
    const draw = () => renderPixels(input, data.edit)
    const image = data.preview || data.draft
      ? draw()
      : await withBackgroundMaster(data.edit.background, data.backgroundPng, draw)
    const accelerated = data.hardware && gpuInfo().frames > frames
    if (data.automatic || data.draft) {
      // Chromium can still deserialize a whole ImageData on the UI thread
      // even with its buffer in the transfer list. Hand over a drawable.
      const surface = new OffscreenCanvas(image.width, image.height)
      surface.getContext('2d', { willReadFrequently: true })!.putImageData(image, 0, 0)
      const bitmap = surface.transferToImageBitmap()
      self.postMessage({ image: bitmap, accelerated }, { transfer: [bitmap] })
    } else self.postMessage({ image, accelerated }, { transfer: [image.data.buffer] })
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : '导出渲染失败' })
  }
}
