import { tr } from '../../i18n/index.ts'
import { renderPixels } from '../../engine/pipeline'
import { analyze } from '../../engine/portrait/detect'
import { prepareComplexion, prepareRepair } from '../../engine/portrait/learned'
import { portraitSize } from '../../engine/portrait/source'
import type { RepairEdit } from '../../engine/portrait/repair'
import { skinSubject, skinTrial, type SkinFeature } from './skinRecipe'

export function createSkinReview(
  image: HTMLCanvasElement,
  pixels: ImageData,
  feature: SkinFeature,
  gpu: boolean,
  selected?: number,
) {
  let subject: ReturnType<typeof skinSubject> | undefined
  let locating: ReturnType<typeof analyze> | undefined
  let repair: RepairEdit | undefined
  let basic = false
  async function prepare(signal: AbortSignal) {
    signal.throwIfAborted()
    if (subject) return
    const analysis = await (locating ??= analyze(image, gpu, { facesOnly: true }))
    signal.throwIfAborted()
    if (analysis.engine === '未安装') throw Error('请先安装人脸定位模型')
    basic = !!analysis.groupFailed
    subject = skinSubject(
      analysis.points,
      feature === 'texture' ? pixels : portraitSize(image),
      feature,
      selected,
    )
  }
  async function compute(id: string, signal: AbortSignal) {
    await prepare(signal)
    signal.throwIfAborted()
    const trial = skinTrial(feature, id, subject!)
    const { edit } = trial
    const { points, index } = subject!
    const check = () => signal.throwIfAborted()
    if (trial.repair) {
      const reuse = !!repair
      // Both AI-only and mixed rendering use the same detector and source.
      repair = await prepareRepair(image, points, trial.repair, gpu, check, repair, index)
      check()
      edit.repair = repair
      if (!repair.patches.some((p) => p.count))
        trial.summary = repair.mode === 'hybrid' ? 'AI 未检出，仅显示经典效果' : 'AI 未找到可修补区域'
      if (reuse) trial.summary = tr(trial.summary) + tr(' · 复用检测')
    }
    if (trial.tone) {
      edit.complexion = await prepareComplexion(image, points, trial.tone, gpu, check, undefined, index)
      check()
      if (!edit.complexion.patches.some((p) => p.count)) trial.summary = 'AI 未找到待调整的肤色区域'
    }
    return { image: renderPixels(pixels, edit), summary: tr(trial.summary) + (basic ? tr(' · 基础定位') : '') }
  }
  function focus() {
    if (!subject) return
    const { x, y } = subject.face
    return { x, y }
  }
  return { prepare, compute, focus, subject: () => subject }
}
