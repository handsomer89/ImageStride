// Depth Anything V2 Small. Keep the inputs rectangular, in RGB order, and
// aligned to ViT's 14-pixel patches. Absolute depth is not observable here.
const mean = [0.485, 0.456, 0.406]
const deviation = [0.229, 0.224, 0.225]

function depthInput(rgba, width, height) {
  const n = width * height
  if (
    ![width, height].every((x) => Number.isInteger(x) && x >= 56 && x <= 518 && x % 14 === 0) ||
    !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
    rgba.length !== 4 * n
  )
    throw Error('深度图输入无效')
  const data = new Float32Array(3 * n)
  for (let c = 0; c < 3; c++) {
    const mu = mean[c],
      scale = 1 / deviation[c]
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      // Composite alpha against training mean; never inspect hidden colour.
      if (rgba[j + 3]) data[i + c * n] = (rgba[j + c] / 255 - mu) * scale * (rgba[j + 3] / 255)
    }
  }
  return data
}

function normalizeDepth(input, n) {
  if (!(input instanceof Float32Array) || input.length !== n || !input.every(Number.isFinite))
    throw Error('深度模型返回了无效的结果')
  // An isolated extreme pixel must not flatten the whole portrait.
  const ranked = input.slice().sort()
  const lo = ranked[Math.floor((n - 1) * 0.005)],
    hi = ranked[Math.ceil((n - 1) * 0.995)]
  const depth = new Uint8Array(n)
  if (hi - lo <= Math.max(1e-5, Math.abs(hi) * 1e-5)) return depth.fill(128)
  const scale = 255 / (hi - lo)
  for (let i = 0; i < n; i++) depth[i] = Math.min(255, Math.max(0, Math.round((input[i] - lo) * scale)))
  return depth
}

async function estimate({ rgba, width, height, session, tensor }) {
  const pixels = depthInput(rgba, width, height)
  const out = await session.run({ pixel_values: tensor(pixels, width, height) })
  const prediction = out.predicted_depth
  if (
    prediction?.dims?.length !== 3 ||
    prediction.dims[0] !== 1 ||
    prediction.dims[1] !== height ||
    prediction.dims[2] !== width
  )
    throw Error('深度图尺寸不正确')
  return { depth: normalizeDepth(prediction.data, width * height) }
}
module.exports = { estimate, depthInput, normalizeDepth }
