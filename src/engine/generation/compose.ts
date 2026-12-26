import { canvas, pixelsCanvas, read } from '../render'
import { entire, extended, focusBox, layout, diffusionSize, soften, type Box, type Size } from './geometry'
import {
  defaultPlacement,
  hasMask,
  instruction,
  isolatedRegion,
  sampling,
  saveWorkflow,
  type Workflow,
  type Placement,
} from './workflow'
import { constrainAlpha, inspectLayer, layerBox, materialBounds, type LayerKind } from './alpha'
import { maskImage, type Mask } from './selection'
import { cleanMatte, matchExtension } from './edges'
import type { Frame, Request, Result, Reuse } from '../../platform/generation'

export type Candidate = {
  workflow: Workflow
  image: HTMLCanvasElement
  box: Box
  mask?: Mask
  seconds: number
  device: string
  peakMiB: number
  layer?: LayerKind
  reused?: Reuse
}

function sample(source: HTMLCanvasElement, size: Size, box: Box = entire): Frame {
  const out = canvas(size.width, size.height)
  const ctx = out.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(
    source,
    box.x * source.width,
    box.y * source.height,
    box.w * source.width,
    box.h * source.height,
    0,
    0,
    size.width,
    size.height,
  )
  const rgba = new Uint8Array(read(out).data.buffer)
  return { ...size, rgba }
}

export function extensionFrame(source: HTMLCanvasElement, w: Workflow) {
  const ext = extended(source, w)
  const out = canvas(ext.width, ext.height)
  out.getContext('2d')!.drawImage(source, ext.x, ext.y)
  return out
}

export function prepareRequest(
  w: Workflow,
  source: HTMLCanvasElement | undefined,
  mask: Mask | undefined,
  ref: HTMLCanvasElement | undefined,
  compact: boolean,
) {
  saveWorkflow(w)
  if (w.mode !== 'draw' && !source) throw Error('请先打开照片')
  if (hasMask(w) && (!mask || !mask.alpha.some((x) => x >= 32))) throw Error('请选择需要编辑的区域')
  const box = mask && w.mode === 'fill' ? focusBox(mask.alpha, mask) : entire
  const { inference } = layout(source ?? { width: 1, height: 1 }, w, box)
  const frames: Frame[] = []
  let prompt = instruction(w, !!ref)
  if (w.mode === 'insert') {
    if (ref) frames.push(sample(ref, inference))
  } else if (w.mode !== 'draw' && source) {
    const input = w.mode === 'extend' ? extensionFrame(source, w) : source
    frames.push(sample(input, inference, box))
    if (mask && isolatedRegion(w)) {
      // Deliver an RGBA layer at the coordinates of the original. Never send
      // unrelated pixels in the RGB channels under a fully transparent area.
      const target = frames[0].rgba
      const opacity = sample(maskImage(mask, 'target'), inference).rgba
      for (let i = 3; i < target.length; i += 4) {
        target[i] = Math.round((target[i] * opacity[i]) / 255)
        if (!target[i]) target[i - 1] = target[i - 2] = target[i - 3] = 0
      }
    }
    if (w.mode === 'extend')
      prompt = '在原照片周围的留白区域延伸自然的场景，填满画面，输出完整的不透明照片。' + prompt
    if (w.mode === 'fill' && mask) {
      const guide = maskImage(mask, 'reference')
      frames.push(sample(guide, inference, box))
      prompt =
        '编辑 <image1> 这张照片，<image2> 是黑白选区图，只修改白色位置，不要在结果中显示遮罩。' +
        w.prompt.trim()
    } else if (ref) {
      frames.push(sample(ref, diffusionSize(ref.width / ref.height, Math.min(768, w.resolution))))
    }
  }
  const request: Request = {
    id: crypto.randomUUID(),
    provider: 'qwen-image-2.1',
    frames,
    ...inference,
    prompt,
    negative: w.negative,
    compact,
    seed: w.seed,
    variant: w.variant,
    ...sampling(w),
  }
  return { request, box }
}

export function resultImage(result: Result, w: Workflow, frames: Frame[]) {
  const pixels = new ImageData(new Uint8ClampedArray(result.rgba), result.width, result.height)
  if (w.mode === 'insert') {
    const bounds = materialBounds(pixels)
    const cropped = canvas(bounds.width, bounds.height)
    cropped.getContext('2d')!.putImageData(pixels, -bounds.x, -bounds.y)
    return { image: cropped, layer: 'native' as const }
  }
  const layer = isolatedRegion(w) ? inspectLayer(result.rgba, frames[0].rgba).kind : undefined
  return { image: pixelsCanvas(pixels), layer }
}

function drawBox(ctx: CanvasRenderingContext2D, src: HTMLCanvasElement, box: Box) {
  const { width, height } = ctx.canvas
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(
    src,
    Math.round(box.x * width),
    Math.round(box.y * height),
    Math.round(box.w * width),
    Math.round(box.h * height),
  )
}

export function compose(
  source: HTMLCanvasElement | undefined,
  result: Candidate,
  feather: number,
  blend: number,
  placement: Placement = result.workflow.placement ?? defaultPlacement,
) {
  const { workflow: w, image, box, mask } = result
  if (w.mode === 'draw') return image
  if (!source) throw Error('需要可用的源照片')
  if (w.mode === 'extend') {
    const ext = extended(source, w)
    const out = canvas(ext.width, ext.height)
    const ctx = out.getContext('2d', { willReadFrequently: true })!
    drawBox(ctx, image, entire)
    matchExtension(ctx, source, ext.x, ext.y)
    // The original rectangle is copied at native resolution, never stretched.
    ctx.clearRect(ext.x, ext.y, source.width, source.height)
    ctx.drawImage(source, ext.x, ext.y)
    return out
  }
  const { width, height } = source
  const out = canvas(width, height)
  const ctx = out.getContext('2d', { willReadFrequently: true })!
  if (w.mode === 'insert') {
    const target = layerBox(source, image, placement)
    ctx.drawImage(source, 0, 0)
    ctx.globalAlpha = blend / 100
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, target.x, target.y, target.width, target.height)
    return out
  }
  if (!mask && blend === 100) {
    drawBox(ctx, image, box)
    return out
  }
  ctx.drawImage(source, 0, 0)
  ctx.globalAlpha = blend / 100
  if (!mask) {
    drawBox(ctx, image, box)
    return out
  }
  const stamp = makeLayer(source, result, feather)
  drawBox(ctx, stamp, box)
  return out
}

// Use the exact same layer for inspection, full-size compositing and creative
// layers. Adjusting intensity or position never starts another inference.
export function makeLayer(source: HTMLCanvasElement, result: Candidate, feather: number) {
  const { mask, box, workflow: w, image } = result
  if (!mask) return image
  // Clip at the mask's own resolution. Bound the intermediate colour layer
  // to the inference footprint instead of allocating another 24 MP canvas.
  const replaceBackground = w.region === 'background' || w.region === 'sky'
  const stamp = result.layer
    ? canvas(mask.width, mask.height)
    : canvas(
        Math.max(image.width, Math.round(mask.width * box.w)),
        Math.max(image.height, Math.round(mask.height * box.h)),
      )
  const paint = stamp.getContext('2d', { willReadFrequently: !!result.layer })!
  drawBox(paint, image, entire)
  const alpha = soften(
    mask.alpha,
    mask.width,
    mask.height,
    Math.round((feather * Math.max(mask.width, mask.height)) / 1536),
  )
  if (result.layer) {
    const data = read(stamp)
    if (replaceBackground) {
      const small = canvas(mask.width, mask.height)
      drawBox(small.getContext('2d', { willReadFrequently: true })!, source, entire)
      cleanMatte(read(small), data, mask.alpha, w.region === 'sky')
    }
    constrainAlpha(data.data, alpha)
    paint.putImageData(data, 0, 0)
    return stamp
  }
  paint.globalCompositeOperation = 'destination-in'
  const window = maskImage({ ...mask, alpha }, 'target')
  paint.drawImage(
    window,
    box.x * mask.width,
    box.y * mask.height,
    box.w * mask.width,
    box.h * mask.height,
    0,
    0,
    stamp.width,
    stamp.height,
  )
  return stamp
}

export function pngData(c: HTMLCanvasElement) {
  return new Promise<Uint8Array>((ok, fail) =>
    c.toBlob((blob) => {
      if (!blob) {
        fail(Error('画布超出内存限制，无法生成 PNG'))
        return
      }
      blob.arrayBuffer().then((buffer) => ok(new Uint8Array(buffer)), fail)
    }, 'image/png'),
  )
}
