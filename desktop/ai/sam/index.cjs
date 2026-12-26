const { createHash } = require('node:crypto')
const { imageInput, pointInput, coverage } = require('./pixels.cjs')
const { validPoints } = require('./request.cjs')

// Published SAM 2.1 encoder and decoder tensor shapes.
// https://huggingface.co/agriggio/smart-onnx-models#sam-21-ai-masking
const featureSizes = {
  high_res_feats_0: [1, 32, 256, 256],
  high_res_feats_1: [1, 64, 128, 128],
  image_embed: [1, 256, 64, 64],
}
const maskShape = [1, 1, 256, 256]

function checked(tensor, shape) {
  if (
    !tensor ||
    tensor.type !== 'float32' ||
    tensor.dims?.length !== shape.length ||
    shape.some((n, i) => n !== tensor.dims[i]) ||
    !(tensor.data instanceof Float32Array) ||
    tensor.data.length !== shape.reduce((a, b) => a * b, 1)
  )
    throw Error('选物模型输出尺寸不符')
  const data = tensor.data
  for (let i = 0; i < data.length; i++) if (!Number.isFinite(data[i])) throw Error('选物模型结果无效')
  return data
}

function dispose(tensors) {
  if (tensors) for (const t of Object.values(tensors)) t?.dispose?.()
}

function createObjectSelection(ort) {
  let key
  let features
  function clear() {
    key = undefined
    dispose(features)
    features = undefined
  }
  const tensor = (data, dims) => new ort.Tensor('float32', data, dims)
  async function encode(session, rgba, width, height) {
    const encoder = await session('sam-encoder')
    const image = tensor(imageInput(rgba, width, height), [1, 3, 1024, 1024])
    try {
      features = await encoder.run({ image })
      for (const [name, shape] of Object.entries(featureSizes)) checked(features[name], shape)
    } finally {
      image.dispose?.()
    }
  }
  async function select({ rgba, width, height, points, signal }, session) {
    signal?.throwIfAborted()
    if (!validPoints(points)) throw Error('请选择物件内部的点')
    // The client serializes requests. Only the current frame's 16 MiB of
    // feature maps and its digest outlive the call, never the input pixels.
    const digest = createHash('sha256')
      .update(width + 'x' + height + ':')
      .update(rgba)
      .digest('hex')
    const reused = digest === key
    if (!reused) {
      clear()
      await encode(session, rgba, width, height)
      key = digest
    }
    signal?.throwIfAborted()
    const decoder = await session('sam-decoder')
    const { coords, labels } = pointInput(points)
    // Use the entire current prompt each time. Undo, changing a negative
    // point and resuming after idle eviction all produce the same selection.
    const prompt = {
      point_coords: tensor(coords, [1, points.length, 2]),
      point_labels: tensor(labels, [1, points.length]),
      mask_input: tensor(new Float32Array(256 * 256), maskShape),
      has_mask_input: tensor(new Float32Array([0]), [1]),
    }
    let output
    try {
      output = await decoder.run({ ...features, ...prompt })
      signal?.throwIfAborted()
      const logits = checked(output.low_res_masks, maskShape)
      const score = checked(output.iou_predictions, [1, 1])[0]
      return { mask: coverage(logits, rgba, width, height), reused, score }
    } finally {
      dispose(prompt)
      dispose(output)
    }
  }
  return { select, clear }
}
module.exports = { createObjectSelection }
