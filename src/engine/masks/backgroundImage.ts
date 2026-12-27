import { pack, unpack, type Raster } from './raster.ts'
import {
  activeBackground,
  backgroundDimensions,
  writeBackgroundRows,
  type BackgroundImage,
  type PlaneImage,
} from './backgroundMaster.ts'

export type ImagePlacement = {
  imageFit?: 'center' | 'stretch'
  imageX?: number
  imageY?: number
  imageScale?: number
}
export const centeredImage = { imageX: 0, imageY: 0, imageScale: 100 }
export const imageDefaults: Required<ImagePlacement> = { ...centeredImage, imageFit: 'center' }

// Four planar, premultiplied sRGB channels. Transparent pixels cannot carry
// hidden colours into a feathered edge or the saved project.
export function packImage({ data, width, height }: ImageData): Raster {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > 1600 ||
    height > 1600 ||
    data.length !== 4 * width * height
  )
    throw Error('背景图片数据尺寸无效')
  const out = new Uint8Array(width * height * 4)
  writeBackgroundRows(out, width, height, data)
  return pack(width, height, 4, out)
}

const filtered = new WeakMap<Raster | PlaneImage, PlaneImage>()

// Exact area integration before a large reduction, including odd-sized images.
// Use one line of prefix sums and retain only the last reduced image per asset.
function shrink(image: PlaneImage, to: number, horizontal: boolean): PlaneImage {
  const { data, w, h } = image
  const from = horizontal ? w : h
  if (to === from) return image
  const width = horizontal ? to : w,
    height = horizontal ? h : to
  const out = new Uint8Array(width * height * 4)
  const sums = new Uint32Array(from + 1)
  const stride = horizontal ? 1 : w
  const count = horizontal ? h : w
  for (let k = 0; k < 4; k++) {
    for (let j = 0; j < count; j++) {
      const base = k * w * h + (horizontal ? j * w : j)
      const dest = k * width * height + (horizontal ? j * width : j)
      for (let x = 0; x < from; x++) sums[x + 1] = sums[x] + data[base + x * stride]
      let left = 0
      for (let i = 0; i < to; i++) {
        // Express overlap in integer multiples of 1 / to. A mirrored
        // interval then rounds identically even at an exact half-level.
        const x = (i + 1) * from
        const p = Math.floor(x / to)
        const right = sums[p] * to + (p < from ? (x - p * to) * data[base + p * stride] : 0)
        out[dest + i * stride] = Math.round((right - left) / from)
        left = right
      }
    }
  }
  return { data: out, w: width, h: height }
}

function pixels(map: BackgroundImage, width: number, height: number): PlaneImage {
  if (map.planes !== 4) throw Error('背景图片需要四通道数据')
  // Never let the preview and a same-sized export share a reduced raster.
  const original = activeBackground(map)
  const key = original ?? map
  const { w, h } = key
  const target = (src: number, size: number) => (src > size * 1.5 ? Math.max(1, Math.ceil(size)) : src)
  const tw = target(w, width),
    th = target(h, height)
  const image = original ?? { w, h, data: unpack(map) }
  if (tw === w && th === h) return image
  const cached = filtered.get(key)
  if (cached?.w === tw && cached.h === th) return cached
  // Shrink the more compressed axis first to minimize the temporary buffer.
  const horizontalFirst = tw * h < th * w || (tw * h === th * w && w >= h)
  const result = horizontalFirst
    ? shrink(shrink(image, tw, true), th, false)
    : shrink(shrink(image, th, false), tw, true)
  filtered.set(key, result)
  return result
}

function axis(length: number, source: number, size: number, position: number) {
  // At either extreme the centre reaches the edge of the larger rectangle.
  // Both tall and wide images can therefore pan to their outermost content.
  const origin = (length - size) / 2 + (position * Math.max(length, size)) / 200
  const lo = new Uint16Array(length)
  const hi = new Uint16Array(length)
  const weight = new Float32Array(length)
  const cover = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const left = Math.max(i, origin),
      right = Math.min(i + 1, origin + size)
    if (right <= left) continue
    const p = Math.max(0, Math.min(source - 1, (((left + right) / 2 - origin) * source) / size - 0.5))
    lo[i] = p
    hi[i] = Math.min(source - 1, lo[i] + 1)
    weight[i] = p - lo[i]
    cover[i] = right - left
  }
  return { lo, hi, weight, cover }
}

function bounded(value: number | undefined, min: number, max: number, fallback: number) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

// The default is an aspect-preserving cover, centred in the uncropped frame.
// Return a sampler so full-size exports never allocate a second background canvas.
export function imageReader(
  map: BackgroundImage,
  placement: ImagePlacement,
  width: number,
  height: number,
  base: number[],
) {
  const stretch = placement.imageFit === 'stretch'
  // Use the exact camera aspect ratio even when the rounded proxy is active.
  const size = backgroundDimensions(map)
  const scale =
    (bounded(placement.imageScale, 10, 300, 100) * Math.max(width / size.w, height / size.h)) / 100
  const dw = stretch ? width : size.w * scale,
    dh = stretch ? height : size.h * scale
  const { data, w, h } = pixels(map, dw, dh)
  const xx = axis(width, w, dw, stretch ? 0 : bounded(placement.imageX, -100, 100, 0))
  const yy = axis(height, h, dh, stretch ? 0 : bounded(placement.imageY, -100, 100, 0))
  const plane = w * h
  return (x: number, y: number, out: Float64Array) => {
    const cover = xx.cover[x] * yy.cover[y]
    if (!cover) {
      out[0] = base[0]
      out[1] = base[1]
      out[2] = base[2]
      return
    }
    const top = yy.lo[y] * w,
      bottom = yy.hi[y] * w
    const p = top + xx.lo[x],
      q = top + xx.hi[x],
      r = bottom + xx.lo[x],
      s = bottom + xx.hi[x]
    const dx = xx.weight[x],
      dy = yy.weight[y]
    const a = cover * (1 - dx) * (1 - dy),
      b = cover * dx * (1 - dy),
      c = cover * (1 - dx) * dy,
      d = cover * dx * dy
    const alpha = 3 * plane
    const under =
      1 - (data[p + alpha] * a + data[q + alpha] * b + data[r + alpha] * c + data[s + alpha] * d) / 255
    for (let channel = 0, i = 0; channel < 3; channel++, i += plane)
      out[channel] =
        base[channel] * under + data[p + i] * a + data[q + i] * b + data[r + i] * c + data[s + i] * d
  }
}
