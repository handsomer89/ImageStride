import type { Edit } from '../../core/model'
import { desktop } from '../../platform/desktop'
import { inferenceMessage } from '../../platform/inferenceError'
import { preferredAdapter, samplingEnabled, installed, inferenceStats } from '../../platform/models'
import type { NoisePacket16 } from '../../platform/modelTypes'
import { networkCapable } from '../../../desktop/ai/denoise/preview.mjs'
import { fullSize } from '../fullSize'
import { tr } from '../../i18n'
import type { NoiseLink } from './noiseNetwork'

export function checkNoiseModel(edit: Edit, width: number, height: number) {
  if (!edit.develop?.neural) return
  const variant = edit.develop.model ?? 'denoise'
  if (!desktop || !installed(variant))
    throw Error(tr('请在模型中心安装') + (variant === 'drunet' ? 'DRUNet' : 'NAFNet'))
  if (!networkCapable(width, height))
    throw Error(tr('AI 降噪支持长边不超过 12000 像素且不超过 6400 万像素的照片'))
}

export function connectNoise(edit: Edit, gpu: boolean, signal: AbortSignal, touch: () => void, adapter?: string) {
  const strength = edit.develop?.neural
  if (!strength || !desktop) return
  signal.throwIfAborted()
  const host = desktop
  const variant = edit.develop?.model ?? 'denoise'
  const { port1, port2 } = new MessageChannel()
  const preferred = adapter ?? preferredAdapter()
  const link: NoiseLink = { port: port2, compact: host.compact, adapter: preferred }
  let active: string | undefined
  let failure: string | undefined
  const progress = host.onDetailProgress(event => {
    if (active && active === event.requestId) touch()
  })
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', close)
    progress()
    // Release a cancelled review's await even when the worker stays
    // alive for the next pan or slider change.
    port1.postMessage(null)
    port1.close()
    if (active) void host.inferenceStop(active).catch(() => {})
    active = undefined
  }
  signal.addEventListener('abort', close, { once: true })
  port1.onmessage = async ({ data }: MessageEvent<NoisePacket16>) => {
    if (closed || active || signal.aborted) return
    const requestId = crypto.randomUUID()
    active = requestId
    touch()
    try {
      const result = await fullSize.run(signal, () => host.inference({
        ...data, task: 'denoise', variant, strength, requestId, gpu: gpu && preferred !== 'cpu',
      }, preferred, samplingEnabled()))
      if (requestId !== active) return
      const { rgb16, backend, deviceId, ms, fallback, selection, cold, memoryMiB } = result
      if (result.width !== data.rect.w || result.height !== data.rect.h || !(rgb16 instanceof Uint16Array))
        throw Error('AI 降噪输出尺寸错误')
      inferenceStats.denoise = { backend, deviceId, ms, fallback, variant, selection, cold, memoryMiB }
      touch()
      port1.postMessage(rgb16, [rgb16.buffer])
    } catch (error) {
      if (requestId === active) {
        failure = inferenceMessage(error)
        port1.postMessage(null)
      }
    } finally {
      active = undefined
    }
  }
  return { link, close, get failure() { return failure } }
}
