import assert from 'node:assert/strict'
import test from 'node:test'
import { skinSubject, skinTrial } from '../../src/features/models/skinRecipe.ts'
import { valuesFor } from '../../src/engine/portrait/settings.ts'
import { processImage } from '../../src/engine/imaging.ts'

const size = { width: 512, height: 256 }
function face(x: number, radius: number) {
  const points = Array.from({ length: 478 }, () => ({ x, y: 0.5 }))
  points[10].y -= radius / size.height
  points[152].y += radius / size.height
  points[234].x -= (radius * 0.8) / size.width
  points[454].x += (radius * 0.8) / size.width
  return points
}
const group = { faces: [face(0.2, 56), face(0.74, 96)], bodies: [] }
const target = skinSubject(group, size, 'repair')

test('合照试算只改变指定人脸，过小或失效的目标不自动换成其他人', () => {
  const faces = [group.faces[0], face(0.44, 12), group.faces[1]]
  const selection = skinSubject({ faces, bodies: [] }, size, 'repair', 0)
  assert.deepEqual(
    selection.options.map((option) => option.index),
    [0, 2],
  )
  assert.equal(selection.index, 0)
  assert.deepEqual(skinTrial('repair', 'hybrid', selection).edit.portrait!.people, {
    0: { acne: 75, spots: 75 },
  })
  assert.throws(() => skinSubject({ faces, bodies: [] }, size, 'repair', 1), /重新选择/)
})

test('人像对照选择可用的最大脸，保留合照顺序和其他人定位，忽略缺损或越界的脸', () => {
  const broken = face(0.3, 122)
  broken[20].x = NaN
  const points = { faces: [...group.faces, broken, face(1.3, 129), []], bodies: [] }
  for (const feature of ['repair', 'tone', 'texture'] as const) {
    const main = skinSubject(points, size, feature)
    assert.equal(main.index, 1)
    assert.equal(main.points, points)
    assert.deepEqual(main.face, { x: 0.74, y: 0.5, size: 192 / 512 })
  }
  assert.equal(points.faces[0], group.faces[0])
  assert.equal(points.faces[1], group.faces[1])
})

test('无脸、过小和不支持的模式明确报错。经典磨皮无需 AI 的最小裁片尺寸', () => {
  const tiny = { faces: [face(0.5, 26)], bodies: [] }
  assert.throws(() => skinSubject({ faces: [], bodies: [] }, size, 'repair'), /未定位到人脸/)
  for (const feature of ['repair', 'tone'] as const)
    assert.throws(() => skinSubject(tiny, size, feature), /人脸太小/)
  assert.equal(skinSubject(tiny, size, 'texture').index, 0)
  for (const feature of ['repair', 'tone', 'texture'] as const)
    assert.throws(() => skinTrial(feature, 'unknown', target), /未找到/)
})

test('三种祛瑕试算共用定位和痘斑强度，AI 开启深色痣保护，合照其他人物不参与试算', () => {
  const before = structuredClone(group)
  for (const id of ['neural', 'classic', 'hybrid']) {
    const trial = skinTrial('repair', id, target)
    assert.deepEqual(trial.repair, id === 'classic' ? undefined : { mode: id, protect: true })
    assert.equal(trial.edit.portrait!.landmarks, group)
    assert.deepEqual(trial.edit.portrait!.people, { 1: { acne: 75, spots: 75 } })
    assert.equal(valuesFor(trial.edit.portrait, { face: 0 }).acne, 0)
    assert.equal(valuesFor(trial.edit.portrait, { face: 0 }).spots, 0)
    assert.equal(trial.edit.individuals.length, 0)
    assert.equal(trial.tone, undefined)
  }
  assert.deepEqual(group, before)
})

test('同强度磨皮和匀肤各自独立，经典均匀肤色和质感磨皮只改变目标脸附近的像素', () => {
  assert.deepEqual(skinTrial('tone', 'neural', target).tone, { strength: 65, texture: 40 })
  for (const [id, key] of [
    ['frequency', 'frequency'],
    ['neutral', 'neutralGray'],
  ]) {
    const { edit } = skinTrial('texture', id, target)
    assert.deepEqual(edit.portrait!.people, { 1: { [key]: 60 } })
    assert.deepEqual(edit.individuals, [])
  }
  class Frame {
    width: number
    height: number
    data: Uint8ClampedArray
    constructor(width: number, height: number) {
      this.width = width
      this.height = height
      this.data = new Uint8ClampedArray(width * height * 4)
    }
  }
  Object.assign(globalThis, { ImageData: Frame })
  const raw = new ImageData(size.width, size.height)
  for (let i = 0; i < raw.data.length; i += 4) raw.data.set([182 + (i % 8) * 3, 137, 101, 255], i)
  const before = raw.data.slice()
  for (const [feature, id] of [
    ['tone', 'classic'],
    ['texture', 'smooth'],
  ] as const) {
    const { edit } = skinTrial(feature, id, target)
    assert.equal(edit.individuals.length, 1)
    assert.equal(edit.individuals[0].smooth, feature === 'texture' ? 60 : 0)
    assert.equal(edit.individuals[0].even, feature === 'tone' ? 65 : 0)
    const output = processImage(raw, edit.values, edit.individuals)
    assert.deepEqual(raw.data, before)
    assert.ok(output.data.some((n, i) => n !== before[i]))
    for (let y = 0; y < size.height; y++) {
      const start = 4 * size.width * y
      assert.deepEqual(output.data.subarray(start, start + 4 * 230), before.subarray(start, start + 4 * 230))
    }
  }
})
