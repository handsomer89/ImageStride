import type { Edit } from '../core/model'
import { renderPixels, setHardware } from './pipeline'
import { gpuInfo } from './gpu'
import { decodePixels, regionReader, type EncodedSource, type RegionSource } from './sourcePixels'
import { withBackgroundMaster } from './masks/backgroundMaster'

const readRegion = regionReader()

self.onmessage = async ({
  data,
}: {
  data: {
    input: ImageData | EncodedSource | RegionSource
    edit: Edit
    hardware: boolean
    backgroundPng?: Blob
    preview: boolean
    automatic?: boolean
  }
}) => {
  try {
    setHardware(data.hardware)
    const input = 'region' in data.input
      ? await readRegion(data.input)
      : 'file' in data.input ? await decodePixels(data.input, data.edit) : data.input
    if ('close' in input) {
      self.postMessage({ image: input, accelerated: false }, { transfer: [input] })
      return
    }
    const frames = data.hardware ? gpuInfo().frames : 0
    const draw = () => renderPixels(input, data.edit)
    const image = data.preview
      ? draw()
      : await withBackgroundMaster(data.edit.background, data.backgroundPng, draw)
    const accelerated = data.hardware && gpuInfo().frames > frames
    if (data.automatic) {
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
