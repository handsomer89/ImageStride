// NAFNet and DRUNet. Work in display-referred RGB and leave alpha untouched.
// All tiles have the same 16-aligned origin phase. Their 32px halos are
// discarded; predictions in the remaining 64px intersections cross-fade.
const { estimateNoise, noiseLevel } = require('./noise.cjs')
const { denoisePlan, validSize, validRgb16Window, halo } = require('./grid.mjs')
const { estimateFromBin } = require('./sampling.mjs')
const { display16, code16 } = require('./transfer.mjs')
const planes = 3
const ease = (t) => t * t * (3 - 2 * t)
const range = (value) => Math.max(0, Math.min(1, value))

function tileBuffers(w, h, channels) {
  const size = w * h
  return {
    w,
    h,
    size,
    channels,
    input: new Float32Array(size * channels),
    coverage: new Uint8Array(size),
    distance: new Uint16Array(size),
  }
}

// Fill cutout surroundings from visible neighbors. Never feed hidden RGB
// from a zero-alpha pixel to the network. A second distance pass smoothly
// suppresses the model near the existing matte, including two solid pixels.
function edgeGuard({ w, h, size, input, coverage, distance }) {
  const far = w + h + 1
  for (let i = 0; i < size; i++) distance[i] = coverage[i] ? 0 : far
  function extend(i, neighbor) {
    if (distance[neighbor] + 1 >= distance[i]) return
    distance[i] = distance[neighbor] + 1
    for (let k = 0; k < 3; k++) input[i + k * size] = input[neighbor + k * size]
  }
  for (let i = 0; i < size; i++)
    if (!coverage[i]) {
      if (i % w) extend(i, i - 1)
      if (i >= w) extend(i, i - w)
    }
  for (let i = size - 1; i >= 0; i--)
    if (!coverage[i]) {
      if (i % w !== w - 1) extend(i, i + 1)
      if (i < size - w) extend(i, i + w)
    }
  // coverage is only consumed in the center, away from reflected borders.
  for (let i = 0; i < size; i++)
    if (coverage[i])
      coverage[i] = Math.min(8, 1 + (i % w ? coverage[i - 1] : 8), 1 + (i >= w ? coverage[i - w] : 8))
  for (let i = size - 1; i >= 0; i--)
    if (coverage[i])
      coverage[i] = Math.min(
        coverage[i],
        1 + (i % w !== w - 1 ? coverage[i + 1] : 8),
        1 + (i < size - w ? coverage[i + w] : 8),
      )
}

function prepare(tile, rgba, width, cols, rows, display) {
  const { w, h, size, input, coverage } = tile
  if (display) {
    // Planar float32 model input. The transfer table has one entry per
    // original 16-bit code, including the full reserved highlight range.
    coverage.fill(8)
    for (let y = 0, p = 0; y < h; y++) {
      const line = rows.lookup[y] * width
      for (let x = 0; x < w; x++, p++) {
        const i = (line + cols.lookup[x]) * 3
        input[p] = display[rgba[i]] / 255
        input[p + size] = display[rgba[i + 1]] / 255
        input[p + 2 * size] = display[rgba[i + 2]] / 255
      }
    }
    return true
  }
  let opaque = 0
  for (let y = 0, p = 0; y < h; y++) {
    const line = rows.lookup[y] * width
    for (let x = 0; x < w; x++, p++) {
      const i = (line + cols.lookup[x]) * 4
      const visible = rgba[i + 3] === 255
      if (visible) opaque++
      coverage[p] = visible ? 8 : 0
      input[p] = visible ? rgba[i] / 255 : 0
      input[p + size] = visible ? rgba[i + 1] / 255 : 0
      input[p + 2 * size] = visible ? rgba[i + 2] / 255 : 0
    }
  }
  if (!opaque) return false
  if (opaque !== size) edgeGuard(tile)
  return true
}

function addPrediction(tile, cols, rows, roi, band, output, rgba, width, display) {
  const stride = display ? 3 : 4
  const { w, size, coverage } = tile
  if (!(output instanceof Float32Array) || output.length !== size * planes)
    throw Error('降噪模型输出尺寸不符')
  for (let y = rows.from; y < rows.end; y++) {
    const vertical = rows.weights[y]
    let p = (y + halo) * w + cols.from + halo
    let target = (y * roi.w + cols.origin + cols.from - roi.x) * planes
    let src = ((rows.origin + y) * width + cols.origin + cols.from) * stride
    for (let x = cols.from; x < cols.end; x++, p++, target += 3, src += stride) {
      if (coverage[p] <= 2) continue
      const weight = vertical * cols.weights[x] * ease((coverage[p] - 2) / 6)
      for (let k = 0; k < 3; k++) {
        const value = output[p + k * size]
        if (!Number.isFinite(value)) throw Error('降噪模型输出异常')
        const code = rgba[src + k]
        band[target + k] += weight * (255 * range(value) - (display ? display[code] : code))
      }
    }
  }
}

// Keep only the current strip of RGB deltas, never a full-size float image.
// Even if four tiles overlap, each final channel is rounded exactly once.
function finishRows(rows, last, axes, roi, band, output, rgba, width, amount, display, encode) {
  const end = last ? rows.end : Math.min(rows.end, axes.step)
  for (let y = rows.from; y < end; y++) {
    const absolute = rows.origin + y
    if (display) {
      let src = (absolute * width + roi.x) * 3
      let dst = (absolute - roi.y) * roi.w * 3
      const stop = (y + 1) * roi.w * 3
      for (let k = y * roi.w * 3; k < stop; k++)
        output[dst++] = encode(display[rgba[src++]] + band[k] * amount)
      continue
    }
    let i = (absolute * width + roi.x) * 4
    let j = (absolute - roi.y) * roi.w * 4
    let k = y * roi.w * planes
    for (let x = 0; x < roi.w; x++, i += 4, j += 4, k += 3) {
      output[j] = rgba[i] + band[k] * amount
      output[j + 1] = rgba[i + 1] + band[k + 1] * amount
      output[j + 2] = rgba[i + 2] + band[k + 2] * amount
      output[j + 3] = rgba[i + 3]
    }
  }
  if (!last) {
    band.copyWithin(0, axes.step * roi.w * planes)
    band.fill(0, (axes.inner - axes.step) * roi.w * planes)
  }
}

function makeRunner(session, tensor, tile) {
  if (!session || typeof tensor !== 'function') throw Error('降噪模型未加载')
  const feeds = { input: tensor(tile.input, tile.w, tile.h, tile.channels) }
  const result = { output: tensor(new Float32Array(tile.size * planes), tile.w, tile.h, 3) }
  return async () => (await session.run(feeds, result)).output.data
}

async function denoise({
  rgba,
  rgb16,
  transfer,
  width,
  height,
  strength = 60,
  session,
  tensor,
  run,
  onProgress,
  signal,
  compact = false,
  rect,
  denoiseWindow,
  model = 'denoise',
}) {
  signal?.throwIfAborted()
  if (model !== 'denoise' && model !== 'drunet') throw Error('未知降噪模型')
  const high = rgb16 !== undefined
  if (!validSize(width, height) || (high
    ? !validRgb16Window({ width, height, rgba, rgb16, transfer, denoiseWindow })
    : transfer !== undefined || !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
      rgba.length !== width * height * 4))
    throw new RangeError('降噪输入尺寸或像素格式无效')
  if (!Number.isFinite(strength) || strength < 0 || strength > 100) throw new RangeError('降噪强度超出范围')
  const { roi, xs, ys } = denoisePlan({ width, height, compact, rect, model, denoiseWindow })
  const display = high ? display16(transfer) : undefined
  const encode = high ? code16(transfer) : undefined
  const stride = high ? 3 : 4
  const pixels = high ? rgb16 : rgba
  const out = high ? new Uint16Array(roi.w * roi.h * 3) : new Uint8ClampedArray(roi.w * roi.h * 4)
  const result = { [high ? 'rgb16' : 'rgba']: out, width: roi.w, height: roi.h, tiles: 0 }
  if (!strength) {
    for (let y = 0; y < roi.h; y++) {
      const i = ((roi.y + y) * width + roi.x) * stride
      out.set(pixels.subarray(i, i + roi.w * stride), y * roi.w * stride)
    }
    onProgress?.(1, 1)
    return result
  }
  const drunet = model === 'drunet'
  const tile = tileBuffers(xs.size, ys.size, drunet ? 4 : 3)
  if (drunet) {
    const estimate = denoiseWindow
      ? estimateFromBin(denoiseWindow.noiseBin)
      : estimateNoise(rgba, width, height)
    const sigma = noiseLevel(estimate, strength)
    tile.input.fill(sigma / 255, tile.size * 3)
  }
  const invoke = run ?? makeRunner(session, tensor, tile)
  const total = xs.segments.length * ys.segments.length
  const band = new Float32Array(roi.w * ys.inner * planes)
  for (const [line, rows] of ys.segments.entries()) {
    for (const cols of xs.segments) {
      signal?.throwIfAborted()
      if (prepare(tile, pixels, width, cols, rows, display)) {
        const output = await invoke(tile.input, tile.w, tile.h)
        signal?.throwIfAborted()
        addPrediction(tile, cols, rows, roi, band, output, pixels, width, display)
      }
      result.tiles++
      onProgress?.(result.tiles, total)
    }
    finishRows(rows, line === ys.segments.length - 1, ys, roi, band, out, pixels, width, strength / 100, display, encode)
    await new Promise((resolve) => setImmediate(resolve))
  }
  signal?.throwIfAborted()
  return result
}

module.exports = { denoise }
