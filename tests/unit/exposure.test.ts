import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { PNG } from 'pngjs'
import {
  blank,
  copyValues,
  modified,
  patchValues,
  scaledPreset,
  setSoftExposure,
  syncEdit,
  type Edit,
  type Preset,
} from '../../src/core/model.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { parseCode, shareCode } from '../../src/core/presets/exchange.ts'
import { stack } from '../../src/core/presets/library.ts'
import { xmpExport } from '../../src/core/presets/xmpExport.ts'
import { defaults as controls, propose } from '../../src/engine/harmonize/index.ts'
import { meter, softShift } from '../../src/engine/harmonize/meter.ts'
import { colorGains, defaults, gains, processImage, softResponse } from '../../src/engine/imaging.ts'

class Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
  }
}
Object.assign(globalThis, { ImageData: Pixels })
const render = (raw: ImageData, e: Edit) => processImage(raw, e.values, e.individuals, e.softExposure)
const soft: Preset = { name: '柔和', values: { exposure: 0.5 }, softExposure: true }
const old: Preset = { name: '线性', values: { exposure: 0.5 } }

test('新图启用柔和曝光，零值直通，旧项目的曝光和白平衡逐项沿用原查表', () => {
  const image = new ImageData(3, 1)
  image.data.set([18, 36, 64, 220, 235, 237, 240, 255, 230, 44, 69, 0])
  const original = image.data.slice()
  const edit = blank()
  assert.equal(edit.softExposure, true)
  assert.equal(modified(edit), false)
  assert.equal(render(image, edit), image)
  const legacy = blank()
  delete legacy.softExposure
  const balance = { temp: -14, tint: 28 }
  assert.deepEqual(render(image, patchValues(edit, balance)), render(image, patchValues(legacy, balance)))
  for (const exposure of [-5, -0.5, 0, 0.5, 5]) {
    const a = patchValues(legacy, { ...balance, exposure })
    assert.equal(a.softExposure, undefined)
    assert.deepEqual(colorGains(a.values, a.softExposure), {
      red: gains(exposure - 14 * 0.006 + 28 * 0.003),
      green: gains(exposure - 28 * 0.004),
      blue: gains(exposure + 14 * 0.008 + 28 * 0.003),
    })
  }
  const result = render(image, copyValues(edit, soft)).data
  assert.equal(result[3], 220)
  assert.deepEqual(result.slice(8), original.slice(8))
  assert.ok(result[0] > original[0] && result[2] - result[0] > original[2] - original[0])
  assert.ok(result[4] < result[5] && result[5] < result[6] && result[6] < 255)
  assert.deepEqual(image.data, original)
})

test('全档位从黑至白严格单调，浮点正负档互逆，半档提亮保留原来非白的高光', () => {
  for (let i = -500; i <= 500; i++) {
    const curve = softResponse(i / 100),
      inverse = softResponse(-i / 100)
    assert.equal(curve(0), 0)
    assert.ok(Math.abs(curve(255) - 255) < 1e-9)
    let previous = 0
    for (let j = 1; j <= 255; j++) {
      const level = curve(j)
      assert.ok(level > previous && Math.abs(inverse(level) - j) < 1e-8)
      previous = level
    }
  }
  const half = colorGains({ ...defaults, exposure: 0.5 }, true)
  assert.ok(half.red[254] < 254.5 && half.red[254] > 254)
  assert.deepEqual(half.red, half.green)
  assert.deepEqual(half.red, half.blue)
})

test('模式和曝光共用手动保护，取消保护才能覆盖单张选择，未勾选曝光时保持原样', () => {
  const source = copyValues(blank(), soft)
  const locked = setSoftExposure(blank(), false)
  assert.deepEqual(locked.manual, ['exposure'])
  assert.equal(modified(locked), false)
  assert.deepEqual(syncEdit(source, locked, ['exposure'], true), locked)
  const target = syncEdit(source, locked, ['exposure'], false)
  assert.deepEqual(target, source)
  assert.deepEqual(target.manual, [])
  const legacy = copyValues(blank(), old)
  assert.deepEqual(syncEdit(legacy, source, ['temp'], false), source)
  assert.deepEqual(syncEdit(legacy, source, ['exposure'], true), legacy)
  const reset = patchValues(target, { exposure: 0 })
  assert.deepEqual(syncEdit(legacy, reset, ['exposure'], true), reset)
  assert.deepEqual(copyValues(reset, { values: { exposure: 0 } }).manual, [])
  assert.equal(copyValues(reset, { values: { exposure: 0 } }).softExposure, false)
  assert.equal(setSoftExposure(reset, true), reset)
})

test('原生预设、组合和口令保留方式，旧预设与 XMP 按线性曝光，导出明示损失', async () => {
  assert.deepEqual(parsePresetFile('a.islook', serializePreset(soft)).preset, soft)
  assert.deepEqual(await parseCode(await shareCode(soft)), [{ preset: soft }])
  for (const invalid of [
    { ...soft, values: { temp: 5 } },
    { ...soft, softExposure: 1 },
  ])
    assert.throws(() => serializePreset(invalid as Preset), /曝光/)
  const half = stack(
    { preset: soft, strength: 50 },
    { preset: { name: '自然', values: { smooth: 20 } }, strength: 70 },
  )!
  assert.equal(half.softExposure, true)
  assert.deepEqual(half.values, { exposure: 0.25, smooth: 14 })
  assert.equal(scaledPreset(soft, 0).softExposure, undefined)
  const packet = xmpExport(soft)
  assert.ok(packet.skipped.some((s) => s.includes('柔和曝光')))
  assert.match(packet.text!, /Exposure2012="0.5"/)
  assert.ok(!packet.text!.includes('softExposure'))
  const xmp = parsePresetFile('a.xmp', packet.text!).preset
  assert.deepEqual(copyValues(blank(), xmp), copyValues(blank(), old))
  const linear = copyValues(blank(), old)
  assert.equal(linear.softExposure, false)
  assert.deepEqual(copyValues(linear, scaledPreset(soft, 0)), linear)
  assert.equal(copyValues(blank(), { values: { contrast: 4 } }).softExposure, true)
})

test('柔和曝光的同构图对色能识别正负档变化和混合白平衡，不覆盖手调目标', () => {
  const png = PNG.sync.read(readFileSync(new URL('../../src/assets/summer.png', import.meta.url)))
  const raw = new ImageData(png.width, png.height)
  raw.data.set(png.data)
  for (const [ev, reference, temp, tint] of [
    [-0.65, 0.5, 0, 0],
    [0.5, -0.65, 0, 0],
    [-0.65, 0, 22, 24],
  ]) {
    const current = patchValues(blank(), { exposure: ev, temp, tint })
    const target = meter(render(raw, patchValues(blank(), { exposure: reference })))
    const sample = meter(render(raw, current))
    const protectedEdit = propose(current, sample, target)
    assert.equal(protectedEdit.edit.values.exposure, ev)
    const next = propose(current, sample, target, { ...controls, strength: 100, protect: false }).edit
    assert.equal(next.softExposure, true)
    assert.ok(Math.abs(next.values.exposure - reference) < 0.03)
    assert.ok(Math.max(Math.abs(next.values.temp), Math.abs(next.values.tint)) < 4)
  }
})

test('只有足够多对应位置的三个通道都符合曝光变化才推断为同一构图', () => {
  const chart = new ImageData(240, 160)
  const unrelated = new ImageData(240, 160)
  for (let y = 0; y < 160; y++)
    for (let x = 0; x < 240; x++) {
      const i = 4 * (240 * y + x)
      const gray = 42 + (160 * x) / 240
      chart.data.set([gray, gray, gray, 255], i)
      unrelated.data.set([220 - y, gray, 200 - y, 255], i)
    }
  const source = meter(chart)
  assert.equal(softShift(meter(unrelated), source), undefined)
  const target = meter(render(chart, copyValues(blank(), soft)))
  assert.ok(Math.abs(softShift(target, source)! - 0.5) < 0.02)
  const partial = { ...source, grid: source.grid!.slice() }
  partial.grid.fill(0, 47 * 3)
  assert.equal(softShift(target, partial), undefined)
})
