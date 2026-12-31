import { blank } from '../../core/model.ts'
import type { PixelRect } from '../../platform/modelTypes.ts'
import type { DevelopSettings } from '../develop/settings.ts'
import { renderCpu } from './cpu.ts'
import { measureLinearNoise } from './noise.ts'
import { networkInput, type NoiseLink } from './noiseNetwork.ts'
import { readPng16 } from './png.ts'
import { fromPrecisionSource, type LinearSurface, type PrecisionSource } from './surface.ts'

type Load = { source: Blob | PrecisionSource; width: number; height: number }
export type ReviewJob = {
  id: number
  rotation: number
  mirror: boolean
  develop?: DevelopSettings
  rect: PixelRect
  link?: NoiseLink
  prepared?: number
}

let source: PrecisionSource | undefined
let input: LinearSurface
let latest = 0
let prepared: { id: number; input: LinearSurface } | undefined
self.onmessage = async ({ data }: MessageEvent<Load | ReviewJob | { drop: number } | 'release'>) => {
  try {
    if (data === 'release') {
      latest = 0
      prepared = undefined
      self.postMessage({ source }, { transfer: source ? [source.data] : [] })
      return
    }
    if ('drop' in data) {
      if (latest === data.drop) latest = 0
      if (prepared?.id === data.drop) prepared = undefined
      return
    }
    if ('source' in data) {
      if (data.source instanceof Blob) input = await readPng16(data.source, data.width, data.height)
      else {
        source = data.source
        input = fromPrecisionSource(source)
      }
      if (input.width !== data.width || input.height !== data.height) throw Error('原片尺寸已变化')
      self.postMessage({ measurement: measureLinearNoise(input) })
      return
    }
    const { id, develop, rotation, mirror, rect, link } = data
    const edit = { ...blank(), develop, rotation, mirror }
    // Network coordinates are in source space. Rotation is downstream, just
    // as it is on export. The caller discards the classic filter's margins.
    latest = id
    if (link) {
      prepared = undefined
      const roi = await networkInput(input, edit, link, rect)
      if (latest !== id) return
      prepared = { id, input: roi.input }
      self.postMessage({ id })
      return
    }
    let pixels16: LinearSurface
    if (develop?.neural) {
      if (!prepared || prepared.id !== data.prepared) throw Error('AI 降噪失败')
      pixels16 = prepared.input
      edit.develop = { ...develop, neural: 0 }
    } else pixels16 = (await networkInput(input, edit, undefined, rect)).input
    const result = renderCpu(pixels16, edit, 0)
    const pixels = new ImageData(result.width, result.height)
    for (let i = 0, j = 0; i < result.data.length; i += 3) {
      pixels.data[j++] = result.data[i] / 257
      pixels.data[j++] = result.data[i + 1] / 257
      pixels.data[j++] = result.data[i + 2] / 257
      pixels.data[j++] = 255
    }
    self.postMessage({ id, pixels }, { transfer: [pixels.data.buffer] })
  } catch {
    self.postMessage({ id: typeof data === 'object' && 'id' in data ? data.id : undefined, error: true })
  }
}
