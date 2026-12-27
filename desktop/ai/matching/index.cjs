// OpenCV SFace consumes 112 x 112 aligned RGB, 0..255, in NCHW order.
// Pixel normalization is part of the original network.
const edge = 112
const plane = edge * edge

function prepare(rgba, width, height) {
  if (
    width !== edge ||
    height !== edge ||
    !(rgba instanceof Uint8Array || rgba instanceof Uint8ClampedArray) ||
    rgba.length !== 4 * plane
  )
    throw Error('人物匹配需要 112 × 112 的人脸区域')
  const data = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    const a = rgba[4 * i + 3] / 255
    for (let c = 0; c < 3; c++) data[c * plane + i] = rgba[4 * i + c] * a
  }
  return data
}

async function identify({ rgba, width, height, session, tensor }) {
  const input = prepare(rgba, width, height)
  let output
  try {
    const result = await session.run({ [session.inputNames[0]]: tensor(input, edge, edge) })
    output = result[session.outputNames[0]]?.data
    if (!(output instanceof Float32Array) || output.length !== 128) throw Error('人物匹配模型输出不兼容')
    const norm = Math.hypot(...output)
    if (!Number.isFinite(norm) || norm < 1e-6) throw Error('未能提取有效人脸特征')
    return { embedding: Float32Array.from(output, (v) => v / norm) }
  } finally {
    input.fill(0)
    if (output instanceof Float32Array) output.fill(0)
  }
}

module.exports = { identify, prepare }
