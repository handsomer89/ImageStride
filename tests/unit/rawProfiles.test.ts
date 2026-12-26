import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import {
  decodeVariant,
  developDefaults,
  hasDevelop,
  scaledDevelop,
  validDevelop,
  type DevelopSettings,
} from '../../src/engine/develop/settings.ts'
import {
  profilePixels,
  profileTable,
  profileLabels,
  type ProfileId,
} from '../../src/engine/develop/profile.ts'
import { manualSettings, rawStart } from '../../src/engine/develop/rawRecipes.ts'
import { serializePreset, parsePresetFile } from '../../src/core/presetFiles.ts'
const { highlightTable, rollHighlights } = createRequire(import.meta.url)('../../desktop/raw/highlights.cjs')
const data = {
  ...developDefaults,
  profile: { kind: 'portrait', amount: 80 },
  recover: true,
} satisfies DevelopSettings
test('影调配置和高光保护在预设与切换降噪模式时保留，比例只缩放影调强度', () => {
  assert.equal(validDevelop(data), true)
  assert.ok(hasDevelop(data))
  const p = { name: '活动跟拍', values: {}, develop: data }
  assert.deepEqual(parsePresetFile('preset.islook', serializePreset(p)).preset, p)
  assert.deepEqual(manualSettings(rawStart('原始', data)), data)
  assert.deepEqual(scaledDevelop(data, 50).profile, { kind: 'portrait', amount: 40 })
  assert.equal(scaledDevelop(data, 50).recover, true)
  assert.equal(data.profile.amount, 80)
  const ids = [0, 1, 2].flatMap((fbdd) => [
    decodeVariant({ ...developDefaults, fbdd }),
    decodeVariant({ ...data, fbdd }),
  ])
  assert.equal(new Set(ids).size, 6)
  assert.equal(decodeVariant(), 0)
  for (const field of [
    null,
    {},
    [],
    { kind: '__proto__', amount: 1 },
    { kind: 'portrait', amount: 101 },
    { kind: 'vivid', amount: -1 },
    { kind: 'balanced', amount: 1.5 },
    { kind: 'balanced', amount: 1, other: 'x' },
  ])
    assert.equal(validDevelop({ ...data, profile: field }), false)
  for (const recover of [1, 0, 'true', false, null, undefined, {}])
    assert.equal(validDevelop({ ...data, recover }), false)
})
test('影调曲线单调且黑白端点不变，传入的原片与隐藏 RGB 不改', () => {
  for (const kind of Object.keys(profileLabels) as ProfileId[]) {
    for (const amount of [0, 20, 70, 100]) {
      const table = profileTable({ kind, amount })
      assert.equal(table[0], 0)
      assert.equal(table[255], 255)
      assert.ok(table.every((v, i) => !i || v >= table[i - 1]))
      if (!amount) assert.ok(table.every((v, i) => v === i))
    }
  }
  globalThis.ImageData = class {
    constructor(publicData: Uint8ClampedArray, width: number, height: number) {
      this.data = publicData
      this.width = width
      this.height = height
    }
    data: Uint8ClampedArray
    width: number
    height: number
  } as typeof ImageData
  const samples = new Uint8ClampedArray([40, 40, 40, 255, 4, 191, 255, 0, 190, 190, 190, 137])
  const input = new ImageData(samples.slice(), 3, 1)
  assert.equal(profilePixels(input), input)
  const transformed = profilePixels(input, data.profile)
  assert.notEqual(transformed, input)
  assert.deepEqual(input.data, samples)
  assert.ok(transformed.data[1] < samples[1])
  assert.deepEqual(transformed.data.slice(3, 8), samples.slice(3, 8))
  assert.equal(transformed.data[11], 137)
  assert.ok(transformed.data[9] > samples[9])
  assert.equal(profilePixels(transformed, data.profile, true), transformed)
})
test('自然人像保留浅色花瓣的色差，等值白衣保持中性，灰阶符合影调表', () => {
  const samples = new Uint8ClampedArray(4 * 258)
  for (let k = 0; k < 256; k++) samples.set([k, k, k, k || 255], 4 * k)
  samples.set([231, 205, 203, 255, 255, 203, 210, 245], 4 * 256)
  for (const amount of [0, 20, 50, 100]) {
    const profile = { kind: 'portrait', amount } as const
    const table = profileTable(profile)
    const out = profilePixels({ width: 258, height: 1, data: samples.slice() } as ImageData, profile, true)
    for (let i = 0; i < 256; i++) {
      const px = out.data.subarray(i * 4, i * 4 + 4)
      assert.deepEqual([...px], [table[i], table[i], table[i], i || 255])
    }
    const [r, g, b, a, red, green, blue, alpha] = out.data.subarray(1024)
    assert.ok(r - g >= 24 && g > b && a === 255)
    assert.ok(red === 255 && green < blue && alpha === 245)
  }
})
test('高光保护保留超过原显示白点的 16 位差异，原生字节偏移和灰阶处理正确', () => {
  const lut: Uint8Array = highlightTable()
  assert.equal(lut.length, 65536)
  assert.ok(lut.every((v, i) => !i || v >= lut[i - 1]))
  assert.ok(lut[32768] < lut[46000] && lut[46000] < lut[65535])
  assert.equal(lut[0], 0)
  const levels = [0, 300, 5000, 12000, 18000, 32768, 46000, 65535]
  for (const colors of [1, 3]) {
    const src = Buffer.alloc(2 * colors * levels.length + 7, 89)
    const pixels = src.subarray(1, -6)
    levels.forEach((v, i) => {
      for (let c = 0; c < colors; c++) pixels.writeUInt16LE(v, (i * colors + c) * 2)
    })
    const out = rollHighlights({ data: pixels, width: levels.length, height: 1, colors, bits: 16 })
    assert.equal(out.bits, 8)
    assert.deepEqual(
      [...out.data],
      levels.flatMap((v) => Array(colors).fill(lut[v])),
    )
    assert.equal(src[0], 89)
    assert.equal(src.at(-1), 89)
  }
  const mixed = new Uint16Array([52428, 36044, 34078, 34078, 36044, 52428, 52428, 52428, 52428])
  const frame = { data: mixed, width: 3, height: 1, colors: 3, bits: 16 }
  assert.throws(() => rollHighlights({ ...frame, bits: 8 }))
  assert.throws(() => rollHighlights({ ...frame, height: 2 }))
  const result = rollHighlights(frame).data
  assert.ok(result[0] > result[1] && result[1] > result[2])
  assert.deepEqual([...result.subarray(0, 3)], [...result.subarray(3, 6)].reverse())
  assert.ok(result[0] - result[1] > lut[52428] - lut[36044])
})
