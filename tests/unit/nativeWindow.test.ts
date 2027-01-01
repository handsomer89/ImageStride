import test from 'node:test'
import assert from 'node:assert/strict'
import { mesh } from '../fixtures/portrait.ts'
import { blank, sizeOf, type Photo } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { localDefaults } from '../../src/engine/localAdjust.ts'
import { defaultRegion } from '../../src/engine/masks/semantic.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { nativeWindow, windowGrade } from '../../src/engine/nativeWindow.ts'
import { previewInput } from '../../src/engine/precision/previewInput.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'
import { fromPrecisionSource } from '../../src/engine/precision/surface.ts'

test('RGB16 视窗与整图裁切一致，含旋转镜像、非整像素裁切、邻域、全图与局部调色', async () => {
  const width = 203, height = 161
  const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => (i * 5761 + i % 53) & 65535)
  const source = { width, height, data: data.buffer, transfer: 'srgb' as const }
  for (const rotation of [0, 1, 2, 3]) for (const mirror of [true, false]) {
    const edit = blank()
    Object.assign(edit, { rotation, mirror, crop: { x: .083, y: .135, w: .838, h: .745 } })
    Object.assign(edit.values, { exposure: .51, shadows: 30, temp: -9, sharpness: 22, vignette: 31 })
    edit.develop = { ...developDefaults, amount: 35, clarity: 20, luminance: 30, colorNoise: 15 }
    edit.curves = { red: [[0, 0], [130, 167], [255, 255]] }
    edit.mixer = [{ hue: -27, sat: 32, lum: 11 }]
    edit.local = { ...localDefaults, angle: 33, exposure: -.6 }
    edit.semantic = {
      map: pack(3, 1, 2, Uint8Array.of(6, 6, 6, 0, 255, 0)),
      layers: [{ ...defaultRegion, exposure: -.52, temp: 17 }],
    }
    const photo = { width, height, edit } as Photo
    assert.ok(windowGrade(photo))
    const full = renderCpu(fromPrecisionSource(source), edit, 0)
    const grid = sizeOf(photo)
    for (const area of [{ x: 28, y: 28, w: 41, h: 36 }, { x: grid.width - 38, y: 0, w: 38, h: 33 }]) {
      const { input, domain, crop } = nativeWindow(photo, area)
      const patch = await previewInput(source, new AbortController().signal, input)
      const actual = renderCpu({ ...fromPrecisionSource(patch), domain }, { ...edit, crop }, 0)
      assert.deepEqual([actual.width, actual.height], [area.w, area.h])
      for (let y = 0; y < area.h; y++) {
        const p = ((y + area.y) * full.width + area.x) * 3
        assert.deepEqual(actual.data.subarray(y * area.w * 3, (y + 1) * area.w * 3),
          full.data.subarray(p, p + 3 * area.w))
      }
    }
  }
})

test('在物理网格取样先调色后缩小，不重设裁切、旋转或半像素边界', async () => {
  const width = 637, height = 423
  const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => (i * 917 + 843) & 65535)
  const source = { width, height, data: data.buffer, transfer: 'srgb' as const }
  for (const rotation of [0, 1, 2, 3]) {
    const edit = blank()
    Object.assign(edit, { rotation, mirror: true, crop: { x: .082, y: .135, w: .8304, h: .7451 } })
    Object.assign(edit.values, { exposure: .46, vignette: 23, sharpness: 47 })
    const full = renderCpu(fromPrecisionSource(source), edit, 199)
    const area = { x: full.width - 93, y: 17, w: 93, h: 51, grid: { width: full.width, height: full.height } }
    const { input, domain, crop } = nativeWindow({ width, height, edit }, area)
    const patch = await previewInput(source, new AbortController().signal, input)
    const actual = renderCpu({ ...fromPrecisionSource(patch), domain }, { ...edit, crop }, 0)
    assert.deepEqual([actual.width, actual.height], [area.w, area.h])
    for (let y = 0; y < area.h; y++) {
      const p = ((y + area.y) * full.width + area.x) * 3
      assert.deepEqual(actual.data.subarray(y * area.w * 3, (y + 1) * area.w * 3), full.data.subarray(p, p + 3 * area.w))
    }
  }
})

test('局部修饰在半张脸、重叠人脸和空白区域与整图逐通道相同', async () => {
  const width = 672, height = 496
  const data = Uint16Array.from({ length: width * height * 3 }, (_, i) =>
    [48000, 37600, 29000][i % 3] + (i * 121 % 2300))
  const source = { width, height, data: data.buffer, transfer: 'srgb' as const }
  for (const rotation of [0, 1, 2, 3]) {
    const draw = (x: number) => mesh().map(p => ({ x: (p.x - .5) * .34 + x, y: (p.y - .5) * .4 + .55 }))
    const edit = blank()
    Object.assign(edit, { rotation, mirror: rotation % 2 === 1, crop: { x: .047, y: .081, w: .83, h: .84 } })
    edit.portrait = { landmarks: { faces: [draw(.31), draw(.49), draw(.92)], bodies: [] },
      values: { acne: 65, rosy: 75, jawContour: 44 }, people: { 1: { rosy: 40 } }, bodies: {}, manual: [] }
    Object.assign(edit.values, { sharpness: 20, vignette: 17, smooth: 40, even: 12, brighten: 18 })
    edit.individuals = [{ x: .48, y: .52, size: .31, smooth: 10, even: 44, brighten: 74 }]
    edit.develop = { ...developDefaults, amount: 50, clarity: 12 }
    const photo = { width, height, edit } as Photo
    assert.ok(windowGrade(photo))
    const full = renderCpu(fromPrecisionSource(source), edit, 0)
    const plain = renderCpu(fromPrecisionSource(source), { ...edit, portrait: undefined }, 0)
    assert.notDeepEqual(full.data, plain.data)
    for (const [x, y] of [[.26, .52], [.55, .5], [.88, .6], [.04, .03]]) {
      const area = { x: Math.floor(x * full.width), y: Math.floor(y * full.height), w: 41, h: 35 }
      const { input, domain, crop } = nativeWindow(photo, area)
      const patch = await previewInput(source, new AbortController().signal, input)
      const actual = renderCpu({ ...fromPrecisionSource(patch), domain }, { ...edit, crop }, 0)
      for (let v = 0; v < area.h; v++) {
        const p = ((v + area.y) * full.width + area.x) * 3
        assert.deepEqual(actual.data.subarray(v * area.w * 3, (v + 1) * area.w * 3), full.data.subarray(p, p + 3 * area.w))
      }
    }
    edit.portrait.values.slimFace = 15
    assert.equal(windowGrade(photo), false)
    edit.portrait.values.slimFace = 0
    edit.portrait.manual.push('slimFace')
    assert.ok(windowGrade(photo), '回零后留存的手调标记不再要求全图形变')
  }
})

test('跨区取样、模型、颗粒和未知效果保留完整管线', () => {
  for (const effect of [
    { warps: [{}] }, { spots: [{}] }, { healing: [{}] }, { layers: [{}] }, { future: true },
    { develop: { ...developDefaults, neural: 30 } }, { values: { ...blank().values, grain: 2 } },
    { semantic: { layers: [{ ...defaultRegion, bodySmooth: 24 }] } },
  ]) assert.equal(windowGrade({ edit: { ...blank(), ...effect } } as Photo), false)
})
