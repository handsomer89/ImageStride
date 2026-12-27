import type { Edit } from '../../core/model'
import { lightingNeeds, lightingConfig, type LightingSettings } from '../../engine/lighting/settings'
import { depthFor } from '../../engine/depth/prepare'
import { lensFrom, type LensSettings } from '../../engine/depth/lens'
import { landmarksFor, type Progress } from '../../engine/portrait/learned'
import { keepLandmarks } from '../../engine/portrait/subjects'
import { matteFor } from '../../engine/masks/prepare'
import { method, installed } from '../../platform/models'
import type { MatteQuality } from '../../engine/masks/background'
import { cutoutModel, isMatteQuality } from '../../engine/masks/cutout'

type Source = () => Promise<HTMLCanvasElement>
export const hasDepth = (edit: Edit) =>
  !!(edit.lighting?.depth || edit.lens?.depth || installed('depth-full') || installed('depth'))
export const hasMatte = (edit: Edit) =>
  !!(
    edit.guard ||
    edit.lighting?.matte ||
    edit.background ||
    edit.lens?.matte ||
    edit.semantic ||
    installed('biref') ||
    installed('biref-lite') ||
    installed('matte') ||
    installed('segment')
  )
export function targetQuality(): MatteQuality {
  const id = method('cutout')
  return isMatteQuality(id) ? id : 'matte'
}
async function matteForEdit(image: Source, edit: Edit, gpu: boolean, report: Progress) {
  const prior = edit.lighting?.matte ?? edit.lens?.matte ?? edit.background?.matte ?? edit.guard?.matte
  if (prior) return prior
  const quality = targetQuality()
  report('分离人物与背景')
  return matteFor(
    await image(),
    gpu,
    !installed(cutoutModel(quality)) && edit.semantic ? 'semantic' : quality,
    edit.semantic?.map,
  )
}
export async function lightEdit(
  image: Source,
  base: Edit,
  settings: LightingSettings,
  gpu: boolean,
  report: Progress,
  refresh = false,
): Promise<Edit> {
  const needs = lightingNeeds(settings)
  const lighting = { ...base.lighting, ...lightingConfig(settings) }
  let portrait = base.portrait
  if (needs.faces && !portrait?.landmarks.faces.length) {
    report('定位面部')
    const points = await landmarksFor(await image(), base, gpu)
    if (!points.faces.length) throw Error('未找到可用的面部区域')
    portrait = keepLandmarks(base, points)
  }
  if (needs.depth && !lighting.depth) lighting.depth = base.lens?.depth
  if (needs.depth && (!lighting.depth || refresh)) {
    report('估计场景深度与光照表面')
    lighting.depth = await depthFor(await image(), gpu, refresh)
  }
  if (needs.matte && !lighting.matte) lighting.matte = await matteForEdit(image, base, gpu, report)
  return { ...base, portrait, lighting }
}
export async function lensEdit(
  image: Source,
  base: Edit,
  settings: LensSettings,
  gpu: boolean,
  report: Progress,
  refresh = false,
): Promise<Edit> {
  let depth = base.lens?.depth ?? base.lighting?.depth
  if (!depth || refresh) {
    report('正在计算场景景深')
    depth = await depthFor(await image(), gpu, refresh)
  }
  let matte = base.lens?.matte
  if (settings.protect && !matte) matte = await matteForEdit(image, base, gpu, report)
  return { ...base, lens: lensFrom(settings, depth, matte, base.lens) }
}
