import assert from 'node:assert/strict'
import test from 'node:test'
import { initialDraft, updateDraft } from '../../src/features/generation/draft.ts'
import {
  allowsReference,
  hasMask,
  instruction,
  isolatedRegion,
  readWorkflow,
  regionTaskOf,
  saveWorkflow,
  startWorkflow,
  stepsFor,
  workflows,
  type FlowEntry,
  type RegionTask,
} from '../../src/engine/generation/workflow.ts'

const local: [string, RegionTask, RegExp][] = [
  ['鞋面去污', 'restore', /鞋带.*缝线.*标志/],
  ['裙摆平整', 'restore', /褶裥.*裙边/],
  ['去摩尔纹', 'restore', /摩尔纹.*伪色.*条纹.*格纹/],
  ['补草地', 'restore', /草叶.*光斑.*投影/],
  ['沙滩清理', 'remove', /干湿分界.*海岸线/],
]

test('六个模式各有一个经典模板，局部工具与服装工具的入口独立保留', () => {
  assert.deepEqual(
    workflows.map((w) => w.name),
    ['自然光调整', '局部替换', '添加花饰', '影棚布景', '延展画面', '生成背景素材'],
  )
  for (const row of workflows)
    assert.deepEqual(startWorkflow({ mode: row.mode, initialTemplate: row.name }), row)
  assert.equal(startWorkflow({ mode: 'fill' }).name, '擦除杂物')
  assert.equal(startWorkflow({ mode: 'edit', initialTemplate: '服装换色' }).region, 'clothing')
  assert.equal(startWorkflow({ mode: 'edit', initialTemplate: '晚霞天空' }).region, 'sky')
  assert.equal(startWorkflow({ mode: 'fill', initialTemplate: '墙面修复' }).name, '建筑修复')
  assert.equal(startWorkflow({ mode: 'fill', initialTemplate: '老照片修复' }).name, '擦除杂物')
  assert.equal(startWorkflow({ mode: 'edit', initialTemplate: '鞋面去污' }).name, '自然光调整')
  assert.equal(startWorkflow({ mode: 'fill', initialTemplate: '__proto__' }).name, '擦除杂物')
  assert.equal(startWorkflow({ mode: 'edit', initialTemplate: 'constructor' }).name, '自然光调整')
})

test('衣物和场景快捷修复使用画笔选区，任务、提示、可用参考图与导入导出一致', () => {
  for (const [name, regionTask, detail] of local) {
    const entry: FlowEntry = { mode: 'fill', initialTemplate: name }
    const w = startWorkflow(entry)
    assert.equal(w.name, name)
    assert.equal(w.mode, 'fill')
    assert.equal(w.region, 'brush')
    assert.equal(regionTaskOf(w), regionTask)
    assert.equal(hasMask(w), true)
    assert.equal(isolatedRegion(w), false)
    assert.equal(allowsReference(w), regionTask === 'restore')
    assert.match(w.prompt, detail)
    const text = instruction(w, true)
    assert.match(text, /<image1>.*<image2>.*白色位置/)
    assert.equal(text.includes('<image3>'), regionTask === 'restore')
    assert.equal(text.includes(w.prompt), true)
    assert.deepEqual(readWorkflow(saveWorkflow(w)), w)
    const custom = '保留阴影和纹理，弱化选中区域的污迹。'
    const draft = initialDraft({ ...entry, compact: true })
    const changed = updateDraft(draft, { type: 'change', patch: { prompt: custom } })
    const ready = updateDraft(changed, {
      type: 'ready',
      state: { variant: 'turbo4', plan: { resolution: 512, compact: true } },
    })
    assert.equal(ready.workflow.variant, 'turbo4')
    assert.equal(ready.workflow.resolution, 512)
    assert.equal(ready.workflow.name, name)
    assert.equal(ready.workflow.regionTask, regionTask)
    assert.equal(instruction(ready.workflow, false).includes(custom), true)
    assert.equal(startWorkflow(entry).prompt, w.prompt)
    assert.equal(readWorkflow(saveWorkflow(ready.workflow)).prompt, custom)
  }
})

test('老照片先全图保守修复，可切换只处理透明背景层或手动限定范围', () => {
  const draft = initialDraft({ mode: 'edit', initialTemplate: '老照片修复', compact: false })
  const old = draft.workflow
  assert.equal(old.name, '老照片修复')
  assert.equal(old.mode, 'edit')
  assert.equal(old.region, 'all')
  assert.ok(old.blend > 0 && old.blend < 100)
  assert.equal(old.feather, 0)
  assert.match(old.prompt, /划痕.*黑白.*五官.*不上色/)
  assert.equal(hasMask(old), false)
  assert.equal(stepsFor(old).includes('region'), false)
  const protectedVersion = updateDraft(draft, { type: 'change', patch: { region: 'background' } }).workflow
  assert.equal(protectedVersion.prompt, old.prompt)
  assert.equal(hasMask(protectedVersion), true)
  assert.equal(isolatedRegion(protectedVersion), true)
  assert.equal(stepsFor(protectedVersion).includes('region'), true)
  assert.match(instruction(protectedVersion, false), /只包含背景层.*保留全部透明区域/)
  assert.deepEqual(readWorkflow(saveWorkflow(protectedVersion)), protectedVersion)
  const manual = updateDraft(draft, { type: 'change', patch: { region: 'brush' } }).workflow
  assert.equal(hasMask(manual), true)
  assert.equal(isolatedRegion(manual), false)
  assert.match(instruction(manual, false), /仅修改手动画笔区域/)
  assert.deepEqual(readWorkflow(saveWorkflow(manual)), manual)
})
