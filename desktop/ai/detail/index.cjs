// Real-ESRGAN-General-x4v3, Qualcomm ONNX release 8afb649. The longest
// path is 34 stride-one 3×3 convolutions. Each retained output therefore
// has its entire receptive field, even at an internal tile boundary.
const side = 128
// QuickSRNet Large has 13 spatial 3×3 convolutions and one 1×1 anchor.
// Keeping its own smaller halo increases the usable tile side from 60 to 102.
const margins = { real: 34, quick: 13 }
const high = 4 * side
const plane = high * high
const pixelLimit = 8_388_608
const edgeLimit = 5120

function reflect(i, n) {
  if (n === 1) return 0
  const period = 2 * n - 2
  const t = Math.abs(i) % period
  return t < n ? t : period - t
}

// Reflect the actual edges of the source, never the borders of a tile.
function fill(input, rgba, width, height, left, top, context) {
  const xs = new Int32Array(side)
  for (let x = 0; x < side; x++) xs[x] = reflect(left + x - context, width)
  for (let y = 0, k = 0; y < side; y++) {
    const row = width * reflect(top + y - context, height)
    for (let x = 0; x < side; x++, k++) {
      const i = 4 * (row + xs[x])
      const scale = rgba[i + 3] ? 1 / 255 : 0
      input[k] = rgba[i] * scale
      input[k + side * side] = rgba[i + 1] * scale
      input[k + 2 * side * side] = rgba[i + 2] * scale
    }
  }
}

// Catmull-Rom at one quarter of a pixel. Each phase uses the same coefficients
// with the sampling direction reversed. Preserves the original at zero strength
// apart from the requested 2× resize.
function taps(size, stride) {
  const positions = new Int32Array(size * 8)
  for (let i = 0; i < size * 2; i++) {
    const direction = i % 2 ? 1 : -1
    for (let t = -1; t <= 2; t++) {
      positions[4 * i + t + 1] = stride * Math.max(0, Math.min(size - 1, (i >> 1) + direction * t))
    }
  }
  return positions
}
function row(data, start, cols, i) {
  return (
    -9 * data[start + cols[i]] +
    111 * data[start + cols[i + 1]] +
    29 * data[start + cols[i + 2]] -
    3 * data[start + cols[i + 3]]
  )
}
function cubic(data, cols, rows, x, y, k) {
  return (
    (-9 * row(data, rows[y] + k, cols, x) +
      111 * row(data, rows[y + 1] + k, cols, x) +
      29 * row(data, rows[y + 2] + k, cols, x) -
      3 * row(data, rows[y + 3] + k, cols, x)) /
    16384
  )
}

function prepareBlend(map, strength, step) {
  if (map === undefined) {
    if (!Number.isFinite(strength) || strength < 0 || strength > 100)
      throw new RangeError('超清强度应在 0 到 100 之间')
    return { uniform: strength / 100 }
  }
  const { data, width, height } = map ?? {}
  if (
    ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= edgeLimit) ||
    width * height > pixelLimit ||
    !(data instanceof Uint8Array || data instanceof Uint8ClampedArray) ||
    data.length !== width * height
  )
    throw new RangeError('超清强度图需要有效的单通道图像')
  // Keep validation and use consistent even if the caller reuses its own buffer.
  const samples = new Uint8Array(data)
  let uniform = true
  for (const value of samples) {
    if (value > 100) throw new RangeError('超清强度图的像素应在 0 到 100 之间')
    if (value !== samples[0]) uniform = false
  }
  if (uniform) return { uniform: samples[0] / 100 }
  const area = map.area ?? { x: 0, y: 0, w: 1, h: 1 }
  if (
    ![area.x, area.y, area.w, area.h].every(Number.isFinite) ||
    area.x < 0 ||
    area.y < 0 ||
    area.w <= 0 ||
    area.h <= 0 ||
    area.x + area.w > 1.000001 ||
    area.y + area.h > 1.000001
  )
    throw new RangeError('无效的超清预览区域')
  return { map: { width, height, data: samples, area }, weights: new Float64Array(4 * step * step) }
}

// Use output pixel centers in the full image, including at tile seams. Only
// one tile's weights are kept in memory. A zero tile needs no network pass.
function sampleBlend({ map, weights, width, height, uniform, step }, left, top) {
  if (!map) return uniform > 0
  const tw = Math.min(step, width - left) * 2
  const th = Math.min(step, height - top) * 2
  const { width: w, height: h, data, area } = map
  let active = false
  for (let y = 0; y < th; y++) {
    const v = Math.max(0, Math.min(h - 1, (area.y + ((2 * top + y + 0.5) * area.h) / (2 * height)) * h - 0.5))
    const y0 = Math.floor(v)
    const a = y0 * w,
      b = Math.min(y0 + 1, h - 1) * w
    const fy = v - y0
    for (let x = 0; x < tw; x++) {
      const u = Math.max(
        0,
        Math.min(w - 1, (area.x + ((2 * left + x + 0.5) * area.w) / (2 * width)) * w - 0.5),
      )
      const x0 = Math.floor(u),
        x1 = Math.min(x0 + 1, w - 1)
      const fx = u - x0
      const upper = data[a + x0] + fx * (data[a + x1] - data[a + x0])
      const lower = data[b + x0] + fx * (data[b + x1] - data[b + x0])
      const value = (upper + fy * (lower - upper)) / 100
      weights[y * tw + x] = value
      if (value > 0) active = true
    }
  }
  return active
}

function compose(
  { rgba, width, height, out, cols, rows, uniform, weights, transparent, context, step },
  result,
  left,
  top,
) {
  const tw = Math.min(step, width - left) * 2,
    th = Math.min(step, height - top) * 2
  for (let y = 0; y < th; y++) {
    const v = 4 * (top * 2 + y)
    let dst = 4 * ((top * 2 + y) * width * 2 + left * 2)
    let src = (context * 4 + 2 * y) * high + context * 4
    for (let x = 0; x < tw; x++, src += 2, dst += 4) {
      const u = 4 * (left * 2 + x)
      if (transparent) {
        // Positive, alpha-weighted interpolation protects the matte at a cutout
        // edge. The network never sees RGB hidden behind zero alpha.
        const a = cols[u + 1] + rows[v + 1],
          b = cols[u + 2] + rows[v + 1]
        const c = cols[u + 1] + rows[v + 2],
          d = cols[u + 2] + rows[v + 2]
        const wa = 9 * rgba[a + 3],
          wb = 3 * rgba[b + 3],
          wc = 3 * rgba[c + 3],
          wd = rgba[d + 3]
        const alpha = wa + wb + wc + wd
        if (alpha !== 16 * 255) {
          out[dst + 3] = alpha / 16
          if (out[dst + 3])
            for (let k = 0; k < 3; k++) {
              out[dst + k] =
                (rgba[a + k] * wa + rgba[b + k] * wb + rgba[c + k] * wc + rgba[d + k] * wd) / alpha
            }
          continue
        }
      }
      out[dst + 3] = 255
      const amount = weights ? weights[y * tw + x] : uniform
      for (let k = 0; k < 3; k++) {
        let value = 0
        if (result) {
          // Average a 2×2 cell of the native 4× output in place. No full 4×
          // image, no color conversion between tiles, no duplicate pixels.
          const i = src + k * plane
          const sum = result[i] + result[i + 1] + result[i + high] + result[i + high + 1]
          if (!Number.isFinite(sum)) throw Error('超清模型返回非有限像素')
          value = amount * Math.max(0, Math.min(255, sum * (255 / 4)))
        }
        if (amount < 1) {
          // A negative bicubic lobe must not sample a hidden color. For images
          // with transparency use positive taps throughout the base resize.
          const base = transparent
            ? (9 * rgba[k + cols[u + 1] + rows[v + 1]] +
                3 * rgba[k + cols[u + 2] + rows[v + 1]] +
                3 * rgba[k + cols[u + 1] + rows[v + 2]] +
                rgba[k + cols[u + 2] + rows[v + 2]]) /
              16
            : cubic(rgba, cols, rows, u, v, k)
          value += (1 - amount) * Math.max(0, Math.min(255, base))
        }
        out[dst + k] = value
      }
    }
  }
}

/** run receives RGB float32 NCHW [1,3,128,128], returns [1,3,512,512].
 * The caller owns the verified model session and decides CPU/GPU fallback.
 */
async function upscale({
  rgba,
  width,
  height,
  run,
  signal,
  onProgress,
  strength = 100,
  strengthMap,
  model = 'real',
}) {
  signal?.throwIfAborted()
  if (
    ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= edgeLimit) ||
    width * height > pixelLimit ||
    !(rgba instanceof Uint8ClampedArray || rgba instanceof Uint8Array) ||
    rgba.length !== 4 * width * height
  )
    throw new RangeError('超清输入需要有效 RGBA 图像，长边不超过 5120，像素总数不超过 8388608')
  if (model !== 'real' && model !== 'quick') throw new RangeError('不支持的超清模型')
  const context = margins[model]
  const step = side - 2 * context
  const blend = prepareBlend(strengthMap, strength, step)
  if (blend.uniform !== 0 && typeof run !== 'function') throw new TypeError('缺少超清推理函数')
  let transparent = false
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 255) {
      transparent = true
      break
    }
  }
  const out = new Uint8ClampedArray(16 * width * height)
  const params = {
    context,
    step,
    rgba,
    width,
    height,
    out,
    transparent,
    ...blend,
    cols: taps(width, 4),
    rows: taps(height, 4 * width),
  }
  const input = new Float32Array(3 * side * side)
  const total = Math.ceil(width / step) * Math.ceil(height / step)
  let tiles = 0
  for (let top = 0; top < height; top += step) {
    for (let left = 0; left < width; left += step) {
      signal?.throwIfAborted()
      let result
      if (sampleBlend(params, left, top)) {
        fill(input, rgba, width, height, left, top, context)
        result = await run(input)
        signal?.throwIfAborted()
        if (!(result instanceof Float32Array) || result.length !== 3 * plane)
          throw Error('超清模型输出尺寸不符')
      }
      compose(params, result, left, top)
      tiles++
      onProgress?.(tiles, total)
      if (tiles % 8 === 0) await new Promise((resolve) => setImmediate(resolve))
    }
  }
  signal?.throwIfAborted()
  return { rgba: out, width: width * 2, height: height * 2, tiles }
}

module.exports = { upscale }
