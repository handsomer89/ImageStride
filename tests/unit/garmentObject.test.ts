import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyGarment,
  garmentConfig,
  manualGarment,
  paintGarment,
  transformGarment,
  type GarmentEdit,
} from '../../src/engine/garment/index.ts'
import { protectHeldObject } from '../../src/engine/garment/objectGuard.ts'
import { garmentWeights } from '../../src/engine/garment/selection.ts'
import { pack, unpack, transformMap } from '../../src/engine/masks/raster.ts'
import {
  guardPoints,
  noGuardPoints,
  maxGuardPoints,
  guardQueue,
  type GuardPrediction,
} from '../../src/features/garment/guardPoints.ts'
class Frame {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(w: number, h: number) {
    this.width = w
    this.height = h
    this.data = new Uint8ClampedArray(w * h * 4)
  }
}
Object.assign(globalThis, { ImageData: Frame })
function map(w: number, h: number, coverage: (x: number, y: number) => number) {
  return pack(
    w,
    h,
    1,
    Uint8Array.from({ length: w * h }, (_, i) => coverage(i % w, Math.floor(i / w))),
  )
}
function sample(w = 120, h = 74): GarmentEdit {
  const raw = new Uint8Array(w * h * 2)
  for (let i = 0; i < w * h; i++) {
    const x = i % w
    raw[i] = x < 10 ? 0 : x < 20 ? 12 : 26
    raw[w * h + i] = x === 20 ? 187 : 255
  }
  return { map: pack(w, h, 2, raw), dyeHue: 220, dye: 90, divider: { from: 'right', position: 45 } }
}
test('保护花束仅变动原衣物中的物件，保留已有笔画与分界，选区可继续修正', () => {
  const base = paintGarment(sample(), { mode: 'remove', points: [{ x: 0.8, y: 0.5, r: 0.055 }] })
  const old = unpack(base.custom!).slice()
  const selected = map(240, 148, (x, y) => ((x - 120) ** 2 + (y - 74) ** 2 < 35 ** 2 ? 255 : 0))
  const result = protectHeldObject(base, selected)
  assert.equal(result.issue, '')
  assert.ok(result.fraction > 0.07 && result.fraction < 0.17)
  assert.ok(result.edit)
  assert.equal(result.edit.map, base.map)
  assert.equal(result.edit.divider, base.divider)
  assert.deepEqual(garmentConfig(result.edit), { dyeHue: 220, dye: 90 })
  assert.deepEqual(unpack(base.custom!), old)
  assert.equal(result.remaining[37 * 120 + 96], 0)
  assert.equal(result.excluded[37 * 120 + 96], 0)
  assert.equal(result.excluded[37 * 120 + 60], 255)
  assert.equal(result.remaining[37 * 120 + 60], 0)
  assert.equal(garmentWeights(base)[37 * 120 + 20], result.remaining[37 * 120 + 20])
  const repaired = paintGarment(result.edit, { mode: 'add', points: [{ x: 0.5, y: 0.5, r: 0.05 }] })
  assert.equal(garmentWeights(repaired)[37 * 120 + 60], 255)
  const photo = new ImageData(240, 148)
  for (let i = 0; i < photo.data.length; i += 4) photo.data.set([202, 186, 174, 255], i)
  const compared = applyGarment(photo, result.edit)
  const pixel = (p: ImageData, x: number) =>
    Array.from(p.data.subarray((74 * 240 + x) * 4, (74 * 240 + x + 1) * 4))
  assert.deepEqual(pixel(compared, 120), pixel(photo, 120))
  assert.notDeepEqual(pixel(compared, 67), pixel(photo, 67))
  assert.deepEqual(pixel(compared, 192), pixel(photo, 192))
  assert.deepEqual(pixel(compared, 25), pixel(photo, 25))
})
test('单通道保护不会重复衰减原笔刷或皮肤保护边缘，手绘模式可照常使用', () => {
  const base = sample()
  const object = map(120, 74, (x, y) => (x === 60 ? 110 : x >= 65 && x <= 72 && y >= 20 ? 255 : 0))
  const result = protectHeldObject(base, object)
  assert.ok(result.edit)
  assert.equal(unpack(result.edit.custom!)[20], 187)
  assert.equal(result.remaining[20], garmentWeights(base)[20])
  assert.ok(result.remaining[60] > 128 && result.remaining[60] < 255)
  const repeated = protectHeldObject(result.edit, object)
  assert.equal(repeated.edit, undefined)
  assert.equal(repeated.fraction, 0)
  const manual = manualGarment(120, 74)
  const full = { ...manual, custom: map(120, 74, () => 255) }
  const updated = protectHeldObject(full, object)
  assert.equal(updated.edit?.manual, true)
  assert.equal(updated.remaining[0], 255)
  assert.equal(updated.remaining[35 * 120 + 68], 0)
})
test('小物件低分辨率投影保留细带。原画面旋转和水平翻转前后结果相同', () => {
  const garment = sample()
  const ribbon = map(480, 296, (x, y) => (x === 200 && y < 192 ? 255 : 0))
  const result = protectHeldObject(garment, ribbon)
  assert.ok(result.edit)
  assert.equal(result.excluded[120 + 50], 255)
  assert.equal(result.excluded[120 + 51], 0)
  for (const rotate of [true, false]) {
    const other = protectHeldObject(transformGarment(garment, rotate), transformMap(ribbon, rotate))
    assert.deepEqual(other.edit?.custom, transformMap(result.edit.custom!, rotate))
  }
})
test('误选整件衣物、未覆盖衣物和错用多通道蒙版不能提交', () => {
  const base = sample()
  for (const cover of [
    map(20, 12, () => 255),
    map(120, 74, (x) => (x < 10 ? 255 : 0)),
    map(120, 74, () => 5),
  ]) {
    const result = protectHeldObject(base, cover)
    assert.ok(result.issue)
    assert.equal(result.edit, undefined)
  }
  assert.throws(() => protectHeldObject(base, base.map), /单通道/)
  assert.equal(base.custom, undefined)
})
test('点选须先加后减，最多 24 点，撤销后重新加点清空重做，重选也能撤销', () => {
  const point = { x: 0.21, y: 0.3, positive: true }
  assert.equal(guardPoints(noGuardPoints, { ...point, positive: false }), noGuardPoints)
  for (const x of [NaN, -0.5, 1.1, Infinity])
    assert.equal(guardPoints(noGuardPoints, { ...point, x }), noGuardPoints)
  const one = guardPoints(noGuardPoints, point)
  const two = guardPoints(one, { x: 0.7, y: 0.5, positive: false })
  const undo = guardPoints(two, 'undo')
  assert.deepEqual(undo.current, one.current)
  assert.deepEqual(guardPoints(undo, 'redo'), two)
  let next = guardPoints(undo, { ...point, x: 0.57 })
  assert.equal(next.future.length, 0)
  for (let i = 0; i < 50; i++) next = guardPoints(next, { ...point, x: i / 50 })
  assert.equal(next.current.length, maxGuardPoints)
  const empty = guardPoints(next, 'reset')
  assert.equal(empty.current.length, 0)
  assert.deepEqual(guardPoints(empty, 'undo').current, next.current)
  assert.equal(noGuardPoints.current.length, 0)
})
test('快速连点只排队最新一版，保持当前编码，重选和关闭后旧结果不会覆盖预览', async () => {
  const first = [{ x: 0.21, y: 0.31, positive: true }]
  const second = [...first, { x: 0.28, y: 0.49, positive: true }]
  const third = [...second, { x: 0.57, y: 0.5, positive: false }]
  const jobs: { count: number; signal: AbortSignal; resolve: (n: number) => void }[] = []
  const outputs: GuardPrediction<number>[] = []
  const queue = guardQueue<number>(
    (points, signal) => new Promise((resolve) => jobs.push({ count: points.length, signal, resolve })),
    (result) => outputs.push(result),
  )
  queue.update(first)
  queue.update(second)
  queue.update(third)
  assert.equal(jobs.length, 1)
  jobs[0].resolve(1)
  await Promise.resolve()
  assert.equal(jobs[0].signal.aborted, false)
  assert.equal(outputs.length, 0)
  assert.deepEqual(
    jobs.map((job) => job.count),
    [1, 3],
  )
  jobs[1].resolve(3)
  await Promise.resolve()
  assert.equal(outputs[0].points, third)
  assert.equal(outputs[0].protection, 3)
  queue.update(second)
  queue.update()
  jobs[2].resolve(2)
  await Promise.resolve()
  assert.equal(outputs.length, 1)
  queue.update(first)
  queue.close()
  assert.equal(jobs[3].signal.aborted, true)
  jobs[3].resolve(1)
  await Promise.resolve()
  queue.update(second)
  assert.equal(jobs.length, 4)
  assert.equal(outputs.length, 1)
})
