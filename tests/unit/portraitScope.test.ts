import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank } from '../../src/core/model.ts'
import { portraitScope, resetPortraitSubject } from '../../src/engine/portrait/scope.ts'
import { valuesFor } from '../../src/engine/portrait/settings.ts'
import { setRepair } from '../../src/engine/portrait/repair.ts'
import { switchTone } from '../../src/engine/portrait/toneMode.ts'

const left = { x: 0.22, y: 0.43, size: 0.28 }
const right = { x: 0.76, y: 0.4, size: 0.22 }
// Body order can differ from face and avatar order.
const first = { face: 0, body: 1 }
const second = { face: 1, body: 0 }
function group() {
  const e = blank()
  e.values.smooth = 26
  e.values.exposure = 1.1
  e.individuals = [
    { ...right, smooth: 43, brighten: 0, even: 0 },
    { ...left, smooth: 0, brighten: 12, even: 0 },
  ]
  e.portrait = {
    values: { spots: 56, forehead: 15, smileLines: 20, smileLinesRight: 20 },
    manual: ['spots', 'forehead'],
    people: { 0: { spots: 0, smileLinesRight: 9 }, 1: { lipColor: 54 } },
    bodies: { 0: { waist: 32 }, 1: { shoulders: 27 }, 2: { legs: -8 } },
    landmarks: { faces: [[], []], bodies: [[], [], []] },
  }
  e.repair = setRepair(undefined, 0, { mode: 'hybrid', protect: false })
  e.repair = setRepair(e.repair, 1, { mode: 'classic', protect: true })
  e.complexion = switchTone(undefined, 0, 'neural', { strength: 33, texture: 25 })
  e.complexion = switchTone(e.complexion, 1, 'neural', { strength: 55, texture: 72 })
  return e
}

test('仅看已调按公共、单人和身体分别筛选，单人零值与旧版联动仍可找到', () => {
  const e = group()
  const all = portraitScope(e)
  assert.deepEqual(
    all.fields,
    new Set(['spots', 'smileLines', 'smileLinesRight', 'forehead', 'foreheadRight']),
  )
  assert.deepEqual(all.basic, new Set(['smooth']))
  assert.ok(!all.tone && !all.blemish)
  const a = portraitScope(e, first, left)
  assert.deepEqual(a.fields, new Set(['spots', 'smileLinesRight', 'shoulders', 'shouldersRight']))
  assert.deepEqual(a.basic, new Set(['smooth', 'brighten']))
  assert.ok(a.adjusted && a.tone && a.blemish)
  const b = portraitScope(e, second, right)
  assert.deepEqual(b.fields, new Set(['lipColor', 'waist']))
  assert.deepEqual(b.basic, new Set(['smooth']))
  const body = portraitScope(e, { body: 2 })
  assert.deepEqual(body.fields, new Set(['legs']))
  assert.ok(!body.blemish && !body.tone && !body.basic.size)
})

test('重置此人只删除绑定该脸与姿态的独立覆盖，共用值、旧参数、其他人的图层和原定位不变', () => {
  const e = group()
  const before = structuredClone(e)
  const b = portraitScope(e, second, right)
  const result = resetPortraitSubject(e, first, left)
  assert.deepEqual(e, before)
  assert.equal(result.values, e.values)
  assert.equal(result.portrait!.manual, e.portrait!.manual)
  assert.equal(result.portrait!.values, e.portrait!.values)
  assert.equal(result.portrait!.landmarks, e.portrait!.landmarks)
  assert.equal(result.portrait!.people[1], e.portrait!.people[1])
  assert.equal(result.portrait!.bodies[0], e.portrait!.bodies[0])
  assert.equal(result.portrait!.bodies[2], e.portrait!.bodies[2])
  assert.equal(result.individuals.length, 1)
  assert.equal(result.individuals[0], e.individuals[0])
  assert.equal(result.repair!.people![1], e.repair!.people![1])
  assert.equal(result.complexion!.people![1], e.complexion!.people![1])
  assert.equal(result.repair!.patches, e.repair!.patches)
  assert.equal(result.complexion!.patches, e.complexion!.patches)
  assert.equal(valuesFor(result.portrait, first).spots, 56)
  assert.equal(valuesFor(result.portrait, first).smileLinesRight, 20)
  assert.equal(portraitScope(result, first, left).adjusted, false)
  assert.deepEqual(portraitScope(result, second, right), b)
  assert.equal(resetPortraitSubject(result, first, left), result)
})

test('仅姿态人物重置时不触碰人脸和 AI 图层，不会把序号当成人脸索引', () => {
  const e = group()
  const result = resetPortraitSubject(e, { body: 0 })
  assert.equal(result.portrait!.bodies[0], undefined)
  assert.equal(result.portrait!.people, e.portrait!.people)
  assert.equal(result.complexion, e.complexion)
  assert.equal(result.repair, e.repair)
  assert.equal(result.individuals, e.individuals)
  assert.equal(resetPortraitSubject(e, { body: 99 }), e)
})

test('仅有匀肤和祛瑕方式的手选也能筛出，重置后跟随公共方式', () => {
  const e = blank()
  e.repair = setRepair(undefined, null, { mode: 'hybrid', protect: true })
  e.repair = setRepair(e.repair, 1, { mode: 'classic', protect: false })
  e.complexion = switchTone(undefined, null, 'neural', { strength: 76, texture: 30 })
  e.complexion = switchTone(e.complexion, 1, 'classic')
  assert.ok(portraitScope(e).adjusted)
  assert.equal(portraitScope(e, first, left).adjusted, false)
  assert.ok(portraitScope(e, second, right).adjusted)
  const next = resetPortraitSubject(e, second, right)
  assert.equal(next.repair?.mode, 'hybrid')
  assert.equal(next.complexion?.strength, 76)
  assert.equal(portraitScope(next, second, right).adjusted, false)
})
