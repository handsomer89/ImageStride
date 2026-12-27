import { focusBox, limit, maskBounds, entire, type Box, type Size, canComposite } from './geometry.ts'
import { patchBounds } from './patch.ts'
import type { Mask } from './selection.ts'
import type { Workflow, RegionTask, Placement } from './workflow.ts'
import type { Frame, GenerationState } from '../../platform/generation.ts'

export type Device = GenerationState['hardware']
export type SuperModel = 'detail' | 'quick'
export type UpscalePlan = { steps: Size[]; target: Size; result: Size; limited: boolean }
export const area = (frame: Size) => frame.width * frame.height
export const sizeText = (s: Size) => s.width + ' × ' + s.height
export const pixelsOf = ({ width, height }: Size): Size => ({ width, height })
export const modelTitle = (model: SuperModel) => (model === 'detail' ? 'Real-ESRGAN' : 'QuickSRNet')
export function detailStrength(model: SuperModel, pass: number, preserve: boolean) {
  if (!Number.isInteger(pass) || pass < 0 || pass > 2) throw Error('超分轮次无效')
  const stages = preserve
    ? model === 'detail'
      ? [35, 22, 12]
      : [22, 15, 10]
    : model === 'detail'
      ? [60, 35, 20]
      : [35, 25, 15]
  return stages[pass]
}

export function recommendedSize(
  base: Workflow['resolution'],
  device: Device | undefined,
  compact: boolean,
  frame?: Size,
): Workflow['resolution'] {
  if (base <= 768) return base
  if (compact) return 768
  if (
    base === 1024 &&
    device &&
    (device.vramGiB ?? 0) >= 15 &&
    device.ramGiB >= 28 &&
    device.availableGiB >= 9 &&
    (!frame || area(frame) > 1280 * 1024)
  )
    return 1280
  return base
}

// Keep the same frame across 1024/1280/1536 comparisons. A large photo should
// spend the sampling budget on the subject, not mostly on irrelevant context.
// For tiny repairs and small photos retain the validated 0.7 neighbourhood.
export function generationBox(mask: Mask, task: RegionTask | undefined, photo?: Size): Box {
  const normal = focusBox(mask.alpha, mask, task)
  if (!photo || area(photo) < 2500000 || area(patchBounds(normal, photo)) <= 1024 ** 2) return normal
  const { x, y, r, b } = maskBounds(mask.alpha, mask)
  const subjectW = r - x,
    subjectH = b - y
  const margin = task === 'replace' ? 1.58 : task === 'remove' ? 1.32 : 1.44
  const minimum = Math.max(96, Math.min(mask.width, mask.height) * (task === 'replace' ? 0.22 : 0.14))
  const width = Math.min(
    Math.round(normal.w * mask.width),
    Math.ceil(Math.max(subjectW * margin, (subjectH * margin) / 2.2, minimum)),
  )
  const height = Math.min(
    Math.round(normal.h * mask.height),
    Math.ceil(Math.max(subjectH * margin, (subjectW * margin) / 2.2, minimum)),
  )
  return {
    x: limit(Math.round((x + r - width) / 2), 0, mask.width - width) / mask.width,
    y: limit(Math.round((y + b - height) / 2), 0, mask.height - height) / mask.height,
    w: width / mask.width,
    h: height / mask.height,
  }
}

export function generatedTarget(
  frame: Size | undefined,
  box: Box,
  placement?: Placement,
  material?: Size,
): Size | undefined {
  if (!frame) return
  if (placement && material) {
    const width = Math.max(1, Math.round(frame.width * placement.size))
    return { width, height: Math.max(1, Math.round((width * material.height) / material.width)) }
  }
  return pixelsOf(patchBounds(box, frame))
}

export type SourcePlan = {
  width: number
  height: number
  original: boolean
  constrained: boolean
  reused?: boolean
}
type SampleKey = { source: object; photo: string; edit: object; box: Box }
// Cache only the sampled first frame. Guides, appearance references and
// prompts are independent and must be rebuilt for every new request.
export function createSampleCache() {
  type Entry = { photo: string; edit: object; box: Box; frame: Frame }
  let samples = new WeakMap<object, Entry>()
  return {
    clear() {
      samples = new WeakMap()
    },
    put({ source, photo, edit, box }: SampleKey, frame: Frame) {
      if (area(frame) > 2400000 || frame.rgba.byteLength !== area(frame) * 4)
        throw Error('取样像素超出缓存上限')
      samples = new WeakMap([[source, { photo, edit, box: { ...box }, frame }]])
    },
    get({ source, photo, edit, box }: SampleKey, size: Size) {
      const entry = samples.get(source)
      if (!entry || entry.photo !== photo || entry.edit !== edit) return
      const { box: b, frame } = entry
      if (b.x !== box.x || b.y !== box.y || b.w !== box.w || b.h !== box.h) return
      if (
        frame.width !== size.width ||
        frame.height !== size.height ||
        frame.rgba.byteLength !== area(size) * 4
      )
        return
      return frame
    },
  }
}
export function samplingSource(
  preview: Size,
  crop: Box | null,
  region: Box,
  inference: Size,
  frame: Size,
  uncropped: Size,
  hardware: Device | undefined,
  compact: boolean,
): SourcePlan {
  const view = crop ?? entire
  const width = Math.max(1, Math.round(preview.width * view.w * region.w))
  const height = Math.max(1, Math.round(preview.height * view.h * region.h))
  const desired = generatedTarget(frame, region)!
  // Loading a complete RAW makes sense only if more source samples would
  // actually reach the encoder. Always budget against the UNCROPPED RAW.
  const useful =
    Math.min(inference.width, desired.width) > width * 1.06 ||
    Math.min(inference.height, desired.height) > height * 1.06
  const capacity =
    !hardware || hardware.availableGiB < 4
      ? 0
      : compact || hardware.ramGiB < 24 || hardware.availableGiB < 7
        ? 12000000
        : hardware.availableGiB < 11
          ? 32000000
          : 48000000
  const original = useful && canComposite(uncropped) && area(uncropped) <= capacity
  return { ...(original ? desired : { width, height }), original, constrained: !original && useful }
}

function fit(frame: Size, max: Size, budget: number, edge = 10240): Size {
  const scale = Math.min(
    1,
    max.width / frame.width,
    max.height / frame.height,
    edge / Math.max(frame.width, frame.height),
    Math.sqrt(budget / area(frame)),
  )
  return {
    width: Math.max(1, Math.floor(frame.width * scale)),
    height: Math.max(1, Math.floor(frame.height * scale)),
  }
}
export function upscalePlan(
  input: Size,
  target: Size | undefined,
  hardware?: Device,
  compact = false,
): UpscalePlan | undefined {
  if (
    !target ||
    ![input.width, input.height, target.width, target.height].every((n) => Number.isSafeInteger(n) && n > 0)
  )
    return
  if (area(input) > 2400000 || Math.max(input.width, input.height) > 2048) return
  // Rounding to a 32-pixel latent grid is not a reason to run a neural net.
  if (Math.min(target.width / input.width, target.height / input.height) <= 1.08) return
  const steps = [pixelsOf(input)]
  const roomy =
    hardware &&
    !compact &&
    (hardware.vramGiB ?? 0) >= 11.5 &&
    hardware.ramGiB >= 28 &&
    hardware.availableGiB >= 7
  const balanced =
    hardware &&
    !compact &&
    (hardware.vramGiB ?? 0) >= 9.5 &&
    hardware.ramGiB >= 20 &&
    hardware.availableGiB >= 5
  const budget = roomy ? 48000000 : balanced ? 16777216 : 9600000
  const maximum = roomy ? 3 : balanced ? 2 : 1
  const available = (passes: number) => ({
    width: input.width * 2 ** passes,
    height: input.height * 2 ** passes,
  })
  const capped = fit(target, available(maximum), budget)
  let passes = 1
  while (
    passes < maximum &&
    Math.min(capped.width / input.width, capped.height / input.height) / 2 ** passes > 1.09
  )
    passes++
  const result = fit(target, available(passes), budget)
  // Fit each successive pass to the camera's target, so a 45 MP result
  // never creates (or transfers) a 100 MP intermediate.
  for (let i = 1; i < passes; i++) {
    const step = 2 ** (passes - i)
    steps.push({ width: Math.ceil(result.width / step), height: Math.ceil(result.height / step) })
  }
  return { steps, target, result, limited: result.width < target.width || result.height < target.height }
}

type Span = { start: number; length: number; origin: number; input: number }
export type DetailTile = { x: Span; y: Span }
function split(n: number, step: number): Span[] {
  const length = Math.floor(1100 / step) * step
  const result: Span[] = []
  let start = 0
  while (start < n) {
    const end = n - start <= length + step ? n : start + length
    const origin = Math.max(0, start - step)
    result.push({ start, length: end - start, origin, input: Math.min(n, end + step) - origin })
    start = end
  }
  return result
}

// The local ONNX kernels have 128px tiles and a context of 34 or 13
// pixels on each side. Align outer tiles to their 60/102px inner stride,
// retaining one complete extra stride around every artificial border.
export function detailTiles(input: Size, model: SuperModel): DetailTile[] {
  if (
    ![input.width, input.height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 5120) ||
    area(input) > 12020000
  )
    throw Error('超分输入超出分块预算')
  const step = model === 'detail' ? 60 : 102
  const horizontal = split(input.width, step),
    vertical = split(input.height, step)
  return vertical.flatMap((y) => horizontal.map((x) => ({ x, y })))
}

export function transparentCorner({ x, y }: DetailTile) {
  // The backend uses a different interpolation base for transparent input.
  // A single transparent sample outside the network's receptive field ensures
  // that fully opaque tiles use the same base as the rest of the cutout.
  if (x.start - x.origin > 34 || y.start - y.origin > 34) return { x: 0, y: 0 }
  if (x.input - x.length > 34 || y.input - y.length > 34) return { x: x.input - 1, y: y.input - 1 }
}

// Limit opacity with the original native cell. SR can propose texture and
// colour, but it cannot fill a transparent hole or turn a cutout opaque.
export function protectAlpha(
  pixels: Uint8ClampedArray,
  width: number,
  y0: number,
  fullHeight: number,
  source: Size,
  alpha: Uint8Array,
) {
  if (
    ![width, fullHeight, source.width, source.height].every((n) => Number.isSafeInteger(n) && n > 0) ||
    !Number.isSafeInteger(y0) ||
    alpha.length !== area(source) ||
    pixels.length % (4 * width) !== 0 ||
    y0 < 0 ||
    y0 + pixels.length / (4 * width) > fullHeight
  )
    throw Error('透明度保护范围无效')
  const sx = source.width / width,
    sy = source.height / fullHeight
  for (let i = 3, y = y0; i < pixels.length; y++) {
    const row = Math.min(source.height - 1, Math.floor((y + 0.5) * sy)) * source.width
    for (let x = 0; x < width; x++, i += 4) {
      const limit = alpha[row + Math.min(source.width - 1, Math.floor((x + 0.5) * sx))]
      pixels[i] = Math.min(pixels[i], limit)
      if (!pixels[i]) pixels[i - 3] = pixels[i - 2] = pixels[i - 1] = 0
    }
  }
}
