import { isManual, sizeOf, type Photo, type Preset } from '../../core/model.ts'
import { applyCropRatio } from '../../core/presets/cropRatio.ts'
import { developForPhoto } from '../../engine/develop/settings.ts'
import { classicDetail, type DetailSettings } from '../../engine/masks/detail.ts'
import { emptyShelf, userItems, visibleItems, type Item, type Shelf } from '../../core/presets/library.ts'
import type { OutputSize } from './exportPresets'

// These are references to immutable presets captured at dialog open. A saved
// preset can be renamed or deleted while a background task is still running.
export type ExportLook = Pick<Item, 'id' | 'preset'> & { protect: boolean }

// View-only dimensions for the naming, limits and size controls. Rendering
// uses the original snapshot so a rotated/cropped photo is never fitted twice.
export function exportFrame(photo: Photo, look?: ExportLook) {
  const notes = look?.preset.cropRatio ? new Set<string>() : undefined
  const edit =
    notes && look ? applyCropRatio(photo, photo.edit, look.preset.cropRatio, look.protect, notes) : photo.edit
  const frame = edit === photo.edit ? photo : { ...photo, edit }
  return { ...frame, ...sizeOf(frame), cropNote: notes?.values().next().value }
}

export function exportLooks(presets: Preset[], shelf: Shelf = emptyShelf()) {
  const mine = visibleItems('mine', userItems(presets, shelf), shelf, 'all', '')
  const groups = new Map<string, Item[]>()
  for (const item of mine) {
    const group = item.folder
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group)!.push(item)
  }
  return [...groups].map(([label, items]) => ({ label, items }))
}

export function keepsAlpha(photo: Photo, look?: ExportLook) {
  // Never relax a pre-existing PNG requirement. A new transparent backdrop
  // also requires PNG even when some frames may fail to detect the subject.
  return !!(
    photo.transparent ||
    photo.edit.background?.mode === 'transparent' ||
    (look?.preset.background?.mode === 'transparent' &&
      (!look.protect || !isManual(photo.edit, 'background')))
  )
}

export function exportDetail(photo: Photo, look?: ExportLook) {
  return look?.preset.detail && (!look.protect || !isManual(photo.edit, 'detail'))
    ? look.preset.detail
    : photo.edit.detail
}

// A delivery has one enlargement pass. A uniform choice replaces the
// photo/recipe setting, and a native or capped size bypasses both.
export function outputDetail(
  mode: OutputSize,
  photo: Photo,
  look: ExportLook | undefined,
  ai: DetailSettings,
) {
  if (mode === 'saved') return exportDetail(photo, look)
  if (mode === 'classic') return classicDetail
  if (mode === 'detail') return ai
}

// Frame dimensions already include rotation, cropping and any export look.
export function outputDimensions(
  { width, height }: Pick<Photo, 'width' | 'height'>,
  maxEdge: number,
  detail?: DetailSettings,
) {
  const scale = detail ? 2 : maxEdge ? Math.min(1, maxEdge / Math.max(width, height)) : 1
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

export function exportNeural(photo: Photo, look?: ExportLook) {
  const settings =
    look?.preset.develop && (!look.protect || !isManual(photo.edit, 'develop'))
      ? (developForPhoto(look.preset.develop, photo) ?? photo.edit.develop)
      : photo.edit.develop
  return settings?.neural ? (settings.model ?? 'denoise') : undefined
}

// An explicit delivery size/plan wins. A new preset can supply per-frame
// upscaling by default, but cannot silently change a chosen delivery size.
export function lookSize(
  requested: OutputSize,
  explicit: boolean,
  usable: boolean,
  look?: ExportLook,
): OutputSize {
  if (look?.preset.detail && !explicit) return usable ? 'saved' : 'full'
  return requested === 'saved' && !usable ? 'full' : requested
}
