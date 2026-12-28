import { checkSurface, type LinearSurface } from './surface.ts'

// The worker owns this uncropped RGB16 raster. Decode sRGB only when
// reducing an area. GPU textures have a separate representation and lifetime.
let table: Float64Array | undefined
function linearLight() {
  return table ??= Float64Array.from({ length: 65536 }, (_, i) => {
    const u = i / 65535
    return u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4
  })
}

function srgbCode(value: number) {
  const u = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055
  return Math.round(65535 * u)
}

export function makeProxy(input: LinearSurface, maxEdge: number): LinearSurface {
  checkSurface(input)
  if (!Number.isSafeInteger(maxEdge) || maxEdge < 1 || maxEdge > 65535)
    throw RangeError('Invalid proxy edge')
  const { width: w, height: h, data, scale, transfer, protect } = input
  const ratio = Math.min(1, maxEdge / Math.max(w, h))
  const width = Math.max(1, Math.round(w * ratio))
  const height = Math.max(1, Math.round(h * ratio))
  // The input buffer may be transferred straight back to the workspace.
  const output = new Uint16Array(3 * width * height)
  if (width === w && height === h) output.set(data)
  else {
    const linear = transfer && linearLight()
    let i = 0
    function store(r: number, g: number, b: number) {
      output[i++] = r
      output[i++] = g
      output[i++] = b
    }
    // Measure overlap on an integer grid. Each destination footprint has
    // area w*h, including at the right and bottom edges. For RAW the linear
    // scale cancels, and even the largest weighted code sum fits in 53 bits.
    const area = w * h
    for (let y = 0; y < height; y++) {
      const top = y * h, bottom = top + h
      for (let x = 0; x < width; x++) {
        const left = x * w, right = left + w
        let r = 0, g = 0, b = 0
        for (let sy = Math.floor(top / height); sy * height < bottom; sy++) {
          const wy = Math.min(bottom, (sy + 1) * height) - Math.max(top, sy * height)
          for (let sx = Math.floor(left / width); sx * width < right; sx++) {
            const wx = Math.min(right, (sx + 1) * width) - Math.max(left, sx * width)
            const weight = wx * wy
            const j = (sy * w + sx) * 3
            r += (linear ? linear[data[j]] : data[j]) * weight
            g += (linear ? linear[data[j + 1]] : data[j + 1]) * weight
            b += (linear ? linear[data[j + 2]] : data[j + 2]) * weight
          }
        }
        if (linear) store(srgbCode(r / area), srgbCode(g / area), srgbCode(b / area))
        else store(Math.round(r / area), Math.round(g / area), Math.round(b / area))
      }
    }
  }
  return { width, height, scale, transfer, protect, data: output }
}

// Borrowed read-only. Never transfer this buffer or pass it to an in-place
// operator. A private output or tile is required for destructive operations.
export function readProxy(proxy: LinearSurface): LinearSurface {
  checkSurface(proxy)
  return proxy
}
