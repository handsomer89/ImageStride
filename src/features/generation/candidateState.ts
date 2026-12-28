import { tr, locale } from '../../i18n/index.ts'
import { allowsReference, sampling, type Workflow } from '../../engine/generation/workflow.ts'
import type { Reference } from './reference.ts'

type Inputs = { workflow: Workflow; reference?: Reference; compact: boolean }

// Compare against the selected result, never the last attempted run. A failed
// or cancelled job leaves both the candidate and the edited draft intact.
export function candidateChanges(
  current: Inputs | undefined,
  next: Workflow,
  reference: Reference | undefined,
  compact: boolean,
) {
  if (!current) return ''
  const prior = current.workflow
  const previous = sampling(prior)
  const sample = sampling(next)
  const changes: string[] = []
  if (
    next.prompt.trim() !== prior.prompt.trim() ||
    (sample.cfg > 1 && next.negative.trim() !== prior.negative.trim())
  )
    changes.push('指令')
  // Loading a new file creates a new canvas, even if its name is identical.
  if (allowsReference(next) && reference?.image !== current.reference?.image) changes.push('参考图')
  // Reusing the actual seed of a random result is still the same sample.
  // Local redraw can use a different source or reference size in compact mode.
  if (
    next.variant !== prior.variant ||
    next.resolution !== prior.resolution ||
    sample.steps !== previous.steps ||
    sample.cfg !== previous.cfg ||
    (next.random ? !prior.random : next.seed !== prior.seed) ||
    ((next.mode === 'draw' || next.mode === 'insert') && next.aspect !== prior.aspect) ||
    (next.mode === 'fill' && current.compact !== compact)
  )
    changes.push('采样设置')
  return changes.map((label) => tr(label)).join(locale() === 'zh-CN' ? '、' : ', ')
}

export function candidateTitle({ workflow, reference }: Inputs) {
  return [
    workflow.name,
    workflow.prompt.trim(),
    sampling(workflow).cfg > 1 && workflow.negative.trim() && tr('反向提示词 · {0}', workflow.negative.trim()),
    reference && allowsReference(workflow) && tr('参考图 · {0}', reference.name),
    tr('单击恢复本次生成设置'),
  ]
    .filter(Boolean)
    .join('\n')
}
