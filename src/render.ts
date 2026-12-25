import type { Edit, Photo, Spot } from './model'
import { sizeOf, blank } from './model'
import { processImage } from './imaging'
import { liquify } from './liquify'
import { mixColors } from './mixer'
import hero from './assets/summer.png?inline'
import series from './assets/series.png?inline'
import { loadFile } from './storage'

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
    const image = await createImageBitmap(await loadFile(photo.id))
    try {
      ctx.drawImage(image, -w / 2, -h / 2, w, h)
    } finally {
      image.close()
    }
  }
  return out
}

// Repair each spot by interpolating opposing edge samples. A soft feather
// gives a continuous boundary. Spots are replayed in their original order.
function heal(data: ImageData, spot: Spot) {
  const { width: w, height: h, data: d } = data
  const cx = Math.round(spot.x * w),
    cy = Math.round(spot.y * h),
    r = Math.max(2, Math.round(spot.r * w))
  const index = (x: number, y: number) =>
    4 * (Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x)))
  for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++) {
      const dx = x - cx,
        dy = y - cy,
        dist = (dx * dx + dy * dy) / (r * r)
      if (dist >= 1) continue
      const ax = Math.ceil(Math.sqrt(r * r - dy * dy)),
        ay = Math.ceil(Math.sqrt(r * r - dx * dx))
      const X = 0.5 + dx / (2 * ax),
        Y = 0.5 + dy / (2 * ay),
        alpha = Math.min(1, (1 - dist) * 2)
      const l = index(cx - ax, y),
        right = index(cx + ax, y),
        t = index(x, cy - ay),
        b = index(x, cy + ay)
      const p = index(x, y)
      for (let k = 0; k < 3; k++) {
        const fill = ((1 - X) * d[l + k] + X * d[right + k] + (1 - Y) * d[t + k] + Y * d[b + k]) * 0.5
        d[p + k] += alpha * (fill - d[p + k])
      }
    }
  }
}
export function renderPixels(raw: ImageData, edit: Edit) {
  const result = processImage(raw, edit.values, edit.individuals)
  const warped = liquify(edit.mixer ? mixColors(result, edit.mixer) : result, edit.warps)
  if (!edit.spots.length) return warped
  const target =
    warped === raw ? new ImageData(new Uint8ClampedArray(raw.data), raw.width, raw.height) : warped
  for (const spot of edit.spots) heal(target, spot)
  return target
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
export async function outputFor(photo: Photo, maxEdge: number, preview = false) {
  const src = await sourceFor(photo, preview ? maxEdge : 0)
  const finished = cropCanvas(pixelsCanvas(renderPixels(read(src), photo.edit)), photo.edit)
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
