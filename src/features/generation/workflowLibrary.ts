import { tr } from '../../i18n/index.ts'
import { hubCode, parseHubCode } from '../../core/hub.ts'
import { sameEdit } from '../../core/equality.ts'
import { validPreview, type PresetPreview } from '../../core/presets/preview.ts'
import {
  modes,
  readWorkflow,
  regionTaskOf,
  saveWorkflow,
  templateFor,
  workflows,
  type FlowMode,
  type Workflow,
} from '../../engine/generation/workflow.ts'

export type SavedWorkflow = {
  workflow: Workflow
  starter?: FlowMode
  code?: string
  preview?: PresetPreview
}
export const workflowLimit = 64
const initial = (): SavedWorkflow[] => workflows.map((workflow) => ({ workflow, starter: workflow.mode }))
const starterIds: Record<FlowMode, string> = {
  edit: 'natural-light',
  fill: 'replace',
  insert: 'flowers',
  background: 'studio',
  extend: 'extend',
  draw: 'background',
}

// A starter adopts the local hardware profile on load. Its public code
// always refers to the original version. Never infer a code from a name.
export function workflowCode(item: SavedWorkflow | undefined, draft: Workflow) {
  if (!item) return
  if (!item.starter) return sameEdit(item.workflow, draft) ? item.code : undefined
  const original = templateFor(item.starter)
  const local = { ...original, resolution: draft.resolution, variant: draft.variant }
  if (sameEdit(local, draft)) return hubCode({ kind: 'workflow', id: starterIds[item.starter], version: 1 })
}

// Keep public artwork and the source code outside the portable .isflow file.
// A missing or damaged preview must not prevent opening the recipe offline.
function fromHub(workflow: Workflow, raw: unknown, preview: unknown): SavedWorkflow {
  const address = typeof raw === 'string' && parseHubCode(raw)
  if (!address || address.kind !== 'workflow') return { workflow }
  const code = hubCode(address)
  return validPreview(preview) ? { workflow, code, preview } : { workflow, code }
}

function decode(item: unknown): SavedWorkflow | undefined {
  if (typeof item === 'string') return { workflow: readWorkflow(item) }
  if (!item || typeof item !== 'object') return
  const { starter, file, code, preview } = item as Record<string, unknown>
  if (typeof starter === 'string' && Object.hasOwn(modes, starter)) {
    const mode = starter as FlowMode
    return { starter: mode, workflow: templateFor(mode) }
  }
  if (typeof file === 'string') return fromHub(readWorkflow(file), code, preview)
}

export function readLibrary(data: string | null): SavedWorkflow[] {
  if (!data) return initial()
  const raw = JSON.parse(data)
  // An explicit list (including an empty one) is authoritative. Before the
  // unified list, the stored array contained only separately saved recipes.
  const previous = Array.isArray(raw)
  const items = previous ? raw : raw?.items
  if (!Array.isArray(items)) return initial()
  const saved: SavedWorkflow[] = []
  const names = new Set<string>()
  function keep(item?: SavedWorkflow) {
    if (!item || saved.length >= workflowLimit || names.has(item.workflow.name)) return
    saved.push(item)
    names.add(item.workflow.name)
  }
  for (const item of items.slice(0, workflowLimit)) {
    try {
      keep(decode(item))
    } catch {
      // Isolate malformed entries from the rest of the library.
    }
  }
  if (previous) initial().forEach(keep)
  return saved
}

export function writeLibrary(rows: SavedWorkflow[]) {
  if (rows.length > workflowLimit) throw Error(tr('本机最多保存 {0} 个工作流，请先导出并整理。', workflowLimit))
  // This small, synchronous snapshot is authoritative, including deletions.
  // Artwork uses a separate cache so a quota failure cannot roll back a recipe.
  const items = rows.map((item) => {
    if (item.starter && item.workflow === templateFor(item.starter)) return { starter: item.starter }
    const file = saveWorkflow(item.workflow)
    const { code } = fromHub(item.workflow, item.code, undefined)
    return code ? { file, code } : file
  })
  return JSON.stringify({ items })
}

export function importedWorkflow(
  rows: SavedWorkflow[],
  workflow: Workflow,
  code?: string,
  preview?: PresetPreview,
): SavedWorkflow {
  const used = new Set(rows.map((row) => row.workflow.name.trim().toLowerCase()))
  const base = workflow.name.trim()
  let name = base
  for (let index = 2; used.has(name.toLowerCase()); index++) {
    const suffix = ' (' + index + ')'
    // Workflow names are limited to 40 UTF-16 units. Never split an emoji.
    name = base.slice(0, 40 - suffix.length).replace(/[\ud800-\udbff]$/, '').trimEnd() + suffix
  }
  const row = { ...workflow, name }
  if (row.mode === 'fill' && name !== workflow.name) row.regionTask = regionTaskOf(workflow)
  return fromHub(row, code, preview)
}
