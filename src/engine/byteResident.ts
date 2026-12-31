import { byteCandidate } from './byteSourceKind'
export { byteCandidate } from './byteSourceKind'
import type { Photo } from '../core/model'
import { rasters } from './rasterBudget'
import { previewHeadroom } from './previewMemory'
import type { Memory } from './analysisSize'
import { precisionBudget } from './precision/policy'
import { revisionOf } from './precision/input'
import { desktop } from '../platform/desktop'
import { loadFile } from '../platform/storage'

// The selected ordinary source uses the same optional-raster budget as
// high precision sources. Keep the browser's decoded colors and alpha,
// rather than relabeling display-referred pixels as linear RAW.
let selected: { id: string; width: number; height: number; attempted: boolean; expected?: string } | undefined
const revisions = new WeakMap<HTMLCanvasElement, string>()
let entry: { image: ImageBitmap; revision: string; release: () => void } | undefined
function drop() {
  entry?.image.close()
  entry?.release()
  entry = undefined
}
function matches(photo: Photo) {
  return selected?.id === photo.id && selected.width === photo.width && selected.height === photo.height
}
export function selectByte(photo?: Photo) {
  drop()
  const choice = photo && desktop && byteCandidate(photo) ?
    { id: photo.id, width: photo.width, height: photo.height, attempted: false } : undefined
  selected = choice
  return () => { if (selected === choice) { drop(); selected = undefined } }
}
function fits(memory: Memory | undefined, pixels: number, working = 0) {
  return !!memory && precisionBudget(pixels, memory, desktop?.compact ?? true, desktop?.memoryProfile === 'auto').cache &&
    previewHeadroom(memory, working) >= pixels * 6
}
export function trimByte(memory: Memory | undefined, working: number, background: boolean) {
  if (entry && selected && (background || !fits(memory, selected.width * selected.height, working))) drop()
}
export function canReadByte(photo: Photo, allowWarm = false) {
  return !!(matches(photo) && (entry || (allowWarm && selected?.expected && !selected.attempted)))
}
export function byteRevision(photo: Photo) {
  const saved = matches(photo) ? entry : undefined
  return async (signal: AbortSignal) => !!saved && saved === entry &&
    await revisionOf(photo, signal) === saved.revision && saved === entry && !signal.aborted
}
// An inspection worker owns a snapshot. Evicting the bitmap does not
// invalidate it, but replacing the file or reselecting the photo does.
export function inspectionRevision(photo: Photo) {
  const choice = matches(photo) ? selected : undefined
  if (!choice) return
  const expected = choice.expected ?? entry?.revision
  if (!expected) return
  return async (signal: AbortSignal) => choice === selected &&
    expected === await revisionOf(photo, signal) && choice === selected &&
    (!choice.expected || choice.expected === expected) && !signal.aborted
}
export function currentByteRevision(photo: Photo) {
  return matches(photo) ? entry?.revision : undefined
}
export function noteBytePreview(photo: Photo, canvas: HTMLCanvasElement, revision: string) {
  revisions.set(canvas, revision)
  if (matches(photo) && selected) selected.expected = revision
}
export function bindBytePreview(photo: Photo, canvas: HTMLCanvasElement) {
  if (!matches(photo) || !selected) return
  const expected = revisions.get(canvas)
  selected.expected = expected
  if (entry && entry.revision !== expected) drop()
}

// Admission precedes the original read, so every cached bitmap is tied
// to a verified file revision. A rejected retention still leaves the
// normal caller's freshly decoded bitmap available for its proxy.
export async function beginByte(photo: Photo, signal: AbortSignal) {
  const choice = selected
  if (!choice || !matches(photo) || choice.attempted || entry) return
  const memory = await desktop?.previewMemory?.().catch(() => undefined)
  const pixels = photo.width * photo.height
  if (!fits(memory, pixels) || selected !== choice || choice.attempted || signal.aborted) return
  choice.attempted = true
  const revision = await revisionOf(photo, signal)
  if (choice.expected && choice.expected !== revision) return
  const release = rasters.retain(pixels * 4)
  let kept = false
  return {
    revision,
    async retain(image: ImageBitmap) {
      if (selected !== choice || image.width !== photo.width || image.height !== photo.height ||
          await revisionOf(photo, signal) !== revision || selected !== choice || signal.aborted) return false
      const latest = await desktop?.previewMemory?.().catch(() => undefined)
      if (!fits(latest, pixels) || selected !== choice || signal.aborted || entry) return false
      entry = { image, revision, release }
      kept = true
      return true
    },
    finish() { if (!kept) release() },
  }
}
// Revalidate a borrow before drawing; never hand off the only retained
// bitmap to a worker. A focus that adopted a preloaded thumbnail may do
// one admitted read, but eviction never starts a chain of re-decodes.
export async function readByte(photo: Photo, signal: AbortSignal, warm = false) {
  if (!matches(photo)) return
  if (entry) {
    const existing = entry
    const valid = existing.revision === await revisionOf(photo, signal)
    signal.throwIfAborted()
    if (existing !== entry || !matches(photo)) return
    if (valid) return existing.image
    drop()
    throw Error('原片已变化')
  }
  if (!warm || !selected?.expected) return
  const ticket = await beginByte(photo, signal)
  if (!ticket) return
  let image: ImageBitmap | undefined
  try {
    image = await createImageBitmap(await loadFile(photo.id, 0, false, signal))
    signal.throwIfAborted()
    if (!await ticket.retain(image)) return
    const result = image
    image = undefined
    return result
  } finally {
    image?.close()
    ticket.finish()
  }
}
