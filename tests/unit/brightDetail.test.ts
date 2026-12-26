import assert from 'node:assert/strict'
import test from 'node:test'
import { adjustMicro } from '../../src/engine/develop/noise.ts'
import {
  developDefaults,
  hasDevelop,
  validDevelop,
  scaledDevelop,
} from '../../src/engine/develop/settings.ts'
import { manualSettings, rawStart, sameDetails } from '../../src/engine/develop/rawRecipes.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'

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
const v = { ...developDefaults, brightDetail: 84 }
function image(base: number) {
  const input = new ImageData(72, 64)
  for (let y = 0; y < input.height; y++)
    for (let x = 0; x < input.width; x++) {
      const tone = base + Math.round(Math.sin((x * Math.PI) / 11) * 8)
      input.data.set([tone + 8, tone, tone - 2, 255], (y * input.width + x) * 4)
    }
  return input
}

test('浅色织物的微反差增加，暗部、透明像素和原始缓冲区不变', () => {
  const dark = image(44)
  assert.deepEqual(adjustMicro(dark, v).data, dark.data)
  const img = image(204)
  for (let i = 0; i < 880; i += 8) img.data.set([41, 20, 234, 0], i)
  const copy = img.data.slice()
  const res = adjustMicro(img, v)
  let before = 0,
    after = 0
  for (let i = 0; i < copy.length; i += 4) {
    if (!copy[i + 3]) assert.deepEqual(res.data.slice(i, i + 4), copy.slice(i, i + 4))
    else {
      assert.equal(res.data[i] - res.data[i + 1], 8)
      assert.equal(res.data[i + 1] - res.data[i + 2], 2)
      before += Math.abs(img.data[i + 1] - 204)
      after += Math.abs(res.data[i + 1] - 204)
    }
  }
  assert.ok(after > 1.47 * before && after < 3 * before)
  assert.deepEqual(img.data, copy)
  assert.equal(adjustMicro(img, { ...v, brightDetail: 0 }), img)
})

test('纯白和高反差硬边不制造纹理或亮边，透明区域不泄露隐藏颜色', () => {
  const input = image(205)
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 72; x++) {
      const tone = x < 22 ? 39 : x < 50 ? 224 : 255
      input.data.set([tone, tone, tone, 255], (y * 72 + x) * 4)
    }
  const other = image(200)
  for (let y = 0; y < 64; y++)
    for (let x = 30; x < 40; x++) {
      input.data.set([176, 182, 184, 0], (y * 72 + x) * 4)
      other.data.set([214, 200, 211, 0], (y * 72 + x) * 4)
    }
  const out = adjustMicro(input, v)
  // A white plateau touching a soft-white one may have real contrast.
  for (let y = 0; y < 64; y++)
    for (let x = 0; x < 72; x++) {
      if (x >= 38 && x < 50) continue
      const i = (y * 72 + x) * 4
      assert.deepEqual(out.data.subarray(i, i + 4), input.data.subarray(i, i + 4))
    }
  const expected = adjustMicro(other, v)
  for (let i = 0; i < other.data.length; i += 4) if (!other.data[i + 3]) other.data.set([0, 0, 0, 0], i)
  const actual = adjustMicro(other, v)
  for (let i = 0; i < other.data.length; i++)
    if (other.data[i - (i % 4) + 3]) assert.equal(actual.data[i], expected.data[i])
})

test('独立亮部细节可序列化、校验、缩放和重置，旧预设不会自动启用', () => {
  assert.equal(hasDevelop(v), true)
  assert.equal(manualSettings(v)?.brightDetail, 84)
  assert.equal(sameDetails(v, developDefaults), false)
  assert.equal(scaledDevelop(v, 50).brightDetail, 42)
  assert.equal(rawStart('标准', v).brightDetail, undefined)
  const p = { name: '亮部细节', values: {}, develop: v }
  assert.deepEqual(parsePresetFile('fabric.islook', serializePreset(p)).preset, p)
  for (const brightDetail of [-1, 101, 12.2, null, false, '99', NaN, undefined]) {
    assert.equal(validDevelop({ ...v, brightDetail }), false)
  }
  assert.equal(validDevelop(developDefaults), true)
  assert.equal(hasDevelop(developDefaults), false)
})
