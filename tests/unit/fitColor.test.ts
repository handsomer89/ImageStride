import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Photo } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { parseCube } from '../../src/engine/lut.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'
import { makeProxy } from '../../src/engine/precision/proxy.ts'
import { fitColorCandidate, fitGrid, fitsColorBudget, pointwise } from '../../src/features/editor/previewQuality.ts'

test('适屏校色和自动高清共用系统预留，余量下降或读数缺失时放弃', () => {
  const pixels = 24_000_000
  assert.ok(fitsColorBudget({ ramGiB: 16, availableGiB: 6 }, pixels))
  assert.ok(!fitsColorBudget({ ramGiB: 16, availableGiB: 4 }, pixels))
  assert.ok(!fitsColorBudget({ ramGiB: 8, availableGiB: 7 }, pixels))
  assert.ok(!fitsColorBudget(undefined, pixels))
})

function photo(): Photo {
  return { id: 'fit', name: 'fit', width: 6000, height: 4000, raw: true, precisionSource: 'raw',
    edit: blank(), thumb: '', exported: false }
}
const grid = { width: 2048, height: 1365 }
function fitColorEdge(photo: Photo, canvas: { width: number; height: number }) {
  const edge = Math.max(canvas.width, canvas.height)
  const grid = fitGrid(photo, edge)
  if (grid?.width === canvas.width && grid.height === canvas.height) return edge
}

test('RAW 适屏校色先按原片倍率压缩高光，再做线性光面积平均', () => {
  const raw = photo()
  raw.width = raw.height = 320
  raw.edit.softExposure = false
  raw.edit.values.exposure = 1
  const data = Uint16Array.from({ length: 320 * 320 * 3 }, (_, i) => Math.floor(i / 3) % 2 ? 65535 : 0)
  const input = { ...raw, data, scale: 1.625 }
  const proxy = makeProxy(input, 160)
  const edge = fitColorEdge(raw, proxy)
  assert.equal(edge, 160)
  const shoulder = (v: number) => 1 - 0.52 * Math.exp((0.48 - v) / 0.52)
  const display = (v: number) => Math.round(255 * (1.055 * v ** (1 / 2.4) - 0.055))
  assert.equal(Math.round(renderCpu(proxy, raw.edit, 0).data[0] / 257), display(shoulder(input.scale)))
  const output = renderCpu(input, raw.edit, edge!)
  const full = renderCpu(input, raw.edit, 0)
  const actual = makeProxy({ ...full, transfer: 'srgb', scale: 1 }, 160)
  assert.equal(Math.round(output.data[0] / 257), display(shoulder(2 * input.scale) / 2))
  assert.deepEqual(output.data, actual.data)
})

test('物理适屏缩样包含未调色原片，不放宽拖动与 1:1 的网格条件', () => {
  const raw = photo(), { edit } = raw
  assert.equal(fitColorEdge(raw, grid), 2048)
  edit.values.exposure = -1
  edit.softExposure = false
  assert.equal(fitColorEdge(raw, grid), 2048)
  edit.softExposure = true
  assert.equal(fitColorEdge(raw, grid), 2048)
  edit.values.exposure = 0
  edit.lut = parseCube('LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 0.8 1')
  assert.equal(fitColorEdge(raw, grid), 2048)
  edit.mixer = [{ hue: 15, lum: 0, sat: -10 }]
  edit.curves = { rgb: [[0, 0], [127, 185], [255, 255]] }
  assert.equal(fitColorEdge(raw, grid), 2048)
  assert.equal(pointwise(raw), false)
  edit.rotation = 1
  edit.mirror = true
  assert.equal(fitColorEdge(raw, grid), undefined)
  assert.equal(fitColorEdge(raw, { width: 1365, height: 2048 }), 2048)
  edit.crop = { x: 0.2, y: 0.1, w: 0.5, h: 0.5 }
  assert.equal(fitColorEdge(raw, { width: 683, height: 1024 }), 1024)
  assert.equal(fitColorEdge(raw, { width: 682, height: 1024 }), undefined)
  edit.crop.x += 0.0001
  assert.equal(fitColorEdge(raw, { width: 683, height: 1024 }), 1024)
})

test('原像素、不可用原片、超预算、AI 或未知算子不做适屏合成', () => {
  const raw = photo()
  raw.edit.values.exposure = 1
  assert.equal(fitColorEdge(raw, raw), undefined)
  assert.equal(fitColorEdge({ ...raw, precisionSource: undefined }, grid), undefined)
  assert.equal(fitColorEdge({ ...raw, width: 13000, height: 8000 }, grid), undefined)
  for (const change of [
    { develop: { ...developDefaults, neural: 0.2 } },
    { futureFilter: true },
  ]) assert.equal(fitColorEdge({ ...raw, edit: { ...raw.edit, ...change } }, grid), undefined)
})

test('空间效果按完整原片合成，不下放到逐像素窗口。DPR 只改变输出尺寸', () => {
  const raw = photo()
  for (const change of [
    { develop: { ...developDefaults, luminance: 35 } },
    { develop: { ...developDefaults, clarity: 10 } },
    { values: { ...raw.edit.values, grain: 12 } },
    { spots: [{ x: 0.2, y: 0.2, r: 0.05 }] },
    { warps: [{ x: .2, y: .5, dx: .01, dy: -.01, r: .1 }] },
  ]) {
    const input = { ...raw, edit: { ...raw.edit, ...change } }
    assert.equal(pointwise(input), false)
    for (const dpr of [1, 2]) assert.deepEqual(fitGrid(input, 1800 * dpr),
      { width: 1800 * dpr, height: 1200 * dpr })
    assert.equal(fitGrid(input, 5200), undefined)
  }
})

test('适屏校色按 RGB16 容量及实时预算接纳 96MP，含光学边框', () => {
  const raw = photo()
  raw.edit.values.exposure = 1
  const nikon = { ...raw, width: 8280, height: 5520 }
  const pixels = nikon.width * nikon.height
  assert.ok(fitColorCandidate(nikon))
  assert.ok(fitsColorBudget({ ramGiB: 16, availableGiB: 10 }, pixels))
  assert.ok(!fitsColorBudget({ ramGiB: 16, availableGiB: 6 }, pixels))
  for (const size of [{ width: 2048, height: 1365 }, { width: 3008, height: 2005 }])
    assert.equal(fitColorEdge(nikon, size), size.width)
  assert.ok(fitColorCandidate({ ...raw, width: 8000, height: 6000 }))
  const hires = { ...raw, width: 12008, height: 8008 }
  assert.ok(fitColorCandidate(hires))
  assert.equal(fitGrid(hires, 2048)?.width, 2048)
  assert.ok(fitsColorBudget({ ramGiB: 64, availableGiB: 30 }, hires.width * hires.height))
  assert.ok(!fitsColorBudget({ ramGiB: 64, availableGiB: 8 }, hires.width * hires.height))
  assert.ok(!fitColorCandidate({ ...hires, width: 13000 }))
})

import { fromPrecisionSource } from '../../src/engine/precision/surface.ts'
import { previewInput } from '../../src/engine/precision/previewInput.ts'

test('普通图片、PNG16 与 RAW 使用同一物理网格和颜色校正条件', () => {
  const raw = photo()
  raw.edit.softExposure = false
  raw.edit.values.exposure = 1
  const png16 = { ...raw, raw: false, precisionSource: 'png16' as const }
  const bytes = { ...raw, raw: false, precisionSource: 'srgb' as const }
  assert.equal(fitColorEdge(png16, grid), grid.width)
  assert.equal(fitColorEdge(bytes, grid), grid.width)
  assert.equal(fitColorEdge({ ...bytes, sample: 2 }, grid), undefined)
  const input = Uint16Array.of(0, 0, 0, 65535, 65535, 65535, 0, 0, 0, 65535, 65535, 65535)
  const actual = makeProxy({ width: 2, height: 2, data: input, transfer: 'srgb', scale: 1 }, 1)
  assert.equal(Math.round(actual.data[0] / 257), 188)
  const frame = { width: 2, height: 2, data: input.buffer, transfer: 'srgb' as const }
  const restored = fromPrecisionSource(frame)
  assert.equal(restored.transfer, 'srgb')
  assert.deepEqual(restored.data, input)
})

test('PNG16驻留复制保留传递函数、原始码值和独立所有权', async () => {
  const data = Uint16Array.from({ length: 4 * 3 * 3 }, (_, i) => 123 * i)
  const frame = { width: 4, height: 3, transfer: 'srgb' as const, data: data.buffer }
  const copy = await previewInput(frame, new AbortController().signal)
  const surface = fromPrecisionSource(copy)
  assert.equal(surface.transfer, 'srgb')
  assert.deepEqual(surface.data, data)
  assert.notEqual(copy.data, frame.data)
  const crop = await previewInput(frame, new AbortController().signal, { x: 1, y: 1, w: 2, h: 1 })
  assert.deepEqual([...fromPrecisionSource(crop).data], [...data.subarray(15, 21)])
  assert.equal(data.byteLength, 72)
})
