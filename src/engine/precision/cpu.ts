import { sameEdit } from '../../core/equality.ts'
import { blank, type Edit } from '../../core/model.ts'
import { validProfile } from '../develop/profile.ts'
import { replaySpot } from '../healing/spot.ts'
import { validHealing } from '../healing/stroke.ts'
import { replayStroke } from '../healing/replay.ts'
import { hasFinish, validFinish } from '../finishing/settings.ts'
import type { Raster } from '../masks/raster.ts'
import { hasGarment } from '../garment/settings.ts'
import { defaults } from '../imaging.ts'
import { validLayer } from './composite.ts'
import { needsSkin, skin16, needsFabric, fabric16 } from './retouch.ts'
import { applyScene, hasScene, unsupportedScene } from './scene.ts'
import { developPrecision } from './noise.ts'
import { validLut } from '../lut.ts'
import { hasPortrait } from '../portrait/settings.ts'
import { skinParams, warpBaseKey } from '../portrait/warpBase.ts'
import { colorPipeline } from './color.ts'
import { precisionFinish } from './finish.ts'
import { inputSteps, outputGeometry, outputRows } from './geometry.ts'
import { needsShoulder, checkSurface, type LinearSurface, type Rgb16 } from './surface.ts'
import { prepareWarp, supportsGuard, supportsPortrait } from './warp.ts'
import { appendedWarpRows, type Warp } from '../liquify.ts'
import { manualLiquifyPreview } from '../liquifyPreview.ts'

// Explicitly list bookkeeping alongside effects. A new edit field needs an
// operator or a fallback decision before it can enter either backend.
const knownFields = new Set<string>([
  'syncedEffects', 'values', 'softExposure', 'manual', 'rotation', 'mirror', 'spots', 'healing',
  'crop', 'face', 'individuals', 'warps', 'mixer', 'manualMixer', 'layers', 'curves', 'manualCurves',
  'local', 'portrait', 'repair', 'complexion', 'garment', 'semantic', 'background', 'lut', 'detail',
  'develop', 'finish', 'lighting', 'lens', 'guard', 'guardPaused',
] satisfies (keyof Edit)[])

function invalidMask(map: Raster, custom?: Raster) {
  return map?.planes !== 2 || !!(custom && (custom.planes !== 1 || custom.w !== map.w || custom.h !== map.h))
}

// Select the entire renderer before fetching a frame. No step can silently
// skip an effect, down-convert an AI result or approximate a layer.
export function unsupportedEdit(edit: Edit, external = true): string | undefined {
  const { values: a, develop: d } = edit
  if (Object.keys(edit).some(key => !knownFields.has(key))) return 'unknown'
  if (Object.entries(a).some(([key, v]) => !Object.hasOwn(defaults, key) || !Number.isFinite(v)))
    return 'adjustments'
  if (!external && d?.neural) return 'neural'
  if (d?.profile && !validProfile(d.profile)) return 'profile'
  if (edit.portrait && !supportsPortrait(edit.portrait)) return 'portrait'
  if (edit.repair && (!Array.isArray(edit.repair.patches) ||
    edit.repair.patches.some(p => p.map?.planes !== 6 || !edit.portrait?.landmarks.faces[p.face]))) return 'repair'
  if (edit.complexion && (!Array.isArray(edit.complexion.patches) ||
    edit.complexion.patches.some(p => p.map?.planes !== 3))) return 'complexion'
  if (edit.lut?.enabled && !validLut(edit.lut)) return 'lut'
  const { garment, semantic } = edit
  if (semantic && (invalidMask(semantic.map) || !Array.isArray(semantic.layers) ||
    semantic.layers.some(layer => invalidMask(semantic.map, layer.custom)))) return 'retouch'
  if (garment && hasGarment(garment) && invalidMask(garment.map, garment.custom)) return 'garment'
  const scene = unsupportedScene(edit)
  if (scene) return scene
  if (edit.guard?.enabled && edit.guard.strength &&
    (edit.warps.length || (edit.portrait && hasPortrait(edit.portrait))) && !supportsGuard(edit.guard)) return 'guard'
  if (edit.spots.some(s => ![s.x, s.y, s.r].every(Number.isFinite) || s.r <= 0 || s.r > 1) ||
    (edit.healing?.length && !validHealing(edit.healing))) return 'healing'
  if (edit.finish !== undefined && !validFinish(edit.finish)) return 'finish'
  if (edit.detail) return 'detail'
  if (edit.layers?.length && (!external || !edit.layers.every(validLayer))) return 'layers'
}

// Only a preview worker owns these slots. Source identity includes the RAW
// variant, scale, AI and classic noise result. No export caches a full frame.
export type SkinCache = { last?: { source: WeakRef<LinearSurface>; params: unknown[]; result: LinearSurface } }
const slotBytes = 40 * 1024 * 1024
// The private preview worker consumes the returned image before the next
// request. Both these RGB16 frames count against its existing effect budget.
export type ManualWarpCache = { limit: number; entry?: {
  source: WeakRef<LinearSurface>
  params: Edit
  base: Uint16Array
  image: Rgb16
  warps: Warp[]
} }

export function renderCpu(input: LinearSurface, edit: Edit, maxEdge: number, tileRows = 64, skin?: SkinCache, manual?: ManualWarpCache): Rgb16 {
  checkSurface(input)
  const reason = unsupportedEdit(edit, false)
  if (reason) throw Error('Unsupported precision operation: ' + reason)
  if (!Number.isSafeInteger(tileRows) || tileRows < 1) throw RangeError('Invalid tile height')
  const geometry = outputGeometry(input, edit, maxEdge)
  const { width, height, fullWidth, fullHeight } = geometry
  const source = developPrecision(input, edit.develop)
  input = source
  const fabric = needsFabric(edit), scene = hasScene(edit)
  const healing = !!(edit.spots.length || edit.healing?.length)
  const prepare = prepareWarp(fullWidth, fullHeight, edit)
  const retouch = needsSkin(edit)
  // A single portrait pass reads the graded plate and writes only to the tile.
  // The combined portrait/manual path and scene operators can overwrite it.
  const baseKey = skin && prepare && !edit.warps.length && !scene && !fabric && !healing &&
    source.data.byteLength <= slotBytes ? ['warp', retouch, warpBaseKey(edit)] : undefined
  // Reuse only a complete, unscaled, manually warped preview. The
  // classified source and every other edit field must match exactly.
  const manualParams = manual && prepare && !retouch && !scene && !fabric &&
    !edit.crop && maxEdge === 0 && 2 * source.data.byteLength <= manual.limit &&
    manualLiquifyPreview(edit) ? { ...edit, warps: [] } : undefined
  const lastWarp = manualParams && manual?.entry?.source.deref() === source &&
    sameEdit(manual.entry.params, manualParams) ? manual.entry : undefined
  if (manual) manual.entry = undefined
  const base = lastWarp?.base ?? (baseKey && skin?.last?.source.deref() === source && sameEdit(skin.last.params, baseKey)
    ? skin.last.result.data : undefined)
  // The face operators run after development and before the global grade.
  // Preserve the RAW shoulder's upstream EV and WB without applying them
  // a second time after portrait retouch. Orientation is baked in once.
  let grade = fabric ? { ...edit, semantic: undefined } : edit
  if (!base && !retouch && skin) skin.last = undefined
  if (!base && retouch) {
    const protectedRaw = needsShoulder(input)
    // WB and EV affect skin upstream only on protected RAW. All local
    // masks, grading, warps and repairs after this stage still run in order.
    const { smooth, even, brighten, temp, tint, exposure } = edit.values
    const params = [edit.rotation, edit.mirror, edit.develop, skin && skinParams(edit.portrait), edit.individuals,
      edit.repair, edit.complexion, smooth, even, brighten,
      ...(protectedRaw ? [temp, tint, edit.softExposure ? 0 : exposure] : [])]
    const last = skin?.last
    if (last && last.source.deref() === input && sameEdit(last.params, params)) {
      input = last.result
    } else {
      if (skin) skin.last = undefined
      const { start, step, row } = inputSteps(input, edit)
      const values = protectedRaw && !edit.softExposure ? edit.values : { ...edit.values, exposure: 0 }
      const read = colorPipeline(input, {
        ...blank(), develop: edit.develop, softExposure: false,
        values: { ...defaults, ...(protectedRaw && { temp: values.temp, tint: values.tint, exposure: values.exposure }) },
      }, fullWidth, fullHeight)
      const data = new Uint16Array(input.data.length), pixel = new Float32Array(3)
      for (let y = 0, j = 0; y < fullHeight; y++) {
        for (let x = 0, i = start + y * row; x < fullWidth; x++, i += step) {
          read(i, pixel, 0, x, y)
          for (let c = 0; c < 3; c++) data[j++] = Math.round(pixel[c] * 257)
        }
      }
      input = { width: fullWidth, height: fullHeight, transfer: 'srgb', scale: 1, data }
      skin16(input, edit)
      if (skin && !baseKey && input.data.byteLength <= slotBytes)
        skin.last = { source: new WeakRef(source), params, result: input }
    }
    grade = { ...grade, develop: undefined, rotation: 0, mirror: false,
      values: protectedRaw ? { ...edit.values, temp: 0, tint: 0,
        exposure: edit.softExposure ? edit.values.exposure : 0 } : edit.values }
  }
  const { start, step, row } = inputSteps(input, grade)
  // Only a full contiguous output with no later passes can skip the tile
  // compositor. For small previews the 65536-entry setup may cost more.
  const direct = width * height >= 1024 ** 2 && !retouch && !prepare && !scene && !fabric && !healing &&
    !hasFinish(edit.finish) && !grade.rotation && !grade.mirror && !geometry.left && !geometry.top &&
    geometry.stepX === 1 && geometry.stepY === 1 && width === fullWidth && height === fullHeight
  const { x: ox, y: oy, width: gradeWidth, height: gradeHeight } = input.domain ??
    { x: 0, y: 0, width: fullWidth, height: fullHeight }
  const color = base ? undefined : colorPipeline(input, grade, gradeWidth, gradeHeight, direct)
  if (color instanceof Uint16Array) return { width, height, data: color }
  const stride = fullWidth * 3
  // At most 8 MiB of floating-point tile storage, even for a wide panorama.
  const rows = Math.min(tileRows, fullHeight, Math.floor((8 * 1024 * 1024) / (4 * stride)))
  const tile = new Float32Array(rows * stride)
  const cache = base ?? (prepare || scene || fabric || healing ? new Uint16Array(fullHeight * stride) : undefined)
  const dirty = lastWarp && appendedWarpRows(fullWidth, fullHeight, lastWarp.warps, edit.warps, rows)
  const image = dirty ? lastWarp!.image : { width, height, data: new Uint16Array(width * height * 3) }
  const output = outputRows(geometry, image)
  const finish = precisionFinish(edit)
  // Grain advances in full-image scan order. Warps can source arbitrary
  // pixels. Otherwise only the actual crop footprint needs developing.
  const entire = !!cache || !!edit.values.grain
  const cropLeft = Math.floor(geometry.left)
  const cropRight = Math.min(fullWidth, Math.ceil(geometry.left + geometry.stepX * width))
  const left = entire ? 0 : cropLeft
  const right = entire ? fullWidth : cropRight
  const cropTop = Math.floor(geometry.top)
  const cropBottom = Math.min(fullHeight, Math.ceil(geometry.top + geometry.stepY * height))
  const first = entire ? 0 : cropTop
  const stop = entire ? fullHeight : cropBottom
  // Finish the actual warped RGB values, before area reduction. Empty
  // margins still participate in the full-image grain/warp passes above.
  function emit(offset: number, y: number) {
    if (y < cropTop || y >= cropBottom) return
    if (finish) finish(tile, offset + 3 * cropLeft, offset + 3 * cropRight)
    output(tile, offset, y)
  }
  for (let top = first; color && top < stop; top += rows) {
    const end = Math.min(top + rows, stop)
    for (let y = top; y < end; y++) {
      const offset = (y - top) * stride
      let src = start + y * row + left * step
      for (let x = left; x < right; x++, src += step) color(src, tile, offset + x * 3, x + ox, y + oy)
      if (cache) {
        for (let i = 0; i < stride; i++) cache[y * stride + i] = Math.round(tile[offset + i] * 257)
      } else emit(offset, y)
    }
  }
  if (!cache) return image
  const oriented = { width: fullWidth, height: fullHeight, data: cache }
  if (skin && baseKey && !base)
    skin.last = { source: new WeakRef(source), params: baseKey, result: { ...oriented, scale: 1, transfer: 'srgb' } }
  if (fabric) fabric16(oriented, edit)
  if (scene) applyScene(oriented, edit)
  const warp = prepare?.(cache, tile)
  // Only combined healing + warp needs the complete, displaced source.
  // A later clone may read a pixel from anywhere in that image.
  if (healing) {
    if (warp) {
      const displaced = new Uint16Array(cache.length)
      for (let top = 0; top < fullHeight; top += rows) {
        const end = Math.min(top + rows, fullHeight)
        warp(top, end)
        for (let i = 0; i < (end - top) * stride; i++) displaced[top * stride + i] = Math.round(tile[i] * 257)
      }
      oriented.data = displaced
    }
    for (const spot of edit.spots) replaySpot(oriented, spot)
    for (const stroke of edit.healing ?? []) replayStroke(oriented, stroke)
  }
  const outputBottom = dirty?.[1] ?? cropBottom
  for (let top = dirty?.[0] ?? cropTop; top < outputBottom; top += rows) {
    const end = Math.min(top + rows, outputBottom)
    if (warp && !healing) warp(top, end)
    else for (let i = 0; i < (end - top) * stride; i++) tile[i] = oriented.data[top * stride + i] / 257
    for (let y = top; y < end; y++) emit((y - top) * stride, y)
  }
  if (manual && manualParams) manual.entry = {
    source: new WeakRef(source), params: manualParams, base: cache, image,
    warps: edit.warps.map(stroke => ({ ...stroke })),
  }
  return image
}
