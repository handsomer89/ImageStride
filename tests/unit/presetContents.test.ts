import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Edit, type Preset } from '../../src/core/model.ts'
import { recommended } from '../../src/core/presets/library.ts'
import { selectPresetParts } from '../../src/core/presets/capture.ts'
import { defaultFinish } from '../../src/engine/finishing/settings.ts'
import { defaultRegion } from '../../src/engine/masks/semantic.ts'
import { compactSummary, describePart, recipeDetails } from '../../src/features/presets/effectContents.ts'
import { captureSource, defaultSource, recipeSources } from '../../src/features/presets/subjectChoices.ts'

function subjectPhoto(): Edit {
  const edit = blank()
  edit.values.exposure = 0.2
  edit.values.even = 18
  const face = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.3 }))
  face[10] = { x: 0.5, y: 0.2 }
  face[152] = { x: 0.5, y: 0.4 }
  const body = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.3 }))
  body[11] = { x: 0.4, y: 0.6 }
  body[12] = { x: 0.6, y: 0.6 }
  edit.portrait = {
    landmarks: { faces: [face], bodies: [body] },
    values: { eyeSize: 7, eyeSizeRight: 7 },
    manual: ['eyeSize'],
    people: { 0: { eyeSize: 4, eyeSizeRight: 0, acne: 25 } },
    bodies: { 0: { waist: 12 } },
  }
  edit.individuals = [{ x: 0.5, y: 0.3, size: 0.2, smooth: 20, even: 0, brighten: 13 }]
  edit.repair = {
    mode: 'classic',
    protect: true,
    people: { 0: { mode: 'hybrid', protect: false } },
    patches: [],
  }
  edit.complexion = { strength: 20, texture: 55, people: { 0: { strength: 28, texture: 50 } }, patches: [] }
  return edit
}
test('保存整套时选头像复用单人设置和关联姿态，脸部定位和修补图均不进入预设', () => {
  const edit = subjectPhoto()
  const original = structuredClone(edit)
  const choices = recipeSources(edit, 1)
  assert.equal(choices.length, 1)
  assert.equal(defaultSource(choices), -1)
  assert.equal(defaultSource(choices, { face: 0 }), 0)
  assert.equal(defaultSource(choices, { body: 0 }), 0)
  assert.equal(defaultSource(choices, { face: 4 }), -1)
  const common = captureSource(edit, 1)
  assert.equal(common.preset.values.even, 18)
  assert.equal(common.preset.portrait?.eyeSize, 7)
  assert.equal(common.preset.portrait?.waist, undefined)
  assert.ok(common.omissions.includes('单人调整'))
  const picked = captureSource(edit, 1, choices[0])
  assert.equal(picked.preset.values.even, 0)
  assert.equal(picked.preset.values.exposure, 0.2)
  assert.equal(picked.preset.portrait?.eyeSizeRight, 0)
  assert.equal(picked.preset.portrait?.waist, 12)
  assert.deepEqual(picked.preset.repair, { mode: 'hybrid', protect: false })
  assert.deepEqual(picked.preset.complexion, { strength: 28, texture: 50 })
  assert.doesNotMatch(
    JSON.stringify(picked.preset),
    /"(?:landmarks|people|bodies|patches|face|individuals|area|x|y)":/,
  )
  assert.deepEqual(edit, original)
})
test('仅有个人经典磨皮记录也可提取为通用效果，保留个人零值', () => {
  const edit = subjectPhoto()
  delete edit.portrait
  delete edit.complexion
  delete edit.repair
  const choices = recipeSources(edit, 1)
  assert.equal(choices.length, 1)
  const picked = captureSource(edit, 1, choices[0])
  assert.deepEqual(picked.preset.values, { exposure: 0.2, smooth: 20, even: 0, brighten: 13 })
  assert.equal(picked.preset.portrait, undefined)
  assert.deepEqual(picked.omissions, [])
  assert.equal(captureSource(edit, 1).preset.values.even, 18)
})
test('未调整的人物不提供空白模板，单独身体或未配对的人像彼此独立', () => {
  const edit = subjectPhoto()
  edit.portrait!.landmarks.bodies[0][0] = { x: 0.9, y: 0.8 }
  const choices = recipeSources(edit, 1)
  assert.equal(choices.length, 2)
  assert.equal(defaultSource(choices, { body: 0 }), 1)
  assert.equal(captureSource(edit, 1, choices[0]).preset.portrait?.waist, undefined)
  assert.equal(captureSource(edit, 1, choices[1]).preset.portrait?.waist, 12)
  assert.equal(captureSource(edit, 1, choices[1]).preset.portrait?.acne, undefined)
  edit.portrait!.bodies = {}
  assert.equal(recipeSources(edit, 1).length, 1)
})
test('预设明细按组显示左右差异、单侧零值、肤色、衣物、灯光和可选项，排除 LUT 载荷', () => {
  const finish = defaultFinish()
  finish.grade.global.saturation = 20
  const p: Preset = {
    name: '明细',
    values: { exposure: -0.2, smooth: 0 },
    softExposure: true,
    portrait: {
      slimFace: 10,
      slimFaceRight: 10,
      jaw: 15,
      jawRight: 0,
      eyeSizeRight: 19,
      arms: 40,
      armsRight: 40,
    },
    garment: { wrinkles: 31, range: 'light', white: 9, dust: 7 },
    semantic: [
      { ...defaultRegion, bits: 2, hairTexture: 21, hairGloss: 17 },
      { ...defaultRegion, bits: 4, bodySmooth: 8, bodyEven: 13, bodyBright: 0 },
    ],
    finish,
    lut: { name: 'PRIVATE', data: 'PRIVATE', enabled: true, strength: 86, size: 17 },
  }
  const rows = recipeDetails(p)
  const summary = Object.fromEntries(rows.map((r) => [r.label, r.contents.join(' · ')]))
  assert.match(summary.五官, /瘦脸 10/)
  assert.match(summary.五官, /收下颌 · 左 15/)
  assert.match(summary.五官, /收下颌 · 右 0/)
  assert.match(summary.五官, /眼睛大小 · 右 19/)
  assert.equal(summary.身形, '瘦手臂 40')
  assert.match(summary.衣物, /浅色衣物.+衣物去皱 31.+去灰尘 7/)
  assert.match(summary.基础调色, /曝光 -0.2.+柔和曝光/)
  assert.match(summary.后调色, /颜色分级/)
  assert.match(summary.智能选区, /头发.+发丝质感 21.+头发光泽 17.+身体皮肤.+身体磨皮 8.+身体匀肤 13/)
  assert.doesNotMatch(summary.智能选区, /身体提亮/)
  assert.doesNotMatch(JSON.stringify(summary), /PRIVATE/)
  assert.equal(compactSummary(Object.keys(summary)), '五官、身形、衣物 等 ' + rows.length + ' 组')
  assert.equal(describePart(selectPresetParts(p, ['皮肤调整']))[0], '质感磨皮 0')
})
test('每一款内置模板都可以解释自己的实际参数，选取部分效果不改变原模板', () => {
  for (const item of recommended) {
    const original = structuredClone(item.preset)
    const rows = recipeDetails(item.preset)
    assert.ok(rows.length > 0, item.preset.name)
    for (const row of rows) {
      assert.doesNotMatch(row.contents.join(''), /undefined|NaN|Infinity/, item.preset.name)
      assert.ok(row.contents.length > 0, item.preset.name + ' · ' + row.label)
    }
    assert.deepEqual(original, item.preset)
  }
})
