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
import { availablePortrait } from '../../core/presets/feedback'
import { applyCropRatio } from '../../core/presets/cropRatio'
import { presetRegionLimit, regionRoom } from '../../core/presets/sections'
import { analysisEdge } from '../../engine/analysisSize'
import { FacePatchUnavailable, keepLandmarks } from '../../engine/portrait/subjects'
import { changePortrait } from '../../engine/portrait/settings'
import { repairFor, setRepair } from '../../engine/portrait/repair'
import { bodyKeys, portraitKeys, type Body } from '../../engine/portrait/types'
import {
  prepareRepair,
  prepareComplexion,
  recipeLandmarks,
  type Progress,
} from '../../engine/portrait/learned'
import { supportsDetail } from '../../engine/masks/detail'
import { hasLighting, lightingConfig } from '../../engine/lighting/settings'
import { decodeVariant, developForPhoto } from '../../engine/develop/settings'
import { garmentConfig, garmentMask, hasGarment, type GarmentEdit } from '../../engine/garment/settings'
import { hasGarmentArea } from '../../engine/garment/selection'
import type { MatteQuality } from '../../engine/masks/background'
import { cutoutLabels, replayCutout } from '../../engine/masks/cutout'
import { regionConfig } from '../../engine/masks/semantic'
import type { Raster } from '../../engine/masks/raster'
import { sourceFor } from '../../engine/render'
import { matteFor, separate } from '../../engine/masks/prepare'
import { lightEdit, lensEdit } from './scene'
import { desktop } from '../../platform/desktop'
import { installed } from '../../platform/models'
import { guardPaused, recipeGuardSource } from '../../engine/guard/automatic'
import { networkCapable } from '../../../desktop/ai/denoise/preview.mjs'

export type Effects = Pick<
  Preset,
  | 'cropRatio'
  | 'portrait'
  | 'repair'
  | 'complexion'
  | 'garment'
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
export function withPreset(e: Edit, p: Preset, protect: boolean, photo?: Photo) {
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
  return photo ? applyCropRatio(photo, result, p.cropRatio, protect) : result
}
export function needsAnalysis(p: Effects) {
  return !!(
    p.portrait ||
    p.garment ||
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
  loadSource?: (edit: Edit, edge: number) => Promise<HTMLCanvasElement>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const issues = new Set<string>()
  // Crop before checking post-crop upscaling limits. Subject detection and
  // brush geometry always stay in the full, oriented source coordinate space.
  const edit = { ...applyCropRatio(photo, base, params.cropRatio, protect, issues) }
  if (params.finish && (!protect || !isManual(base, 'finish'))) syncGroup(edit, 'finish', params.finish)
  let canvas = original
  let decoded: Promise<HTMLCanvasElement> | undefined
  async function image() {
    signal?.throwIfAborted()
    if (canvas) return canvas
    const edge = analysisEdge(params, desktop?.compact)
    const source = await (decoded ??= loadSource
      ? loadSource(edit, edge)
      : sourceFor({ ...photo, edit }, edge))
    signal?.throwIfAborted()
    return source
  }
  // The joint request already includes any face needed by AI skin correction.
  // A failed detector should not run a second time for the same photo.
  let detected: ReturnType<typeof recipeLandmarks> | undefined
  async function locate(face = true, body = false) {
    const saved = edit.portrait?.landmarks
    if (saved && (!face || saved.faces.length) && (!body || saved.bodies.length)) return saved
    return (detected ??= image().then((src) => recipeLandmarks(src, edit, gpu, face, body, report)))
  }
  // The six-class map belongs to the current photo. Resolve it once even if
  // the preset needs several effects. Never borrow a manual clothing mask.
  const existingMap = () => edit.semantic?.map ?? garmentMask(edit.garment)
  let segmentation: Promise<Raster> | undefined
  function classMap() {
    const saved = existingMap()
    if (saved) return Promise.resolve(saved)
    return (segmentation ??= image().then((src) => separate(src, gpu)))
  }
  const mattes: Partial<Record<MatteQuality, Promise<Raster>>> = {}
  function newMatte(quality: MatteQuality) {
    return (mattes[quality] ??= image().then(async (src) =>
      matteFor(src, gpu, quality, quality === 'semantic' ? await classMap() : undefined),
    ))
  }
  function sceneSource() {
    const map = existingMap()
    return !edit.semantic && map ? { ...edit, semantic: { map, layers: [] } } : edit
  }
  const develop =
    params.develop && (!protect || !isManual(edit, 'develop'))
      ? developForPhoto(params.develop, photo, issues)
      : undefined
  if (develop) {
    if (develop.neural) {
      const ready = installed(develop.model ?? 'denoise')
      if (!ready || !networkCapable(photo.width, photo.height)) {
        // A hybrid look usually contains only a mild finishing pass. If
        // the network cannot run, replace its contribution proportionally.
        const strength = develop.neural
        develop.luminance = Math.max(develop.luminance, Math.round(strength * 0.58))
        develop.colorNoise = Math.max(develop.colorNoise, Math.round(strength * 0.8))
        develop.blotches = Math.max(develop.blotches ?? 0, Math.round(strength * 0.71))
        develop.neural = 0
        delete develop.model
        issues.add(ready ? '超出 AI 降噪尺寸，已用经典降噪' : '未安装所选 AI 降噪模型，已用经典降噪')
      }
    }
    if (decodeVariant(base.develop) !== decodeVariant(develop)) canvas = null
    syncGroup(edit, 'develop', develop)
  }
  if (params.lut && (!protect || !isManual(edit, 'lut'))) syncGroup(edit, 'lut', params.lut)
  if (params.detail && (!protect || !isManual(edit, 'detail'))) {
    const { width, height } = sizeOf({ ...photo, edit })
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
    if (requested.length && (edit.portrait || requested.some((k) => k !== 'textureKeep' && request[k])))
      try {
        report('定位人像')
        const needsFace =
          !!params.complexion?.strength || requested.some((k) => !bodyKeys.includes(k as keyof Body))
        const needsBody = requested.some((k) => bodyKeys.includes(k as keyof Body))
        const points = await locate(needsFace, needsBody)
        const { width, height } = sizeOf(photo, false)
        const { patch, issues: unavailable } = availablePortrait(
          request,
          requested,
          points,
          width,
          height,
          edit.portrait?.values,
        )
        for (const notice of unavailable) issues.add(notice)
        if (params.repair && (patch.acne !== undefined || patch.spots !== undefined)) {
          const before = edit.repair
          const pinned = before?.manual || edit.portrait?.manual.some((k) => k === 'acne' || k === 'spots')
          const keepMode = protect && pinned
          const ready = before?.patches.length === points.faces.length
          // Only the mixed method has a classic component. Never downgrade
          // a deliberate choice or discard an existing AI correction.
          const canUseClassic =
            params.repair.mode === 'hybrid' &&
            !pinned &&
            (!before || (before.mode === 'classic' && !before.patches.length))
          const missing = canUseClassic && !ready && !installed('abpn')
          let settings = missing ? { ...params.repair, mode: 'classic' as const } : params.repair
          if (!keepMode && settings.mode !== 'classic' && !ready && (patch.acne || patch.spots)) {
            try {
              edit.repair = await prepareRepair(await image(), points, settings, gpu, report, edit.repair)
              if (edit.repair.patches.length < points.faces.length) issues.add('部分人脸较小，使用经典修补')
            } catch (error) {
              if (error instanceof FacePatchUnavailable && canUseClassic) {
                settings = { ...params.repair, mode: 'classic' }
                issues.add('人脸较小，已使用经典修补')
              } else {
                delete patch.acne
                delete patch.spots
                delete patch.textureKeep
                if (error instanceof FacePatchUnavailable) issues.add('人脸较小，已跳过 AI 祛瑕')
                else issues.add(installed('abpn') ? '祛瑕失败' : '未安装 AI 祛瑕')
              }
            }
          }
          if (!keepMode && (settings.mode === 'classic' || ready)) {
            if (edit.repair || !settings.protect) edit.repair = setRepair(edit.repair, null, settings, false)
            if (missing && (patch.acne || patch.spots)) issues.add('缺少 AI 祛瑕，已保留经典部分')
          }
          if (protect && edit.repair && edit.repair !== before) {
            const old = repairFor(before, null)
            if (old.mode !== settings.mode || old.protect !== settings.protect)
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
        if (requested.some((k) => request[k] && k !== 'textureKeep')) issues.add('人像定位失败')
      }
  }
  signal?.throwIfAborted()
  if (params.complexion && (!protect || !isManual(edit, 'complexion'))) {
    const settings = params.complexion
    try {
      if (settings.strength) {
        const points = await locate()
        if (!points.faces.length) issues.add('未定位到人脸，已跳过面部调整')
        else {
          const prev = edit.complexion
          const result =
            prev && prev.patches.length === points.faces.length
              ? { ...prev, ...settings }
              : await prepareComplexion(await image(), points, settings, gpu, report, prev)
          if (result.patches.length < points.faces.length) issues.add('部分人脸较小，跳过匀肤')
          syncGroup(edit, 'complexion', { ...result, manual: false })
          edit.portrait = keepLandmarks(edit, points)
        }
      } else if (edit.complexion)
        syncGroup(edit, 'complexion', { ...edit.complexion, ...settings, manual: false })
    } catch (error) {
      if (error instanceof FacePatchUnavailable) issues.add('人脸较小，已跳过 AI 匀肤')
      else issues.add(installed('smooth') ? 'AI 匀肤不可用' : '未安装 AI 匀肤')
    }
  }
  signal?.throwIfAborted()
  if (params.semantic?.length) {
    const manual = isManual(base, 'semantic')
    const previous = params.append ? (base.semantic?.layers ?? []) : []
    const room = regionRoom(previous.length)
    if (protect && manual && !params.append) {
      issues.add('已保留手调的智能选区')
    } else if (!room) {
      issues.add('智能选区已满 ' + presetRegionLimit + ' 层，未叠加新层')
    } else {
      try {
        report('计算智能选区')
        const map = await classMap()
        const added = params.semantic.slice(0, room).map(regionConfig)
        const skipped = params.semantic.length - added.length
        if (skipped) issues.add('智能选区最多 ' + presetRegionLimit + ' 层，已跳过末尾 ' + skipped + ' 层')
        const layers = [...previous, ...added]
        if (params.append && manual) edit.semantic = { map, layers }
        else syncGroup(edit, 'semantic', { map, layers })
      } catch {
        issues.add('智能选区不可用')
      }
    }
  }
  if (params.garment && (!protect || !isManual(base, 'garment'))) {
    try {
      report('定位衣物')
      const previous = base.garment
      const settings = garmentConfig(params.garment)
      if (hasGarment(settings) || previous) {
        const map = previous?.map ?? (await classMap())
        const custom = previous?.custom
        const garment: GarmentEdit = {
          ...settings,
          map,
          ...(custom && { custom }),
          ...(previous?.manual && { manual: true }),
          ...(previous?.divider && { divider: previous.divider }),
        }
        if (hasGarment(settings) && !hasGarmentArea(garment, edit.portrait?.landmarks)) {
          issues.add('未识别到衣物')
        } else {
          syncGroup(edit, 'garment', garment)
        }
      }
    } catch {
      issues.add('衣物调整需要智能选区')
    }
  }
  signal?.throwIfAborted()
  if (params.background && (!protect || !isManual(base, 'background'))) {
    try {
      report('计算人物边缘')
      const settings = params.background
      const quality = base.background?.quality === settings.quality
        ? settings.quality
        : replayCutout(settings.quality, installed)
      // Never transfer manually painted edges to another frame.
      const matte = base.background?.quality === quality ? base.background.matte : await newMatte(quality)
      if (quality !== settings.quality) issues.add('背景改用' + cutoutLabels[quality])
      const backdrop = {
        ...settings,
        quality,
        matte,
        ...(params.backdropImage ? { image: params.backdropImage } : {}),
      }
      syncGroup(edit, 'background', backdrop)
    } catch {
      issues.add('抠图不可用')
    }
  }
  // A zeroed group can clear an existing effect without a fresh model pass.
  // Retain the target's geometry and masks for later manual edits.
  // A local pause is a deliberate choice for this photo. Applying a look
  // must not wake a paused or zero-strength guard or download a model.
  const localGuard = isManual(base, 'guard')
  if (params.guard && !(localGuard && (guardPaused(base) || protect))) {
    if (!params.guard.enabled || !params.guard.strength) {
      if (base.guard) {
        const { automatic: _automatic, ...prior } = base.guard
        syncGroup(edit, 'guard', { ...prior, ...params.guard, quality: base.guard.quality })
      }
    } else {
      try {
        report('计算液化保护范围')
        const requested = params.guard.quality
        const quality = edit.guard?.quality === requested || edit.background?.quality === requested
          ? requested
          : replayCutout(requested, installed)
        const precise = installed(quality === 'semantic' ? 'matte' : quality)
        const source = recipeGuardSource(edit, quality, precise, installed('segment'))
        if (!source) throw Error('缺少人物分割模型')
        const matte = source.matte ?? (await newMatte(source.quality))
        if (source.quality !== params.guard.quality)
          issues.add(
            source.matte
              ? '液化保护已复用本张人物蒙版'
              : '液化保护改用' + cutoutLabels[source.quality],
          )
        // The manual-brush switch belongs to the target photo. Reapplying
        // another style cannot silently opt its unprotected strokes back in.
        const manual = base.guard?.manual === false ? false : params.guard.manual
        syncGroup(edit, 'guard', {
          ...params.guard,
          manual,
          quality: source.quality,
          matte,
          freeze: base.guard?.freeze,
        })
      } catch {
        issues.add('液化保护需要人物分割')
      }
    }
  }
  signal?.throwIfAborted()
  if (params.lighting && (!protect || !isManual(base, 'lighting'))) {
    const settings = lightingConfig(params.lighting)
    if (!hasLighting(settings)) {
      if (base.lighting) syncGroup(edit, 'lighting', { ...base.lighting, ...settings })
    } else {
      try {
        // Inactive lights should not require a face detector or a cutout.
        const lights = settings.lights.filter((lamp) => lamp.enabled && lamp.intensity)
        const result = await lightEdit(image, sceneSource(), { ...settings, lights }, gpu, report)
        edit.portrait = result.portrait
        syncGroup(edit, 'lighting', { ...result.lighting, ...settings })
      } catch {
        issues.add('光影所需模型或区域不可用')
      }
    }
  }
  signal?.throwIfAborted()
  if (params.lens && (!protect || !isManual(base, 'lens'))) {
    if (!params.lens.enabled || !params.lens.strength) {
      if (base.lens)
        syncGroup(edit, 'lens', {
          ...base.lens,
          enabled: params.lens.enabled,
          strength: params.lens.strength,
        })
    } else {
      try {
        const result = await lensEdit(image, sceneSource(), params.lens, gpu, report)
        syncGroup(edit, 'lens', result.lens)
      } catch {
        issues.add('镜头虚化缺少深度或人物选区')
      }
    }
  }
  return { edit, issues }
}
