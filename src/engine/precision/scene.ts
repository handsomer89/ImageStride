import type { Edit } from '../../core/model.ts'
import { blurLens16 } from '../depth/bokeh.ts'
import { lensConfig, lensDefaults, validLens } from '../depth/lens.ts'
import { applyLighting16 } from '../lighting/render.ts'
import { hasLighting, lightingConfig, lightingDefaults, validLighting } from '../lighting/settings.ts'
import { applyBackdrop16, backgroundDefaults } from '../masks/backdrop.ts'
import type { Raster } from '../masks/raster.ts'
import { inverseTransfer, toDisplay } from './color.ts'
import type { Rgb16 } from './surface.ts'

// Share the grading transfer tables. Display-domain operations use the
// original 0…255 coordinates, including all fractional channel values.
export type SceneTransfer = { inverse: Float32Array; display: (linear: number) => number }

const backgroundKeys = new Set([...Object.keys(backgroundDefaults), 'quality', 'matte', 'image',
  'imageFit', 'imageX', 'imageY', 'imageScale'])
const lightingKeys = new Set([...Object.keys(lightingDefaults), 'depth', 'matte'])
const lensKeys = new Set([...Object.keys(lensDefaults), 'depth', 'matte', 'plane', 'point', 'paint'])

function validRaster(map?: Raster, planes = 1) {
  return map?.planes === planes && Number.isInteger(map.w) && Number.isInteger(map.h) &&
    map.w > 0 && map.w <= 1600 && map.h > 0 && map.h <= 1600 &&
    typeof map.payload === 'string' && !!map.payload
}

// Inspect only the settings and map descriptors here. Unpacking, including
// validation of compressed masks, stays in the render worker.
export function unsupportedScene({ background: bg, lighting, lens, portrait }: Edit) {
  if (bg && (Object.keys(bg).some(key => !backgroundKeys.has(key)) || !['solid', 'gradient', 'blur', 'image'].includes(bg.mode) ||
    !validRaster(bg.matte) || (bg.mode === 'image' && !validRaster(bg.image, 4)) ||
    ![bg.angle, bg.edge, bg.softness, bg.clean, bg.blur].every(Number.isFinite) ||
    ![bg.color, bg.second].every(c => /^#[a-f0-9]{6}$/i.test(c)))) return 'background'
  if (lighting?.enabled && lighting.strength) {
    if (Object.keys(lighting).some(key => !lightingKeys.has(key)) ||
      !Array.isArray(lighting.lights) || !validLighting(lightingConfig(lighting)) ||
      (lighting.useDepth && !validRaster(lighting.depth))) return 'lighting'
    for (const lamp of lighting.lights) {
      if (!lamp.enabled || !lamp.intensity) continue
      if ((lamp.target === 'subject' || lamp.target === 'background') && !validRaster(lighting.matte))
        return 'lighting'
      if (lamp.target === 'faces' && !portrait?.landmarks?.faces?.length) return 'lighting'
    }
  }
  if (lens?.enabled && lens.strength && (Object.keys(lens).some(key => !lensKeys.has(key)) ||
    !validLens(lensConfig(lens)) || !Number.isFinite(lens.plane) ||
    !validRaster(lens.depth) || (lens.matte && !validRaster(lens.matte)) ||
    (lens.paint && !validRaster(lens.paint)))) return 'lens'
}

export function hasScene({ background, lighting, lens }: Edit) {
  return !!(background || hasLighting(lighting) || (lens?.enabled && lens.strength))
}

// The caller owns a private, fully oriented sRGB16 surface. Each pass
// computes all nonlocal evidence before overwriting any source samples.
// Keep the same ordering as renderPixels, between clothing and deformation.
export function applyScene(image: Rgb16, edit: Edit) {
  const { background, lighting, lens } = edit
  const transfer = { inverse: inverseTransfer(), display: toDisplay }
  if (background) applyBackdrop16(image, background, transfer)
  if (lighting) applyLighting16(image, lighting, transfer, edit.portrait?.landmarks)
  if (lens) blurLens16(image, lens)
}
