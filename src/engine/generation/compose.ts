import { canvas, read } from '../render'
import {
  canComposite,
  entire,
  extended,
  focusBox,
  layout,
  diffusionSize,
  soften,
  type Box,
  type Size,
} from './geometry'
import {
  allowsReference,
  defaultPlacement,
  hasMask,
  instruction,
  isolatedRegion,
  sampling,
  saveWorkflow,
  type Workflow,
  type Placement,
} from './workflow'
import { constrainAlpha, inspectLayer, layerBox, materialBounds, sealPhoto, type LayerKind } from './alpha'
import { prepareBackdrop } from './backdrop'
import { drawCrop } from './framing'
import { applyLighting, estimateLighting, type LightingMap } from './lightTransfer'
import { maskImage, type Mask } from './selection'
import { cleanMatte, matchExtension } from './edges'
import {
  clipPatch,
  matchPatch,
  patchArea,
  patchBounds,
  patchReferenceSize,
  prepareGuide,
  stampLayout,
} from './patch'
import type { Frame, Request, Result, Reuse } from '../../platform/generation'
import type { SourcePlan } from './quality'

export type Candidate = {
  workflow: Workflow
  image: HTMLCanvasElement
  box: Box
  mask?: Mask
  seconds: number
  device: string
  peakMiB: number
  layer?: LayerKind | 'patch' | 'backdrop'
  lighting?: LightingMap
  reused?: Reuse
  native: Size
  sampled?: SourcePlan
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

// The first reference sets the worker's frame size. Keep the object's full
// silhouette with a transparent margin, or cover the frame with scenery.
function sampleReference(ref: HTMLCanvasElement, size: Size, cover: boolean): Frame {
  const out = canvas(size.width, size.height)
  const ctx = out.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  const scale = (cover ? Math.max : Math.min)(size.width / ref.width, size.height / ref.height)
  const w = Math.round(ref.width * scale),
    h = Math.round(ref.height * scale)
  ctx.drawImage(ref, Math.floor((size.width - w) / 2), Math.floor((size.height - h) / 2), w, h)
  return { ...size, rgba: new Uint8Array(read(out).data.buffer) }
}

export function extensionFrame(source: HTMLCanvasElement, w: Workflow) {
  const ext = extended(source, w)
  const out = canvas(ext.width, ext.height)
  out.getContext('2d')!.drawImage(source, ext.x, ext.y)
  return out
}

export type RegionSource = { image: HTMLCanvasElement; crop: Box | null }

export function prepareRequest(
  w: Workflow,
  source: HTMLCanvasElement | undefined,
  mask: Mask | undefined,
  ref: HTMLCanvasElement | undefined,
  compact: boolean,
  local?: RegionSource,
  region?: Box,
  sampled?: Frame,
) {
  saveWorkflow(w)
  if (w.mode !== 'draw' && !source) throw Error('请先打开照片')
  if (hasMask(w) && (!mask || !mask.alpha.some((x) => x >= 32))) throw Error('请选择需要编辑的区域')
  const box = mask && w.mode === 'fill' ? (region ?? focusBox(mask.alpha, mask, w.regionTask)) : entire
  const { inference } = layout(source ?? { width: 1, height: 1 }, w, box)
  const frames: Frame[] = []
  const canReference = !!ref && allowsReference(w)
  const prompt = instruction(w, canReference)
  if (w.mode === 'insert' || w.mode === 'background') {
    // Only the explicit reference can influence a clean plate. Keep both
    // the old scene and the matte local for nondestructive recomposition.
    if (canReference && ref) frames.push(sampleReference(ref, inference, w.mode === 'background'))
  } else if (w.mode !== 'draw' && source) {
    const input = w.mode === 'extend' ? extensionFrame(source, w) : source
    // A small repair should not be downsampled to the 2048 preview and then
    // enlarged a second time. A high-resolution region, when requested, is
    // rendered once by the job before the generation worker starts.
    if (w.mode === 'fill' && sampled) {
      if (sampled.width !== inference.width || sampled.height !== inference.height)
        throw Error('取景尺寸已变化')
      frames.push(sampled)
    } else
      frames.push(
        w.mode === 'fill' && local
          ? sample(local.image, inference, patchArea(local.crop, box))
          : sample(input, inference, box),
      )
    if (mask && isolatedRegion(w)) {
      // Deliver an RGBA layer at the coordinates of the original. Never send
      // unrelated pixels in the RGB channels under a fully transparent area.
      const target = frames[0].rgba
      const opacity = sample(maskImage(mask, 'target'), inference).rgba
      let visible = false
      for (let i = 3; i < target.length; i += 4) {
        target[i] = Math.round((target[i] * opacity[i]) / 255)
        if (target[i] >= 32) visible = true
        if (!target[i]) target[i - 1] = target[i - 2] = target[i - 3] = 0
      }
      if (!visible) throw Error('当前选区内没有可编辑的像素，请调整选区。')
    }
    if (w.mode === 'fill' && mask) {
      const guide = sample(maskImage(mask, 'reference'), inference, box)
      prepareGuide(guide.rgba, inference)
      frames.push(guide)
      if (canReference && ref) frames.push(sample(ref, patchReferenceSize(ref, compact)))
    } else if (canReference && ref) {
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

// Keep one stable, readback-friendly raster for the native candidate. The
// detail worker reads these bytes more than once. Letting the browser
// switch drawing backends halfway through comparison alters rounding.
function candidateImage(data: ImageData) {
  const image = canvas(data.width, data.height)
  image.getContext('2d', { willReadFrequently: true })!.putImageData(data, 0, 0)
  return image
}
export function resultImage(result: Result, w: Workflow, frames: Frame[]) {
  const pixels = new ImageData(new Uint8ClampedArray(result.rgba), result.width, result.height)
  sealPhoto(pixels.data, w, frames[0]?.rgba)
  if (w.mode === 'draw') {
    const crop = drawCrop(pixels, w.aspect)
    const image = canvas(crop.width, crop.height)
    image.getContext('2d', { willReadFrequently: true })!.putImageData(pixels, -crop.x, -crop.y)
    return { image, layer: undefined }
  }
  if (w.mode === 'edit' && w.region === 'all' && frames[0]) {
    const lighting = estimateLighting(frames[0].rgba, pixels.data, pixels)
    return { image: candidateImage(pixels), lighting, layer: undefined }
  }
  if (w.mode === 'background') {
    prepareBackdrop(pixels.data, pixels.width, pixels.height)
    return { image: candidateImage(pixels), layer: 'backdrop' as const }
  }
  if (w.mode === 'insert') {
    const bounds = materialBounds(pixels)
    const cropped = canvas(bounds.width, bounds.height)
    cropped.getContext('2d', { willReadFrequently: true })!.putImageData(pixels, -bounds.x, -bounds.y)
    return { image: cropped, layer: 'native' as const }
  }
  if (w.mode === 'fill') {
    matchPatch(frames[0].rgba, pixels.data, frames[1].rgba, pixels, w.regionTask)
    return { image: candidateImage(pixels), layer: 'patch' as const }
  }
  const layer = isolatedRegion(w) ? inspectLayer(result.rgba, frames[0].rgba).kind : undefined
  return { image: candidateImage(pixels), layer }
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

function softenedMask(mask: Mask, feather: number, layer?: Candidate['layer']) {
  const { alpha, width, height } = mask
  const radius = Math.round((feather * Math.max(width, height)) / 1536)
  if (!radius || layer !== 'backdrop') return soften(alpha, width, height, radius)
  // A hair matte is already soft. Feather just the support of the matte,
  // then cap by the measured coverage once, preserving all protected holes.
  const support = alpha.map((v) => (v ? 255 : 0))
  const edge = soften(support, width, height, radius)
  for (let i = 0; i < edge.length; i++) edge[i] = Math.min(edge[i], alpha[i])
  return edge
}

// Keep the photograph intact. Only the compact generated patch is rescaled,
// and only inside the final destination. Bound the temporary canvas even for
// a full-frame selection on a high-resolution RAW file.
function paintRegion(
  ctx: CanvasRenderingContext2D,
  image: HTMLCanvasElement,
  box: Box,
  mask: Mask,
  feather: number,
  layer?: Candidate['layer'],
  edges?: HTMLCanvasElement,
  destination?: { frame: Size; left: number; top: number },
) {
  const frame = destination?.frame ?? ctx.canvas
  const { left, top, width, height } = patchBounds(box, frame)
  const alpha = softenedMask(mask, feather, layer)
  const tile = canvas(Math.min(width, 2048), Math.min(height, 384))
  const paint = tile.getContext('2d', { willReadFrequently: true })!
  paint.imageSmoothingQuality = 'high'
  for (let y = 0; y < height; y += tile.height)
    for (let x = 0; x < width; x += tile.width) {
      const w = Math.min(width - x, tile.width),
        h = Math.min(height - y, tile.height)
      paint.clearRect(0, 0, tile.width, tile.height)
      paint.drawImage(
        image,
        box.x * frame.width - left - x,
        box.y * frame.height - top - y,
        box.w * frame.width,
        box.h * frame.height,
      )
      const patch = paint.getImageData(0, 0, w, h)
      if (edges) {
        // Decontaminate the soft fringe at matte resolution as before, but
        // never downsample the entire generated interior to that matte.
        paint.clearRect(0, 0, w, h)
        paint.drawImage(edges, -left - x, -top - y, frame.width, frame.height)
        const low = paint.getImageData(0, 0, w, h).data
        const high = patch.data
        for (let p = 3; p < high.length; p += 4) {
          if (low[p] >= 250 && high[p] >= 250) continue
          for (let c = p - 3; c <= p; c++) high[c] = low[c]
        }
      }
      clipPatch(
        patch,
        {
          x: (left + x) / frame.width,
          y: (top + y) / frame.height,
          w: w / frame.width,
          h: h / frame.height,
        },
        mask,
        alpha,
        !!layer && layer !== 'patch',
      )
      paint.putImageData(patch, 0, 0)
      ctx.drawImage(
        tile,
        0,
        0,
        w,
        h,
        left + x - (destination?.left ?? 0),
        top + y - (destination?.top ?? 0),
        w,
        h,
      )
    }
}

export function compose(
  source: HTMLCanvasElement | undefined,
  result: Candidate,
  feather: number,
  blend: number,
  placement: Placement = result.workflow.placement ?? defaultPlacement,
  owned = false,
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
  // A fresh full-resolution render can be painted in place. Never mutate
  // a preview or a decoded original held by the editor.
  const out = owned ? source : canvas(width, height)
  const ctx = out.getContext('2d', { willReadFrequently: true })!
  if (owned) ctx.resetTransform()
  if (result.lighting && w.mode === 'edit' && !mask) {
    // Apply only the model's smooth light changes to the sensor-resolution
    // raster. The tile is reusable working space, never a rescaled portrait.
    if (!owned) ctx.drawImage(source, 0, 0)
    for (let y = 0; y < height; y += 256)
      for (let x = 0; x < width; x += 2048) {
        const tile = ctx.getImageData(x, y, Math.min(2048, width - x), Math.min(256, height - y))
        applyLighting(tile, result.lighting, out, x, y, blend)
        ctx.putImageData(tile, x, y)
      }
    return out
  }
  if (w.mode === 'insert') {
    const target = layerBox(source, image, placement)
    if (!owned) ctx.drawImage(source, 0, 0)
    ctx.globalAlpha = blend / 100
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, target.x, target.y, target.width, target.height)
    return out
  }
  if (!mask && blend === 100) {
    if (owned) ctx.clearRect(0, 0, width, height)
    drawBox(ctx, image, box)
    return out
  }
  if (!owned) ctx.drawImage(source, 0, 0)
  ctx.globalAlpha = blend / 100
  if (!mask) {
    drawBox(ctx, image, box)
    return out
  }
  const edges =
    result.layer && (w.region === 'background' || w.region === 'sky')
      ? makeLayer(source, result, feather)
      : undefined
  paintRegion(ctx, image, box, mask, feather, result.layer, edges)
  return out
}

// A patch only stores the covered area. Unlike an independently generated
// object, it remains registered against the original photograph.
export function makePatch(result: Candidate, feather: number, frame: Size, proxy = false) {
  const { mask, image, box } = result
  if (!mask) throw Error('缺少局部补片选区')
  const { width, height, area, reduced, left, top } = stampLayout(mask, frame, proxy)
  if (reduced && !proxy) throw Error('局部补片超出 6400 万像素或长边 16384，请缩小选区。')
  const patch = canvas(width, height)
  const ctx = patch.getContext('2d', { willReadFrequently: true })!
  if (!reduced) {
    paintRegion(ctx, image, box, mask, feather, 'patch', undefined, { frame, left, top })
    return { image: patch, area, reduced }
  }
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(
    image,
    ((box.x - area.x) * width) / area.w,
    ((box.y - area.y) * height) / area.h,
    (box.w * width) / area.w,
    (box.h * height) / area.h,
  )
  const pixels = read(patch)
  clipPatch(pixels, area, mask, softenedMask(mask, feather))
  ctx.putImageData(pixels, 0, 0)
  return { image: patch, area, reduced }
}

// Adjusting intensity or position never starts another inference.
export function makeLayer(
  source: HTMLCanvasElement,
  result: Candidate,
  feather: number,
  frame: Size = source,
) {
  const { mask, box, workflow: w, image } = result
  if (!mask) return image
  if (w.mode === 'fill') return makePatch(result, feather, frame, true).image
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
  const alpha = softenedMask(mask, feather, result.layer)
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

// A registered layer must also respect holes in the selection when viewed
// or printed at 1:1. Use the same tiled clipping as a flattened composite.
export function photoLayer(source: HTMLCanvasElement, result: Candidate, feather: number, frame: Size) {
  const { mask, image, box, workflow } = result
  if (workflow.mode === 'fill') return makePatch(result, feather, frame)
  if (!mask) return { image, area: entire }
  if (!canComposite(frame)) throw Error('原尺寸图层超过合成上限，请先裁剪原片。')
  const out = canvas(frame.width, frame.height)
  const ctx = out.getContext('2d', { willReadFrequently: true })!
  const edges =
    workflow.region === 'background' || workflow.region === 'sky'
      ? makeLayer(source, result, feather)
      : undefined
  paintRegion(ctx, image, box, mask, feather, result.layer, edges)
  return { image: out, area: entire }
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
