import type { Edit } from '../../core/model.ts'
import { validProfile } from '../develop/profile.ts'
import { hasMicro, hasNoise } from '../develop/settings.ts'
import { validFinish } from '../finishing/settings.ts'
import { hasGarment } from '../garment/settings.ts'
import { defaults } from '../imaging.ts'
import { hasLighting } from '../lighting/settings.ts'
import { warpField } from '../liquify.ts'
import { validLut } from '../lut.ts'
import { hasLocalRetouch, hasRegion } from '../masks/semantic.ts'
import { hasPortrait } from '../portrait/settings.ts'
import { colorPipeline } from './color.ts'
import { precisionFinish } from './finish.ts'
import { inputSteps, outputGeometry, outputRows } from './geometry.ts'
import { checkSurface, type LinearSurface, type Rgb16 } from './surface.ts'

// Explicitly list bookkeeping alongside effects. A new edit field needs an
// operator or a fallback decision before it can enter either backend.
const knownFields = new Set<string>([
  'syncedEffects', 'values', 'softExposure', 'manual', 'rotation', 'mirror', 'spots', 'healing',
  'crop', 'face', 'individuals', 'warps', 'mixer', 'manualMixer', 'layers', 'curves', 'manualCurves',
  'local', 'portrait', 'repair', 'complexion', 'garment', 'semantic', 'background', 'lut', 'detail',
  'develop', 'finish', 'lighting', 'lens', 'guard', 'guardPaused',
] satisfies (keyof Edit)[])

// Select the entire renderer before fetching a frame. No step can silently
// skip an effect, down-convert an AI result or approximate a layer.
export function unsupportedEdit(edit: Edit): string | undefined {
  const { values: a, develop: d } = edit
  if (Object.keys(edit).some(key => !knownFields.has(key))) return 'unknown'
  if (Object.entries(a).some(([key, v]) => !Object.hasOwn(defaults, key) || !Number.isFinite(v)))
    return 'adjustments'
  if (d?.neural) return 'neural'
  if (d && (hasNoise(d) || hasMicro(d) || d.blotches)) return 'develop'
  if (d?.profile && !validProfile(d.profile)) return 'profile'
  if (a.smooth || a.even || a.brighten || edit.individuals.length) return 'skin'
  if (edit.portrait && hasPortrait(edit.portrait)) return 'portrait'
  if (edit.repair) return 'repair'
  if (edit.complexion) return 'complexion'
  if (edit.lut?.enabled && !validLut(edit.lut)) return 'lut'
  if (edit.semantic?.layers.some(l => hasRegion(l) && (hasLocalRetouch(l, 2) || hasLocalRetouch(l, 4))))
    return 'retouch'
  if (hasGarment(edit.garment)) return 'garment'
  if (edit.background) return 'background'
  if (hasLighting(edit.lighting)) return 'lighting'
  if (edit.lens?.enabled && edit.lens.strength) return 'lens'
  if (edit.guard?.enabled && edit.guard.strength && edit.warps.length) return 'guard'
  if (edit.spots.length || edit.healing?.length) return 'healing'
  if (edit.finish !== undefined && !validFinish(edit.finish)) return 'finish'
  if (edit.detail) return 'detail'
  if (edit.layers?.length) return 'layers'
}

// Manual strokes are defined after grading. A long drag can cross the whole
// image, so keep one temporary RGB16 source only for this operation.
function warpTile(source: Rgb16, trace: NonNullable<ReturnType<typeof warpField>>, tile: Float32Array) {
  const { data, width, height } = source
  return (start: number, end: number) => {
    const first = start * width * 3
    for (let i = 0; i < (end - start) * width * 3; i++) tile[i] = data[first + i] / 257
    trace(start, end, (pixel, sx, sy) => {
      const x = Math.min(width - 1, Math.max(0, sx)), y = Math.min(height - 1, Math.max(0, sy))
      const ix = Math.floor(x), iy = Math.floor(y)
      const u = x - ix, v = y - iy
      const left = (iy * width + ix) * 3, right = ix + 1 < width ? left + 3 : left
      const row = iy + 1 < height ? width * 3 : 0
      for (let c = 0; c < 3; c++) {
        const a = left + c, b = right + c
        const top = data[a] + u * (data[b] - data[a])
        const bottom = data[a + row] + u * (data[b + row] - data[a + row])
        tile[3 * pixel - first + c] = (top + v * (bottom - top)) / 257
      }
    })
  }
}

export function renderCpu(input: LinearSurface, edit: Edit, maxEdge: number, tileRows = 64): Rgb16 {
  checkSurface(input)
  const reason = unsupportedEdit(edit)
  if (reason) throw Error('Unsupported precision operation: ' + reason)
  if (!Number.isSafeInteger(tileRows) || tileRows < 1) throw RangeError('Invalid tile height')
  const geometry = outputGeometry(input, edit, maxEdge)
  const { width, height, fullWidth, fullHeight } = geometry
  const { start, step, row } = inputSteps(input, edit)
  const color = colorPipeline(input, edit, fullWidth, fullHeight)
  const stride = fullWidth * 3
  // At most 8 MiB of floating-point tile storage, even for a wide panorama.
  const rows = Math.min(tileRows, fullHeight, Math.floor((8 * 1024 * 1024) / (4 * stride)))
  const tile = new Float32Array(rows * stride)
  const trace = warpField(fullWidth, fullHeight, edit.warps)
  const cache = trace && new Uint16Array(fullHeight * stride)
  const image = { width, height, data: new Uint16Array(width * height * 3) }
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
  for (let top = first; top < stop; top += rows) {
    const end = Math.min(top + rows, stop)
    for (let y = top; y < end; y++) {
      const offset = (y - top) * stride
      let src = start + y * row + left * step
      for (let x = left; x < right; x++, src += step) color(src, tile, offset + x * 3, x, y)
      if (cache) {
        for (let i = 0; i < stride; i++) cache[y * stride + i] = Math.round(tile[offset + i] * 257)
      } else emit(offset, y)
    }
  }
  if (trace && cache) {
    const warp = warpTile({ width: fullWidth, height: fullHeight, data: cache }, trace, tile)
    for (let top = 0; top < fullHeight; top += rows) {
      const end = Math.min(top + rows, fullHeight)
      warp(top, end)
      for (let y = top; y < end; y++) emit((y - top) * stride, y)
    }
  }
  return image
}
