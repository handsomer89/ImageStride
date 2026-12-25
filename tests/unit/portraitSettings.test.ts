import test from 'node:test'
import assert from 'node:assert/strict'
import { changePortrait, selectPortrait, subjects, valuesFor } from '../../src/engine/portrait/settings.ts'
import { blank, modified, scaledPreset, transform, type Photo } from '../../src/core/model.ts'

function face(x: number) {
  const points = Array.from({ length: 478 }, () => ({ x, y: 0.4 }))
  points[10].y = 0.3
  points[152].y = 0.5
  return points
}
const landmarks = {
  faces: [face(0.2), face(0.7)],
  bodies: [[{ x: 0.7, y: 0.42, visibility: 0.8 }], [{ x: 0.95, y: 0.65, visibility: 0.7 }]],
}

test('人脸与骨架按位置一一配对，保留未配对的骨架', () => {
  assert.deepEqual(subjects(landmarks, 1.5), [{ face: 0 }, { face: 1, body: 0 }, { body: 1 }])
  const original = changePortrait(undefined, landmarks, { acne: 20, waist: 15 })
  const one = { face: 1, body: 0 }
  const adjusted = changePortrait(original, landmarks, { acne: 0, waist: 55 }, one)
  const next = changePortrait(adjusted, landmarks, { acne: 65, waist: 30 })
  assert.equal(valuesFor(next, one).acne, 0)
  assert.equal(valuesFor(next, { face: 0 }).acne, 65)
  assert.equal(valuesFor(next, one).waist, 55)
  const reset = changePortrait(next, landmarks, { acne: 0, waist: 0 }, one, 'reset')
  assert.equal(valuesFor(reset, one).acne, 65)
  assert.equal(valuesFor(reset, one).waist, 30)
  assert.equal(valuesFor(original, one).waist, 15)
})

test('同步保留手动设零与单人覆盖，预设缩放不含坐标', () => {
  const target = changePortrait(undefined, landmarks, { spots: 0, slimFaceRight: 0 })
  const next = changePortrait(
    target,
    landmarks,
    { spots: 40, slimFace: 45, slimFaceRight: 45, eyeSize: -16 },
    undefined,
    'protect',
  )!
  assert.equal(valuesFor(next).spots, 0)
  assert.equal(valuesFor(next).slimFaceRight, 0)
  const portrait = selectPortrait(next.values, ['eyeSize', 'slimFace', 'slimFaceRight'])
  const scaled = scaledPreset({ name: 'test', portrait, values: {} }, 50)
  assert.deepEqual(scaled.portrait, { eyeSize: -8, slimFace: 23, slimFaceRight: 0 })
  assert.equal(changePortrait(undefined, { faces: [], bodies: [] }, portrait), undefined)
  assert.equal(modified({ ...blank(), portrait: target }), false)
  assert.equal(modified({ ...blank(), portrait: next }), true)
})

test('旋转及翻转保留姿态置信度与眼部左右值，原坐标只读', () => {
  const portrait = changePortrait(undefined, landmarks, { eyeSize: 28, eyeSizeRight: 0 })
  const photo = { edit: { ...blank(), portrait }, width: 800, height: 600 } as Photo
  const rotated = transform(photo, true).portrait!
  const flipped = transform(photo, false).portrait!
  assert.equal(rotated.landmarks.faces[0][1].y, 0.2)
  assert.equal(flipped.landmarks.faces[0][1].x, 0.8)
  assert.equal(rotated.landmarks.bodies[0][0].visibility, 0.8)
  assert.equal(flipped.values.eyeSizeRight, 0)
  assert.equal(landmarks.faces[0][1].x, 0.2)
})
