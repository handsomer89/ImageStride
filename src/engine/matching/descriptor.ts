import { alignedPixels, edge, type Alignment } from './alignment.ts'
import { similarity } from './rank.ts'

type Extract = (crop: Uint8ClampedArray) => Promise<Float32Array>

// An in-memory, two-view descriptor. Averaging original and horizontally
// reflected crops reduces sensitivity to a photo's mirror setting.
export async function descriptor(
  image: Pick<ImageData, 'width' | 'height' | 'data'>,
  fit: Alignment,
  extract: Extract,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const crop = alignedPixels(image, fit)
  let first: Float32Array | undefined, second: Float32Array | undefined
  try {
    first = await extract(crop)
    signal.throwIfAborted()
    for (let y = 0; y < edge; y++)
      for (let x = 0; x < edge / 2; x++) {
        const a = 4 * (x + y * edge),
          b = 4 * (edge - 1 - x + y * edge)
        for (let c = 0; c < 4; c++) {
          const tmp = crop[a + c]
          crop[a + c] = crop[b + c]
          crop[b + c] = tmp
        }
      }
    second = await extract(crop)
    signal.throwIfAborted()
    if (first.length !== 128 || second.length !== 128) throw Error('匹配模型输出异常')
    const sum = Float32Array.from(first, (n, i) => n + second![i])
    const norm = Math.hypot(...sum)
    if (!Number.isFinite(norm) || norm < 1e-6) {
      sum.fill(0)
      throw Error('无法读取有效特征')
    }
    for (let i = 0; i < sum.length; i++) sum[i] /= norm
    return sum
  } finally {
    crop.fill(0)
    first?.fill(0)
    second?.fill(0)
  }
}

export async function compareFace(
  reference: Float32Array,
  image: Pick<ImageData, 'width' | 'height' | 'data'>,
  fit: Alignment,
  extract: Extract,
  signal: AbortSignal,
) {
  const target = await descriptor(image, fit, extract, signal)
  try {
    return similarity(reference, target)
  } finally {
    target.fill(0)
  }
}
