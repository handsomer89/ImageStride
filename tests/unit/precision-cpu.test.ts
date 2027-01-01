import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Edit } from '../../src/core/model.ts'
import { applyCurves } from '../../src/engine/curves.ts'
import { profilePixels } from '../../src/engine/develop/profile.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { applyFinish, defaultFinish, ranges } from '../../src/engine/finishing/index.ts'
import { processImage } from '../../src/engine/imaging.ts'
import { applyLocal, localDefaults } from '../../src/engine/localAdjust.ts'
import { applyLut, parseCube } from '../../src/engine/lut.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { applySemantic, defaultRegion } from '../../src/engine/masks/semantic.ts'
import { mixColors } from '../../src/engine/mixer.ts'
import { colorPipeline } from '../../src/engine/precision/color.ts'
import { renderCpu, unsupportedEdit } from '../../src/engine/precision/cpu.ts'
import { makeProxy } from '../../src/engine/precision/proxy.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'
import { installImageData } from '../fixtures/imageData.ts'

installImageData()

function srgb(width: number, height: number, sample: (i: number) => number): LinearSurface {
  return { width, height, data: Uint16Array.from({ length: width * height * 3 }, (_, i) => sample(i)),
    scale: 1, transfer: 'srgb' }
}
const gray = (values: number[]) => srgb(values.length, 1, i => values[Math.floor(i / 3)])
const red = (data: Uint16Array) => [...data.filter((_, i) => i % 3 === 0)]
const encoded = (x: number) => Math.round(65535 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055))
const shoulder = (v: number) => v <= 0.48 ? v : 1 - 0.52 * Math.exp((0.48 - v) / 0.52)

test('saturated HSL without Luma keeps dark channels finite before RGB curves and area reduction', () => {
  const values = [199, 171, 151, 201, 170, 151, 24, 5, 0, 27, 9, 0]
  const edit = blank()
  edit.mixer = Array.from({ length: 8 }, (_, i) =>
    i === 1 ? { hue: 30, sat: 30, lum: 15 } : { hue: 0, sat: 0, lum: 0 })
  for (const [w, h, edge] of [[2, 2, 1], [7, 5, 4]]) {
    const input = srgb(w, h, i => values[i % values.length] * 257)
    for (const curve of [false, true]) {
      edit.curves = curve ? { rgb: [[0, 18], [128, 140], [255, 255]] } : undefined
      const full = renderCpu(input, edit, 0)
      if (curve) assert.ok(full.data[11] >= 17 * 257)
      const expected = makeProxy({ ...full, scale: 1, transfer: 'srgb' }, edge)
      const actual = renderCpu(input, edit, edge)
      assert.equal(actual.data.length, expected.data.length)
      actual.data.forEach((v, i) => assert.ok(Math.abs(v - expected.data[i]) <= 2,
        `channel ${i} for ${w}x${h}: expected ${expected.data[i]}, got ${v}`))
    }
  }
})

test('sRGB16 all 65536 neutral codes survive without touching the source', () => {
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
test('independent RGB16 tables match FP32 stripes for every code on every channel', () => {
  // Each channel permutes all codes. The small stripe reference never uses direct output.
  const frame = srgb(256, 256, i => 173 * i + 91)
  const before = frame.data.slice()
  for (const transfer of ['srgb', undefined] as const) {
    const input = { ...frame, transfer }
    const edit = blank()
    const compare = () => {
      const direct = colorPipeline(input, edit, 256, 256, { left: 0, top: 0, width: 256, height: 256 })
      assert.ok(direct instanceof Uint16Array)
      assert.notEqual(direct, frame.data)
      assert.deepEqual(direct, renderCpu(input, edit, 0, 3).data)
    }
    compare()
    Object.assign(edit.values, { exposure: 0.35, temp: 12, tint: -5 })
    compare()
    edit.curves = { rgb: [[0, 5], [95, 125], [208, 110], [255, 250]], red: [[0, 12], [255, 245]] }
    compare()
    edit.softExposure = false
    edit.values.exposure = -0.81
    edit.curves.blue = [[0, 255], [254, 145], [255, 0]]
    compare()
    delete edit.curves.rgb
    compare()
  }
  assert.deepEqual(frame.data, before)
})

test('shared gains, profiles, spatial and cross-channel grades always retain a pixel reader', () => {
  const input = { ...gray([1100, 65123]), transfer: undefined }
  const edit = blank()
  edit.curves = { green: [[0, 17], [255, 231]] }
  const check = (overrides: Partial<Edit>, source: LinearSurface = input) =>
    assert.equal(typeof colorPipeline(source, { ...edit, ...overrides }, 2, 1, { left: 0, top: 0, width: 2, height: 1 }), 'function')
  check({}, { ...input, scale: 2 })
  check({}, { ...input, protect: true })
  check({ develop: { ...developDefaults, profile: { kind: 'portrait', amount: 1 } } })
  check({ curves: { ...edit.curves, luma: [[0, 31], [255, 255]] } })
  check({ lut: swap })
  check({ mixer: [{ hue: 18, sat: -2, lum: 10 }] })
  check({ local: { ...localDefaults, exposure: 0.2 } })
  check({ semantic: { map: pack(1, 1, 2, Uint8Array.of(1, 255)),
    layers: [{ ...defaultRegion, bits: 1, exposure: 0.5 }] } })
  for (const key of ['grain', 'vignette', 'sharpness', 'saturation', 'vibrance', 'highlights']) {
    check({ values: { ...edit.values, [key]: 1 } })
  }
})

test('at the direct-output threshold, equal dimensions cannot bypass geometry or finishing', () => {
  const row = srgb(1024, 1, i => 4099 * i)
  const full = { ...row, height: 1024, data: new Uint16Array(row.data.length * 1024) }
  for (let i = 0; i < full.data.length; i += row.data.length) full.data.set(row.data, i)
  const edit = blank()
  edit.curves = { red: [[0, 0], [95, 125], [255, 255]] }
  const finish = defaultFinish()
  finish.levels.rgb.gamma = 2
  const x = 0.25 / row.width
  for (const patch of [{}, { mirror: true }, { rotation: 2 }, { crop: { x, y: 0, w: 1 - x, h: 1 } }, { finish }]) {
    const grade = { ...edit, ...patch }
    const expected = renderCpu(row, grade, 0).data
    const actual = renderCpu(full, grade, 0).data
    assert.equal(actual.length, full.data.length)
    assert.ok(actual.every((value, i) => value === expected[i % expected.length]), JSON.stringify(patch))
  }
})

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
  finish.post.tint = NaN
  const cases: [string, Partial<Edit>][] = [
    ['unknown', { futureEffect: true } as Partial<Edit>],
    ['adjustments', { values: { ...blank().values, futureValue: 20 } as Edit['values'] }],
    ['adjustments', { values: { ...blank().values, exposure: NaN } }],
    ['neural', { develop: { ...developDefaults, neural: 20 } }],
    ['portrait', {
      portrait: { values: { faceWidth: 8 }, people: {}, bodies: {}, manual: [], landmarks: { faces: [], bodies: [] } },
    }],
    ['garment', { garment: { wrinkles: 30 } as Edit['garment'] }],
    ['lighting', { lighting: { enabled: true, strength: 25, lights: [{ enabled: true, intensity: 1 }] } as Edit['lighting'] }],
    ['repair', { repair: {} as Edit['repair'] }],
    ['complexion', { complexion: {} as Edit['complexion'] }],
    ['healing', { spots: [{ x: 0, y: 0, r: NaN }] }],
    ['healing', { healing: [{}] as Edit['healing'] }],
    ['layers', { layers: [{}] as Edit['layers'] }],
    ['background', { background: {} as Edit['background'] }],
    ['detail', { detail: { strength: 2 } }],
    ['finish', { finish }],
    ['finish', { finish: Object.assign(defaultFinish(), { futureEffect: true }) }],
    ['lens', { lens: { enabled: true, strength: 1 } as Edit['lens'] }],
    ['guard', { guard: { enabled: true, strength: 20 } as Edit['guard'], warps: [{}] as Edit['warps'] }],
    ['lut', { lut: { ...swap, data: 'invalid' } }],
  ]
  for (const [key, patch] of cases) {
    const edit = { ...blank(), ...patch }
    assert.equal(unsupportedEdit(edit, false), key)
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

test('finish levels keep sub-byte detail and exact black when a 9.99 gamma starts at code 142', () => {
  const finish = defaultFinish()
  finish.levels.red = { black: 142, white: 143, gamma: 9.99, outputBlack: 0, outputWhite: 255 }
  const edit = { ...blank(), finish }
  const input = gray(Array.from({ length: 258 }, (_, i) => 142 * 257 + i))
  const view = renderCpu(input, edit, 0)
  assert.equal(view.data[0], 0)
  assert.equal(view.data[257 * 3], 65535)
  for (let i = 1; i <= 257; i++) {
    const expected = 65535 * (i / 257) ** (1 / 9.99)
    assert.ok(Math.abs(view.data[3 * i] - expected) < 4)
    assert.ok(view.data[3 * i] > view.data[3 * (i - 1)])
    assert.equal(view.data[3 * i + 1], input.data[3 * i + 1])
  }
  finish.levels.rgb.outputBlack = 255
  finish.levels.rgb.outputWhite = 0
  const reversed = renderCpu(input, edit, 0)
  assert.ok(reversed.data.every((v, i) => Math.abs(v + view.data[i] - 65535) <= 1))
})

test('finish post-exposure and shadow ramps stay continuous between 8-bit and 12-bit lookup knots', () => {
  const finish = defaultFinish()
  const edit = { ...blank(), finish }
  const input = gray(Array.from({ length: 2000 }, (_, i) => i))
  finish.post.exposure = 5
  const lifted = red(renderCpu(input, edit, 0).data)
  for (const [i, v] of lifted.entries()) assert.ok(Math.abs(v - encoded(32 * i / (65535 * 12.92))) <= 1)
  finish.post.exposure = 0
  finish.post.shadows = 95
  const ramp = red(renderCpu(input, edit, 0).data)
  const gain = 2 ** (95 / 55) - 1
  for (const [i, v] of ramp.entries()) {
    const dark = 1 - i / (65535 * 0.68)
    const expected = i + i * dark * dark * gain / (1 + (1 - dark) * gain)
    assert.ok(Math.abs(v - expected) < 1)
  }
})

test('all nine selective-colour masks run on fractional RGB, including relative and absolute ink', () => {
  const frame = srgb(9, 1, i => [
    65535, 0, 0, 65535, 65535, 0, 0, 65535, 0, 0, 65535, 65535, 0, 0, 65535, 65535, 0, 65535,
    65535, 65535, 65535, 32768, 32768, 32768, 0, 0, 0,
  ][i])
  for (const [index, name] of ranges.entries()) {
    const finish = defaultFinish()
    finish.selective.relative = false
    finish.selective[name].black = name === 'black' ? -40 : 40
    const { data } = renderCpu(frame, { ...blank(), finish }, 0)
    for (let i = 0; i < 9; i++) {
      const change = [0, 1, 2].some(c => data[3 * i + c] !== frame.data[3 * i + c])
      assert.equal(change, i === index, name + ' / ' + i)
    }
  }
  const finish = defaultFinish()
  finish.selective.red.cyan = 50
  const strip = srgb(512, 1, i => i % 3 === 0 ? 40000 + i : 10241)
  for (const relative of [true, false]) {
    finish.selective.relative = relative
    const { data } = renderCpu(strip, { ...blank(), finish }, 0)
    for (let i = 0; i < data.length; i += 3) {
      const r = strip.data[i], room = relative ? r : 65535
      assert.ok(Math.abs(data[i] - (r - (r - 10241) * room * 0.5 / 65535)) <= 0.51)
    }
  }
})

test('nonlinear finishing follows manual liquify and precedes linear-light downsampling', () => {
  const finish = defaultFinish()
  finish.levels.rgb.gamma = 2
  const edit = { ...blank(), finish }
  assert.equal(renderCpu(gray([0, 65535]), edit, 1).data[0], encoded(0.5))
  const frame = srgb(8, 8, i => i % 24 < 12 ? 0 : 65535)
  edit.warps.push({ x: 3.5 / 8, y: 4 / 8, dx: 0.5 / 8, dy: 0, r: 3 / 8 })
  const warped = renderCpu(frame, edit, 0, 1)
  assert.equal(warped.data[3 * (4 * 8 + 4)], Math.round(65535 * Math.sqrt(0.5)))
  edit.crop = { x: 0.25, y: 0.25, w: 0.5, h: 0.5 }
  assert.deepEqual(renderCpu(frame, edit, 3, 1), renderCpu(frame, edit, 3, 8))
})

test('mixed finish matches the legacy order and blends overall strength only once', () => {
  const finish = defaultFinish()
  finish.levels.red.gamma = 1.36
  finish.levels.rgb.outputBlack = 8
  finish.calibration.blue.hue = 51
  finish.calibration.green.saturation = -27
  finish.calibration.shadowTint = 22
  finish.selective.yellow.cyan = 70
  finish.selective.neutral.black = -6
  finish.grade.shadows = { hue: 202, saturation: 31, luminance: -12 }
  finish.grade.highlights = { hue: 52, saturation: 45, luminance: 15 }
  finish.grade.midtones.saturation = 27
  finish.grade.global.luminance = -4
  finish.grade.balance = -18
  finish.grade.blend = 68
  Object.assign(finish.post, { contrast: 22, temp: -4, tint: 6, exposure: -0.31, vibrance: 23, saturation: 11 })
  const src = new ImageData(41, 13)
  const frame = srgb(src.width, src.height, i => {
    const v = (i * 43 + Math.floor(i / 13)) % 256
    src.data[4 * Math.floor(i / 3) + i % 3] = v
    src.data[4 * Math.floor(i / 3) + 3] = 255
    return v * 257
  })
  const edit = { ...blank(), finish }
  const whole = renderCpu(frame, edit, 0)
  const legacy = applyFinish(src, finish)
  whole.data.forEach((v, i) => {
    assert.ok(Math.abs(v / 257 - legacy.data[4 * Math.floor(i / 3) + i % 3]) < 1)
  })
  finish.strength = 37
  const partial = renderCpu(frame, edit, 0)
  assert.ok(partial.data.every((v, i) => Math.abs(v - 0.37 * whole.data[i] - 0.63 * frame.data[i]) <= 1))
  finish.enabled = false
  assert.deepEqual(renderCpu(frame, edit, 0).data, frame.data)
})
