import { whiteBase } from '../sourcePixels.ts'
import type { Point } from './types'

type Size = { width: number; height: number }
type Box = { x: number; y: number; w: number; h: number }
type FileSource = Size & {
  nativeWidth: number
  nativeHeight: number
  rotation: number
  mirror: boolean
  load: () => Promise<Blob>
  initial?: WeakRef<Blob>
}
type Master = Size & { canvas: HTMLCanvasElement }
const sources = new WeakMap<HTMLCanvasElement, FileSource | Master>()

// An uncropped preview of a large original, after the user's rotation and
// horizontal flip. Smaller sources already fit at least one preview tier.
function fits(preview: Size, width: number, height: number) {
  const edge = Math.max(width, height)
  const scale = Math.max(preview.width, preview.height) / edge
  return (
    edge > 3072 &&
    scale > 0 &&
    scale < 1 &&
    Math.abs(preview.width - width * scale) <= 1 &&
    Math.abs(preview.height - height * scale) <= 1
  )
}

export function registerPortraitSource(
  preview: HTMLCanvasElement,
  nativeWidth: number,
  nativeHeight: number,
  rotation: number,
  mirror: boolean,
  load: () => Promise<Blob>,
  file?: Blob,
) {
  const turn = ((rotation % 4) + 4) % 4
  const width = turn % 2 ? nativeHeight : nativeWidth,
    height = turn % 2 ? nativeWidth : nativeHeight
  if (!fits(preview, width, height)) return
  sources.set(preview, {
    width,
    height,
    nativeWidth,
    nativeHeight,
    rotation: turn,
    mirror,
    load,
    initial: file && new WeakRef(file),
  })
}

// Export has already decoded and applied the complete orientation. Borrow
// its unmodified canvas for the lifetime of the analysis preview.
export function registerPortraitCanvas(preview: HTMLCanvasElement, canvas: HTMLCanvasElement) {
  const { width, height } = canvas
  if (fits(preview, width, height)) sources.set(preview, { width, height, canvas })
}

export function inheritPortraitSource(preview: HTMLCanvasElement, original: HTMLCanvasElement) {
  const master = sources.get(original)
  if (master && fits(preview, master.width, master.height)) sources.set(preview, master)
}

export function portraitSize(preview: HTMLCanvasElement): Size {
  return sources.get(preview) ?? preview
}

export function portraitCrop(points: Point[], { width, height }: Size) {
  if (points.length < 468) return
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity
  for (let i = 0; i < 468; i++) {
    const point = points[i]
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return
    const x = point.x * width,
      y = point.y * height
    left = Math.min(left, x)
    right = Math.max(right, x)
    top = Math.min(top, y)
    bottom = Math.max(bottom, y)
  }
  const size = 1.5 * Math.max(right - left, bottom - top)
  if (!Number.isFinite(size) || size < 96) return
  const x = Math.max(0, Math.floor((left + right - size) / 2)),
    y = Math.max(0, Math.floor((top + bottom - size) / 2))
  const w = Math.min(width, Math.ceil((left + right + size) / 2)) - x
  const h = Math.min(height, Math.ceil((top + bottom + size) / 2)) - y
  if (w <= 0 || h <= 0) return
  return { x, y, w, h }
}

// Undo the user flip first, then the clockwise quarter turns. Dimensions
// here already include the decoder's EXIF orientation (or LibRaw's own).
export function sensorCrop(
  { x, y, w, h }: Box,
  nativeWidth: number,
  nativeHeight: number,
  turn: number,
  mirror: boolean,
): Box {
  if (mirror) x = (turn % 2 ? nativeHeight : nativeWidth) - x - w
  if (turn === 1) return { x: y, y: nativeHeight - x - w, w: h, h: w }
  if (turn === 2) return { x: nativeWidth - x - w, y: nativeHeight - y - h, w, h }
  if (turn === 3) return { x: nativeWidth - y - h, y: x, w: h, h: w }
  return { x, y, w, h }
}

// Group shots often request blemish repair and tone in succession. Share the
// encoded file for this burst only. Retain at most 8 MiB of independent face
// tiles. No whole decoded bitmap or gallery of source files stays resident.
type Burst = { source: FileSource; file: Blob; tiles: Map<string, HTMLCanvasElement>; pixels: number }
let burst: Burst | undefined
let expiry: ReturnType<typeof setTimeout> | undefined
let queue = Promise.resolve()
export function releasePortraitSource() {
  if (expiry !== undefined) clearTimeout(expiry)
  expiry = undefined
  if (burst) for (const tile of burst.tiles.values()) tile.width = tile.height = 1
  burst = undefined
}

async function sampleFile(source: FileSource, box: Box, destination: HTMLCanvasElement) {
  if (expiry !== undefined) clearTimeout(expiry)
  if (burst?.source !== source) {
    releasePortraitSource()
    const file = source.initial?.deref() ?? (await source.load())
    burst = { source, file, tiles: new Map(), pixels: 0 }
  }
  const active = burst
  try {
    const ctx = destination.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingQuality = 'high'
    const { width, height } = destination
    const key = [box.x, box.y, box.w, box.h].join(',')
    const cached = active.tiles.get(key)
    if (cached) {
      ctx.drawImage(cached, 0, 0, width, height)
      return
    }
    const { rotation, mirror, nativeWidth, nativeHeight } = source
    const { x, y, w, h } = sensorCrop(box, nativeWidth, nativeHeight, rotation, mirror)
    // Limit the returned bitmap as well as the model tensor. Rotate the
    // resize request back to the source axes for portrait-oriented frames.
    const large = Math.max(w, h) > 1280
    const bitmap = large
      ? await createImageBitmap(active.file, x, y, w, h, {
          resizeWidth: rotation % 2 ? height : width,
          resizeHeight: rotation % 2 ? width : height,
          resizeQuality: 'high',
        })
      : await createImageBitmap(active.file, x, y, w, h)
    try {
      const pixels = w * h
      const keep = !large && active.pixels + pixels <= 2 * 1024 * 1024
      const tile = keep ? document.createElement('canvas') : destination
      if (keep) {
        tile.width = box.w
        tile.height = box.h
      }
      const draw = tile.getContext('2d', { willReadFrequently: true })!
      whiteBase(draw)
      draw.imageSmoothingQuality = 'high'
      draw.translate(tile.width / 2, tile.height / 2)
      draw.scale(mirror ? -1 : 1, 1)
      draw.rotate((rotation * Math.PI) / 2)
      const dw = rotation % 2 ? tile.height : tile.width,
        dh = rotation % 2 ? tile.width : tile.height
      draw.drawImage(bitmap, -dw / 2, -dh / 2, dw, dh)
      if (keep) {
        active.tiles.set(key, tile)
        active.pixels += pixels
        ctx.drawImage(tile, 0, 0, width, height)
      }
    } finally {
      bitmap.close()
    }
  } catch (error) {
    releasePortraitSource()
    throw error
  } finally {
    if (burst === active) expiry = setTimeout(releasePortraitSource, 8000)
  }
}

export async function drawPortraitCrop(src: HTMLCanvasElement, box: Box, destination: HTMLCanvasElement) {
  const source = sources.get(src)
  const { width, height } = destination
  if (source && 'load' in source) {
    // A close-up may already have more pixels than either network needs.
    // Never upscale a reduced preview to substitute for a smaller face.
    const sx = src.width / source.width,
      sy = src.height / source.height
    if (box.w * sx < width || box.h * sy < height) {
      const done = queue.then(() => sampleFile(source, box, destination))
      queue = done.catch(() => {})
      return done
    }
    box = { x: box.x * sx, y: box.y * sy, w: box.w * sx, h: box.h * sy }
  }
  const ctx = destination.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(
    source && 'canvas' in source ? source.canvas : src,
    box.x,
    box.y,
    box.w,
    box.h,
    0,
    0,
    width,
    height,
  )
}
