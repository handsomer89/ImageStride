import assert from 'node:assert/strict'
import test from 'node:test'
import {
  checkObject,
  createObjectQueue,
  includeObject,
  isPointTool,
  pointLimit,
  type ObjectMark,
} from '../../src/engine/generation/object.ts'
import {
  emptyMarks,
  latestObject,
  rasterize,
  updateMarks,
  type Mark,
} from '../../src/engine/generation/marks.ts'
import { pack, type Raster } from '../../src/engine/masks/raster.ts'
import type { ObjectPoint } from '../../src/engine/masks/objectSelection.ts'

const positive = { x: 0.52, y: 0.41, positive: true }
const more = { x: 0.44, y: 0.38, positive: true }
const negative = { x: 0.27, y: 0.23, positive: false }
const clear: ObjectMark = { mode: 'object', points: [], raster: null }
const blank = (width: number, height: number) => ({ width, height, alpha: new Uint8Array(width * height) })
function stripe(start: number, end: number, points = [positive]): ObjectMark {
  const pixels = Uint8Array.from({ length: 20 * 8 }, (_, i) => (i % 20 >= start && i % 20 <= end ? 255 : 0))
  return { mode: 'object', points, raster: pack(20, 8, 1, pixels) }
}
const dab = (x: number, y: number, mode: 'add' | 'remove'): Mark => ({
  mode,
  points: [{ x: (x + 0.5) / 20, y: (y + 0.5) / 8, r: 0.05 }],
})

test('点选层独立于画笔和皮肤保护，减选替换旧预测且保留手绘边界', () => {
  const base = blank(20, 8)
  const skin = new Uint8Array(20 * 8)
  skin[11 + 2 * 20] = 255
  const marks: Mark[] = [stripe(1, 8), dab(1, 5, 'add'), dab(10, 2, 'remove'), { mode: 'protect', skin }]
  const first = rasterize(base, marks)
  const revised = stripe(7, 17, [positive, negative])
  const all = [...marks, revised]
  const result = rasterize(base, all, { base, marks, result: first })
  assert.equal(first.alpha[3], 255)
  assert.equal(result.alpha[3], 0)
  assert.equal(result.alpha[1 + 5 * 20], 255)
  assert.equal(result.alpha[9 + 2 * 20], 255)
  assert.equal(result.alpha[10 + 2 * 20], 0)
  assert.equal(result.alpha[11 + 2 * 20], 0)
  assert.equal(result.alpha[12 + 2 * 20], 255)
  assert.equal(result.alpha[18 + 2 * 20], 0)
  const next = [...all, dab(11, 2, 'add')]
  const fixed = rasterize(base, next, { base, marks: all, result })
  assert.equal(fixed.alpha[11 + 2 * 20], 255)
  assert.deepEqual(fixed, rasterize(base, next))
  assert.equal(result.alpha[11 + 2 * 20], 0)
  assert.ok(!base.alpha.some(Boolean))
})

test('重选保留套索，撤销重做仅从压缩蒙版恢复，历史截断不会恢复旧点', () => {
  const base = blank(20, 8)
  const lasso: Mark = {
    mode: 'lasso',
    points: [
      [0, 0],
      [0.2, 0],
      [0.2, 1],
      [0, 1],
    ].map(([x, y]) => ({ x, y, r: 0.1 })),
  }
  const a = stripe(8, 17),
    b = stripe(9, 16, [positive, negative])
  let state = emptyMarks
  for (const mark of [lasso, a, b]) state = updateMarks(state, { type: 'draw', mark })
  const last = rasterize(base, state.marks)
  assert.equal(latestObject(state.marks), b)
  state = updateMarks(state, { type: 'draw', mark: clear })
  assert.deepEqual(latestObject(state.marks)?.points, [])
  assert.deepEqual(rasterize(base, state.marks), rasterize(base, [lasso]))
  state = updateMarks(state, { type: 'undo' })
  assert.deepEqual(rasterize(base, state.marks), last)
  state = updateMarks(state, { type: 'undo' })
  assert.equal(latestObject(state.marks), a)
  state = updateMarks(state, { type: 'redo' })
  assert.deepEqual(rasterize(base, state.marks), last)
  state = updateMarks(state, { type: 'draw', mark: dab(16, 0, 'remove') })
  assert.equal(state.future.length, 0)
  assert.equal(latestObject(state.marks), b)
  assert.equal(latestObject(updateMarks(state, { type: 'reset' }).marks), undefined)
})

test('点选软边按像素中心缩放，保留基础选区并清除低置信噪声', () => {
  const map = pack(2, 1, 1, Uint8Array.from([0, 255]))
  const mask = blank(4, 2)
  mask.alpha[0] = 91
  checkObject(map)
  includeObject(mask, map)
  assert.deepEqual([...mask.alpha], [91, 64, 191, 255, 0, 64, 191, 255])
  const edge = blank(5, 1)
  includeObject(edge, pack(5, 1, 1, Uint8Array.from([5, 6, 128, 249, 250])))
  assert.deepEqual([...edge.alpha], [0, 6, 128, 249, 255])
  assert.throws(() => checkObject(pack(2, 1, 2, new Uint8Array(4))), /尺寸/)
  assert.throws(() => checkObject(pack(1025, 1, 1, new Uint8Array(1025))), /尺寸/)
  assert.throws(() => checkObject(pack(2, 1, 1, Uint8Array.from([0, 127]))), /没有选到/)
  assert.throws(() => checkObject({ ...map, w: 5 }), /蒙版/)
})

test('同一物件在背景中扣除，在局部重绘中加入，保护软边不会扩大换景区或反复侵蚀', () => {
  const mark: ObjectMark = {
    mode: 'object',
    points: [positive],
    raster: pack(2, 1, 1, Uint8Array.from([0, 255])),
  }
  const foreground: ObjectMark = { ...mark, protect: true }
  const base = blank(4, 2)
  base.alpha.set([91, 255, 255, 255, 255, 100, 23, 0])
  const protectedMask = rasterize(base, [foreground])
  assert.deepEqual([...protectedMask.alpha], [91, 191, 64, 0, 255, 100, 23, 0])
  assert.deepEqual(rasterize(protectedMask, [foreground]), protectedMask)
  assert.deepEqual([...rasterize(base, [mark]).alpha], [91, 255, 255, 255, 255, 100, 191, 255])
  assert.deepEqual([...base.alpha], [91, 255, 255, 255, 255, 100, 23, 0])
})

test('点选保护可扣除手绘背景中的物件，点选修正、重选与撤销重做保留手动笔画', () => {
  const base = blank(20, 8)
  const background: Mark = {
    mode: 'add',
    points: [{ x: 0.5, y: 0.5, r: 0.9 }],
  }
  const first: ObjectMark = { ...stripe(2, 8), protect: true }
  const revision: ObjectMark = { ...stripe(3, 10, [positive, negative]), protect: true }
  const paint = dab(4, 3, 'add')
  const erase = dab(14, 3, 'remove')
  let state = emptyMarks
  for (const mark of [background, first, paint, erase, revision])
    state = updateMarks(state, { type: 'draw', mark })
  const expected = rasterize(base, [background, paint, erase])
  const protectedMask = rasterize(base, state.marks)
  const row = 3 * base.width
  assert.equal(protectedMask.alpha[row + 2], 255)
  assert.equal(protectedMask.alpha[row + 3], 0)
  assert.equal(protectedMask.alpha[row + 4], 255)
  assert.equal(protectedMask.alpha[row + 10], 0)
  assert.equal(protectedMask.alpha[row + 14], 0)
  const cleared = updateMarks(state, { type: 'draw', mark: clear })
  assert.deepEqual(rasterize(base, cleared.marks), expected)
  const undo = updateMarks(cleared, { type: 'undo' })
  assert.deepEqual(rasterize(base, undo.marks), protectedMask)
  assert.deepEqual(rasterize(base, updateMarks(undo, { type: 'redo' }).marks), expected)
  const restart = updateMarks(cleared, { type: 'draw', mark: first })
  const next = rasterize(base, restart.marks, { base, marks: cleared.marks, result: expected })
  assert.equal(next.alpha[row + 4], 0)
  assert.equal(next.alpha[row + 14], 0)
})

type Request = {
  points: readonly ObjectPoint[]
  signal: AbortSignal
  resolve: (value: Raster) => void
  reject: (reason: unknown) => void
}
function detector() {
  const requests: Request[] = [],
    accepted: ObjectMark[] = [],
    errors: unknown[] = []
  const changes: (readonly ObjectPoint[] | undefined)[] = []
  const queue = createObjectQueue({
    detect: (points, signal) =>
      new Promise<Raster>((resolve, reject) => requests.push({ points, signal, resolve, reject })),
    pending: (p) => changes.push(p),
    accept: (mark) => accepted.push(mark),
    fail: (e) => errors.push(e),
  })
  const add = (p: ObjectPoint, room = 256) => queue.add(accepted.at(-1)?.points ?? [], p, room)
  async function finish(index: number, value: Raster = pack(2, 1, 1, Uint8Array.from([255, 0]))) {
    requests[index].resolve(value)
    await Promise.resolve()
  }
  return { queue, requests, accepted, errors, changes, add, finish }
}

test('连续补点串行使用完整点集，每步可单独撤销并避免重复点', async () => {
  const { queue, requests, accepted, errors, changes, add, finish } = detector()
  assert.equal(isPointTool(null), false)
  assert.equal(isPointTool('remove'), false)
  assert.equal(isPointTool('point-remove'), true)
  assert.equal(isPointTool('point-add'), true)
  assert.equal(add(positive), true)
  assert.equal(add({ ...positive }), false)
  add(more)
  add(negative)
  assert.equal(queue.busy, true)
  assert.equal(requests.length, 1)
  assert.deepEqual(changes.at(-1), [positive, more, negative])
  assert.equal(queue.undo(), true)
  assert.deepEqual(changes.at(-1), [positive, more])
  await finish(0)
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[1].points, [positive, more])
  await finish(1)
  assert.equal(queue.busy, false)
  assert.equal(changes.at(-1), undefined)
  assert.equal(queue.undo(), false)
  add(negative)
  await finish(2)
  assert.deepEqual(
    accepted.map((m) => m.points),
    [[positive], [positive, more], [positive, more, negative]],
  )
  assert.deepEqual(errors, [])
})

test('撤销正在处理的点后继续点选，过时结果不会覆盖新选区', async () => {
  const { queue, requests, accepted, errors, changes, add, finish } = detector()
  add(positive)
  assert.equal(queue.undo(), true)
  assert.equal(requests[0].signal.aborted, false)
  add(more)
  await finish(0)
  assert.equal(accepted.length, 0)
  assert.deepEqual(changes.at(-1), [more])
  assert.deepEqual(requests[1].points, [more])
  await finish(1)
  add(negative)
  queue.cancel()
  requests[2].reject(Error('已忽略'))
  await Promise.resolve()
  assert.equal(queue.busy, false)
  assert.deepEqual(
    accepted.map((m) => m.points),
    [[more]],
  )
  assert.deepEqual(errors, [])
})

test('退出工作流会终止在途任务，迟到的消息不会修改状态或干扰下一次使用', async () => {
  const { queue, requests, accepted, errors, changes, add, finish } = detector()
  add(positive)
  add(negative)
  const before = changes.length
  queue.release()
  assert.equal(requests[0].signal.aborted, true)
  assert.equal(queue.busy, false)
  add(more)
  assert.equal(requests.length, 2)
  await finish(0)
  assert.equal(changes.length, before + 1)
  assert.deepEqual(changes.at(-1), [more])
  await finish(1)
  assert.deepEqual(
    accepted.map((m) => m.points),
    [[more]],
  )
  assert.deepEqual(errors, [])
})

test('空蒙版或推理错误只取消依赖该点的预测，已确认的选区可继续补点', async () => {
  const { queue, requests, accepted, errors, changes, add, finish } = detector()
  add(positive)
  await finish(0)
  add(more)
  add(negative)
  await finish(1, pack(2, 1, 1, new Uint8Array(2)))
  assert.equal(queue.busy, false)
  assert.equal(changes.at(-1), undefined)
  assert.equal(requests.length, 2)
  assert.match(String(errors[0]), /没有选到/)
  add(negative)
  assert.deepEqual(requests[2].points, [positive, negative])
  requests[2].reject(Error('离线模型缺失'))
  await Promise.resolve()
  assert.match(String(errors[1]), /模型缺失/)
  assert.deepEqual(
    accepted.map((m) => m.points),
    [[positive]],
  )
  assert.equal(queue.busy, false)
})

test('不提交错误点或超过 24 点和历史空间上限的任务', () => {
  const { queue, requests, add } = detector()
  assert.throws(() => add(negative), /先在物件/)
  assert.throws(() => add({ ...positive, x: NaN }), /照片/)
  assert.throws(() => add({ ...positive, y: 1.1 }), /照片/)
  assert.throws(() => add(positive, 0), /上限/)
  assert.equal(requests.length, 0)
  add({ x: 0, y: 1, positive: true })
  assert.throws(() => add(more, 1), /上限/)
  for (let i = 1; i < pointLimit; i++) add({ ...positive, x: i / pointLimit })
  assert.throws(() => add(negative), /24/)
  assert.equal(requests.length, 1)
  queue.release()
})
