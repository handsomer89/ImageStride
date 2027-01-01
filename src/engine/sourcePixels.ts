import type { Crop, Edit } from '../core/model'

export type EncodedSource = { file: Blob; width: number; height: number; untouched: boolean; opaque?: boolean }

export function whiteBase(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D) {
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
}

// Both the export canvas and the worker use oriented, uncropped sRGB pixels.
export function orient(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
  { rotation, mirror }: Edit,
) {
  ctx.imageSmoothingQuality = 'high'
  ctx.translate(width / 2, height / 2)
  ctx.scale(mirror ? -1 : 1, 1)
  ctx.rotate((rotation * Math.PI) / 2)
  return rotation % 2 ? { w: height, h: width } : { w: width, h: height }
}

// Validate the uncropped image before applying any saved rotation or crop.
// A changed file must not be stretched into the previous photo's grid.
export async function sourceBitmap(file: Blob, width: number, height: number) {
  const image = await createImageBitmap(file)
  if (image.width === width && image.height === height) return image
  image.close()
  throw Error('原片尺寸已变化')
}

// Keep the automatic decode, draw and full RGBA readback off the UI thread.
// A Blob is shared by structured clone and the worker can be terminated.
export async function decodePixels({ file, width, height, untouched, opaque }: EncodedSource, edit: Edit) {
  const turn = edit.rotation % 2
  const image = await sourceBitmap(file, turn ? height : width, turn ? width : height)
  if (untouched && !opaque) return image
  let canvas: OffscreenCanvas | undefined
  try {
    canvas = new OffscreenCanvas(width, height)
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    if (opaque) whiteBase(ctx)
    const { w, h } = orient(ctx, width, height, edit)
    ctx.drawImage(image, -w / 2, -h / 2, w, h)
    return ctx.getImageData(0, 0, width, height)
  } finally {
    image.close()
    if (canvas) canvas.width = canvas.height = 0
  }
}

// A dedicated preview worker owns exactly one immutable decode. Neighboring
// requests borrow it, never crop the last processed patch or decode again.
export type RegionSource = {
  file?: Blob
  opaque?: boolean
  width: number
  height: number
  region: Crop
  patch: ReturnType<typeof import('./nativeWindow').nativeWindow>
}
export function regionReader() {
  let image: ImageBitmap | undefined
  return async ({ file, width, height, patch, opaque }: RegionSource, edit: Edit) => {
    const { domain: { x, y }, w, h } = patch
    if (file) {
      image?.close()
      image = await createImageBitmap(file)
    }
    if (!image || image.width !== width || image.height !== height) throw Error('原片尺寸已变化')
    const canvas = new OffscreenCanvas(w, h)
    try {
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      if (opaque) whiteBase(ctx)
      if (edit.rotation || edit.mirror) {
        ctx.translate(-x, -y)
        orient(ctx, patch.domain.width, patch.domain.height, edit)
        ctx.drawImage(image, -width / 2, -height / 2)
      } else ctx.drawImage(image, x, y, w, h, 0, 0, w, h)
      return ctx.getImageData(0, 0, w, h)
    } finally {
      canvas.width = canvas.height = 0
    }
  }
}
