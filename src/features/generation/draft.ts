import { startWorkflow, type FlowEntry, type Workflow } from '../../engine/generation/workflow.ts'
import type { GenerationState } from '../../platform/generation.ts'

export type Draft = {
  workflow: Workflow
  compact: boolean
  // Until hardware discovery completes, record which individual defaults
  // have already been chosen. Browsing a mode or template isn't a choice.
  pending: { variant?: true; resolution?: true; compact?: true } | undefined
}
type Action =
  | {
      type: 'ready'
      state: Pick<GenerationState, 'variant'> & {
        plan: Pick<GenerationState['plan'], 'resolution' | 'compact'>
      }
    }
  | { type: 'change'; patch: Partial<Workflow> }
  | { type: 'compact'; value: boolean }
  | { type: 'template'; workflow: Workflow }
  | { type: 'restore'; workflow: Workflow; compact?: boolean }

export function initialDraft({ compact, ...entry }: FlowEntry & { compact: boolean }): Draft {
  return { workflow: { ...startWorkflow(entry), resolution: compact ? 768 : 1024 }, compact, pending: {} }
}

export function updateDraft(draft: Draft, action: Action): Draft {
  const { workflow, compact, pending } = draft
  switch (action.type) {
    case 'ready':
      // Later progress, cache and library events must not reset this draft.
      if (!pending) return draft
      return {
        workflow: {
          ...workflow,
          variant: pending.variant ? workflow.variant : action.state.variant,
          resolution: pending.resolution ? workflow.resolution : action.state.plan.resolution,
        },
        compact: pending.compact ? compact : action.state.plan.compact,
        pending: undefined,
      }
    case 'change': {
      const { patch } = action
      return {
        ...draft,
        workflow: { ...workflow, ...patch },
        pending: pending && {
          ...pending,
          ...(patch.variant !== undefined && { variant: true }),
          ...(patch.resolution !== undefined && { resolution: true }),
        },
      }
    }
    case 'compact':
      return { ...draft, compact: action.value, pending: pending && { ...pending, compact: true } }
    case 'template':
      return {
        ...draft,
        workflow: { ...action.workflow, variant: workflow.variant, resolution: workflow.resolution },
      }
    case 'restore':
      // .isflow files include model and size, but only a local result also
      // records the memory setting used to make it.
      return {
        workflow: { ...action.workflow },
        compact: action.compact ?? compact,
        pending: pending && {
          ...pending,
          variant: true,
          resolution: true,
          ...(action.compact !== undefined && { compact: true }),
        },
      }
  }
}
