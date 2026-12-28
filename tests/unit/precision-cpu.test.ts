import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Edit } from '../../src/core/model.ts'
import { applyCurves } from '../../src/engine/curves.ts'
import { profilePixels } from '../../src/engine/develop/profile.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { defaultFinish } from '../../src/engine/finishing/settings.ts'
import { processImage } from '../../src/engine/imaging.ts'
import { applyLocal, localDefaults } from '../../src/engine/localAdjust.ts'
import { applyLut, parseCube } from '../../src/engine/lut.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { applySemantic, defaultRegion } from '../../src/engine/masks/semantic.ts'
import { mixColors } from '../../src/engine/mixer.ts'
import { renderCpu, unsupportedEdit } from '../../src/engine/precision/cpu.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'

class TestImage {
  data: Uint8ClampedArray
  width: number
  height: number
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
  }
}
Object.assign(globalThis, { ImageData: TestImage })

function srgb(width: number, height: number, sample: (i: number) => number): LinearSurface {
  return { width, height, data: Uint16Array.from({ length: width * height * 3 }, (_, i) => sample(i)),
    scale: 1, transfer: 'srgb' }
}
const gray = (values: number[]) => srgb(values.length, 1, i => values[Math.floor(i / 3)])
const red = (data: Uint16Array) => [...data.filter((_, i) => i % 3 === 0)]
const encoded = (x: number) => Math.round(65535 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055))
const shoulder = (v: number) => v <= 0.48 ? v : 1 - 0.52 * Math.exp((0.48 - v) / 0.52)

test('sRGB16 all 65536 codes survive the EOTF/OETF round trip without touching the source', () => {
  const input = srgb(256, 256, i => Math.floor(i / 3))
  const before = input.data.slice()
  const image = renderCpu(input, blank(), 0)
  assert.notEqual(image.data, input.data)
  assert.deepEqual(image.data, before)
  assert.deepEqual(input.data, before)
})

test('linear black steps and an extra stop of RAW whites survive negative EV before roll-off', () => {
  const codes = [0, 1, 2, 3, 4, 7, 23, 64, 255, 256, 32768, 35000, 35010, 45000, 65535]
  const input: LinearSurface = { ...gray(codes), transfer: undefined, scale: 2 }
  const edit = blank()
  delete edit.softExposure
  edit.values.exposure = -1
  const out = red(renderCpu(input, edit, 0).data)
  assert.ok(out.every((v, i) => !i || v > out[i - 1]))
  codes.forEach((v, i) => assert.ok(Math.abs(out[i] - encoded(shoulder(v / 65535))) <= 1))
  const coloured: LinearSurface = { ...input, width: 1, data: Uint16Array.of(65535, 32768, 3000) }
  edit.values.temp = 25
  const rgb = renderCpu(coloured, edit, 0).data
  const peak = 2 ** 0.15, gain = shoulder(peak) / peak
  const v = 3000 / 65535 * 2 ** -0.2
  assert.ok(Math.abs(rgb[2] - (0.75 * encoded(v * gain) + 0.25 * encoded(shoulder(v)))) <= 1)
})

test('all quarter turns and horizontal mirrors precede cropping, with linear-light area reduction', () => {
  const input = { ...gray([1, 2, 3, 4, 5, 6]), width: 3, height: 2 }
  const expected = [[1, 2, 3, 4, 5, 6], [4, 1, 5, 2, 6, 3], [6, 5, 4, 3, 2, 1], [3, 6, 2, 5, 1, 4]]
  for (const [rotation, order] of expected.entries()) {
    const width = rotation % 2 ? 2 : 3
    for (const mirror of [false, true]) {
      const edit = { ...blank(), rotation, mirror }
      const view = renderCpu(input, edit, 0)
      assert.equal(view.width, width)
      const pixels = order.map((_, i) => order[mirror ? i + width - 1 - 2 * (i % width) : i])
      assert.deepEqual(red(view.data), pixels)
      edit.crop = { x: 1 / width, w: 1 / width, y: 0, h: 1 }
      assert.deepEqual(red(renderCpu(input, edit, 0).data), pixels.filter((_, i) => i % width === 1))
    }
  }
  assert.equal(renderCpu(gray([0, 65535]), blank(), 1).data[0], encoded(0.5))
  const partial = { ...blank(), crop: { x: 0.125, y: 0, w: 0.5, h: 1 } }
  assert.equal(renderCpu(gray([0, 65535]), partial, 0).data[0], encoded(0.25))
  const wide = srgb(1, 65535, () => 56271)
  assert.deepEqual(red(renderCpu(wide, blank(), 1).data), [56271])
})

const swap = parseCube('LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1')
test('master before channel before Cube, preserving adjacent levels through masks', () => {
  const frame = srgb(2048, 1, i => (i % 3 === 0 ? 1200 + i : 35678))
  const edit = blank()
  edit.curves = { rgb: [[0, 255], [255, 0]], red: [[0, 0], [255, 127]] }
  edit.lut = swap
  const first = renderCpu(frame, edit, 0)
  assert.equal(first.data[0], 65535 - frame.data[2])
  for (let i = 2; i < first.data.length; i += 3) {
    assert.ok(Math.abs(first.data[i] - (65535 - frame.data[i - 2]) * 127 / 255) <= 0.51)
  }
  const weights = Uint8Array.of(0, 255)
  edit.semantic = {
    map: pack(2, 1, 2, Uint8Array.of(0, 0, 0, 0)),
    layers: [{ ...defaultRegion, exposure: -1, custom: pack(2, 1, 1, weights) }],
  }
  const result = renderCpu(frame, edit, 0)
  assert.equal(result.data[2], first.data[2])
  assert.ok(result.data.at(-1)! < first.data.at(-1)!)
  assert.ok(new Set(result.data.filter((_, i) => i % 3 === 2)).size > 1400)
})

test('a long manual stroke moves one sub-byte colour exactly across every stripe boundary', () => {
  const input = srgb(128, 64, () => 30000)
  input.data[3 * (128 * 12 + 18)]++
  const edit = blank()
  edit.warps = [{ x: 18 / 128, y: 12 / 64, dx: 85 / 128, dy: 30 / 64, r: 12 / 128 }]
  const image = renderCpu(input, edit, 0, 3)
  assert.equal(image.data[3 * (128 * 42 + 103)], 30001)
  assert.deepEqual(image.data, renderCpu(input, edit, 0, 64).data)
})

function graded(): Edit {
  const edit = blank()
  Object.assign(edit.values, {
    temp: 10, tint: -12, exposure: 0.2, highlights: -18, shadows: 20, contrast: 11,
    whites: 4, blacks: -7, saturation: -12, vibrance: 19, sharpness: 9, grain: 15, vignette: 20,
  })
  edit.mixer = [{ hue: -20, sat: 12, lum: 10 }]
  edit.curves = { rgb: [[0, 0], [75, 84], [150, 149], [255, 251]] }
  edit.lut = { ...swap, strength: 31 }
  edit.local = { ...localDefaults, exposure: 0.27, temp: -9, saturation: -16 }
  edit.semantic = {
    map: pack(2, 1, 2, Uint8Array.of(1, 1, 0, 255)),
    layers: [{ ...defaultRegion, bits: 2, tint: 8, contrast: -16, exposure: -0.3 }],
  }
  return edit
}

test('rotated grading, sharpen, seeded grain, liquify and area sampling match across tile heights', () => {
  const frame = srgb(101, 79, i => 25441 * i)
  const edit = graded()
  edit.rotation = 1
  edit.mirror = true
  edit.warps.push({ x: 0.23, y: 0.31, dx: 0.56, dy: 0.46, r: 0.19 })
  edit.crop = { x: 0.19, y: 0.27, w: 0.77, h: 0.7 }
  const expected = renderCpu(frame, edit, 43, 128)
  assert.deepEqual([expected.width, expected.height], [37, 43])
  assert.deepEqual(renderCpu(frame, edit, 43, 1), expected)
  assert.deepEqual(renderCpu(frame, edit, 43, 17), expected)
})

test('legacy profile, global controls, grain and local effects stay close in both exposure modes', () => {
  const src = new ImageData(23, 11)
  const frame = srgb(src.width, src.height, i => {
    const value = 36 + ((i * 53) % 171)
    src.data[4 * Math.floor(i / 3) + i % 3] = value
    src.data[4 * Math.floor(i / 3) + 3] = 255
    return value * 257
  })
  for (const kind of ['balanced', 'vivid', 'portrait'] as const) {
    for (const soft of [undefined, true]) {
      const edit = graded()
      edit.softExposure = soft
      edit.develop = { ...developDefaults, profile: { kind, amount: 75 } }
      const img = new ImageData(src.width, src.height)
      img.data.set(src.data)
      const profiled = profilePixels(img, edit.develop.profile, true)
      const color = processImage(profiled, edit.values, [], soft)
      const lut = applyLut(applyCurves(mixColors(color, edit.mixer!), edit.curves!), edit.lut!)
      const legacy = applySemantic(applyLocal(lut, edit.local!), edit.semantic!)
      const result = renderCpu(frame, edit, 0)
      let total = 0, peak = 0
      result.data.forEach((v, i) => {
        const delta = Math.abs(v / 257 - legacy.data[4 * Math.floor(i / 3) + i % 3])
        total += delta
        peak = Math.max(peak, delta)
      })
      assert.ok(peak < 4 && total / result.data.length < 1, kind + ' ' + peak + ' ' + total / result.data.length)
    }
  }
})

test('unsupported effects fail before rendering instead of disappearing from high-precision exports', () => {
  const finish = defaultFinish()
  finish.post.tint = -1
  const cases: [string, Partial<Edit>][] = [
    ['unknown', { futureEffect: true } as Partial<Edit>],
    ['adjustments', { values: { ...blank().values, futureValue: 20 } as Edit['values'] }],
    ['adjustments', { values: { ...blank().values, exposure: NaN } }],
    ['neural', { develop: { ...developDefaults, neural: 20 } }],
    ['develop', { develop: { ...developDefaults, amount: 2 } }],
    ['skin', { values: { ...blank().values, smooth: 1 } }],
    ['portrait', {
      portrait: { values: { faceWidth: 8 }, people: {}, bodies: {}, manual: [], landmarks: { faces: [], bodies: [] } },
    }],
    ['garment', { garment: { wrinkles: 30 } as Edit['garment'] }],
    ['lighting', { lighting: { enabled: true, strength: 25, lights: [{ enabled: true, intensity: 1 }] } as Edit['lighting'] }],
    ['repair', { repair: {} as Edit['repair'] }],
    ['complexion', { complexion: {} as Edit['complexion'] }],
    ['healing', { spots: [{ x: 0, y: 0, r: 1 }] }],
    ['healing', { healing: [{}] as Edit['healing'] }],
    ['layers', { layers: [{}] as Edit['layers'] }],
    ['background', { background: {} as Edit['background'] }],
    ['detail', { detail: { strength: 2 } }],
    ['finish', { finish }],
    ['retouch', { semantic: { map: graded().semantic!.map, layers: [{ ...defaultRegion, hairGloss: 15 }] } }],
    ['lens', { lens: { enabled: true, strength: 1 } as Edit['lens'] }],
    ['guard', { guard: { enabled: true, strength: 20 } as Edit['guard'], warps: [{}] as Edit['warps'] }],
    ['lut', { lut: { ...swap, data: 'invalid' } }],
  ]
  for (const [key, patch] of cases) {
    const edit = { ...blank(), ...patch }
    assert.equal(unsupportedEdit(edit), key)
    assert.throws(() => renderCpu(gray([1]), edit, 0), new RegExp(key))
  }
  assert.throws(() => renderCpu(gray([1]), blank(), 0, 0))
  assert.throws(() => renderCpu(gray([1]), { ...blank(), rotation: 4 }, 0))
  assert.throws(() => renderCpu(gray([1]), { ...blank(), crop: { x: 0, y: 0, w: 2, h: 1 } }, 0))
})

test('older sparse controls default to zero and current edit bookkeeping remains accepted', () => {
  const edit: Edit = {
    ...blank(), syncedEffects: ['crop'], manualMixer: false, manualCurves: true, guardPaused: true,
    values: { exposure: -1 } as Edit['values'],
  }
  delete edit.softExposure
  assert.equal(unsupportedEdit(edit), undefined)
  const frame = gray([0, 100, 12345, 32767, 65535])
  const expected = blank()
  expected.softExposure = false
  expected.values.exposure = -1
  assert.deepEqual(renderCpu(frame, edit, 0), renderCpu(frame, expected, 0))
})

test('cropping into a rotated local adjustment keeps full-image coordinates and neighbours', () => {
  const input = srgb(26, 31, i => 137 * i)
  const edit = graded()
  edit.rotation = 3
  edit.values.grain = 0
  const reference = renderCpu(input, edit, 0)
  edit.crop = { x: 4 / 31, y: 5 / 26, w: 8 / 31, h: 9 / 26 }
  const crop = renderCpu(input, edit, 0, 3)
  assert.deepEqual([crop.width, crop.height], [8, 9])
  for (let y = 0; y < crop.height; y++) {
    const i = ((y + 5) * reference.width + 4) * 3
    assert.deepEqual(crop.data.slice(24 * y, 24 * (y + 1)), reference.data.slice(i, i + 24))
  }
})

test('starting a RAW profile never moves exposure or white balance across the highlight shoulder', () => {
  const input: LinearSurface = { ...gray([4200, 24000, 36000, 58000, 65535]), transfer: undefined, scale: 2 }
  for (const softExposure of [false, true]) {
    const edit = blank()
    edit.softExposure = softExposure
    Object.assign(edit.values, { exposure: -1, temp: 17, tint: -3 })
    const plain = renderCpu(input, edit, 0)
    edit.develop = { ...developDefaults, recover: true, profile: { kind: 'balanced', amount: 1 } }
    const start = renderCpu(input, edit, 0)
    assert.ok(start.data.every((value, i) => Math.abs(value - plain.data[i]) < 200))
  }
})
