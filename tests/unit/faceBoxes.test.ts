import test from 'node:test'
import assert from 'node:assert/strict'
import { faceMark, orientDetections, placeMark } from '../../src/features/portrait/faceBoxGeometry.ts'
import { blank, transform, type Crop, type Photo } from '../../src/core/model.ts'
import type { Point } from '../../src/engine/portrait/types.ts'

const full = { x: 0, y: 0, w: 1, h: 1 }
const pane = { w: 900, h: 670 }
const frame = { x: 50, y: 65, w: 800, h: 540 }
function mesh(x = 0.32, y = 0.41) {
  const row: Point[] = Array.from({ length: 478 }, () => ({ x, y }))
  row[10].y -= 0.14
  row[152].y += 0.14
  row[234].x -= 0.07
  row[454].x += 0.07
  return row
}
function center(rect: Crop) {
  return [rect.x + rect.w / 2, rect.y + rect.h / 2]
}
function close(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-8, actual + ' vs ' + expected)
}

test('原始轮廓与宽高分别映射，点位和原始人物编号不改动', () => {
  const points = mesh()
  const snapshot = structuredClone(points)
  const mark = faceMark(points, 5)!
  const box = placeMark(mark, full, frame, pane)!
  assert.equal(box.index, 5)
  close(center(box)[0], 0.32 * frame.w)
  close(center(box)[1], 0.41 * frame.h)
  assert.deepEqual(points, snapshot)
  assert.equal(faceMark([], 0), undefined)
  points[10].x = NaN
  assert.equal(faceMark(points, 0), undefined)
})

test('裁剪与平移不重复加偏移，框随照片等比放大，移出窗口不进入焦点列表', () => {
  const box = faceMark(mesh(), 1)!
  const crop = { x: 0.12, y: 0.09, w: 0.7, h: 0.8 }
  const first = placeMark(box, crop, frame, pane)!
  const zoomed = { x: -150, y: -280, w: 2 * frame.w, h: 2 * frame.h }
  const second = placeMark(box, crop, zoomed, pane)!
  close(center(first)[0] / frame.w, (0.32 - crop.x) / crop.w)
  close(center(first)[1] / frame.h, (0.41 - crop.y) / crop.h)
  close(center(second)[0], center(first)[0] * 2)
  close(center(second)[1], center(first)[1] * 2)
  assert.equal(placeMark(box, crop, { ...zoomed, x: -1300 }, pane), undefined)
  assert.equal(placeMark(box, { ...crop, x: 0.5 }, frame, pane), undefined)
  const partial = placeMark(box, { ...crop, x: 0.32 }, frame, pane)!
  assert.equal(partial.x, 0)
  close(partial.w, first.w / 2)
  assert.equal(placeMark(box, { ...crop, w: 0 }, frame, pane), undefined)
})

test('带裁剪的真实编辑旋转和翻转后，沿已变换的轮廓定位一次', () => {
  const edit = blank()
  edit.crop = { x: 0.13, y: 0.11, w: 0.67, h: 0.76 }
  edit.portrait = {
    landmarks: { faces: [mesh()], bodies: [] },
    manual: [],
    values: {},
    people: {},
    bodies: {},
  }
  const shot = { width: 1536, height: 1024, edit } as Photo
  const first = placeMark(faceMark(mesh(), 0)!, edit.crop, frame, pane)!
  const [x, y] = center(first)
  for (const rotate of [false, true]) {
    const next = transform(shot, rotate)
    const oriented = rotate ? { ...frame, w: frame.h, h: frame.w } : frame
    const target = placeMark(faceMark(next.portrait!.landmarks.faces[0], 0)!, next.crop!, oriented, pane)!
    close(center(target)[0], rotate ? frame.h - y : frame.w - x)
    close(center(target)[1], rotate ? x : y)
    close(target.w, rotate ? first.h : first.w)
    close(target.h, rotate ? first.w : first.h)
  }
})

test('未落盘定位随所有旋转和镜像组合变换，与项目变换一致，保留姿态置信度和人脸顺序', () => {
  const points = { faces: [mesh(), mesh(0.7, 0.24)], bodies: [[{ x: 0.41, y: 0.22, visibility: 0.82 }]] }
  const snapshot = structuredClone(points)
  for (let turns = 0; turns < 4; turns++) {
    for (const mirror of [true, false]) {
      const edit = blank()
      edit.rotation = turns
      edit.mirror = mirror
      edit.portrait = { landmarks: points, manual: [], values: {}, people: {}, bodies: {} }
      for (const rotate of [true, false]) {
        const next = transform({ width: 1200, height: 900, edit } as Photo, rotate)
        const prior = orientDetections(points, edit, next)
        const expected = next.portrait!.landmarks
        for (const key of ['faces', 'bodies'] as const) {
          expected[key].forEach((row, i) =>
            row.forEach((p, j) => {
              close(prior[key][i][j].x, p.x)
              close(prior[key][i][j].y, p.y)
            }),
          )
        }
        assert.equal(prior.bodies[0][0].visibility, 0.82)
      }
    }
  }
  assert.deepEqual(points, snapshot)
})
