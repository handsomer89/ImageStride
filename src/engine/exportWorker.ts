import type { Edit } from '../core/model'
import { renderPixels, setHardware } from './pipeline'
import { gpuInfo } from './gpu'
import { withBackgroundMaster } from './masks/backgroundMaster'

self.onmessage = async ({
  data,
}: {
  data: { input: ImageData; edit: Edit; hardware: boolean; backgroundPng?: Blob; preview: boolean }
}) => {
  try {
    setHardware(data.hardware)
    const frames = data.hardware ? gpuInfo().frames : 0
    const draw = () => renderPixels(data.input, data.edit)
    const image = data.preview
      ? draw()
      : await withBackgroundMaster(data.edit.background, data.backgroundPng, draw)
    const accelerated = data.hardware && gpuInfo().frames > frames
    self.postMessage({ image, accelerated }, { transfer: [image.data.buffer] })
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : '导出渲染失败' })
  }
}
