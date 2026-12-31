import { rasters } from './rasterBudget'
import {
  beginByte, canReadByte, readByte, noteBytePreview, currentByteRevision, byteCandidate, inspectionRevision,
} from './byteResident'
import type { Edit, Photo } from '../core/model'
import { sizeOf, blank } from '../core/model'
import { renderPixels } from './pipeline'
import { upscale, type DetailOptions } from './detail'
import { prepareNetwork, type NetworkOptions } from './develop/neural'
import { rememberSourceNoise } from './develop/reference'
import { registerPortraitSource } from './portrait/source'
import { decodeVariant } from './develop/settings'
import { renderExport } from './workerClient'
import { directPreview, fullSize } from './fullSize.ts'
import { orient } from './sourcePixels.ts'
export { renderPixels, setHardware } from './pipeline'
import { prepareLayers, renderLayers } from './layers'
import { renderOutputLayers } from './layerMasters'
import { desktop } from '../platform/desktop'
import { revisionOf } from './precision/input'
import hero from '../assets/summer.png?inline'
import series from '../assets/series.png?inline'
import { loadFile } from '../platform/storage'

export function canvas(w: number, h: number) {
  const result = document.createElement('canvas')
  result.width = Math.max(1, Math.round(w))
  result.height = Math.max(1, Math.round(h))
  return result
}
export function read(c: HTMLCanvasElement) {
  let ctx = c.getContext('2d', { willReadFrequently: true })
  // A draft may own a bitmaprenderer context. Small previews can reach
  // the histogram without a resize, so copy only when 2D is unavailable.
  if (!ctx) {
    ctx = canvas(c.width, c.height).getContext('2d', { willReadFrequently: true })!
    ctx.drawImage(c, 0, 0)
  }
  return ctx.getImageData(0, 0, c.width, c.height)
}

export function pixelsCanvas(data: ImageData) {
  const result = canvas(data.width, data.height)
  result.getContext('2d')!.putImageData(data, 0, 0)
  return result
}
function fit(w: number, h: number, maxEdge: number) {
  const s = maxEdge ? Math.min(1, maxEdge / Math.max(w, h)) : 1
  return canvas(w * s, h * s)
}
export function resize(c: HTMLCanvasElement, maxEdge: number) {
  if (Math.max(c.width, c.height) <= maxEdge) return c
  const result = fit(c.width, c.height, maxEdge)
  const ctx = result.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(c, 0, 0, result.width, result.height)
  return result
}
const sampleCache = new Map<string, Promise<HTMLImageElement>>()
async function sample(n: number) {
  const url = n < 0 ? hero : series
  if (!sampleCache.has(url)) {
    const img = new Image()
    img.src = url
    sampleCache.set(
      url,
      img.decode().then(() => img),
    )
  }
  const img = await sampleCache.get(url)!
  const w = img.naturalWidth / (n < 0 ? 1 : 4),
    h = img.naturalHeight / (n < 0 ? 1 : 3)
  const pad = n < 0 ? 0 : 2
  return {
    img,
    x: n < 0 ? 0 : Math.round((n % 4) * w) + pad,
    y: n < 0 ? 0 : Math.round(Math.floor(n / 4) * h) + pad,
    width: Math.floor(w) - 2 * pad,
    height: Math.floor(h) - 2 * pad,
  }
}

function originalJob<T>(photo: Photo, signal: AbortSignal | undefined, task: () => Promise<T>) {
  const bytes = photo.width * photo.height * 32
  return fullSize.run(signal, async () => {
    if (bytes <= 32 * 1024 ** 2) return task()
    // Automatic inspection just sampled memory in fitsPreview. Do not
    // cross IPC twice on the same gesture or queue behind foreground work.
    const automatic = fullSize.automatic(signal)
    const memory = automatic ? undefined : await desktop?.previewMemory?.().catch(() => undefined)
    return rasters.run(bytes, memory, signal, task, false, automatic)
  }, bytes)
}

export function sourceFor(photo: Photo, edge = 0, signal?: AbortSignal) {
  const read = () => decodeSource(photo, edge, signal)
  return edge ? read() : originalJob(photo, signal, read)
}

export function originalFile(photo: Photo, signal?: AbortSignal) {
  const raw = photo.raw ? photo.edit.develop : undefined
  return photo.raw && fullSize.speculative(signal)
    ? loadFile(photo.id, raw?.fbdd, raw?.recover, signal, true)
    : loadFile(photo.id, raw?.fbdd, raw?.recover, signal)
}

// A warm original serves both a native window and a full composite.
// A revision mismatch or eviction during validation must not mix sources.
export async function inspectionFile(photo: Photo, signal: AbortSignal) {
  if (canReadByte(photo)) {
    const source = await readByte(photo, signal)
    if (!source) throw Error('当前资源不足')
    return source
  }
  const valid = inspectionRevision(photo)
  if (valid && !await valid(signal)) throw Error('原片已变化')
  const source = await originalFile(photo, signal)
  if (valid && !await valid(signal)) throw Error('原片已变化')
  return source
}

async function decodeSource(photo: Photo, edge: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const { rotation, mirror } = photo.edit
  const { width, height } = sizeOf(photo, false)
  const raw = photo.raw ? photo.edit.develop : undefined
  const s = photo.sample !== undefined ? await sample(photo.sample) : undefined
  const borrowSignal = signal ?? new AbortController().signal
  let retained = !s && !photo.raw ? await readByte(photo, borrowSignal).catch(() => undefined) : undefined
  const ticket = !s && !retained && edge && !fullSize.speculative(signal) && !photo.raw
    ? await beginByte(photo, borrowSignal).catch(() => undefined) : undefined
  let file: Blob | undefined
  let image: ImageBitmap | undefined
  try {
    const revision = edge && desktop && byteCandidate(photo)
      ? currentByteRevision(photo) ?? ticket?.revision ?? await revisionOf(photo, borrowSignal).catch(() => undefined)
      : undefined
    file = s || retained ? undefined : await originalFile(photo, signal)
    signal?.throwIfAborted()
    image = retained ?? (s ? undefined : await createImageBitmap(file!))
    if (ticket && image && await ticket.retain(image).catch(() => false)) retained = image
    signal?.throwIfAborted()
    // Don't reserve a large backing store while a RAW decode is still pending.
    const out = fit(width, height, edge)
    const ctx = out.getContext('2d', { willReadFrequently: true })!
    const { w, h } = orient(ctx, out.width, out.height, photo.edit)
    if (s) ctx.drawImage(s.img, s.x, s.y, s.width, s.height, -w / 2, -h / 2, w, h)
    else if (image) {
      ctx.drawImage(image, -w / 2, -h / 2, w, h)
      if (edge >= 2048) rememberSourceNoise(out, image, rotation, mirror, decodeVariant(raw))
      if (edge >= 2048 && edge < Math.max(width, height))
        registerPortraitSource(
          out,
          image.width,
          image.height,
          rotation,
          mirror,
          loadFile.bind(null, photo.id, raw?.fbdd, raw?.recover),
          file,
        )
    }
    if (revision && revision === await revisionOf(photo, borrowSignal).catch(() => undefined) && !borrowSignal.aborted)
      noteBytePreview(photo, out, revision)
    signal?.throwIfAborted()
    return out
  } finally {
    if (!retained) image?.close()
    ticket?.finish()
  }
}

export function cropCanvas(full: HTMLCanvasElement, edit: Edit) {
  const c = edit.crop
  if (!c) return full
  const out = canvas(c.w * full.width, c.h * full.height)
  out
    .getContext('2d')!
    .drawImage(
      full,
      c.x * full.width,
      c.y * full.height,
      c.w * full.width,
      c.h * full.height,
      0,
      0,
      out.width,
      out.height,
    )
  return out
}
export function outputFor(
  photo: Photo,
  maxEdge: number,
  preview = false,
  detail?: DetailOptions,
  noise?: NetworkOptions,
  decoded?: HTMLCanvasElement,
) {
  const signal = noise?.signal ?? detail?.signal
  const render = () => renderOutput(photo, maxEdge, preview, detail, noise, decoded)
  return preview || signal?.aborted ? render() : originalJob(photo, signal, render)
}

async function renderOutput(
  photo: Photo,
  maxEdge: number,
  preview: boolean,
  detail?: DetailOptions,
  noise?: NetworkOptions,
  decoded?: HTMLCanvasElement,
) {
  // An export-only preset may already have decoded this original for
  // inference. The final renderer takes ownership of that full-size canvas.
  const signal = noise?.signal ?? detail?.signal
  const automatic = fullSize.automatic(signal)
  // Neural denoise streams from an oriented canvas. Other automatic jobs
  // can pass the encoded source straight to the same full-image worker.
  const file = automatic && !photo.edit.develop?.neural && photo.sample === undefined && !decoded
    ? await inspectionFile(photo, signal!)
    : undefined
  const { width, height } = sizeOf(photo, false)
  let surface = decoded ?? (file ? canvas(width, height) : await decodeSource(photo, preview ? maxEdge : 0, signal))
  const replace = (next: HTMLCanvasElement) => {
    if (next !== surface) surface.width = surface.height = 0
    surface = next
  }
  try {
    signal?.throwIfAborted()
    if (photo.edit.develop?.neural)
      await prepareNetwork(surface, photo.edit.develop.neural, { ...noise, signal }, photo.edit.develop.model)
    signal?.throwIfAborted()
    const data = preview
      ? renderPixels(read(surface), photo.edit)
      : await renderExport(
          surface,
          photo.edit,
          signal,
          automatic ? { file, untouched: directPreview(photo) } : undefined,
        )
    if ('close' in data) {
      try {
        signal?.throwIfAborted()
        // A neural pass used a transformed 2D context. Give the returned
        // bitmap a fresh surface so orientation is applied exactly once.
        if (!file) replace(canvas(width, height))
        if (!photo.edit.crop && !photo.edit.layers?.length && !detail && !maxEdge) {
          const target = surface.getContext('bitmaprenderer')
          if (target) {
            target.transferFromImageBitmap(data)
            return surface
          }
        }
        surface.getContext('2d', { willReadFrequently: true })!.drawImage(data, 0, 0)
      } finally {
        data.close()
      }
    } else {
      signal?.throwIfAborted()
      surface.getContext('2d')!.putImageData(data, 0, 0)
    }
    replace(cropCanvas(surface, photo.edit))
    if (detail) replace(await upscale(surface, detail))
    signal?.throwIfAborted()
    if (photo.edit.layers?.length) {
      if (preview) {
        await prepareLayers(photo.edit.layers)
        signal?.throwIfAborted()
        renderLayers(surface, photo.edit.layers, photo.edit.crop)
      } else await renderOutputLayers(surface, photo.edit.layers, photo.edit.crop, desktop?.loadLayerMaster, signal)
    }
    signal?.throwIfAborted()
    if (maxEdge) replace(resize(surface, maxEdge))
    return surface
  } catch (error) {
    surface.width = surface.height = 0
    throw error
  }
}
export async function samples() {
  return Promise.all(
    [0, 1, -1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map(async (n, i) => {
      const { width, height } = await sample(n)
      const p: Photo = {
        id: 'summer-' + i,
        name: 'IMG_' + (3021 + i) + '.JPG',
        width,
        height,
        edit: blank(),
        sample: n,
        thumb: '',
        exported: false,
      }
      p.thumb = (await sourceFor(p, 340)).toDataURL('image/jpeg', 0.9)
      return p
    }),
  )
}

// Desktop files may have no MIME type, and imported files can be renamed.
// Avoid a full pixel scan for JPEG and for plain RGB/grayscale RAW decodes.
// PNG without an alpha plane may still have a transparent colour (tRNS).
function knownOpaque(header: DataView) {
  if (header.byteLength < 3) return false
  if (header.getUint16(0) === 0xffd8 && header.getUint8(2) === 0xff) return true
  if (
    header.byteLength < 41 ||
    header.getUint32(0) !== 0x89504e47 ||
    header.getUint32(4) !== 0x0d0a1a0a ||
    header.getUint32(8) !== 13 ||
    header.getUint32(12) !== 0x49484452 || // IHDR
    ![0, 2, 3].includes(header.getUint8(25))
  )
    return false
  for (let offset = 33; offset + 8 <= header.byteLength; ) {
    const tag = header.getUint32(offset + 4)
    if (tag === 0x49444154) return true // IDAT
    if (tag === 0x74524e53 || tag === 0x6163544c) return false // tRNS, acTL
    offset += header.getUint32(offset) + 12
  }
  return false
}

function hasAlpha(ctx: CanvasRenderingContext2D, w: number, h: number) {
  const { data } = ctx.getImageData(0, 0, w, h)
  for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true
  return false
}

async function transparentPixels(header: DataView, image: ImageBitmap, thumb: HTMLCanvasElement) {
  const { width, height } = image
  if (width === thumb.width && height === thumb.height)
    return hasAlpha(thumb.getContext('2d')!, width, height)
  if (knownOpaque(header)) return false

  // A downsampled thumbnail can lose a single translucent pixel. Read the
  // original at 1:1, with at most 1 MiB per readback and no full-size canvas.
  const tile = canvas(Math.min(width, 1024), Math.min(height, 256))
  const ctx = tile.getContext('2d', { willReadFrequently: true })!
  ctx.globalCompositeOperation = 'copy'
  ctx.imageSmoothingEnabled = false
  let last = performance.now()
  for (let y = 0; y < height; y += tile.height) {
    const h = Math.min(tile.height, height - y)
    for (let x = 0; x < width; x += tile.width) {
      const w = Math.min(tile.width, width - x)
      ctx.drawImage(image, x, y, w, h, 0, 0, w, h)
      if (hasAlpha(ctx, w, h)) return true
      if (performance.now() - last > 14) {
        await new Promise((resolve) => setTimeout(resolve, 0))
        last = performance.now()
      }
    }
  }
  return false
}

export async function importPhoto(file: File): Promise<Photo> {
  const img = await createImageBitmap(file)
  try {
    const size = fit(img.width, img.height, 340)
    size.getContext('2d', { willReadFrequently: true })!.drawImage(img, 0, 0, size.width, size.height)
    const header = new DataView(await file.slice(0, 1024).arrayBuffer())
    const transparent = await transparentPixels(header, img, size)
    // A candidate only. The worker checks every PNG chunk, transfer and ICC.
    const png16 = !transparent && header.byteLength >= 33 && header.getUint32(0) === 0x89504e47 &&
      header.getUint32(4) === 0x0d0a1a0a && header.getUint16(24) === 0x1002 && !header.getUint8(28)
    return {
      id: crypto.randomUUID(),
      name: file.name,
      width: img.width,
      height: img.height,
      transparent,
      ...(png16 && { precisionSource: 'png16' as const }),
      thumb: transparent ? size.toDataURL('image/png') : size.toDataURL('image/jpeg', 0.88),
      exported: false,
      edit: blank(),
    }
  } finally {
    img.close()
  }
}
