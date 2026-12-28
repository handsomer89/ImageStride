import { tr } from '../../i18n/index.ts'
import { canComposite, type Box, type Size } from '../../engine/generation/geometry.ts'
import { modelTitle, upscalePlan, type Device, type SuperModel } from '../../engine/generation/quality.ts'
import type { FlowMode } from '../../engine/generation/workflow.ts'

// Use the same resolved preference as the model center. Only an installed
// neural fallback may stand in for a missing preferred neural model.
type Choice = { selected: { id: string }; active?: { id: string } }
type Background = { workflow: { mode: FlowMode }; image: Size; box: Box }
export type BackgroundDetailOptions = {
  enabled: boolean
  keep: boolean
  output?: Size
  hardware?: Device
  compact?: boolean
}

function localModel({ selected, active }: Choice): SuperModel | undefined {
  if (selected.id !== 'detail' && selected.id !== 'quick') return
  if (active?.id === 'detail' || active?.id === 'quick') return active.id
}

export function backgroundDetailStatus(
  { enabled, keep, output }: BackgroundDetailOptions,
  choice: Choice,
) {
  if (!enabled) return '已关闭'
  if (!keep || !output) return '仅限原片合成'
  if (!canComposite(output)) return '超出合成上限'
  if (choice.selected.id === 'bicubic') return '已选经典'
  const model = localModel(choice)
  if (!model) return '未安装超清模型'
  return tr(model === choice.selected.id ? '按需 · {0}' : '改用 {0}', modelTitle(model))
}

// Plan against the original cropped frame, never the smaller editor preview.
// One job owns all passes. A limited result still benefits the compositor.
export function backgroundDetailPlan(
  candidate: Background | undefined,
  { enabled, keep, output, hardware, compact }: BackgroundDetailOptions,
  choice: Choice,
) {
  if (!enabled || !keep || !output || !canComposite(output) || candidate?.workflow.mode !== 'background')
    return
  const { x, y, w, h } = candidate.box
  if (x !== 0 || y !== 0 || w !== 1 || h !== 1) return
  const model = localModel(choice)
  if (!model) return
  const plan = upscalePlan(candidate.image, output, hardware, compact)
  if (plan) return { model, plan }
}
