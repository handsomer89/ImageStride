import { maxLinearBytes } from '../../../desktop/raw/linear-limit.mjs'
import type { Edit, Photo } from '../../core/model.ts'
import { previewEdge, type Memory } from '../analysisSize.ts'
import { previewHeadroom } from '../previewMemory.ts'
import { unsupportedEdit } from './cpu.ts'

export const effectLabels: Record<string, string> = {
  neural: 'AI 降噪', develop: '调色细节', profile: 'RAW 影调', skin: '人像精修', portrait: '人像精修',
  repair: '祛瑕', complexion: '肤色', lut: '滤镜', retouch: '智能选区', garment: '衣物',
  background: '背景', lighting: '光影', lens: '景深', guard: '液化保护', healing: '污点修复',
  finish: '后调色', detail: '超清放大', layers: '图层',
}

// Persist a local rendering preference, never an edit or a preset field.
const key = 'imagestride.precision'
const listeners = new Set<() => void>()
let enabled: boolean | undefined
export function precisionEnabled() {
  if (enabled !== undefined) return enabled
  try {
    enabled = localStorage.getItem(key) !== 'off'
    return enabled
  } catch {
    return true
  }
}
export function setPrecisionEnabled(value: boolean) {
  enabled = value
  try {
    if (value) localStorage.removeItem(key)
    else localStorage.setItem(key, 'off')
  } catch { /* Keep this session usable in restricted browser profiles. */ }
  for (const notify of listeners) notify()
}
export function observePrecision(notify: () => void) {
  listeners.add(notify)
  return () => { listeners.delete(notify) }
}

// Precision describes the photograph. Imported assets and saved model
// corrections retain their own range even inside a 16-bit output file.
export function usesByteAssets(edit: Edit) {
  return !!(edit.layers?.some(layer => layer.visible && layer.opacity) ||
    edit.background?.mode === 'image' || edit.repair?.patches.length || edit.complexion?.patches.length)
}

export function precisionRoute(photo: Photo): 'auto' | 'legacy' | 'off' {
  if (photo.precisionSource !== (photo.raw ? 'raw' : 'png16') ||
    photo.sample !== undefined || photo.transparent) return 'legacy'
  return precisionEnabled() ? 'auto' : 'off'
}

export function precisionFallbackReason(photo: Photo, error?: unknown): string | undefined {
  if (photo.edit.develop?.neural && (Math.max(photo.width, photo.height) > 12000 ||
    photo.width * photo.height > 64_000_000)) return 'AI 降噪支持长边不超过 12000 像素且不超过 6400 万像素的照片'
  const blocked = unsupportedEdit(photo.edit)
  if (blocked) return effectLabels[blocked] ?? '部分效果需要普通处理'
  if (photo.width * photo.height * 6 > maxLinearBytes || Math.max(photo.width, photo.height) > 65535)
    return '超出 RGB16 576 MiB 或单边 65535 像素'
  if (error instanceof Error && error.message === '不支持此 PNG 的色彩信息，请使用普通导出') return 'PNG 色彩信息不兼容'
  if (error instanceof Error && error.message === 'AI 降噪失败') return error.message
  if (error !== undefined) return error instanceof Error && error.message === '可用内存不足'
    ? error.message : '无法读取或处理高精度原片'
}

// Include the entire sensor even for a small crop. Leave space for decoder,
// transport, FP32 strips, a potential warp surface and foreground output.
export function precisionBudget(pixels: number, memory: Memory | undefined, compact: boolean, automatic = false) {
  const ram = memory?.ramGiB ?? 8
  const free = memory?.availableGiB ?? 4
  const minimum = Math.max(2.5, 2 + pixels * 48 / 1024 ** 3)
  const allowed = pixels > 0 && pixels * 6 <= maxLinearBytes && ram >= 6 && free >= minimum &&
    (pixels <= 25_000_000 || (!!memory && ram >= 14))
  const capacity = compact && !(automatic && ram >= 14 && free >= 9) ? 160 * 1024 * 1024 : maxLinearBytes
  const cache = allowed && free >= minimum + 0.5 && pixels * 6 <= capacity &&
    (!memory || previewHeadroom(memory) >= pixels * 6)
  return { allowed, cache, edge: previewEdge(compact || free < 7), draft: compact ? 512 : 640 }
}
