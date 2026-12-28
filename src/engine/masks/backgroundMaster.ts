import type { LayerMaster } from '../layerMasters.ts'
import type { BackgroundEdit } from './backdrop.ts'
import { backgroundSize } from './backgroundFile.ts'
import { transformMap, type Raster } from './raster.ts'

// The raster is the oriented preview. The master stays immutable and is
// shared by the undo stack and other photos receiving the same background.
// Orientation of the master is horizontal mirror, then clockwise turns.
export type BackgroundImage = Raster & { master?: LayerMaster; turns?: 0 | 1 | 2 | 3; mirror?: true }
export type PlaneImage = { w: number; h: number; data: Uint8Array }
type Load = (id: string) => Promise<Uint8Array>
const active = new WeakMap<BackgroundImage, PlaneImage>()

export function backgroundDimensions(image: BackgroundImage) {
  const { master, turns } = image
  if (!master) return { w: image.w, h: image.h }
  return turns === 1 || turns === 3
    ? { w: master.height, h: master.width }
    : { w: master.width, h: master.height }
}

export function transformBackgroundImage(image: BackgroundImage, rotate: boolean): BackgroundImage {
  const next: BackgroundImage = transformMap(image, rotate)
  if (!image.master) return next
  next.master = image.master
  // A screen-space flip reverses the order of the existing quarter turns.
  const turns = image.turns ?? 0
  const angle = (rotate ? turns + 1 : 4 - turns) % 4
  if (angle) next.turns = angle as 1 | 2 | 3
  if (rotate ? image.mirror : !image.mirror) next.mirror = true
  return next
}

export function activeBackground(image: BackgroundImage) {
  return active.get(image)
}

// Read a band of straight RGBA into the four premultiplied planes used by
// imageReader. Turn while writing so no second full-size copy is needed.
export function writeBackgroundRows(
  out: Uint8Array,
  width: number,
  height: number,
  pixels: Uint8ClampedArray,
  top = 0,
  turns = 0,
  mirror = false,
) {
  const plane = width * height
  let step = [1, height, -1, -height][turns]
  if (mirror) step = -step
  for (let y = top, i = 0; i < pixels.length; y++) {
    let j =
      turns === 0
        ? y * width
        : turns === 1
          ? height - 1 - y
          : turns === 2
            ? (height - y) * width - 1
            : (width - 1) * height + y
    if (mirror) j -= (width - 1) * step
    for (let x = 0; x < width; x++, i += 4, j += step) {
      const a = pixels[i + 3]
      out[j + 3 * plane] = a
      out[j] = Math.round((pixels[i] * a) / 255)
      out[j + plane] = Math.round((pixels[i + 1] * a) / 255)
      out[j + 2 * plane] = Math.round((pixels[i + 2] * a) / 255)
    }
  }
}

const missing = '无法读取原尺寸背景照片，请重新导入背景照片或切换背景后重试。'

// Blob is shared by structured clone. The worker can decode it without
// copying a large RGBA buffer through the renderer, including on fallback.
export async function loadBackgroundMaster(
  bg: BackgroundEdit | undefined,
  load?: Load,
): Promise<Blob | undefined> {
  if (bg?.mode !== 'image' || !bg.image?.master) return
  const { id, width, height } = bg.image.master
  if (!load) throw Error(missing)
  try {
    backgroundSize(width, height)
    const bytes = await load(id)
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (
      bytes.byteLength < 33 ||
      header.getUint32(0) !== 0x89504e47 ||
      header.getUint32(4) !== 0x0d0a1a0a ||
      header.getUint32(16) !== width ||
      header.getUint32(20) !== height
    )
      throw Error(missing)
    return new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' })
  } catch {
    throw Error(missing)
  }
}

async function decode(image: BackgroundImage, png: Blob): Promise<PlaneImage> {
  const { w, h } = backgroundDimensions(image)
  const { turns = 0, mirror } = image
  backgroundSize(w, h)
  if (!Number.isInteger(turns) || turns < 0 || turns > 3 || image.planes !== 4) throw Error(missing)
  const bitmap = await createImageBitmap(png)
  try {
    const { width, height } = bitmap
    if (width !== image.master!.width || height !== image.master!.height) throw Error(missing)
    // A single readback uses at most 4 MiB, even at the maximum width.
    const rows = Math.min(height, Math.floor(1048576 / width))
    const surface = new OffscreenCanvas(width, rows)
    const ctx = surface.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })
    if (!ctx) throw Error(missing)
    ctx.globalCompositeOperation = 'copy'
    ctx.imageSmoothingEnabled = false
    const data = new Uint8Array(4 * width * height)
    for (let y = 0; y < height; y += rows) {
      const count = Math.min(rows, height - y)
      ctx.drawImage(bitmap, 0, y, width, count, 0, 0, width, count)
      writeBackgroundRows(data, width, height, ctx.getImageData(0, 0, width, count).data, y, turns, mirror)
    }
    return { w, h, data }
  } finally {
    bitmap.close()
  }
}

// Scope the decoded planes to synchronous renderPixels. Both the main
// composite and the background revealed by reshaping use the same reader.
export async function withBackgroundMaster<T>(
  bg: BackgroundEdit | undefined,
  png: Blob | undefined,
  render: () => T,
): Promise<T> {
  if (bg?.mode !== 'image' || !bg.image?.master) return render()
  if (!png) throw Error(missing)
  const image = bg.image
  const original = await decode(image, png).catch(() => {
    throw Error(missing)
  })
  active.set(image, original)
  try {
    return await render()
  } finally {
    active.delete(image)
  }
}
