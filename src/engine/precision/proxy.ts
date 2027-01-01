import { checkSurface, type LinearSurface } from './surface.ts'

// A linear bin supplies a lower bound, then the half-code thresholds give
// exact RGB16 rounding without a power per channel per output pixel.
let table: Float64Array, cuts: Float64Array, codes: Uint16Array
function linearLight() {
  if (table) return table
  const decode = (v: number) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  table = Float64Array.from({ length: 65536 }, (_, i) => decode(i / 65535))
  cuts = Float64Array.from({ length: 65536 }, (_, i) => decode((i + 0.5) / 65535))
  let code = 0
  codes = Uint16Array.from({ length: 65536 }, (_, i) => {
    while (i / 65535 >= cuts[code]) code++
    return code
  })
  return table
}

function srgbCode(value: number) {
  let code = codes[Math.floor(value * 65535)]
  while (value >= cuts[code]) code++
  return code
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
    // Measure overlap on an integer grid. Each destination footprint has
    // area w*h, including at the right and bottom edges. For RAW the linear
    // scale cancels, and even the largest weighted code sum fits in 53 bits.
    const area = w * h
    for (let y = 0; y < height; y++) {
      const top = y * h, bottom = top + h
      const y0 = Math.floor(top / height), y1 = Math.floor((bottom - 1) / height)
      for (let x = 0; x < width; x++) {
        const left = x * w, right = left + w
        const x0 = Math.floor(left / width), x1 = Math.floor((right - 1) / width)
        let r = 0, g = 0, b = 0
        for (let sy = y0; sy <= y1; sy++) {
          const wy = Math.min(bottom, (sy + 1) * height) - Math.max(top, sy * height)
          let j = (sy * w + x0) * 3
          for (let sx = x0; sx <= x1; sx++, j += 3) {
            const wx = Math.min(right, (sx + 1) * width) - Math.max(left, sx * width)
            const weight = wx * wy
            r += (linear ? linear[data[j]] : data[j]) * weight
            g += (linear ? linear[data[j + 1]] : data[j + 1]) * weight
            b += (linear ? linear[data[j + 2]] : data[j + 2]) * weight
          }
        }
        output[i++] = linear ? srgbCode(r / area) : Math.round(r / area)
        output[i++] = linear ? srgbCode(g / area) : Math.round(g / area)
        output[i++] = linear ? srgbCode(b / area) : Math.round(b / area)
      }
    }
  }
  return { width, height, scale, transfer, protect, data: output }
}
