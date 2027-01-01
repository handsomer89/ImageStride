import { tr } from '../../i18n/index'
import type { Photo } from '../../core/model'
import { desktop } from '../../platform/desktop'
import { hasNoise } from '../develop/settings'
import type { PrecisionBackend } from './pipeline'
import { precisionFallbackReason } from './policy'

export function backendLabel(backend: PrecisionBackend) {
  if (backend.kind === 'webgpu') return 'WebGPU · ' + tr('16F 纹理与精度补偿')
  const reasons: Record<string, string> = {
    disabled: '已关闭硬件加速',
    memory: '显卡预算不足',
    software: '仅有软件适配器',
    limits: '显卡资源或能力不足',
    effects: '由 CPU 处理所选效果',
    device: 'WebGPU 任务中断',
  }
  return 'CPU FP32 · ' + tr(reasons[backend.reason] ?? 'WebGPU 不可用')
}

// Only report the final route of a job. No source key, adapter string, crop,
// edit parameters, exception text or image buffers cross the bridge.
export function noiseMode(photo?: Photo): 'combined' | 'neural' | 'classic' | undefined {
  const settings = photo?.edit.develop
  if (!settings) return
  const classic = hasNoise(settings) || settings.blotches
  if (settings.neural) return classic ? 'combined' : 'neural'
  if (classic) return 'classic'
}
function context(photo: Photo) {
  const settings = photo.edit.develop
  return {
    format: photo.raw ? 'raw' : /\.([a-z0-9]{2,4})$/i.exec(photo.name)?.[1].toLowerCase(), megapixels: photo.width * photo.height / 1e6,
    noise: noiseMode(photo), model: settings?.neural ? settings.model ?? 'denoise' : undefined,
  }
}

export function reportPrecision(photo: Photo, backend: PrecisionBackend, ms?: number) {
  const reason = backend.kind === 'cpu' ? backend.reason : undefined
  desktop?.diagnosticEvent?.(ms === undefined ? 'precision.preview' : 'precision.output', {
    ...context(photo), backend: backend.kind === 'cpu' ? 'CPU' : 'WebGPU', reason,
    fallback: !!reason && reason !== 'disabled', ms,
  })
}

export function reportBlocked(photo: Photo, blocked: string | undefined) {
  if (!blocked || blocked === '蒙版显示或效果对比') return
  const reason = blocked === '可用内存不足' ? 'memory'
    : blocked === 'AI 降噪不可用，请安装模型' ? 'model'
    : blocked === 'AI 降噪失败' ? 'noise'
    : blocked === '无法读取或处理高精度原片' ? 'source'
    : blocked === 'PNG 色彩信息不兼容' ? 'unsupported'
    : blocked.startsWith('超出 RGB16') || blocked.startsWith('AI 降噪支持长边') ? 'limits' : 'effects'
  const failure = reason === 'noise' || reason === 'source'
  desktop?.diagnosticEvent?.(failure ? 'precision.failed' : 'precision.limited', { ...context(photo), reason })
}

export function reportOutputError(photo: Photo, error: unknown) {
  reportBlocked(photo, precisionFallbackReason(photo, error))
}
