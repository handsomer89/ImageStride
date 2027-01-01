import { maxLinearBytes } from '../../../desktop/raw/linear-limit.mjs'
import type { Edit, Photo } from '../../core/model.ts'
import { previewEdge, type Memory } from '../analysisSize.ts'
import { precisionBytes, previewHeadroom } from '../previewMemory.ts'
import { rasterLimit } from '../rasterBudget.ts'
import { unsupportedEdit } from './cpu.ts'

export const effectLabels: Record<string, string> = {
  neural: 'AI 降噪', develop: '调色细节', profile: 'RAW 影调', skin: '人像精修', portrait: '人像精修',
  repair: '祛瑕', complexion: '肤色', lut: '滤镜', retouch: '智能选区', garment: '衣物',
  background: '背景', lighting: '光影', lens: '景深', guard: '液化保护', healing: '污点修复',
  finish: '后调色', detail: '超清放大', layers: '图层',
}

// Precision describes the photograph. Imported assets and saved model
// corrections retain their own range even inside a 16-bit output file.
export function usesByteAssets(edit: Edit) {
  return !!(edit.layers?.some(layer => layer.visible && layer.opacity) ||
    edit.background?.mode === 'image' || edit.repair?.patches.length || edit.complexion?.patches.length)
}

export function precisionPhoto(photo: Partial<Pick<Photo, 'sample' | 'raw' | 'precisionSource'>>) {
  return !!photo.precisionSource && (photo.precisionSource === 'raw') === !!photo.raw &&
    photo.sample === undefined
}

export function canUsePrecision(photo: Pick<Photo, 'width' | 'height' | 'edit' | 'sample' | 'raw' | 'precisionSource'>) {
  return precisionPhoto(photo) && !precisionFallbackReason(photo)
}

export function precisionFallbackReason(photo: Pick<Photo, 'width' | 'height' | 'edit'>, error?: unknown): string | undefined {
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

// The browser lacks a live sample. Explicit compact mode still limits
// retention. Auto mode charges the same buffers on every workstation.
export function precisionBudget(pixels: number, memory: Memory | undefined, compact: boolean, automatic = false) {
  const sample = memory ?? { ramGiB: 8, availableGiB: 4 }
  const source = pixels * 6, work = precisionBytes(pixels)
  // A foreground edit has the same limit as any other raster job. Exhausting
  // the optional preview cache must not demote the current photo to 8-bit.
  const allowed = Number.isSafeInteger(pixels) && pixels > 0 && source <= maxLinearBytes &&
    sample.ramGiB >= 6 && sample.availableGiB >= 2.5 && rasterLimit(sample) >= work
  const cache = allowed && previewHeadroom(sample, work) >= 2 * source &&
    (!compact || automatic || source <= 160 * 1024 ** 2)
  return { allowed, cache, edge: previewEdge(compact || sample.availableGiB < 7) }
}
