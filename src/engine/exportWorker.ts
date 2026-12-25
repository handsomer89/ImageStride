import type { Edit } from '../core/model'
import { renderPixels, setHardware } from './pipeline'
import { gpuInfo } from './gpu'

self.onmessage = ({ data }: { data: { input: ImageData; edit: Edit; hardware: boolean } }) => {
  try {
    setHardware(data.hardware)
    const frames = data.hardware ? gpuInfo().frames : 0
    const image = renderPixels(data.input, data.edit)
    const accelerated = data.hardware && gpuInfo().frames > frames
    self.postMessage({ image, accelerated }, { transfer: [image.data.buffer] })
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : '导出渲染失败' })
  }
}
