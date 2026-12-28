import { tileGrid } from '../../../desktop/ai/denoise/grid.mjs'
import { exportWindows } from '../../../desktop/ai/denoise/stream.mjs'
import { noiseBin } from '../../../desktop/ai/denoise/sampling.mjs'
import { display16 } from '../../../desktop/ai/denoise/transfer.mjs'
import type { Edit } from '../../core/model.ts'
import type { NoisePacket16, PixelRect } from '../../platform/modelTypes.ts'
import type { NoiseModel } from '../develop/settings.ts'
import type { LinearSurface } from './surface.ts'

export type NoiseLink = { port: MessagePort; compact: boolean; adapter?: string }
const bins = new WeakMap<LinearSurface, number>()
type Run = (packet: NoisePacket16) => Promise<Uint16Array>

// Never send an entire camera raster through the model bridge. Each window
// carries all of its reflected context and uses the global sampling phase.
export async function streamNoise16(
  input: LinearSurface, model: NoiseModel, compact: boolean, run: Run, region?: PixelRect,
): Promise<LinearSurface> {
  const { width, height, data } = input
  const transfer = input.transfer ?? 'linear'
  const windows = region ? [{ rect: region, box: tileGrid(width, height, region, compact).box }]
    : exportWindows(width, height, compact)
  const area = region ?? { x: 0, y: 0, w: width, h: height }
  const stride = 3 * width
  let bin = model === 'drunet' ? bins.get(input) : undefined
  if (model === 'drunet' && bin === undefined) {
    bin = noiseBin(width, height,
      (first, rows) => data.subarray(first * stride, (first + rows) * stride), display16(transfer))
    bins.set(input, bin)
  }
  const result = new Uint16Array(3 * area.w * area.h)
  for (const { box, rect } of windows) {
    const { x, y, w, h } = box
    const rgb16 = new Uint16Array(3 * w * h)
    for (let row = 0; row < h; row++) {
      const i = (y + row) * stride + 3 * x
      rgb16.set(data.subarray(i, i + 3 * w), 3 * w * row)
    }
    const output = await run({
      rgb16, transfer, width: w, height: h, rect,
      denoiseWindow: { fullWidth: width, fullHeight: height, x, y, ...(bin === undefined ? {} : { noiseBin: bin }) },
    })
    if (!(output instanceof Uint16Array) || output.length !== 3 * rect.w * rect.h)
      throw Error('AI 降噪输出尺寸错误')
    for (let row = 0; row < rect.h; row++) {
      const i = row * 3 * rect.w
      result.set(output.subarray(i, i + 3 * rect.w), 3 * ((rect.y - area.y + row) * area.w + rect.x - area.x))
    }
  }
  return { ...input, width: area.w, height: area.h, data: result }
}

// The renderer owns model selection, cancellation and progress. A worker
// has only a per-job point-to-point channel, never general desktop access.
export async function networkInput(input: LinearSurface, edit: Edit, link?: NoiseLink, region?: PixelRect) {
  const settings = edit.develop
  if (!settings?.neural) {
    if (!region) return { input, edit }
    const { x, y, w, h } = region
    const data = new Uint16Array(3 * w * h)
    for (let row = 0; row < h; row++) {
      const i = 3 * ((row + y) * input.width + x)
      data.set(input.data.subarray(i, i + w * 3), row * w * 3)
    }
    return { input: { ...input, width: w, height: h, data }, edit }
  }
  if (!link) throw Error('请先在模型中心安装 AI 降噪')
  const { port, compact } = link
  const model = settings.model ?? 'denoise'
  const source = await streamNoise16(input, model, compact, packet =>
    new Promise<Uint16Array>((resolve, reject) => {
      const failed = () => reject(Error('AI 降噪失败'))
      port.onmessageerror = failed
      port.onmessage = event => event.data ? resolve(event.data) : failed()
      port.postMessage(packet, [packet.rgb16.buffer])
    }), region)
  return { input: source, edit: { ...edit, develop: { ...settings, neural: 0 } } }
}
