import { groups, sizeOf, type Edit, type Photo } from '../../core/model.ts'
import { curveLut, type Curves } from '../../engine/curves.ts'
import { isLumaIdentity } from '../../engine/luma.ts'
import { developForPhoto, hasDevelop } from '../../engine/develop/settings.ts'
import { hasFinish } from '../../engine/finishing/settings.ts'
import { hasLighting } from '../../engine/lighting/settings.ts'
import { hasLocalAdjustment } from '../../engine/localAdjust.ts'
import { hasLut } from '../../engine/lut.ts'
import { supportsDetail } from '../../engine/masks/detail.ts'
import { colorNames } from '../../engine/mixer.ts'
import { body } from '../../engine/portrait/bodyShape.ts'
import { face } from '../../engine/portrait/faceShape.ts'
import { repairFor } from '../../engine/portrait/repair.ts'
import { hasPortrait, valuesFor } from '../../engine/portrait/settings.ts'
import { pixels } from '../../engine/portrait/shapeGeometry.ts'
import { bodyKeys, shapeKeys, skinKeys, type Point } from '../../engine/portrait/types.ts'
import type { Panel } from './Adjust'
import { hasBlend, hasClothing, hasLens, hasMatte, hasSelection } from './panelMasks.ts'

function hasCurve(curves: Curves) {
  // Match the renderer, including identity curves with intermediate nodes
  // and a master curve cancelled by all three channel curves.
  if (!isLumaIdentity(curves.luma)) return true
  const master = curveLut(curves.rgb)
  return [curves.red, curves.green, curves.blue].some((points) => {
    const channel = points?.length ? curveLut(points) : null
    return master.some((value, index) => (channel ? channel[value] : value) !== index)
  })
}

function faceSpan(row: Point[], width: number, height: number, a: number, b: number) {
  return Math.hypot((row[a]?.x - row[b]?.x) * width, (row[a]?.y - row[b]?.y) * height)
}

function hasRetouch(edit: Edit, width: number, height: number) {
  if (
    groups[4].keys.some((k) => edit.values[k]) ||
    edit.individuals.some((p) => p.size > 0 && (p.smooth || p.brighten || p.even))
  )
    return true
  const tone = edit.complexion
  if (
    tone?.patches.some(
      (p) =>
        p.count > 0 && (tone.people?.[p.face] ?? tone).strength > 0 && p.w > 0 && p.h > 0 && hasBlend(p.map),
    )
  )
    return true
  const portrait = edit.portrait
  if (!portrait || !hasPortrait(portrait)) return false
  const { faces, bodies } = portrait.landmarks
  return (
    faces.some((row, index) => {
      // Resolve legacy linked sides and explicit personal zeroes before testing
      // any key. A stored value may be overridden on every detected person.
      const v = valuesFor(portrait, { face: index })
      if (shapeKeys.some((k) => v[k]) && face(pixels(row, width, height), v)?.fields.length) return true
      if (
        row.length < 468 ||
        !(faceSpan(row, width, height, 234, 454) >= 18) ||
        !(faceSpan(row, width, height, 10, 152) >= 8)
      )
        return false
      if (skinKeys.some((k) => k !== 'textureKeep' && k !== 'acne' && k !== 'spots' && v[k])) return true
      if (!(v.acne || v.spots)) return false
      // Without a patch the renderer falls back to classic repair. An actual
      // neural pass with zero detected marks suppresses that fallback.
      const patch = edit.repair?.patches.find((p) => p.face === index)
      return !patch || repairFor(edit.repair, index).mode !== 'neural' || patch.count > 0
    }) ||
    bodies.some((row, index) => {
      const v = valuesFor(portrait, { body: index })
      return bodyKeys.some((k) => v[k]) && !!body(pixels(row, width, height), v)?.fields.length
    })
  )
}

function hasLight(edit: Edit, width: number, height: number) {
  const lights = edit.lighting
  if (!lights || !hasLighting(lights)) return false
  return lights.lights.some((l) => {
    if (!l.enabled || !l.intensity) return false
    if (l.target === 'faces')
      return edit.portrait?.landmarks.faces.some(
        (row) => faceSpan(row, width, height, 234, 454) >= 3 && faceSpan(row, width, height, 10, 152) >= 3,
      )
    if (l.target === 'full') return true
    return hasMatte(lights.matte, l.target === 'background')
  })
}

// This tracks the current render recipe, never the history of tabs visited.
// No new project state is needed for reset, undo, photo switches or reopening.
export function adjustedPanels(edit: Edit, photo: Photo, desktop = true) {
  const changed = new Set<Panel>()
  const current = edit === photo.edit ? photo : { ...photo, edit }
  const { width, height } = sizeOf(current, false)
  const { values, develop, background } = edit
  if (
    groups.slice(0, 4).some((group) => group.keys.some((k) => values[k])) ||
    hasLut(edit.lut) ||
    (desktop && develop && hasDevelop(developForPhoto(develop, photo)))
  )
    changed.add('调色')
  if (hasRetouch(edit, width, height)) changed.add('人像')
  if (desktop && hasClothing(edit.garment, edit.portrait?.landmarks)) changed.add('衣物')
  if (edit.mixer?.some((m, i) => i < colorNames.length && m && (m.hue || m.sat || m.lum))) changed.add('混色')
  if (edit.curves && hasCurve(edit.curves)) changed.add('曲线')
  if (hasLocalAdjustment(edit.local, width, height) || hasSelection(edit.semantic)) changed.add('局部')
  if (
    desktop &&
    background &&
    (background.mode !== 'blur' || background.blur > 0) &&
    hasMatte(background.matte, true)
  )
    changed.add('背景')
  if (desktop && (hasLight(edit, width, height) || hasLens(edit.lens))) changed.add('光影')
  if (desktop && edit.detail) {
    // Even classic 0% enlargement delivers twice the pixel dimensions.
    const cropped = sizeOf(current)
    if (supportsDetail(cropped.width, cropped.height)) changed.add('调色')
  }
  if (edit.layers?.some((layer) => layer.visible && layer.opacity > 0)) changed.add('图层')
  if (hasFinish(edit.finish)) changed.add('后调色')
  return changed
}
