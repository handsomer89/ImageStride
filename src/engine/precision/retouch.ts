import type { Edit } from '../../core/model.ts'
import { applyGarment, hasGarment } from '../garment/index.ts'
import { defaults, portrait } from '../imaging.ts'
import { retouchRegion } from '../masks/localRetouch.ts'
import { unpack } from '../masks/raster.ts'
import { feather, hasLocalRetouch, hasRegion, hasTone, regionWeights, retouchMask } from '../masks/semantic.ts'
import { applyComplexion } from '../portrait/complexion.ts'
import { repairFor, retouchSkin, type RepairPatch } from '../portrait/repair.ts'
import { valuesFor } from '../portrait/settings.ts'
import { faceBounds } from '../portrait/skin.ts'
import { jawFrame } from '../portrait/skinFinish/jaw.ts'
import { portraitDefaults, skinKeys, type Point, type PortraitValues } from '../portrait/types.ts'
import { semanticTone } from './color.ts'
import { code, level } from './retouchSurface.ts'
import type { LinearSurface, Rgb16 } from './surface.ts'

const activeSkin = (v: Partial<PortraitValues>) => skinKeys.some(k => k !== 'textureKeep' && v[k])
function basicSkin({ values, individuals }: Edit) {
  return !!(values.smooth || values.even || values.brighten || individuals.length)
}

export function needsSkin(edit: Edit) {
  const p = edit.portrait
  return basicSkin(edit) || !!edit.complexion?.patches.length ||
    !!(p && (activeSkin(p.values) || Object.values(p.people).some(activeSkin)))
}

type Size = Pick<Rgb16, 'width' | 'height'>
type Surface = Rgb16 & Pick<LinearSurface, 'domain'>
type Face = { points: Point[]; params: PortraitValues }
type Area = { left: number; top: number; right: number; bottom: number }
type Group = Area & { ids: number[] }

function extend(a: Area, b: Area) {
  a.left = Math.min(a.left, b.left)
  a.top = Math.min(a.top, b.top)
  a.right = Math.max(a.right, b.right)
  a.bottom = Math.max(a.bottom, b.bottom)
}

// Preserve the legacy order (classic, learned, colour) across intersecting
// faces. Distant people can use independent, much smaller FP32 crops.
function groups(image: Size, { portrait: p, repair }: Edit) {
  const faces = p?.landmarks.faces.map((points, face) => ({ points, params: valuesFor(p, { face }) })) ?? []
  const { width, height } = image
  const result: Group[] = []
  for (const [id, face] of faces.entries()) {
    const { params, points } = face
    if (!activeSkin(params)) continue
    const box: Group = { left: width, top: height, right: 0, bottom: 0, ids: [id] }
    const bounds = faceBounds(image, points)
    if (bounds) {
      const { left, top, w, h } = bounds
      extend(box, { left, top, right: left + w, bottom: top + h })
      if (params.neckLines || params.jawContour || params.doubleChin) {
        const jaw = jawFrame(image, bounds, points, faces)
        if (jaw) extend(box, jaw)
      }
    }
    if (repair && repairFor(repair, id).mode !== 'classic' && (params.acne || params.spots)) {
      for (const patch of repair.patches) {
        if (patch.face === id) extend(box, patchBounds(image, patch))
      }
    }
    if (box.left >= box.right || box.top >= box.bottom) continue
    // Allow bilinear taps and the two neighbour checks on a tilted neck.
    box.left = Math.max(0, box.left - 4)
    box.top = Math.max(0, box.top - 4)
    box.right = Math.min(width, box.right + 4)
    box.bottom = Math.min(height, box.bottom + 4)
    for (let i = 0; i < result.length;) {
      const other = result[i]
      if (box.left >= other.right || box.right <= other.left || box.top >= other.bottom || box.bottom <= other.top) {
        i++
        continue
      }
      extend(box, other)
      box.ids.push(...other.ids)
      result.splice(i, 1)
      i = 0
    }
    result.push(box)
  }
  return { faces, boxes: result }
}

// A partial face has different local statistics and different exclusions.
// Read each intersecting group in full, in the original oriented coordinates.
export function skinWindow(image: Size, edit: Edit, area: Area) {
  if (!edit.portrait) return area
  const bounds = { ...area }
  for (const box of groups(image, edit).boxes) {
    if (box.left < area.right && box.right > area.left && box.top < area.bottom && box.bottom > area.top)
      extend(bounds, box)
  }
  return bounds
}

function patchBounds({ width, height }: Size, p: RepairPatch): Area {
  const left = Math.max(0, Math.round(p.x * width)), top = Math.max(0, Math.round(p.y * height))
  const right = Math.min(width, left + Math.round(p.w * width))
  const bottom = Math.min(height, top + Math.round(p.h * height))
  return { left, top, right, bottom }
}

function faceCrop(image: Surface, faces: Face[], repair: Edit['repair'], box: Group) {
  const { left, top, right, bottom, ids } = box
  const domain = image.domain ?? { x: 0, y: 0, width: image.width, height: image.height }
  if (left < domain.x || top < domain.y || right > domain.x + image.width || bottom > domain.y + image.height) return
  const width = right - left, height = bottom - top
  const start = (top - domain.y) * image.width + left - domain.x
  // Two short-lived RGBA float crops. Never allocate them for the full
  // 96 MP frame. The caller falls back explicitly on resource pressure.
  if (width * height * 32 > 768 * 1024 ** 2) throw Error('可用内存不足')
  const data = new Float32Array(width * height * 4)
  for (let y = top, i = 0; y < bottom; y++) {
    for (let x = left, p = (start + (y - top) * image.width) * 3; x < right; x++, p += 3, i += 4) {
      data[i] = level(image.data[p])
      data[i + 1] = level(image.data[p + 1])
      data[i + 2] = level(image.data[p + 2])
      data[i + 3] = 255
    }
  }
  // Keep unadjusted neighbours for the original exclusion polygons.
  const local = faces.map((face, id) => ({
    params: ids.includes(id) ? face.params : portraitDefaults,
    points: face.points.map(p => p && {
      ...p, x: (p.x * domain.width - left) / width, y: (p.y * domain.height - top) / height,
    }),
  }))
  const patches = repair?.patches.filter(p => ids.includes(p.face)).map(p => {
    const a = patchBounds(domain, p)
    return { ...p, x: (a.left - left) / width, y: (a.top - top) / height,
      w: (a.right - a.left) / width, h: (a.bottom - a.top) / height }
  })
  const output = retouchSkin({ data, width, height }, local, repair && patches ? { ...repair, patches } : undefined)
  if (output.data === data) return
  for (let y = top, i = 0; y < bottom; y++) {
    for (let x = left, p = (start + (y - top) * image.width) * 3; x < right; x++, p += 3, i += 4) {
      if (output.data[i] === data[i] && output.data[i + 1] === data[i + 1] && output.data[i + 2] === data[i + 2]) continue
      image.data[p] = code(output.data[i])
      image.data[p + 1] = code(output.data[i + 1])
      image.data[p + 2] = code(output.data[i + 2])
    }
  }
}

// Operates on the oriented, profiled display RGB16 working surface. The
// learned maps are existing low-resolution signed corrections, never the
// source of the colour or texture of the entire photograph.
export function skin16(image: Surface, edit: Edit) {
  if (edit.portrait) {
    const { faces, boxes } = groups(image.domain ?? image, edit)
    for (const box of boxes) faceCrop(image, faces, edit.repair, box)
  }
  if (edit.complexion) applyComplexion(image, edit.complexion)
  if (basicSkin(edit)) portrait(image, image.data, { ...defaults, ...edit.values }, edit.individuals, image.domain)
}

export function needsFabric(edit: Edit) {
  return hasGarment(edit.garment) ||
    !!edit.semantic?.layers.some(l => hasRegion(l) && (hasLocalRetouch(l, 2) || hasLocalRetouch(l, 4)))
}

// When texture is present, run every semantic layer in edit order. A later
// body pass must see the actual tones left by an earlier painted layer.
export function fabric16(image: Rgb16, edit: Edit) {
  const { semantic, garment } = edit
  const { data, width, height } = image
  if (semantic) {
    const { map, layers } = semantic
    const { w, h } = map
    for (const layer of layers) {
      if (!hasRegion(layer)) continue
      if (hasLocalRetouch(layer, 2) || hasLocalRetouch(layer, 4)) {
        const weights = layer.custom ? unpack(layer.custom) : regionWeights(map, layer.bits)
        const soft = feather(weights, w, h, Math.round(layer.feather * Math.max(w, h) * 0.00032))
        for (const target of [2, 4] as const) {
          if (!hasLocalRetouch(layer, target)) continue
          retouchRegion(image, layer, target, retouchMask(map, layer, target, weights, soft), w, h)
        }
      }
      if (!hasTone(layer)) continue
      const tone = semanticTone(map, layer, width, height)
      const pixel = new Float32Array(3)
      for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i += 3) {
          pixel[0] = level(data[i])
          pixel[1] = level(data[i + 1])
          pixel[2] = level(data[i + 2])
          tone(pixel, 0, x, y)
          data[i] = code(pixel[0])
          data[i + 1] = code(pixel[1])
          data[i + 2] = code(pixel[2])
        }
      }
    }
  }
  if (garment) applyGarment(image, garment, false, edit.portrait?.landmarks)
}
