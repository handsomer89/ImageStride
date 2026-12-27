import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chooseMode,
  readWorkflow,
  saveWorkflow,
  templateFor,
  workflows,
} from '../../src/engine/generation/workflow.ts'
import { initialDraft, updateDraft } from '../../src/features/generation/draft.ts'

const small = {
  type: 'ready',
  state: { variant: 'turbo4', plan: { resolution: 512, compact: true } },
} as const
const fast = {
  type: 'ready',
  state: { variant: 'turbo', plan: { resolution: 1024, compact: false } },
} as const
const start = () => initialDraft({ mode: 'fill', compact: false })

test('先切模式、选模板、改指令，后收到的硬件方案仍然生效', () => {
  const initial = start()
  const insert = updateDraft(initial, { type: 'template', workflow: chooseMode(initial.workflow, 'insert') })
  const ready = updateDraft(insert, small)
  assert.deepEqual(ready.workflow, { ...insert.workflow, variant: 'turbo4', resolution: 512 })
  assert.equal(ready.compact, true)
  for (const workflow of workflows) {
    const selected = updateDraft(insert, { type: 'template', workflow })
    const edit = { type: 'change', patch: { prompt: '保留衣服上的纽扣', seed: 9 } } as const
    const delayed = updateDraft(updateDraft(selected, edit), small)
    const normal = updateDraft(updateDraft(ready, { type: 'template', workflow }), edit)
    assert.deepEqual(delayed, normal)
    assert.equal(updateDraft(delayed, fast), delayed)
  }
})

test('模型、分辨率和节省显存独立应用，显式关闭或改回初值也保留', () => {
  for (let bits = 0; bits < 8; bits++) {
    let draft = start()
    if (bits & 1) draft = updateDraft(draft, { type: 'change', patch: { variant: 'standard' } })
    if (bits & 2) {
      draft = updateDraft(draft, { type: 'change', patch: { resolution: 768 } })
      draft = updateDraft(draft, { type: 'change', patch: { resolution: 1024 } })
    }
    if (bits & 4) {
      draft = updateDraft(draft, { type: 'compact', value: true })
      draft = updateDraft(draft, { type: 'compact', value: false })
    }
    const choice = updateDraft(draft, { type: 'template', workflow: templateFor('draw') })
    const ready = updateDraft(choice, small)
    assert.equal(ready.workflow.variant, bits & 1 ? 'standard' : 'turbo4')
    assert.equal(ready.workflow.resolution, bits & 2 ? 1024 : 512)
    assert.equal(ready.compact, !(bits & 4))
    assert.equal(ready.pending, undefined)
  }
})

test('导入工作流恢复引擎和尺寸，节省显存沿用本机设置，恢复候选则优先使用当时的设置', () => {
  const saved = readWorkflow(saveWorkflow({ ...templateFor('edit'), variant: 'standard', resolution: 1280 }))
  const restore = { type: 'restore', workflow: saved } as const
  const imported = updateDraft(start(), restore)
  const completed = updateDraft(imported, small)
  assert.deepEqual(completed.workflow, saved)
  assert.equal(completed.compact, true)
  assert.deepEqual(completed, updateDraft(updateDraft(start(), small), restore))
  const chosen = updateDraft(start(), { ...restore, compact: false })
  assert.equal(updateDraft(chosen, small).compact, false)
  assert.equal(updateDraft(completed, { ...restore, compact: false }).compact, false)
})
