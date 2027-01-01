import test from 'node:test'
import assert from 'node:assert/strict'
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

test('跨区取样、模型、颗粒和未知效果保留完整管线', () => {
  for (const effect of [
    { warps: [{}] }, { spots: [{}] }, { healing: [{}] }, { layers: [{}] }, { future: true },
    { develop: { ...developDefaults, neural: 30 } }, { values: { ...blank().values, grain: 2 } },
    { semantic: { layers: [{ ...defaultRegion, bodySmooth: 24 }] } },
  ]) assert.equal(windowGrade({ edit: { ...blank(), ...effect } } as Photo), false)
})
