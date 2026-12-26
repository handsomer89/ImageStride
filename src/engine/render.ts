import type { Edit, Photo } from '../core/model'
import { sizeOf, blank } from '../core/model'
import { renderPixels } from './pipeline'
import { upscale, type DetailOptions } from './detail'
import { prepareNetwork, type NetworkOptions } from './develop/neural'
import { renderExport } from './workerClient'
export { renderPixels, setHardware } from './pipeline'
import { prepareLayers, renderLayers } from './layers'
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
  return c.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, c.width, c.height)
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

export async function sourceFor(photo: Photo, edge = 0) {
  const { rotation, mirror } = photo.edit
  const { width, height } = sizeOf(photo, false)
  const out = fit(width, height, edge)
  const ctx = out.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.translate(out.width / 2, out.height / 2)
  ctx.scale(mirror ? -1 : 1, 1)
  ctx.rotate((rotation * Math.PI) / 2)
  const w = rotation % 2 ? out.height : out.width,
    h = rotation % 2 ? out.width : out.height
  if (photo.sample !== undefined) {
    const s = await sample(photo.sample)
    ctx.drawImage(s.img, s.x, s.y, s.width, s.height, -w / 2, -h / 2, w, h)
  } else {
    const image = await createImageBitmap(await loadFile(photo.id, photo.raw ? photo.edit.develop?.fbdd : 0))
    try {
      ctx.drawImage(image, -w / 2, -h / 2, w, h)
    } finally {
      image.close()
    }
  }
  return out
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
export async function outputFor(
  photo: Photo,
  maxEdge: number,
  preview = false,
  detail?: DetailOptions,
  noise?: NetworkOptions,
) {
  const src = await sourceFor(photo, preview ? maxEdge : 0)
  if (photo.edit.develop?.neural)
    await prepareNetwork(src, photo.edit.develop.neural, noise, photo.edit.develop.model)
  noise?.signal?.throwIfAborted()
  const data = preview ? renderPixels(read(src), photo.edit) : await renderExport(src, photo.edit)
  src.getContext('2d')!.putImageData(data, 0, 0)
  const cropped = cropCanvas(src, photo.edit)
  const finished = detail ? await upscale(cropped, detail) : cropped
  if (photo.edit.layers?.length) {
    await prepareLayers(photo.edit.layers)
    renderLayers(finished, photo.edit.layers)
  }
  return maxEdge ? resize(finished, maxEdge) : finished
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
        flag: false,
        stars: 0,
        exported: false,
      }
      p.thumb = (await sourceFor(p, 340)).toDataURL('image/jpeg', 0.9)
      return p
    }),
  )
}
export async function importPhoto(file: File): Promise<Photo> {
  const img = await createImageBitmap(file)
  try {
    const size = fit(img.width, img.height, 340)
    size.getContext('2d')!.drawImage(img, 0, 0, size.width, size.height)
    return {
      id: crypto.randomUUID(),
      name: file.name,
      width: img.width,
      height: img.height,
      thumb: size.toDataURL('image/jpeg', 0.88),
      stars: 0,
      flag: false,
      exported: false,
      edit: blank(),
    }
  } finally {
    img.close()
  }
}
