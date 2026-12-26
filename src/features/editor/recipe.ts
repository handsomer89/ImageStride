import {
  keys,
  copyValues,
  syncEdit,
  sizeOf,
  isManual,
  syncGroup,
  type Edit,
  type Photo,
  type Preset,
} from '../../core/model'
import { keepLandmarks } from '../../engine/portrait/subjects'
import { changePortrait } from '../../engine/portrait/settings'
import { repairFor, setRepair } from '../../engine/portrait/repair'
import { supportedBody, supportedFace } from '../../engine/portrait/shape'
import {
  bodyKeys,
  shapeKeys,
  portraitKeys,
  type Body,
  type Shape,
  type PortraitPatch,
} from '../../engine/portrait/types'
import { prepareRepair, prepareComplexion, landmarksFor, type Progress } from '../../engine/portrait/learned'
import { supportsDetail } from '../../engine/masks/detail'
import type { Raster } from '../../engine/masks/raster'
import { sourceFor } from '../../engine/render'
import { matteFor, separate } from '../../engine/masks/prepare'
import { lightEdit, lensEdit } from './scene'
import { installed } from '../../platform/models'
import { networkCapable } from '../../../desktop/ai/denoise/preview.mjs'

export type Effects = Pick<
  Preset,
  | 'portrait'
  | 'repair'
  | 'complexion'
  | 'semantic'
  | 'background'
  | 'lut'
  | 'detail'
  | 'guard'
  | 'lighting'
  | 'lens'
  | 'develop'
  | 'finish'
> & { append?: boolean; backdropImage?: Raster }
export function withPreset(e: Edit, p: Preset, protect: boolean) {
  const next = copyValues(e, p)
  if (p.mixer) {
    next.mixer = p.mixer
    next.manualMixer = false
  }
  if (p.curves) {
    next.curves = p.curves
    next.manualCurves = false
  }
  const result = protect
    ? syncEdit(
        next,
        e,
        keys.filter((k) => p.values[k] !== undefined),
        true,
        !!p.mixer,
        !!p.curves,
      )
    : next
  if (p.lut && (!protect || !isManual(e, 'lut'))) syncGroup(result, 'lut', p.lut)
  if (p.finish && (!protect || !isManual(e, 'finish'))) syncGroup(result, 'finish', p.finish)
  return result
}
export function needsAnalysis(p: Effects) {
  return !!(
    p.portrait ||
    p.semantic ||
    p.background ||
    p.complexion ||
    p.guard ||
    p.lighting ||
    p.lens ||
    p.develop
  )
}

// Only parameters cross the photo boundary. Masks, repair deltas and landmarks
// always come from this frame. Failure of one model leaves the other groups usable.
export async function prepareEffects(
  photo: Photo,
  base: Edit,
  params: Effects,
  protect: boolean,
  gpu: boolean,
  report: Progress,
  original?: HTMLCanvasElement | null,
) {
  const edit = { ...base }
  const issues = new Set<string>()
  if (params.finish && (!protect || !isManual(base, 'finish'))) syncGroup(edit, 'finish', params.finish)
  let canvas = original
  async function image() {
    return (canvas ??= await sourceFor({ ...photo, edit }, params.repair ? 2560 : 1600))
  }
  async function locate(face = true, body = false) {
    const saved = edit.portrait?.landmarks
    if (saved && (!face || saved.faces.length) && (!body || saved.bodies.length)) return saved
    return landmarksFor(await image(), edit, gpu, face, body)
  }
  if (params.develop && (!protect || !isManual(edit, 'develop'))) {
    const develop = { ...params.develop }
    if (develop.fbdd && (!photo.raw || photo.camera?.bayer === false)) {
      develop.fbdd = 0
      issues.add('非拜耳 RAW，已跳过解码降噪')
    }
    if (
      develop.neural &&
      (!installed(develop.model ?? 'denoise') || !networkCapable(photo.width, photo.height))
    ) {
      develop.neural = 0
      issues.add('AI 降噪不可用或尺寸超限')
    }
    if ((base.develop?.fbdd ?? 0) !== develop.fbdd) canvas = null
    syncGroup(edit, 'develop', develop)
  }
  if (params.lut && (!protect || !isManual(edit, 'lut'))) syncGroup(edit, 'lut', params.lut)
  if (params.detail && (!protect || !isManual(edit, 'detail'))) {
    const { width, height } = sizeOf(photo)
    if (!supportsDetail(width, height)) issues.add('超清尺寸超出上限')
    else if (
      (params.detail.model !== 'bicubic' && !installed(params.detail.model ?? 'detail')) ||
      (params.detail.regions && !installed('segment'))
    )
      issues.add('超清所需模型未安装')
    else syncGroup(edit, 'detail', params.detail)
  }
  const request = params.portrait
  if (request) {
    const requested = portraitKeys.filter(
      (k) => request[k] !== undefined && (!protect || !edit.portrait?.manual.includes(k)),
    )
    if (requested.length)
      try {
        report('定位人像')
        const needsFace = requested.some((k) => !bodyKeys.includes(k as keyof Body))
        const needsBody = requested.some((k) => bodyKeys.includes(k as keyof Body))
        const points = await locate(needsFace, needsBody)
        const { width, height } = sizeOf(photo, false)
        const patch: PortraitPatch = {}
        for (const k of requested) {
          const body = bodyKeys.includes(k as keyof Body)
          const shape = shapeKeys.includes(k as keyof Shape)
          const usable = body
            ? points.bodies.some((b) => supportedBody(b, width, height, k as keyof Body))
            : shape
              ? points.faces.some((f) => supportedFace(f, width, height, k as keyof Shape))
              : !!points.faces.length
          if (usable || (!request[k] && edit.portrait?.values[k])) patch[k] = request[k]
          else if (request[k]) issues.add(body ? '缺少有效姿态' : shape ? '五官定位不完整' : '缺少人脸')
        }
        if (params.repair && (patch.acne !== undefined || patch.spots !== undefined)) {
          const before = edit.repair
          const { mode } = params.repair
          const keepMode =
            protect &&
            (edit.repair?.manual || edit.portrait?.manual.some((k) => k === 'acne' || k === 'spots'))
          if (
            !keepMode &&
            (mode === 'classic' || (edit.repair && edit.repair.patches.length === points.faces.length))
          ) {
            if (edit.repair) edit.repair = setRepair(edit.repair, null, params.repair, false)
          } else if (!keepMode && (patch.acne || patch.spots)) {
            try {
              edit.repair = await prepareRepair(
                await image(),
                points,
                params.repair,
                gpu,
                report,
                edit.repair,
              )
              if (edit.repair.patches.length < points.faces.length) issues.add('部分人脸较小，使用经典修补')
            } catch {
              delete patch.acne
              delete patch.spots
              delete patch.textureKeep
              issues.add(installed('abpn') ? '祛瑕失败' : '未安装 AI 祛瑕')
            }
          }
          if (protect && edit.repair && edit.repair !== before) {
            const old = repairFor(before, null)
            if (old.mode !== mode || old.protect !== params.repair.protect)
              for (const [id, override] of Object.entries(edit.portrait?.people ?? {})) {
                const index = Number(id)
                if (!before?.people?.[index] && (override.acne !== undefined || override.spots !== undefined))
                  edit.repair = setRepair(edit.repair, index, old)
              }
          }
        }
        if (Object.keys(patch).length) {
          edit.portrait = changePortrait(
            edit.portrait,
            points,
            patch,
            undefined,
            protect ? 'protect' : 'sync',
          )
          if (!edit.portrait && (edit.repair || edit.complexion)) edit.portrait = keepLandmarks(edit, points)
        }
      } catch {
        issues.add('人像定位失败')
      }
  }
  if (params.complexion && (!protect || !isManual(edit, 'complexion'))) {
    const settings = params.complexion
    try {
      if (settings.strength) {
        const points = await locate()
        const prev = edit.complexion
        const result =
          prev && prev.patches.length === points.faces.length
            ? { ...prev, ...settings }
            : await prepareComplexion(await image(), points, settings, gpu, report, prev)
        if (result.patches.length < points.faces.length) issues.add('部分人脸较小，跳过匀肤')
        syncGroup(edit, 'complexion', { ...result, manual: false })
        edit.portrait = keepLandmarks(edit, points)
      } else if (edit.complexion)
        syncGroup(edit, 'complexion', { ...edit.complexion, ...settings, manual: false })
    } catch {
      issues.add('AI 匀肤不可用')
    }
  }
  if (params.semantic && (!protect || !isManual(base, 'semantic') || params.append)) {
    try {
      report('计算智能选区')
      const map = base.semantic?.map ?? (await separate(await image(), gpu))
      const all = params.append ? [...(base.semantic?.layers ?? []), ...params.semantic] : params.semantic
      if (all.length > 8) issues.add('蒙版超出 8 层')
      const layers = all.slice(0, 8)
      if (params.append && isManual(base, 'semantic')) edit.semantic = { map, layers }
      else syncGroup(edit, 'semantic', { map, layers })
    } catch {
      issues.add('智能选区不可用')
    }
  }
  if (params.background && (!protect || !isManual(base, 'background'))) {
    try {
      report('计算人物边缘')
      const settings = params.background
      // Never transfer manually painted edges to another frame.
      const matte =
        base.background?.quality === settings.quality
          ? base.background.matte
          : await matteFor(await image(), gpu, settings.quality, edit.semantic?.map)
      const backdrop = {
        ...settings,
        matte,
        ...(params.backdropImage ? { image: params.backdropImage } : {}),
      }
      syncGroup(edit, 'background', backdrop)
    } catch {
      issues.add('抠图不可用')
    }
  }
  if (params.guard && (!protect || !isManual(base, 'guard'))) {
    try {
      report('计算液化保护范围')
      const quality = params.guard.quality
      const matte =
        base.guard?.quality === quality
          ? base.guard.matte
          : edit.background?.quality === quality
            ? edit.background.matte
            : await matteFor(await image(), gpu, quality, edit.semantic?.map)
      syncGroup(edit, 'guard', { ...params.guard, matte, freeze: base.guard?.freeze })
    } catch {
      issues.add('液化保护需要人物分割')
    }
  }
  if (params.lighting && (!protect || !isManual(base, 'lighting'))) {
    try {
      const result = await lightEdit(image, edit, params.lighting, gpu, report)
      edit.portrait = result.portrait
      syncGroup(edit, 'lighting', result.lighting)
    } catch {
      issues.add('光影所需模型或区域不可用')
    }
  }
  if (params.lens && (!protect || !isManual(base, 'lens'))) {
    try {
      const result = await lensEdit(image, edit, params.lens, gpu, report)
      syncGroup(edit, 'lens', result.lens)
    } catch {
      issues.add('镜头虚化缺少深度或人物选区')
    }
  }
  return { edit, issues }
}
