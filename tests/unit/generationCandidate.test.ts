import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults, startWorkflow, type Workflow } from '../../src/engine/generation/workflow.ts'
import { candidateChanges, candidateTitle } from '../../src/features/generation/candidateState.ts'
import { initialDraft, updateDraft } from '../../src/features/generation/draft.ts'

const image = () => ({ name: '参考图.png', image: {} as HTMLCanvasElement })
const original = { workflow: defaults, compact: false }
const changes = (patch: Partial<Workflow>) =>
  candidateChanges(original, { ...defaults, ...patch }, undefined, false)

test('新指令与当前候选比较，保留草稿和历史，点回候选后提示消失', () => {
  const reference = image()
  const current = { ...original, reference }
  const draft = updateDraft(initialDraft({ mode: 'edit', compact: false }), { type: 'restore', ...original })
  assert.equal(candidateChanges(undefined, draft.workflow, reference, false), '')
  const typed = updateDraft(draft, { type: 'change', patch: { prompt: '换成黄昏的云' } })
  assert.equal(candidateChanges(current, typed.workflow, reference, false), '指令')
  const refreshed = updateDraft(typed, {
    type: 'ready',
    state: { variant: 'turbo4', plan: { compact: true, resolution: 512 } },
  })
  assert.equal(refreshed.workflow.prompt, '换成黄昏的云')
  assert.equal(candidateChanges(current, refreshed.workflow, reference, refreshed.compact), '指令')
  const restored = updateDraft(typed, { type: 'restore', ...original })
  assert.equal(candidateChanges(current, restored.workflow, reference, false), '')
  assert.equal(
    candidateChanges({ ...current, workflow: typed.workflow }, typed.workflow, reference, false),
    '',
  )
  const title = candidateTitle(current)
  assert.ok(title.includes(defaults.prompt))
  assert.ok(title.includes(reference.name))
  assert.ok(!title.includes(typed.workflow.prompt))
})

test('新增、移除及同名参考图替换按画布身份判断，文生图和消除杂物忽略参考图', () => {
  const reference = image()
  const current = { ...original, reference }
  assert.equal(candidateChanges(original, defaults, reference, false), '参考图')
  assert.equal(candidateChanges(current, defaults, undefined, false), '参考图')
  assert.equal(candidateChanges(current, defaults, image(), false), '参考图')
  assert.equal(candidateChanges(current, defaults, { ...reference }, false), '')
  const ignoreReferences = [
    startWorkflow({ mode: 'draw' }),
    startWorkflow({ mode: 'fill', regionTask: 'remove' }),
  ]
  for (const workflow of ignoreReferences)
    assert.equal(candidateChanges({ ...current, workflow }, workflow, image(), false), '')
})

test('比较有效采样配置，忽略即时融合、超分、羽化、物件摆位以及未参与推理的隐含设置', () => {
  assert.equal(changes({ prompt: '  ' + defaults.prompt + '\n', name: '另存' }), '')
  assert.equal(changes({ steps: 12, cfg: 3, negative: '偏暗' }), '') // Turbo uses fixed sampling.
  assert.equal(changes({ random: false, seed: defaults.seed }), '')
  assert.equal(changes({ random: false, seed: defaults.seed + 1 }), '采样设置')
  assert.equal(changes({ variant: 'turbo4' }), '采样设置')
  const insert = startWorkflow({ mode: 'insert' })
  const placed = { ...insert, blend: 20, feather: 8, placement: { x: 0.1, y: 0.3, size: 0.2 } }
  const trial = { ...original, workflow: insert, enhanced: { width: 6144, height: 4096 } }
  assert.equal(candidateChanges(trial, placed, undefined, false), '')
  const drawing = startWorkflow({ mode: 'draw' })
  const aspect = drawing.aspect === '4:5' ? '1:1' : '4:5'
  assert.equal(
    candidateChanges({ ...original, workflow: drawing }, { ...drawing, aspect }, undefined, false),
    '采样设置',
  )
  const fill = startWorkflow({ mode: 'fill', regionTask: 'replace' })
  assert.equal(candidateChanges({ ...original, workflow: fill }, fill, undefined, true), '采样设置')
})

test('标准模型的步数、引导系数和有效反向提示词单独识别，多个差异合并为一条', () => {
  const workflow = { ...defaults, variant: 'standard' as const, cfg: 2.5, negative: '偏蓝' }
  const trial = { workflow, compact: false }
  const status = (patch: Partial<Workflow>) =>
    candidateChanges(trial, { ...workflow, ...patch }, undefined, false)
  assert.equal(status({ negative: '偏黄' }), '指令')
  assert.equal(status({ steps: workflow.steps + 1 }), '采样设置')
  assert.equal(status({ cfg: 3 }), '采样设置')
  assert.ok(candidateTitle(trial).includes('偏蓝'))
  const single = { ...workflow, cfg: 1 }
  assert.equal(
    candidateChanges({ ...trial, workflow: single }, { ...single, negative: '偏黄' }, undefined, false),
    '',
  )
  const edited = { ...workflow, prompt: '清晨', resolution: 512 as const }
  assert.equal(candidateChanges(trial, edited, image(), false), '指令、参考图、采样设置')
})
