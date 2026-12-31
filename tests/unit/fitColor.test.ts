import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Photo } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { parseCube } from '../../src/engine/lut.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'
import { makeProxy } from '../../src/engine/precision/proxy.ts'
import { fitColorCandidate, fitColorEdge, pointwise } from '../../src/features/editor/previewQuality.ts'

function photo(): Photo {
  return { id: 'fit', name: 'fit', width: 6000, height: 4000, raw: true, precisionSource: 'raw',
    edit: blank(), thumb: '', exported: false }
}
const grid = { width: 2048, height: 1365 }

test('适屏校色保留线性光面积平均，白色先剪切再缩小', () => {
  const raw = photo()
  raw.width = raw.height = 320
  raw.edit.softExposure = false
  raw.edit.values.exposure = 1
  const data = Uint16Array.from({ length: 320 * 320 * 3 }, (_, i) => Math.floor(i / 3) % 2 ? 65535 : 0)
  const input = { ...raw, data, scale: 1 as const }
  const proxy = makeProxy(input, 160)
  const edge = fitColorEdge(raw, proxy)
  assert.equal(edge, 160)
  assert.equal(renderCpu(proxy, raw.edit, 0).data[0], 65535)
  const output = renderCpu(input, raw.edit, edge!)
  const full = renderCpu(input, raw.edit, 0)
  const reference = makeProxy({ ...full, transfer: 'srgb', scale: 1 }, 160)
  assert.equal(Math.round(output.data[0] / 257), 188)
  assert.deepEqual(output.data, reference.data)
})

test('只校正非线性调色，不放宽拖动与 1:1 的网格条件', () => {
  const raw = photo(), { edit } = raw
  assert.equal(fitColorEdge(raw, grid), undefined)
  edit.values.exposure = -1
  edit.softExposure = false
  assert.equal(fitColorEdge(raw, grid), undefined)
  edit.softExposure = true
  assert.equal(fitColorEdge(raw, grid), 2048)
  edit.values.exposure = 0
  edit.develop = { ...developDefaults, recover: true }
  assert.equal(fitColorEdge(raw, grid), 2048)
  edit.develop = undefined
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
  assert.equal(fitColorEdge(raw, { width: 683, height: 1024 }), undefined)
})

test('不对普通图、原像素、超预算图、降噪或空间效果另起调色计算', () => {
  const raw = photo()
  raw.edit.values.exposure = 1
  assert.equal(fitColorEdge(raw, raw), undefined)
  assert.equal(fitColorEdge({ ...raw, precisionSource: undefined }, grid), undefined)
  assert.equal(fitColorEdge({ ...raw, width: 9000, height: 6000 }, grid), undefined)
  for (const change of [
    { develop: { ...developDefaults, luminance: 35 } },
    { develop: { ...developDefaults, neural: 0.2 } },
    { develop: { ...developDefaults, clarity: 10 } },
    { values: { ...raw.edit.values, grain: 12 } },
    { spots: [{ x: 0.2, y: 0.2, r: 0.05 }] },
    { futureFilter: true },
  ]) assert.equal(fitColorEdge({ ...raw, edit: { ...raw.edit, ...change } }, grid), undefined)
})

test('适屏后台调色只接受 2500 万像素以内的 RAW，不改变大图高清检查', () => {
  const raw = photo()
  raw.edit.values.exposure = 1
  const square = { ...raw, width: 5000, height: 5000 }
  assert.equal(fitColorCandidate(square), true)
  assert.equal(fitColorEdge(square, { width: 2048, height: 2048 }), 2048)
  assert.equal(fitColorCandidate({ ...square, width: 5001 }), false)
  const nikon = { ...raw, width: 8280, height: 5520 }
  assert.equal(fitColorCandidate(nikon), false)
  for (const size of [{ width: 2048, height: 1365 }, { width: 3008, height: 2005 }])
    assert.equal(fitColorEdge(nikon, size), undefined)
})
