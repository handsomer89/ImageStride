'use strict'

const edge = 1024
const mean = [0.485, 0.456, 0.406]
const deviation = [0.229, 0.224, 0.225]

// The two pinned FP16 graphs have float32 input and output. Resize using
// pixel-centre coordinates, clamp the borders and preserve RGB plane order.
function normalizedRGB(rgba, width, height, size = edge) {
  const plane = size * size
  const pixels = new Float32Array(3 * plane)
  const stride = 4 * width
  for (let y = 0, i = 0; y < size; y++) {
    const v = Math.min(height - 1, Math.max(0, ((y + 0.5) * height) / size - 0.5))
    const top = Math.floor(v)
    const bottom = Math.min(height - 1, top + 1)
    const dy = v - top
    for (let x = 0; x < size; x++, i++) {
      const u = Math.min(width - 1, Math.max(0, ((x + 0.5) * width) / size - 0.5))
      const left = Math.floor(u)
      const dx = u - left
      const right = left + 1 < width ? 4 : 0
      const p = top * stride + 4 * left
      const q = bottom * stride + 4 * left
      for (let c = 0; c < 3; c++) {
        const a = (1 - dx) * rgba[p + c] + dx * rgba[p + right + c]
        const b = (1 - dx) * rgba[q + c] + dx * rgba[q + right + c]
        pixels[c * plane + i] = (((1 - dy) * a + dy * b) / 255 - mean[c]) / deviation[c]
      }
    }
  }
  return pixels
}

function foreground(logits) {
  const alpha = new Uint8ClampedArray(logits.length)
  for (let i = 0; i < logits.length; i++) {
    const value = logits[i]
    if (!Number.isFinite(value)) throw Error('BiRefNet 抠图结果无效')
    alpha[i] = Math.round(255 / (1 + Math.exp(-value)))
  }
  return alpha
}

async function matte({ rgba, width, height, session, tensor }) {
  const data = normalizedRGB(rgba, width, height)
  const input = tensor(data, edge, edge)
  const { output_image: output } = await session.run({ [session.inputNames[0]]: input })
  if (
    !(output?.data instanceof Float32Array) ||
    output.dims.at(-2) !== edge ||
    output.dims.at(-1) !== edge ||
    output.data.length !== edge * edge
  )
    throw Error('BiRefNet 蒙版尺寸无效')
  return { mask: foreground(output.data) }
}

module.exports = { normalizedRGB, foreground, matte }
