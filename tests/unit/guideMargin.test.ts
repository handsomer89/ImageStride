import assert from 'node:assert/strict'
import test from 'node:test'
import { entire } from '../../src/engine/generation/geometry.ts'
import { clipPatch, prepareGuide } from '../../src/engine/generation/patch.ts'

function guide(width: number, height: number) {
  const rgba = new Uint8Array(width * height * 4)
  const at = (x: number, y: number) => 4 * (y * width + x)
  return {
    rgba,
    size: { width, height },
    write: (x: number, y: number, value: number) => (rgba[at(x, y)] = value),
    read: (x: number, y: number) => rgba[at(x, y)],
  }
}

test('引导图仍按 24 二值化，未传尺寸时不外扩，非法尺寸和空选区拒绝', () => {
  const raw = Uint8Array.of(23, 12, 99, 0, 24, 101, 111, 3)
  prepareGuide(raw)
  assert.deepEqual([...raw], [0, 0, 0, 255, 255, 255, 255, 255])
  assert.throws(() => prepareGuide(raw, { width: 1, height: 1 }), /尺寸/)
  assert.throws(() => prepareGuide(raw, { width: 0.5, height: 4 }), /尺寸/)
  assert.throws(() => prepareGuide(new Uint8Array(12), { width: 3, height: 1 }), /太小/)
})

test('贴边选区向有效画幅内留一格，不跨行，不残留非黑白值', () => {
  const g = guide(6, 5)
  g.write(5, 2, 24)
  g.write(0, 0, 200)
  prepareGuide(g.rgba, g.size)
  const rows = ['110000', '100001', '000011', '000001', '000000']
  rows.forEach((line, y) => {
    for (let x = 0; x < line.length; x++) {
      const v = Number(line[x]) * 255
      const p = (y * line.length + x) * 4
      assert.deepEqual([...g.rgba.subarray(p, p + 4)], [v, v, v, 255])
    }
  })
})

test('只扩展外侧，四周及对角方向封闭的手绘孔均保留，合成时余量仍透明', () => {
  const g = guide(11, 11)
  for (let y = 2; y <= 8; y++) for (let x = 2; x <= 8; x++) g.write(x, y, 255)
  for (const i of [2, 3, 4, 6]) g.write(i, i, 0)
  const alpha = g.rgba.filter((_, i) => i % 4 === 0)
  const original = alpha.slice()
  prepareGuide(g.rgba, g.size)
  assert.equal(g.read(1, 5), 255)
  assert.equal(g.read(2, 2), 255)
  for (const i of [3, 4, 6]) assert.equal(g.read(i, i), 0)
  const data = new Uint8ClampedArray(g.rgba.length).fill(255)
  clipPatch({ ...g.size, data } as ImageData, entire, { ...g.size, alpha }, alpha)
  assert.deepEqual(alpha, original)
  assert.deepEqual([...data.filter((_, i) => i % 4 === 3)], [...original])
})

test('引导图余量随推理像素在一至三格之间变化，外扩不继续蔓延', () => {
  for (const [size, margin] of [
    [32, 1],
    [768, 2],
    [1280, 3],
  ]) {
    const g = guide(size, size)
    const c = size / 2
    g.write(c, c, 255)
    prepareGuide(g.rgba, g.size)
    assert.equal(g.read(c + margin, c), 255)
    assert.equal(g.read(c, c - margin - 1), 0)
  }
})
