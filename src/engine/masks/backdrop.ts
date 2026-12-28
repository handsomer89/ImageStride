import type { Rgb16 } from '../precision/surface.ts'
import type { SceneTransfer } from '../precision/scene.ts'
import { sampleMap, unpack, type Raster } from './raster.ts'
import { imageReader, type ImagePlacement } from './backgroundImage.ts'
import type { BackgroundImage } from './backgroundMaster.ts'

export type BackgroundSettings = ImagePlacement & {
  mode: 'solid' | 'gradient' | 'transparent' | 'blur' | 'image'
  color: string
  second: string
  angle: number
  edge: number
  softness: number
  clean: number
  blur: number
}
export type BackgroundEdit = BackgroundSettings & { matte: Raster; image?: BackgroundImage }
export const backgroundDefaults: BackgroundSettings = {
  mode: 'solid',
  color: '#438edb',
  second: '#eaf3ff',
  angle: 0,
  edge: 0,
  softness: 0,
  clean: 45,
  blur: 35,
}

const unit = (n: number) => Math.max(0, Math.min(1, n))
const byte = (n: number) => Math.max(0, Math.min(255, n))
function rgb(hex: string) {
  const n = parseInt(hex.slice(1), 16)
  return [n >> 16, (n >> 8) & 255, n & 255]
}

// Sliding box integration in place. Read a whole line into its prefix sums
// before overwriting it. Fractional end taps keep small slider moves continuous.
function smooth(data: Float32Array, w: number, h: number, radius: number) {
  const prefix = new Float64Array(Math.max(w, h) + 1)
  const whole = Math.floor(radius)
  const fraction = radius - whole
  function axis(offset: number, rows: number, length: number, stride: number, step: number) {
    for (let row = 0, start = offset; row < rows; row++, start += stride) {
      for (let j = 0, i = start; j < length; j++, i += step) prefix[j + 1] = prefix[j] + data[i]
      for (let j = 0, i = start; j < length; j++, i += step) {
        const left = Math.max(0, j - whole)
        const right = Math.min(length, j + whole + 1)
        let n = right - left
        let sum = prefix[right] - prefix[left]
        if (left > 0) {
          n += fraction
          sum += fraction * (prefix[left] - prefix[left - 1])
        }
        if (right < length) {
          n += fraction
          sum += fraction * (prefix[right + 1] - prefix[right])
        }
        data[i] = sum / n
      }
    }
  }
  for (let plane = 0; plane < data.length; plane += w * h) {
    for (let pass = 0; pass < 3; pass++) {
      axis(plane, h, w, w, 1)
      axis(plane, w, h, 1, w)
    }
  }
}

// Move the contour in mask space, so its apparent width is independent of
// preview resolution. Only spend memory on a mask-sized working set.
function contour(raw: Uint8Array, w: number, h: number, edge: number, softness: number) {
  if (!edge && !softness) return raw
  const size = Math.max(w, h)
  const mask = Float32Array.from(raw)
  if (edge) {
    const radius = Math.max(1, size / 128) * unit(Math.abs(edge) / 100)
    const whole = Math.floor(radius)
    const fraction = radius - whole
    const expand = edge > 0
    const combine = expand ? Math.max : Math.min
    const queue = new Uint16Array(size)
    const line = new Float32Array(size)
    function axis(rows: number, len: number, stride: number, step: number) {
      for (let row = 0, start = 0; row < rows; row++, start += stride) {
        for (let j = 0, i = start; j < len; j++, i += step) line[j] = mask[i]
        let head = 0,
          tail = 0,
          end = 0
        for (let j = 0, i = start; j < len; j++, i += step) {
          const lo = Math.max(0, j - whole)
          const hi = Math.min(len - 1, j + whole)
          while (head < tail && queue[head] < lo) head++
          // Each sample enters/leaves the deque at most once per line.
          while (end <= hi) {
            const add = line[end]
            while (tail > head && (expand ? line[queue[tail - 1]] <= add : line[queue[tail - 1]] >= add))
              tail--
            queue[tail++] = end++
          }
          const center = line[queue[head]]
          let outer = center
          if (lo) outer = combine(outer, line[lo - 1])
          if (hi < len - 1) outer = combine(outer, line[hi + 1])
          mask[i] = center + fraction * (outer - center)
        }
      }
    }
    axis(h, w, w, 1)
    axis(w, h, 1, w)
  }
  if (softness > 0) smooth(mask, w, h, Math.max(1, size / 140) * unit(softness / 100))
  return Uint8Array.from(mask, Math.round)
}

// Resample all three colour planes and their validity weights together.
// An uncovered grid point contributes no colour, rather than a black border.
function colourReader(field: Uint8Array | Float32Array, w: number, h: number, width: number, height: number) {
  const plane = w * h
  const col = new Uint16Array(width)
  const right = new Uint16Array(width)
  const mix = new Float32Array(width)
  for (let x = 0; x < width; x++) {
    const u = Math.max(0, Math.min(w - 1, ((x + 0.5) * w) / width - 0.5))
    col[x] = u
    right[x] = Math.min(w - 1, col[x] + 1)
    mix[x] = u - col[x]
  }
  return (x: number, y: number, out: Float64Array) => {
    const v = Math.max(0, Math.min(h - 1, ((y + 0.5) * h) / height - 0.5))
    const row = v | 0
    const dy = v - row,
      dx = mix[x]
    const top = row * w,
      low = Math.min(h - 1, row + 1) * w
    const p = top + col[x],
      q = top + right[x],
      r = low + col[x],
      s = low + right[x]
    const u = (1 - dx) * (1 - dy),
      b = dx * (1 - dy),
      c = (1 - dx) * dy,
      d = dx * dy
    const valid = 3 * plane
    const weight = field[valid + p] * u + field[valid + q] * b + field[valid + r] * c + field[valid + s] * d
    if (!weight) return false
    const norm = 255 / weight
    for (let k = 0, i = 0; k < 3; k++, i += plane)
      out[k] = norm * (field[p + i] * u + field[q + i] * b + field[r + i] * c + field[s + i] * d)
    return true
  }
}

const linear = Float32Array.from({ length: 256 }, (_, k) => {
  const x = k / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
})
const srgb = Uint8ClampedArray.from({ length: 4097 }, (_, k) => {
  const x = k / 4096
  return 255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)
})

// Estimate the original background with normalized convolution. Convert to
// linear light before filtering. The fourth plane is the support, so foreground
// colours and hidden pixels cannot leak through a strongly blurred backdrop.
function backgroundField(
  input: ImageData | Rgb16,
  alpha: ReturnType<typeof sampleMap>,
  blur: number,
  transfer?: SceneTransfer,
) {
  const channels = transfer ? 3 : 4
  const inverse = transfer?.inverse ?? linear
  const { width, height, data } = input
  // At strong blur the reduced grid still resolves the kernel by 6–13
  // samples per radius. Even a 24 MP image uses at most 896²×20 bytes here.
  const extent = Math.min(896, Math.max(320, 155 / blur))
  const scale = Math.min(1, extent / Math.max(width, height))
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  const n = w * h
  const sums = new Float32Array(n * 4)
  const nx = Math.min(3, Math.ceil(width / w))
  const ny = Math.min(3, Math.ceil(height / h))
  for (let y = 0, j = 0; y < h; y++) {
    for (let x = 0; x < w; x++, j++) {
      for (let sy = 0; sy < ny; sy++) {
        const v = Math.floor(((y + (sy + 0.5) / ny) * height) / h)
        for (let sx = 0; sx < nx; sx++) {
          const u = Math.floor(((x + (sx + 0.5) / nx) * width) / w)
          const i = (v * width + u) * channels
          if (!transfer && !data[i + 3]) continue
          const a = alpha(u, v)
          if (a >= 32) continue
          const weight = ((1 - a / 32) ** 2 * (transfer ? 255 : data[i + 3])) / 255
          sums[j] += weight * inverse[data[i]]
          sums[j + n] += weight * inverse[data[i + 1]]
          sums[j + 2 * n] += weight * inverse[data[i + 2]]
          sums[j + 3 * n] += weight
        }
      }
    }
  }
  const size = Math.max(w, h)
  smooth(sums, w, h, Math.max(1.6, 0.04 * size) * blur)
  // Reuse the linear grid for fractional display values in the RGB16 path.
  const field = transfer ? sums : new Uint8Array(n * 4)
  for (let j = 0; j < n; j++) {
    const support = sums[j + 3 * n]
    if (support < 0.0001) {
      if (transfer) field[j] = field[j + n] = field[j + 2 * n] = field[j + 3 * n] = 0
      continue
    }
    for (let i = j; i < j + 3 * n; i += n) {
      const value = unit(sums[i] / support)
      field[i] = transfer ? transfer.display(value) : srgb[Math.round(value * 4096)]
    }
    field[j + 3 * n] = 255
  }
  return colourReader(field, w, h, width, height)
}

// Search toward confident background samples near a wispy or translucent
// edge. A spatial penalty discourages crossing an unrelated colour boundary.
function fringeField(input: ImageData | Rgb16, mask: Uint8Array, w: number, h: number) {
  const { width, height, data } = input
  const n = w * h
  const packed = data instanceof Uint16Array
  const channels = packed ? 3 : 4
  const scale = packed ? 257 : 1
  const field = packed ? new Float32Array(n * 4) : new Uint8Array(n * 4)
  const limit = Math.max(2, Math.max(w, h) / 9)
  const xx = new Uint32Array(w),
    yy = new Uint32Array(h)
  for (let x = 0; x < w; x++) xx[x] = Math.floor(((x + 0.5) * width) / w) * channels
  for (let y = 0; y < h; y++) yy[y] = Math.floor(((y + 0.5) * height) / h) * width * channels
  for (let y = 0, j = 0; y < h; y++) {
    for (let x = 0; x < w; x++, j++) {
      const i = xx[x] + yy[y]
      if (mask[j] === 255 || (!packed && !data[i + 3])) continue
      let nearest = mask[j] < 6 ? i : -1
      if (nearest < 0) {
        let best = Infinity
        for (let radius = 1; radius <= limit; radius *= 2) {
          const penalty = 1.5 * radius * radius
          if (penalty > best) break
          for (let v = y - radius; v <= y + radius; v += radius) {
            if (v < 0 || v >= h) continue
            for (let u = x - radius; u <= x + radius; u += radius) {
              if (u < 0 || u >= w || (u === x && v === y)) continue
              if (mask[v * w + u] > 24) continue
              const p = xx[u] + yy[v]
              if (!packed && !data[p + 3]) continue
              const dr = data[i] - data[p]
              const dg = data[i + 1] - data[p + 1]
              const db = data[i + 2] - data[p + 2]
              const cost = (dr * dr + dg * dg + db * db) / (scale * scale) + penalty
              if (cost < best) {
                nearest = p
                best = cost
              }
            }
          }
        }
      }
      if (nearest < 0) continue
      field[j] = data[nearest] / scale
      field[j + n] = data[nearest + 1] / scale
      field[j + 2 * n] = data[nearest + 2] / scale
      field[j + 3 * n] = 255
    }
  }
  return colourReader(field, w, h, width, height)
}

export function applyBackdrop(input: ImageData, bg: BackgroundEdit, overlay = false): ImageData {
  return composite(input, bg, overlay) ?? input
}

export function applyBackdrop16(input: Rgb16, bg: BackgroundEdit, transfer: SceneTransfer) {
  if (bg.mode === 'transparent') throw Error('RGB16 does not carry alpha')
  composite(input, bg, false, transfer)
}

function composite(input: ImageData | Rgb16, bg: BackgroundEdit, overlay: boolean, transfer?: SceneTransfer) {
  const blur = bg.mode === 'blur' ? unit(bg.blur / 100) : 0
  if (!overlay && bg.mode === 'blur' && !blur) return
  const { width, height, data } = input
  const { w, h } = bg.matte
  if (bg.matte.planes !== 1) throw Error('人像抠图需要单通道蒙版')
  const raw = unpack(bg.matte)
  if (!overlay && raw.every((a) => a === 255)) return
  const mask = contour(raw, w, h, bg.edge, bg.softness)
  const alpha = sampleMap(mask, w, h, width, height)
  const original = mask === raw ? alpha : sampleMap(raw, w, h, width, height)
  const clean = unit(bg.clean / 100)
  const field = overlay
    ? null
    : blur
      ? backgroundField(input, original, blur, transfer)
      : clean
        ? fringeField(input, raw, w, h)
        : null
  const result = transfer ? undefined : new ImageData(width, height)
  result?.data.set(data)
  const out = result?.data ?? data
  const channels = transfer ? 3 : 4
  const scale = transfer ? 257 : 1
  const encode = (v: number) => transfer ? Math.round(257 * byte(v)) : v
  const local = new Float64Array(3)
  const first = rgb(bg.color)
  const second = rgb(bg.second)
  const photo =
    !overlay && bg.mode === 'image' && bg.image ? imageReader(bg.image, bg, width, height, first) : null
  const background = new Float64Array(3)
  // A positive turn rotates the downward colour axis clockwise.
  const angle = (bg.angle * Math.PI) / 180
  const dx = bg.angle % 180 ? -Math.sin(angle) : 0
  const dy = Math.abs(bg.angle) === 90 ? 0 : Math.cos(angle)
  const length = Math.abs(dx) * (width - 1) + Math.abs(dy) * (height - 1) || 1

  for (let y = 0, i = 0; y < height; y++) {
    const row = (y - (height - 1) / 2) * dy
    for (let x = 0; x < width; x++, i += channels) {
      if (!transfer && !data[i + 3]) continue
      const a = alpha(x, y) / 255
      if (overlay) {
        const opacity = 0.52 * a
        out[i] += (255 - data[i]) * opacity
        out[i + 1] += (42 - data[i + 1]) * opacity
        out[i + 2] += (64 - data[i + 2]) * opacity
        continue
      }
      if (a >= 1) continue
      if (bg.mode === 'transparent' && (!a || !clean)) {
        out[i + 3] = a * data[i + 3]
        if (!out[i + 3]) out[i] = out[i + 1] = out[i + 2] = 0
        continue
      }
      const t = bg.mode === 'gradient' ? unit(0.5 + (row + (x - (width - 1) / 2) * dx) / length) : 0
      if (photo) photo(x, y, background)
      if (!blur && !a) {
        for (let k = 0; k < 3; k++)
          out[i + k] = encode(photo ? background[k] : first[k] + (second[k] - first[k]) * t)
        continue
      }
      const support = field && field(x, y, local)
      if (blur && !support) continue
      // Undo the original backdrop contribution only at uncertain edges.
      // Use the pre-feather matte to avoid amplifying colours in the new halo.
      const prior = support && clean && a ? (mask === raw ? a : original(x, y) / 255) : 0
      const correction = prior && (transfer || data[i + 3] === 255) ? clean * Math.min(4, (1 - prior) / prior) : 0

      let opacity = a
      if (support) {
        // In flyaway regions the network may include small flecks matching
        // the coloured scene behind the hair. Suppress only uncertain,
        // low-contrast edges. Preserve high-contrast strands and neutral edges.
        if (!blur && correction && prior < 0.95) {
          const distance = Math.max(
            Math.abs(local[0] - data[i] / scale),
            Math.abs(local[1] - data[i + 1] / scale),
            Math.abs(local[2] - data[i + 2] / scale),
          )
          const chroma = Math.max(local[0], local[1], local[2]) - Math.min(local[0], local[1], local[2])
          const similar = unit((58 - distance) / 49)
          opacity *= 1 - 0.9 * (2 - clean) * clean * unit(chroma / 60) * unit((0.95 - prior) / 0.35) * similar
        }
      }
      if (bg.mode === 'transparent') {
        out[i + 3] = opacity * data[i + 3]
        if (!out[i + 3]) {
          out[i] = out[i + 1] = out[i + 2] = 0
          continue
        }
      }
      for (let k = 0; k < 3; k++) {
        const source = data[i + k] / scale
        const sample = support ? local[k] : source
        const front = byte(source + (source - sample) * correction)
        if (bg.mode === 'transparent') out[i + k] = front
        else if (blur)
          out[i + k] = encode(source + Math.min(1, blur * 20) * (a * front + (1 - a) * sample - source))
        else
          out[i + k] = encode(
            front * opacity + (1 - opacity) * (photo ? background[k] : first[k] + (second[k] - first[k]) * t),
          )
      }
    }
  }
  return result
}
