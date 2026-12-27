import { strict as assert } from 'node:assert'
import test from 'node:test'
import { blank, adjust, type Edit } from '../../src/core/model.ts'
import { keepLandmarks } from '../../src/engine/portrait/subjects.ts'
import {
  applyComplexion,
  updateComplexion,
  type ComplexionEdit,
} from '../../src/engine/portrait/complexion.ts'
import { setRepair, type RepairPatch } from '../../src/engine/portrait/repair.ts'
import {
  classicToneEdit,
  hasActiveTone,
  naturalMethods,
  naturalResult,
  resetTone,
  switchTone,
  toneFor,
} from '../../src/engine/portrait/toneMode.ts'
import { pack } from '../../src/engine/masks/raster.ts'

function face(x: number) {
  const row = Array.from({ length: 468 }, () => ({ x, y: 0.5 }))
  row[10].y = 0.3
  row[152].y = 0.7
  return row
}
const points = { faces: [face(0.25), face(0.75)], bodies: [] }
const map = pack(2, 2, 3, new Uint8Array(12).fill(192))
const patches: RepairPatch[] = [0, 1].map((face) => ({
  face,
  x: face * 0.5,
  y: 0,
  w: 0.5,
  h: 1,
  count: 4,
  map,
}))
const edit = (): Edit => {
  const base = blank()
  return {
    ...base,
    portrait: keepLandmarks(base, points),
    complexion: { strength: 61, texture: 33, patches },
  }
}
const choices = { repair: 'hybrid', tone: 'neural', canRepair: true, canTone: true }

test('经典与 AI 匀肤切换保留单人强度、肌理、手调零值和已算图层', () => {
  const first = edit().complexion!
  const own = switchTone(first, 0, 'neural', { strength: 73, texture: 80 })
  const paused = switchTone(own, 0, 'classic')
  assert.equal(paused.patches, patches)
  assert.equal(paused.people![0].strength, 0)
  assert.equal(toneFor(paused, 0).neural, false)
  assert.equal(toneFor(paused, 1).neural, true)
  const recovered = switchTone(JSON.parse(JSON.stringify(paused)), 0, 'neural')
  assert.deepEqual(toneFor(recovered, 0).settings, { strength: 73, texture: 80 })
  const zero = switchTone(recovered, 0, 'neural', { strength: 0, texture: 13 })
  assert.equal(toneFor(zero, 0).neural, true)
  const zeroAgain = switchTone(switchTone(zero, 0, 'classic'), 0, 'neural')
  assert.deepEqual(toneFor(zeroAgain, 0).settings, { strength: 0, texture: 13 })
  assert.equal(toneFor(resetTone(zeroAgain, 0), 0).settings.strength, 61)
  assert.equal(toneFor(first, 0).settings.strength, 61)
})

test('全局暂停不覆盖单人、全局重置清除历史强度，重新同步可以覆盖暂停', () => {
  const layer = switchTone(edit().complexion, 0, 'neural', { strength: 45, texture: 8 })
  const paused = switchTone(layer, null, 'classic')
  assert.equal(paused.strength, 0)
  assert.equal(toneFor(paused, 0).neural, true)
  assert.equal(toneFor(paused, 1).neural, false)
  assert.equal(switchTone(paused, null, 'neural').strength, 61)
  const reset = resetTone(paused, null)!
  assert.equal(toneFor(reset, null).settings.strength, 65)
  assert.equal(toneFor(reset, 0).settings.strength, 45)
  assert.equal(resetTone(reset, 0), undefined)
  const synced = updateComplexion(switchTone(layer, 0, 'classic'), { strength: 38, texture: 67 }, 0)
  assert.deepEqual(toneFor(synced, 0).settings, { strength: 38, texture: 67 })
  assert.equal(toneFor(synced, 0).neural, true)
  assert.equal(toneFor({ ...paused, strength: 52, manual: false }, null).neural, true)
})

test('全局与局部切换改变对应像素，不触碰未选人物，恢复关前结果', () => {
  class Frame {
    width: number
    height: number
    data: Uint8ClampedArray
    constructor(width: number, height: number) {
      this.width = width
      this.height = height
      this.data = new Uint8ClampedArray(width * height * 4).fill(96)
    }
  }
  const old = Object.getOwnPropertyDescriptor(globalThis, 'ImageData')
  Object.defineProperty(globalThis, 'ImageData', { value: Frame, configurable: true })
  try {
    const frame = new Frame(8, 4) as ImageData
    const original = edit().complexion!
    const apply = (layer: ComplexionEdit) => applyComplexion(frame, layer)
    const active = apply(original)
    const paused = switchTone(original, 1, 'classic')
    const partial = apply(paused)
    assert.ok(partial.data[0] > 96)
    assert.equal(partial.data[0], active.data[0])
    assert.equal(partial.data[7 * 4], frame.data[7 * 4])
    assert.notEqual(partial.data[7 * 4], active.data[7 * 4])
    const stopped = switchTone(paused, null, 'classic')
    assert.equal(apply(stopped), frame)
    assert.equal(hasActiveTone({ ...edit(), complexion: stopped }), false)
    assert.deepEqual(apply(switchTone(paused, 1, 'neural')), active)
  } finally {
    if (old) Object.defineProperty(globalThis, 'ImageData', old)
    else Reflect.deleteProperty(globalThis, 'ImageData')
  }
})

test('经典对照优先沿用原有调整，否则仅在实际处理的人脸显示等强度匀肤，原编辑不变', () => {
  const current = edit()
  current.complexion = switchTone(current.complexion, 1, 'classic')
  current.repair = setRepair(undefined, null, { mode: 'hybrid', protect: true })
  const before = classicToneEdit(current, 2)
  assert.equal(before.complexion, undefined)
  assert.equal(before.repair, current.repair)
  assert.equal(before.individuals.length, 1)
  assert.equal(before.individuals[0].x, 0.25)
  assert.ok(Math.abs(before.individuals[0].size - 0.2) < 1e-6)
  assert.equal(before.individuals[0].even, 61)
  assert.equal(current.individuals.length, 0)
  const manual = adjust({ ...current, face: before.individuals[0] }, { smooth: 17, even: 28, brighten: 9 })
  assert.equal(classicToneEdit(manual, 2).individuals, manual.individuals)
  assert.equal(hasActiveTone(current), true)
  assert.equal(hasActiveTone(current, 0), true)
  assert.equal(hasActiveTone(current, 1), false)
  current.complexion = { ...current.complexion, patches: patches.map((p) => ({ ...p, count: 0 })) }
  assert.equal(hasActiveTone(current), false)
  assert.equal(classicToneEdit(current, 2).individuals.length, 0)
})

test('自然美肤使用可用默认方式，自动结果随偏好变更，明确经典选择仅锁定对应范围', () => {
  const base = blank()
  assert.deepEqual(naturalMethods(base, null, choices), { mode: 'hybrid', neural: true })
  assert.deepEqual(naturalMethods(base, null, { ...choices, repair: 'neural' }), {
    mode: 'neural',
    neural: true,
  })
  assert.deepEqual(naturalMethods(base, null, { ...choices, canRepair: false, canTone: false }), {
    mode: 'classic',
    neural: false,
  })
  const fast = { ...choices, repair: 'classic', tone: 'classic' }
  for (const who of [null, 0]) {
    const generated = edit()
    generated.repair = setRepair(undefined, who, { mode: 'hybrid', protect: true })
    generated.complexion = switchTone(generated.complexion, who, 'neural')
    assert.deepEqual(naturalMethods(naturalResult(base, generated, who), who, fast), {
      mode: 'classic',
      neural: false,
    })
    const explicit = {
      ...base,
      repair: setRepair(undefined, who, { mode: 'classic', protect: true }),
      complexion: switchTone(undefined, who, 'classic'),
    }
    assert.deepEqual(naturalMethods(explicit, who, choices), { mode: 'classic', neural: false })
    assert.deepEqual(
      naturalMethods(explicit, 1, choices),
      who === null ? { mode: 'classic', neural: false } : { mode: 'hybrid', neural: true },
    )
  }
})
