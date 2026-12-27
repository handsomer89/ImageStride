import assert from 'node:assert/strict'
import test from 'node:test'
import { subjectMatte } from '../../src/engine/masks/subject.ts'
import { resolveSubjectEdges } from '../../src/engine/masks/subjectEdges.ts'
import { pack, unpack } from '../../src/engine/masks/raster.ts'

const w = 120,
  h = 96
const at = (x: number, y: number) => y * w + x

function picture() {
  const n = w * h
  const image = { width: w, height: h, data: new Uint8ClampedArray(4 * n) } as ImageData
  const labels = new Uint8Array(2 * n),
    fine = new Uint8Array(n)
  function set(x: number, y: number, rgb: number[], probability: number, opacity: number) {
    const i = at(x, y)
    image.data.set([...rgb, 255], i * 4)
    labels[i] = probability >= 128 ? 4 * 6 : 4
    labels[i + n] = Math.max(probability, 255 - probability)
    fine[i] = opacity
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const left = x >= 25 && x < 60 && y > 23
      const right = x >= 65 && x < 96 && y > 32
      set(
        x,
        y,
        left ? [30, 31, 38] : right ? [225, 213, 207] : [95, 12, 26],
        left || right ? 255 : 0,
        (left || right) && (y < 51 || x > 82) ? 255 : 0,
      )
    }
  return { image, labels, fine, set, map: () => pack(w, h, 2, labels), matte: () => pack(w, h, 1, fine) }
}

test('精细抠图补回漏选的深浅衣物，隔开两个人，保留连着主体的物件', () => {
  const p = picture()
  for (let x = 96; x < 109; x++) p.set(x, 45, [240, 227, 200], 0, 255)
  for (let x = 3; x < 6; x++) p.set(x, 94, [100, 20, 30], 0, 255)
  const fine = p.matte(),
    sem = p.map()
  const before = p.image.data.slice(),
    original = p.fine.slice()
  const a = unpack(subjectMatte(p.image, sem, fine))
  assert.equal(a[at(42, 79)], 255)
  assert.equal(a[at(72, 85)], 255)
  assert.equal(a[at(62, 57)], 0)
  assert.equal(a[at(106, 45)], 255)
  assert.equal(a[at(4, 94)], 0)
  assert.deepEqual(p.image.data, before)
  assert.deepEqual(unpack(fine), original)
})

test('快速分区利用原片颜色边界收回背景，不需要运行精细抠图', () => {
  const p = picture()
  for (let x = 24; x < 26; x++)
    for (let y = 28; y < h; y++) p.set(x, y, x === 24 ? [95, 12, 26] : [30, 31, 38], 127, 0)
  const a = unpack(subjectMatte(p.image, p.map()))
  assert.ok(a[at(24, 50)] < 100)
  assert.ok(a[at(25, 50)] > 155)
})

test('空白、全幅或主体位置不相交的辅助分区不替换有效主蒙版', () => {
  const p = picture()
  const fine = p.matte()
  for (const x of [0, 255, 100]) {
    for (let v = 0; v < h; v++)
      for (let u = 0; u < w; u++) {
        const positive = x === 255 || (x === 100 && u < 18)
        p.labels[at(u, v)] = positive ? 24 : 4
        p.labels[at(u, v) + w * h] = 255
      }
    assert.equal(subjectMatte(p.image, p.map(), fine), fine)
  }
})

test('根据颜色连通性清理背景浮点，并保护靠在一起的暗色前景', () => {
  const p = picture()
  const alpha = p.fine.slice(),
    person = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = at(x, y)
      person[i] = alpha[i] = p.labels[i] === 24 ? 255 : 0
      if (x >= 26 && x <= 33 && y >= 34 && y <= 41) person[i] = alpha[i] = 60
      if (x >= 11 && x <= 15 && y >= 65 && y <= 70) {
        person[i] = 20
        alpha[i] = 120
      }
    }
  resolveSubjectEdges(p.image, person, p.fine, alpha)
  assert.equal(alpha[at(30, 38)], 255)
  assert.equal(alpha[at(13, 67)], 0)
})
