import { strategies } from '../../core/strategies.ts'
import type { ModelId, PixelRect } from '../../platform/modelTypes'
import { applyBackdrop, backgroundDefaults } from '../../engine/masks/backdrop.ts'
import { sampleMap, unpack, type Raster } from '../../engine/masks/raster.ts'
import { applyLighting, lightingPreset } from '../../engine/lighting/index.ts'
import { portraitEdge } from '../../engine/analysisSize.ts'
import { inheritPortraitSource } from '../../engine/portrait/source.ts'

export const comparisonFeatures = [
  'faces',
  'pose',
  'repair',
  'tone',
  'texture',
  'cutout',
  'depth',
  'noise',
  'upscale',
] as const
export type ComparisonFeature = (typeof comparisonFeatures)[number]
export function skinFeature(name: ComparisonFeature) {
  return name === 'repair' || name === 'tone' || name === 'texture'
}
export type Display = 'pixels' | 'depth' | 'lighting' | 'dark' | 'light' | 'mask'
export type Pair = [string, string]
export type Point = { x: number; y: number }
type Size = { width: number; height: number }
export type Sample = ImageData | Raster
export type Annotated = { image: ImageData; summary: string }
export type Result = { sample: Sample; summary?: string; ms: number } | { error: string }
type Frame = { source: PixelRect; visible: PixelRect; size: Size; factor: number }
const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v))

export function comparisonChoices(
  feature: ComparisonFeature,
  ready: (id: ModelId) => boolean,
  preferred?: string,
) {
  const section = strategies.find((f) => f.name === feature)!
  const choices = section.choices.filter((choice) => choice.requires.every(ready))
  if (choices.length < 2) throw Error('至少需要两种可用算法')
  const first = choices.find((c) => c.id === preferred) ?? choices[0]
  const alternate =
    feature === 'repair' && first.id !== 'classic' ? choices.find((c) => c.id === 'classic') : undefined
  const pair: Pair = [first.id, (alternate ?? choices.find((c) => c !== first)!).id]
  return { title: section.title, choices, pair }
}

export function replaceSide(pair: Pair, side: 0 | 1, id: string): Pair {
  if (pair[side] === id) return pair
  if (pair[1 - side] === id) return [pair[1], pair[0]]
  return side === 0 ? [id, pair[1]] : [pair[0], id]
}

export const localFeature = (feature: ComparisonFeature) => feature === 'noise' || feature === 'upscale'

// Coordinates are integer pixels of the ungraded preview. Both local methods
// receive the same halo. Only the inner rectangle is shown or measured.
export function comparisonBox(
  { width, height }: Size,
  feature: ComparisonFeature,
  center: Point = { x: 0.5, y: 0.5 },
): PixelRect {
  if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0)) throw Error('预览尺寸无效')
  if (!localFeature(feature)) return { x: 0, y: 0, w: width, h: height }
  const wide = feature === 'noise' ? 512 : 320
  const w = Math.min(width, wide),
    h = Math.min(height, wide * 0.75)
  return {
    x: clamp(Math.round(center.x * width - w / 2), width - w),
    y: clamp(Math.round(center.y * height - h / 2), height - h),
    w,
    h,
  }
}

export function frameFor(image: Size, feature: ComparisonFeature, box: PixelRect): Frame {
  const { width, height } = image
  if (!localFeature(feature)) {
    const edge = feature === 'faces' || feature === 'pose' || skinFeature(feature) ? portraitEdge : 1536
    const scale = Math.min(1, edge / Math.max(width, height))
    const w = Math.max(1, Math.round(width * scale)),
      h = Math.max(1, Math.round(height * scale))
    return {
      source: { x: 0, y: 0, w: width, h: height },
      size: { width: w, height: h },
      visible: { x: 0, y: 0, w, h },
      factor: 1,
    }
  }
  const padding = feature === 'noise' ? 64 : 40
  const factor = feature === 'noise' ? 1 : 2
  const x = Math.max(0, box.x - padding),
    y = Math.max(0, box.y - padding)
  const w = Math.min(width, box.x + box.w + padding) - x,
    h = Math.min(height, box.y + box.h + padding) - y
  const visible = { x: (box.x - x) * factor, y: (box.y - y) * factor, w: box.w * factor, h: box.h * factor }
  return { source: { x, y, w, h }, visible, size: { width: w, height: h }, factor }
}

// Use a private canvas even when the whole preview fits. This isolates the
// per-canvas engine caches and never replaces the editor's preferred depth.
export function prepareInput(original: HTMLCanvasElement, frame: Frame) {
  const image = document.createElement('canvas')
  const {
    source: { x, y, w, h },
    size,
  } = frame
  image.width = size.width
  image.height = size.height
  const ctx = image.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(original, x, y, w, h, 0, 0, image.width, image.height)
  if (x === 0 && y === 0 && w === original.width && h === original.height)
    inheritPortraitSource(image, original)
  return { image, pixels: ctx.getImageData(0, 0, image.width, image.height) }
}

export function trimOutput(input: ImageData, { size, factor, visible: { x, y, w, h } }: Frame) {
  if (input.width !== size.width * factor || input.height !== size.height * factor)
    throw Error('算法输出与选区尺寸不符')
  if (input.width === w && input.height === h) return input
  const output = new ImageData(w, h)
  for (let row = 0; row < h; row++) {
    const i = ((y + row) * input.width + x) * 4
    output.data.set(input.data.subarray(i, i + w * 4), row * w * 4)
  }
  return output
}

// Cropping the *input* drops the same halo as the processed sample. The
// stage draws it at the output scale, so a 2x preview stays registered.
export function originalSample(input: ImageData, frame: Frame) {
  const { x, y, w, h } = frame.visible
  const k = frame.factor
  return trimOutput(input, { ...frame, factor: 1, visible: { x: x / k, y: y / k, w: w / k, h: h / k } })
}

export function renderSample(source: ImageData, sample: Sample, display: Display): ImageData {
  if ('data' in sample) return sample
  if (sample.planes !== 1) throw Error('景深与人物选区应为单通道')
  if (display === 'lighting')
    return applyLighting(source, { ...lightingPreset('natural', true), relief: 85, depth: sample })
  if (display === 'dark' || display === 'light') {
    // Disable spill cleanup in both views to show the edge generated by the model.
    return applyBackdrop(source, {
      ...backgroundDefaults,
      clean: 0,
      color: display === 'dark' ? '#202126' : '#eeeff2',
      matte: sample,
    })
  }
  const { width, height } = source
  const read = sampleMap(unpack(sample), sample.w, sample.h, width, height)
  const out = new ImageData(width, height)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4) {
      const value = read(x, y)
      out.data[i] = out.data[i + 1] = out.data[i + 2] = value
      out.data[i + 3] = source.data[i + 3]
    }
  return out
}

// A bright difference means only that the results disagree. The reported
// distance is the unamplified RGB mean absolute difference, never a score.
export function difference(left: ImageData, right: ImageData, gain: number) {
  if (left.width !== right.width || left.height !== right.height) throw Error('对比图尺寸不一致')
  const image = new ImageData(left.width, left.height)
  const a = left.data,
    b = right.data
  let sum = 0,
    weight = 0,
    peak = 0
  for (let i = 0; i < a.length; i += 4) {
    const alpha = Math.min(a[i + 3], b[i + 3])
    if (!alpha) continue
    for (let k = 0; k < 3; k++) {
      const d = Math.abs(a[i + k] - b[i + k])
      image.data[i + k] = gain * d
      sum += alpha * d
      peak = Math.max(peak, d)
    }
    weight += alpha
    image.data[i + 3] = alpha
  }
  return { image, mean: weight ? sum / (3 * weight) : null, peak }
}

export function viewport(size: Size, available: Size, dpr: number, zoom: number, center: Point) {
  const scale = zoom ? zoom / dpr : Math.min(available.width / size.width, available.height / size.height)
  const w = size.width * scale,
    h = size.height * scale
  const width = Math.min(w, available.width),
    height = Math.min(h, available.height)
  const x = clamp(center.x * w - width / 2, w - width),
    y = clamp(center.y * h - height / 2, h - height)
  return { width, height, w, h, x, y, center: { x: (x + width / 2) / w, y: (y + height / 2) / h } }
}

// Serial comparison protects low-memory devices. A late non-cancellable
// depth/matte result is discarded before it can reach this or a new session.
export class ComparisonQueue {
  private tail = Promise.resolve()
  private active?: AbortController
  cancel() {
    this.active?.abort()
    this.active = undefined
  }
  run(
    pair: Pair,
    cache: Map<string, Result>,
    compute: (id: string, signal: AbortSignal) => Promise<Sample | Annotated>,
    publish: (running?: string) => void,
    prepare?: (signal: AbortSignal) => Promise<void>,
  ) {
    this.cancel()
    const controller = new AbortController()
    this.active = controller
    const { signal } = controller
    const job = this.tail.then(async () => {
      if (signal.aborted) return
      if (prepare && ![...cache.values()].some((entry) => 'sample' in entry)) {
        // Both skin methods need the exact same subject. Preparation is
        // excluded from the per-method timings, including cold face loading.
        try {
          await prepare(signal)
        } catch (error) {
          if (signal.aborted) return
          for (const id of pair)
            cache.set(id, { error: error instanceof Error ? error.message : '无法完成人脸定位' })
          publish()
          return
        }
      }
      for (const id of pair) {
        if (signal.aborted) return
        if (cache.has(id)) continue
        publish(id)
        const start = performance.now()
        try {
          const output = await compute(id, signal)
          if (signal.aborted) return
          const ms = performance.now() - start
          cache.set(
            id,
            'image' in output
              ? { sample: output.image, summary: output.summary, ms }
              : { sample: output, ms },
          )
        } catch (error) {
          if (signal.aborted) return
          cache.set(id, { error: error instanceof Error ? error.message : '本次计算失败' })
        }
      }
      if (!signal.aborted) publish()
    })
    this.tail = job.catch(() => {})
    return job
  }
}
