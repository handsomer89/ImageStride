import assert from 'node:assert/strict'
import test from 'node:test'
import { finishCube } from '../../src/engine/finishing/cube.ts'
import { defaultFinish, applyFinish } from '../../src/engine/finishing/index.ts'
import { applyLut, parseCube, maxCubeBytes } from '../../src/engine/lut.ts'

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

function fixture() {
  const strip = new ImageData(257, 31)
  let seed = 263882
  for (let j = 0; j < strip.data.length; j++)
    strip.data[j] = (seed = Math.imul(seed, 1664525) + 1013904223) >>> 24
  return strip
}

test('导出 LUT 仅含标准 3D Cube 表头和颜色采样；禁用、空白、非法和未知阶数均不导出', () => {
  const cfg = defaultFinish()
  assert.throws(() => finishCube(cfg), /先启用/)
  cfg.post.temp = 18
  assert.throws(() => finishCube({ ...cfg, enabled: false }), /先启用/)
  assert.throws(() => finishCube({ ...cfg, strength: 0 }), /先启用/)
  assert.throws(() => finishCube(cfg, 65 as 33), /17 阶/)
  assert.throws(() => finishCube(Object.assign(cfg, { image: 'test' })), /先启用/)
})

test('红色变化最快，蓝色最慢。单通道反相不改变其余通道或 alpha，支持 17 和 33 阶', () => {
  const source = fixture()
  const cfg = defaultFinish()
  cfg.levels.red.outputWhite = 0
  cfg.levels.red.outputBlack = 255
  const expected = applyFinish(source, cfg)
  for (const size of [17, 33] as const) {
    const text = finishCube(cfg, size)
    const lines = text.trimEnd().split('\n')
    assert.equal(lines.length, 5 + size ** 3)
    assert.ok(text.length < maxCubeBytes)
    assert.equal(lines[2], 'LUT_3D_SIZE ' + size)
    assert.deepEqual(lines[5].split(' ').map(Number), [1, 0, 0])
    assert.deepEqual(lines[5 + size - 1].split(' ').map(Number), [0, 0, 0])
    assert.deepEqual(lines[5 + size * (size - 1)].split(' ').map(Number), [1, 1, 0])
    assert.deepEqual(lines.at(-1)!.split(' ').map(Number), [0, 1, 1])
    const imported = parseCube(text)
    assert.equal(imported.size, size)
    assert.deepEqual(applyLut(source, imported).data, expected.data)
  }
})

test('总强度烘入表格一次。原生管线与重导入 LUT 的误差、透明和可重复性', () => {
  const source = fixture()
  const before = source.data.slice()
  const cfg = defaultFinish()
  cfg.strength = 37
  cfg.levels.green.gamma = 1.15
  cfg.levels.rgb.outputBlack = 12
  cfg.grade.shadows.saturation = 33
  cfg.grade.highlights.saturation = 17
  cfg.calibration.blue.hue = 15
  cfg.selective.red.cyan = -10
  cfg.post.contrast = 13
  cfg.post.exposure = 0.06
  const copy = structuredClone(cfg)
  const target = applyFinish(source, cfg)
  const full = applyFinish(source, { ...cfg, strength: 100 })
  assert.notDeepEqual(full.data, target.data)
  for (const size of [17, 33] as const) {
    const text = finishCube(cfg, size)
    assert.equal(text, finishCube(cfg, size))
    const result = applyLut(source, parseCube(text))
    let sum = 0,
      peak = 0
    for (let i = 0; i < before.length; i++) {
      if ((i & 3) === 3 || !before[i | 3]) assert.equal(result.data[i], before[i])
      const d = Math.abs(result.data[i] - target.data[i])
      sum += d
      peak = Math.max(peak, d)
    }
    assert.ok(peak <= 4, 'LUT 峰值误差 ' + peak)
    assert.ok(sum / before.length < 0.45, 'LUT 平均误差 ' + sum / before.length)
  }
  assert.deepEqual(source.data, before)
  assert.deepEqual(cfg, copy)
})
