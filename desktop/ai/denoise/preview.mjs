import { tileGrid } from './grid.mjs'
import { noiseBin } from './sampling.mjs'
export { validPhotoSize as networkCapable } from './grid.mjs'

// NetworkReview receives immutable, oriented decodes. Each RAW FBDD level
// has its own canvas. Cache only one scalar, never an ImageData or context.
const measurements = new WeakMap()
export function invalidateNoise(canvas) {
  measurements.delete(canvas)
}
export function readPreview(full, rect, model, compact, signal) {
  signal?.throwIfAborted()
  const { width: fullWidth, height: fullHeight } = full
  if (!rect || !['denoise', 'drunet'].includes(model)) throw new RangeError('降噪预览参数无效')
  const { box } = tileGrid(fullWidth, fullHeight, rect, compact)
  const context = full.getContext('2d', { willReadFrequently: true })
  if (!context) throw Error('降噪原片无法读取')
  const denoiseWindow = { fullWidth, fullHeight, x: box.x, y: box.y }
  if (model === 'drunet') {
    let known = measurements.get(full)
    if (!known || known.width !== fullWidth || known.height !== fullHeight) {
      const bin = noiseBin(fullWidth, fullHeight, (row, count) => {
        signal?.throwIfAborted()
        return context.getImageData(0, row, fullWidth, count).data
      })
      known = { width: fullWidth, height: fullHeight, bin }
      measurements.set(full, known)
    }
    denoiseWindow.noiseBin = known.bin
  }
  signal?.throwIfAborted()
  const image = context.getImageData(box.x, box.y, box.w, box.h)
  return { image, denoiseWindow }
}
