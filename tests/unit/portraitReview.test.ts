import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyFaces, defaultRules, measureFaces } from '../../src/engine/portrait/review.ts'
import type { Point } from '../../src/engine/portrait/types.ts'

const width = 400,
  height = 240
function photo(level: (x: number, y: number) => number) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const value = level(x, y)
      data.set([value, value, value, value < 0 ? 0 : 255], 4 * (x + width * y))
    }
  return { data, width, height } as ImageData
}

function mesh({
  center = 200,
  size = 1,
  opening = 0.29,
  otherOpening = opening,
  rightScale = 1,
  smile = false,
} = {}) {
  const face: Point[] = Array.from({ length: 478 }, () => ({ x: center / width, y: 0.5 }))
  function at(id: number, x: number, y: number) {
    face[id] = { x: (center + x * size) / width, y: 0.5 + (y * size) / height }
  }
  at(234, -60, 0)
  at(454, 60, 0)
  at(10, 0, -78)
  at(152, 0, 78)
  for (const [ids, c, w, ratio] of [
    [[33, 133, 160, 144, 159, 145, 158, 153], -26, 24, opening],
    [[362, 263, 385, 380, 386, 374, 387, 373], 26, 24 * rightScale, otherOpening],
  ] as const) {
    at(ids[0], c - w / 2, -20)
    at(ids[1], c + w / 2, -20)
    for (let j = 0; j < 3; j++) {
      at(ids[2 + j * 2], c + ((j - 1) * w) / 4, -20 - (w * ratio) / 2)
      at(ids[3 + j * 2], c + ((j - 1) * w) / 4, -20 + (w * ratio) / 2)
    }
  }
  at(61, -28, 31)
  at(291, 28, 31)
  at(13, 0, smile ? 23 : 31)
  at(14, 0, smile ? 40 : 32)
  return face
}
const clear = photo((x, y) => ((x + y) % 5 < 3 ? 100 : 145))

test('单张照片的眼睑开合比随旋转和水平翻转保持不变，单侧眨眼不误标为双眼闭合', () => {
  const face = mesh({ opening: 0.12 })
  const flipped = face.map((p) => ({ x: 1 - p.x, y: p.y }))
  const rotated = face.map((p) => ({
    x: 0.5 - ((p.y - 0.5) * height) / width,
    y: 0.5 + ((p.x - 0.5) * width) / height,
  }))
  const readings = measureFaces(clear, [face, flipped, rotated])
  assert.equal(readings.length, 3)
  for (const p of readings) assert.ok(Math.abs(p.opening! - 0.12) < 1e-6)
  assert.deepEqual(classifyFaces(readings).flags, ['疑似闭眼'])
  assert.deepEqual(classifyFaces(readings, { ...defaultRules, sensitivity: '弱' }).flags, [])
  const wink = measureFaces(clear, [mesh({ opening: 0.02, otherOpening: 0.3 })])
  assert.deepEqual(classifyFaces(wink).flags, [])
})

test('侧脸只在可见眼睛足够大时给出单眼提示，遮挡、过小和透明像素不作为曝光或清晰度证据', () => {
  const profile = mesh({ opening: 0.06, rightScale: 0.32 })
  const hidden = mesh({ opening: 0.06 })
  hidden[144].visibility = 0.3
  const [side, tiny, partial] = measureFaces(clear, [profile, mesh({ opening: 0.06, size: 0.15 }), hidden])
  assert.equal(side.singleEye, true)
  assert.deepEqual(classifyFaces([side]).flags, ['疑似闭眼'])
  assert.equal(partial.opening, null)
  assert.equal(tiny.opening, null)
  assert.equal(tiny.detail, null)
  assert.equal(tiny.luma, null)
  const transparent = measureFaces(
    photo(() => -1),
    [mesh()],
  )
  assert.deepEqual(classifyFaces(transparent).flags, [])
  assert.equal(transparent[0].detail, null)
  assert.equal(transparent[0].luma, null)
})

test('张口笑豁免和合照人数阈值只影响闭眼标记，不改变检测人数和曝光提示', () => {
  const faces = measureFaces(
    photo(() => 236),
    [mesh({ opening: 0.1, smile: true }), mesh()],
  )
  assert.equal(faces[0].laughing, true)
  const baseline = classifyFaces(faces)
  assert.equal(baseline.people.length, 2)
  assert.ok(!baseline.flags.includes('疑似闭眼'))
  const strict = { ...defaultRules, ignoreLaughter: false, groupLimit: 2 }
  assert.ok(classifyFaces(faces, strict).flags.includes('疑似闭眼'))
  const skipped = classifyFaces(faces, { ...strict, groupLimit: 1 })
  assert.ok(!skipped.flags.includes('疑似闭眼'))
  assert.ok(skipped.flags.includes('面部过亮'))
  assert.equal(skipped.people.length, 2)
})

test('逐脸曝光仅在各自的内接椭圆取样，细节分数受真正的局部边缘影响', () => {
  const image = photo((x, y) => {
    if (y < 54 || y > 188) return 120
    if (x < 174) return 15
    if (x > 226) return (x + y) % 3 === 0 ? 213 : 255
    return 125
  })
  const faces = measureFaces(image, [mesh({ center: 100 }), mesh({ center: 300 })])
  assert.equal(faces[0].shadows, 1)
  assert.equal(faces[1].shadows, 0)
  assert.ok(faces[1].detail! > faces[0].detail!)
  const perFace = classifyFaces(faces)
  assert.deepEqual(perFace.people[0].flags, ['面部偏暗', '面部细节少'])
  assert.deepEqual(perFace.people[1].flags, ['面部过亮'])
  const tolerant = classifyFaces(faces, { ...defaultRules, oneClear: true })
  assert.deepEqual(tolerant.flags, ['面部偏暗', '面部过亮'])
})

test('缺失、无效和不完整的人脸锚点安全跳过，空结果不添加问题标签', () => {
  const invalid = mesh(),
    incomplete = mesh(),
    outside = mesh()
  invalid[454].x = NaN
  incomplete.length = 321
  outside[10].y = -0.3
  const faces = measureFaces(clear, [[], invalid, incomplete, outside])
  assert.deepEqual(faces, [])
  assert.deepEqual(classifyFaces(faces), { people: [], flags: [] })
})
