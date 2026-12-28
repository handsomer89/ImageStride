export type DevelopPixels = {
  data: Uint8ClampedArray | Float32Array
  width: number
  height: number
}

/** Exact source margin for one pass, in input pixels. */
export const blotchRadius = 12

// Maintain alpha-weighted columns of Y, U = R-G, V = B-G and their
// second moments. Integer sums are exactly representable, even after many
// additions/removals. Cropping away a full margin is therefore bit-stable.
function row(
  data: DevelopPixels['data'],
  sums: Float64Array,
  width: number,
  y: number,
  sign: number,
  broad: boolean,
) {
  const floating = data instanceof Float32Array
  const stride = broad ? 8 : 4
  for (let j = 0, p = y * width * 4; j < sums.length; j += stride, p += 4) {
    const a = data[p + 3] * sign
    if (!a) continue
    const r = data[p],
      g = data[p + 1],
      b = data[p + 2]
    const l = floating
      ? Math.fround(0.299 * r + 0.587 * g + 0.114 * b)
      : ((299 * r + 587 * g + 114 * b + 500) / 1000) | 0
    const u = r - g,
      v = b - g
    sums[j] += a
    sums[j + 1] += a * l
    sums[j + 2] += a * u
    sums[j + 3] += a * v
    if (broad) {
      sums[j + 4] += a * l * l
      sums[j + 5] += a * (u * u + v * v)
      sums[j + 6] += a * l * u
      sums[j + 7] += a * l * v
    }
  }
}

function fade(x: number) {
  return x <= 0 ? 1 : x >= 1 ? 0 : 1 - x * x * (3 - 2 * x)
}

function separation(d: DevelopPixels['data'], a: number, b: number) {
  const g = d[a + 1] - d[b + 1]
  const u = d[a] - d[b] - g
  const v = d[a + 2] - d[b + 2] - g
  return u * u + v * v
}

// Coherent sharp colour steps can bias the large window even when they are
// twelve pixels from its centre. Count steep 2x2 crossings, giving more
// weight to agreement across both diagonals than to isolated speckles.
function edgeRow(d: DevelopPixels['data'], w: number, y: number, columns: Int32Array, ring: Uint8Array) {
  const stride = w * 4
  const start = y * stride
  const slot = (y % (2 * blotchRadius)) * w
  const valid = y > 0 && start < d.length
  for (let x = 1, p = start + 4; x < w; x++, p += 4) {
    let energy = 0
    if (valid) {
      const a = separation(d, p, p - stride - 4)
      const b = separation(d, p - 4, p - stride)
      const peak = Math.max(a, b)
      const value = Math.max(0, 3 * Math.min(a, b) - 2 * peak) + 0.125 * peak
      if (value > 224) {
        const alpha = Math.min(d[p + 3], d[p - 1], d[p - stride + 3], d[p - stride - 1])
        // Multiply the exact eighth-code value first. Rounding alpha*0.7,
        // for example, can otherwise disagree with the integer GPU pass.
        energy = Math.round((alpha * Math.min(160, value - 224)) / 160)
      }
    }
    columns[x] += energy - ring[slot + x]
    ring[slot + x] = energy
  }
}

// Project a chroma displacement onto the constant-Y plane. Shorten the
// vector at gamut limits instead of clipping channels independently.
function shift(dst: DevelopPixels['data'], p: number, u: number, v: number) {
  const r = dst[p],
    g = dst[p + 1],
    b = dst[p + 2]
  const green = -0.299 * u - 0.114 * v
  const red = u + green,
    blue = v + green
  let scale = 1
  if (red < -r) scale = -r / red
  if (red > 255 - r) scale = (255 - r) / red
  if (green < -g) scale = Math.min(scale, -g / green)
  if (green > 255 - g) scale = Math.min(scale, (255 - g) / green)
  if (blue < -b) scale = Math.min(scale, -b / blue)
  if (blue > 255 - b) scale = Math.min(scale, (255 - b) / blue)
  // The integer branch compensates for rounding to RGBA8. With a
  // floating target project directly onto the constant-luminance plane.
  if (dst instanceof Float32Array) {
    dst[p] += red * scale
    dst[p + 1] += green * scale
    dst[p + 2] += blue * scale
    return
  }
  let dr = Math.round(red * scale),
    db = Math.round(blue * scale)
  if (!dr && !db) return
  const dg = Math.round(-(299 * dr + 114 * db) / 587)
  if (g + dg < 0 || g + dg > 255) return
  const error = 299 * dr + 587 * dg + 114 * db
  const residual = ((299 * r + 587 * g + 114 * b + 500) % 1000) + error
  if (residual < 0 || residual >= 1000) {
    // Nearest green costs at most 0.294 code. At a rounding boundary
    // compensate by a single blue or red step to keep the 8-bit Y exact.
    const step = residual < 0 ? 1 : -1
    if (Math.abs(error) <= 114 && b + db + step >= 0 && b + db + step <= 255) db += step
    else if (r + dr + step >= 0 && r + dr + step <= 255) dr += step
    else return
  }
  dst[p] = r + dr
  dst[p + 1] = g + dg
  dst[p + 2] = b + db
}

/** Remove broad chroma mottling while leaving pixel-level grain to reduceNoise. */
export function reduceBlotches(input: ImageData, strength: number): ImageData {
  if (!Number.isFinite(strength) || strength <= 0) return input
  const output = new ImageData(input.width, input.height)
  blotchesInto(input, output, strength)
  return output
}

export function blotchesInto(input: DevelopPixels, output: DevelopPixels, strength: number) {
  const { width: w, height: h, data: d } = input
  const radius = blotchRadius
  const amount = Math.min(100, strength) / 100
  const gain = amount * (1.6 - 0.72 * amount)
  const dst = output.data
  dst.set(d)
  const broad = new Float64Array(w * 8)
  const small = new Float64Array(w * 4)
  const edges = new Int32Array(w)
  const ring = new Uint8Array(w * 2 * radius)
  for (let y = -radius; y < h; y++) {
    edgeRow(d, w, y + radius, edges, ring)
    if (y + radius < h) row(d, broad, w, y + radius, 1, true)
    if (y > radius) row(d, broad, w, y - radius - 1, -1, true)
    if (y >= -1 && y + 1 < h) row(d, small, w, y + 1, 1, false)
    if (y > 1) row(d, small, w, y - 2, -1, false)
    if (y < 0) continue
    let weight = 0,
      l = 0,
      u = 0,
      v = 0,
      ll = 0,
      cc = 0,
      lu = 0,
      lv = 0
    let nearby = 0,
      nearY = 0,
      nearU = 0,
      nearV = 0
    let crossings = 0
    for (let x = -radius; x < w; x++) {
      if (x + radius < w) crossings += edges[x + radius]
      if (x >= radius) crossings -= edges[x - radius]
      if (x + radius < w) {
        const i = (x + radius) * 8
        weight += broad[i]
        l += broad[i + 1]
        u += broad[i + 2]
        v += broad[i + 3]
        ll += broad[i + 4]
        cc += broad[i + 5]
        lu += broad[i + 6]
        lv += broad[i + 7]
      }
      if (x > radius) {
        const i = (x - radius - 1) * 8
        weight -= broad[i]
        l -= broad[i + 1]
        u -= broad[i + 2]
        v -= broad[i + 3]
        ll -= broad[i + 4]
        cc -= broad[i + 5]
        lu -= broad[i + 6]
        lv -= broad[i + 7]
      }
      if (x >= -1 && x + 1 < w) {
        const i = (x + 1) * 4
        nearby += small[i]
        nearY += small[i + 1]
        nearU += small[i + 2]
        nearV += small[i + 3]
      }
      if (x > 1) {
        const i = (x - 2) * 4
        nearby -= small[i]
        nearY -= small[i + 1]
        nearU -= small[i + 2]
        nearV -= small[i + 3]
      }
      if (x < 0) continue
      const p = 4 * (y * w + x)
      if (!d[p + 3] || crossings >= 12 * 255) continue
      const inv = 1 / weight
      const y0 = l * inv,
        u0 = u * inv,
        v0 = v * inv
      const varY = ll * inv - y0 * y0
      // Fit the colour trend of a shaded material (for example folds in a
      // red curtain) instead of pulling its highlights towards its shadows.
      const covU = lu * inv - y0 * u0,
        covV = lv * inv - y0 * v0
      const ridge = 1 / (varY + 36)
      const chromaNorm = u0 * u0 + v0 * v0 + 620
      const along = (covU * u0 + covV * v0) / chromaNorm
      const shadeSlope = (1 / (varY + 0.75) - ridge) * along
      const slopeU = covU * ridge + u0 * shadeSlope,
        slopeV = covV * ridge + v0 * shadeSlope
      const energy = cc * inv - u0 * u0 - v0 * v0
      const explained = covU * slopeU + covV * slopeV
      const variance = energy - explained
      const shade = Math.max(0, Math.min(1, (155 - y0) / 125))
      const tolerance = 0.88 + 4.3 * shade * shade
      const flat =
        fade((variance / tolerance - 46) / 142) * fade((varY - 170) / 600) * fade((crossings / 255 - 4) / 8)
      if (!flat) continue
      const local = 1 / nearby
      const a = nearU * local,
        b = nearV * local
      const dl = nearY * local - y0
      // A coherent change of saturation with lighting is likely material
      // shading. Protect this direction without suppressing hue correction.
      const um = u0 - a + slopeU * dl,
        vm = v0 - b + slopeV * dl
      const coherence = 1 - fade((explained / (energy + 12) - 0.25) / 0.65)
      const projected = (coherence * (um * u0 + vm * v0)) / chromaNorm
      const du = um - u0 * projected,
        dv = vm - v0 * projected
      const residual = du * du + dv * dv
      if (residual < 0.15) continue
      const detailU = d[p] - d[p + 1] - a,
        detailV = d[p + 2] - d[p + 1] - b
      const texture = detailU * detailU + detailV * detailV
      const mix =
        gain *
        (0.76 + 0.24 * shade) *
        flat *
        fade((residual / tolerance - 58) / 220) *
        fade((texture / tolerance - 9) / 84)
      if (mix > 0) shift(dst, p, du * mix, dv * mix)
    }
  }
}
