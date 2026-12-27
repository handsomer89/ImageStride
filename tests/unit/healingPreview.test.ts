import assert from 'node:assert/strict'
import test from 'node:test'
import { applyHealing, type HealingStroke } from '../../src/engine/healing/index.ts'
import { createHealingPreview, type HealingFrame } from '../../src/engine/healing/preview.ts'
import { stopAtEdge } from '../../src/features/healing/viewport.ts'

class Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(w: number, h: number) {
    this.width = w
    this.height = h
    this.data = new Uint8ClampedArray(w * h * 4)
  }
}
Object.assign(globalThis, { ImageData: Pixels })
function pattern() {
  const src = new ImageData(131, 83)
  for (let y = 0; y < src.height; y++)
    for (let x = 0; x < src.width; x++) {
      src.data.set(
        [(x * 37 + y * 13) % 231, (x * 5 + y * 3) % 255, (y * 23 + x * 13) % 186, x % 8 ? 255 : 113],
        4 * (x + y * src.width),
      )
    }
  return src
}
function updateCanvas(old: Uint8ClampedArray, frame: HealingFrame) {
  const r = frame.dirty,
    { width, data } = frame.result
  if (!r) {
    old.set(data)
    return
  }
  assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.w <= width && r.y + r.h <= frame.result.height)
  for (let j = r.y; j < r.y + r.h; j++) {
    const i = 4 * (j * width + r.x)
    old.set(data.subarray(i, i + 4 * r.w), i)
  }
}

const clone: HealingStroke = {
  mode: 'clone',
  points: [
    { x: 0.52, y: 0.43 },
    { x: 0.69, y: 0.64 },
  ],
  source: { x: 0.14, y: 0.23 },
  radius: 0.12,
  opacity: 0.88,
  feather: 0.74,
}
const patch: HealingStroke = {
  ...clone,
  mode: 'patch',
  source: { x: 0.29, y: 0.51 },
  points: [
    { x: 0.62, y: 0.56 },
    { x: 0.66, y: 0.58 },
  ],
}
const loop: HealingStroke = {
  ...clone,
  mode: 'remove',
  source: { x: 0.53, y: 0.49 },
  lasso: true,
  points: [
    { x: 0.13, y: 0.13 },
    { x: 0.25, y: 0.14 },
    { x: 0.22, y: 0.28 },
    { x: 0.15, y: 0.3 },
  ],
}
const edge: HealingStroke = {
  ...clone,
  source: { x: 0.03, y: 0.12 },
  points: [
    { x: 0.03, y: 0.77 },
    { x: 0.01, y: 1 },
  ],
}

test('局部回放和全尺寸从头处理逐字节一致，替换末笔、连续撤销、重做及修改分支不留旧像素', () => {
  const raw = pattern(),
    input = raw.data.slice()
  for (const budget of [0, 2048, 16 * 1024 * 1024]) {
    const old = raw.data.slice()
    const stack = createHealingPreview(raw, [], budget)
    const newOrigin = { ...patch, source: { x: 0.8, y: 0.51 } }
    const changes = [
      [clone],
      [clone, patch],
      [clone, newOrigin],
      [clone, patch],
      [clone, patch, loop],
      [clone, patch, loop, edge],
      [clone, patch, loop],
      [clone, patch],
      [clone],
      [clone, patch],
      [clone, loop],
      [clone, loop, edge],
      [clone, loop, { ...edge, opacity: 0 }],
      [],
      [clone, loop, edge],
      [clone, loop],
      [clone],
      [edge],
      [edge, clone],
      [edge, clone, patch],
      [edge, clone],
      [],
    ]
    let version = 0
    for (const strokes of changes) {
      const frame = stack.update(strokes)
      assert.equal(frame.version, ++version)
      const exported = applyHealing(raw, strokes)
      updateCanvas(old, frame)
      assert.deepEqual(old, exported.data, '局部刷新覆盖完整变化范围')
      assert.deepEqual(frame.result.data, exported.data)
      assert.deepEqual(frame.before.data, applyHealing(raw, strokes.slice(0, -1)).data)
      assert.deepEqual(raw.data, input)
    }
  }
})

test('长编辑序列复用两份图像缓冲，超出历史块预算时可从原片恢复', () => {
  const raw = pattern()
  const stack = createHealingPreview(raw, [], 2048)
  const backing = new Set<ArrayBufferLike>()
  const strokes: HealingStroke[] = []
  for (let i = 0; i < 100; i++) {
    strokes.push({
      ...clone,
      radius: 0.018,
      source: { x: 0.52, y: 0.42 },
      points: [{ x: ((i % 10) + 0.5) / 10, y: (Math.floor(i / 10) + 0.5) / 10 }],
    })
    const frame = stack.update(strokes)
    if (frame.result !== raw) backing.add(frame.result.data.buffer)
    if (frame.before !== raw) backing.add(frame.before.data.buffer)
    if (i > 2) assert.ok(frame.dirty && frame.dirty.w < 10 && frame.dirty.h < 10)
  }
  assert.equal(backing.size, 2)
  assert.deepEqual(stack.current().result.data, applyHealing(raw, strokes).data)
  for (let i = 0; i < 97; i++) {
    strokes.pop()
    const frame = stack.update(strokes)
    if (i % 11 === 0 || i === 96) assert.deepEqual(frame.result.data, applyHealing(raw, strokes).data)
  }
})

test('亚像素取样触边不整列丢失，四角按有效像素权重合成', () => {
  const raw = new ImageData(32, 32)
  for (let y = 0; y < 32; y++)
    for (let x = 0; x < 32; x++)
      raw.data.set([x === 0 || x === 31 || y === 0 || y === 31 ? 200 : 0, 0, 0, 255], 4 * (32 * y + x))
  for (const [x, y] of [
    [0, 0.5],
    [1, 0.5],
    [0.5, 0],
    [0.5, 1],
    [0, 0],
    [1, 1],
    [0, 1],
    [1, 0],
  ]) {
    const corrected = applyHealing(raw, [
      { ...clone, points: [{ x: 16.5 / 32, y: 16.5 / 32 }], source: { x, y }, opacity: 1, feather: 0 },
    ])
    const i = 4 * (16 * 32 + 16)
    assert.equal(corrected.data[i], x === 0.5 || y === 0.5 ? 100 : 50)
    assert.equal(corrected.data[i + 3], 255)
  }
})

test('超出画幅按移动方向截停，不能将画面外的运动投影到边框', () => {
  const origin = { x: 0.8, y: 0.45 }
  assert.deepEqual(stopAtEdge(origin, { x: 1.2, y: 0.65 }), { x: 1, y: 0.55 })
  const left = stopAtEdge(origin, { x: -0.8, y: 0.65 })
  assert.deepEqual(left, { x: 0, y: 0.55 })
  assert.deepEqual(stopAtEdge({ x: 0.4, y: 0.8 }, { x: 0.6, y: 1.2 }), { x: 0.5, y: 1 })
  const top = stopAtEdge({ x: 0.5, y: 0.1 }, { x: 0.8, y: -0.2 })
  assert.ok(Math.abs(top.x - 0.6) < 1e-10 && top.y < 1e-10)
})
