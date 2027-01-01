import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Edit } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { applyGarment } from '../../src/engine/garment/index.ts'
import { processImage } from '../../src/engine/imaging.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { applySemantic, defaultRegion } from '../../src/engine/masks/semantic.ts'
import { retouchSkin } from '../../src/engine/portrait/repair.ts'
import { valuesFor } from '../../src/engine/portrait/settings.ts'
import type { PortraitEdit, PortraitPatch } from '../../src/engine/portrait/types.ts'
import { prepareSkin, renderCpu, unsupportedEdit, type SkinCache } from '../../src/engine/precision/cpu.ts'
import { makeProxy } from '../../src/engine/precision/proxy.ts'
import { fabric16, needsFabric, needsSkin, skin16 } from '../../src/engine/precision/retouch.ts'
import { code, level } from '../../src/engine/precision/retouchSurface.ts'
import type { Rgb16 } from '../../src/engine/precision/surface.ts'
import { mesh } from '../fixtures/portrait.ts'

function frame(width = 256, height = 256): Rgb16 {
  const data = new Uint16Array(width * height * 3)
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const detail = ((x ^ y) & 7) * 170 + Math.round(Math.sin(0.12 * x) * 1700)
      data[p++] = 48500 + x % 253 + detail
      data[p++] = 38000 + y % 251 + detail
      data[p++] = 31000 + (x + y) % 249 + detail
    }
  }
  return { width, height, data }
}

function asCanvas(image: Rgb16) {
  const { width, height, data } = image
  const out = new ImageData(width, height)
  for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
    for (let c = 0; c < 3; c++) out.data[j + c] = data[i + c] / 257
    out.data[j + 3] = 255
  }
  return out
}

function difference(image: Rgb16, reference: ImageData) {
  let max = 0, sum = 0
  for (let i = 0, j = 0; i < image.data.length; i += 3, j += 4) {
    for (let c = 0; c < 3; c++) {
      const d = Math.abs(image.data[i + c] / 257 - reference.data[j + c])
      max = Math.max(max, d)
      sum += d
    }
  }
  return { max, mean: sum / image.data.length }
}

function portrait(values: PortraitPatch): PortraitEdit {
  return { landmarks: { faces: [mesh()], bodies: [] }, values, bodies: {}, people: {}, manual: [] }
}

function regions(...ids: number[]) {
  return pack(ids.length, 1, 2, Uint8Array.from([...ids.map(n => n * 6), ...ids.map(() => 255)]))
}

test('fractional display coordinates preserve every RGB16 code and zero/disabled edits', () => {
  for (let i = 0; i < 65536; i++) {
    assert.equal(level(i), Math.fround(i / 257))
    assert.equal(code(level(i)), i)
    const mid = Math.fround((i + .5) / 257)
    assert.equal(code(mid), Math.min(65535, Math.round(mid * 257)))
  }
  assert.equal(code(-3), 0)
  assert.equal(code(263), 65535)
  assert.equal(needsSkin({ ...blank(), portrait: portrait({ textureKeep: 80, slimFace: 45 }) }), false)
  const semantic = { map: regions(2), layers: [{ ...defaultRegion, bits: 4, bodyBright: 62, enabled: false }] }
  assert.equal(needsFabric({ ...blank(), semantic }), false)
  const image = frame()
  const source = image.data.slice()
  skin16(image, blank())
  fabric16(image, { ...blank(), semantic })
  assert.deepEqual(image.data, source)
})

test('basic and per-person skin mix preserves fractional tones across sliding row boundaries', () => {
  const edit = blank()
  Object.assign(edit.values, { smooth: 50, even: 70, brighten: 15 })
  edit.individuals = [{ x: 0.51, y: 0.5, size: 0.51, smooth: 81, even: 18, brighten: 0 }]
  const image = frame(214, 213)
  for (let x = 0; x < image.width; x++) image.data.set([321, 519, 58017], x * 3)
  const reference = processImage(asCanvas(image), edit.values, edit.individuals)
  const original = image.data.slice()
  assert.ok(needsSkin(edit))
  skin16(image, edit)
  assert.deepEqual(image.data.subarray(0, image.width * 3), original.subarray(0, image.width * 3))
  const diff = difference(image, reference)
  assert.ok(diff.max < 1.6 && diff.mean < 0.42, JSON.stringify(diff))
  assert.ok(image.data.filter((v, i) => v !== original[i] && v % 257).length > 50000)
})

test('landmark skin corrections run in FP32 crops, with background and unedited faces exact', () => {
  const p = portrait({ frequency: 66, skinBalance: 38, rosy: 41, teeth: 70, eyesLight: 30, skinLift: 33 })
  p.landmarks.faces.push(mesh(256))
  p.people[1] = Object.fromEntries(Object.keys(p.values).map(k => [k, 0]))
  for (const points of p.landmarks.faces) for (const point of points) point.x /= 2
  const image = frame(512, 256)
  const source = image.data.slice()
  const faces = p.landmarks.faces.map((points, face) => ({ points, params: valuesFor(p, { face }) }))
  const reference = retouchSkin(asCanvas(image), faces)
  const edit = { ...blank(), portrait: p }
  assert.ok(needsSkin(edit))
  skin16(image, edit)
  let changed = 0
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const i = 3 * (y * image.width + x)
      if (image.data[i] === source[i]) continue
      assert.ok(x > 30 && x < 226 && y > 10 && y < 246)
      if (image.data[i] % 257) changed++
    }
  }
  const diff = difference(image, reference)
  assert.ok(diff.mean < 0.52, JSON.stringify(diff))
  assert.ok(changed > 5000)
})

test('overlapping faces are processed as one crop with original per-person correction order', () => {
  const p = portrait({ skinLift: 55, highFrequency: -36, rosy: 33 })
  p.landmarks.faces.push(mesh(95))
  p.people[1] = { rosy: 11, skinLift: 0, skinBalance: 34 }
  const image = frame()
  const faces = p.landmarks.faces.map((points, face) => ({ points, params: valuesFor(p, { face }) }))
  const data = new Float32Array(256 * 256 * 4)
  for (let i = 0, j = 0; i < image.data.length; i += 3, j += 4) {
    for (let c = 0; c < 3; c++) data[j + c] = level(image.data[i + c])
    data[j + 3] = 255
  }
  const whole = retouchSkin({ width: 256, height: 256, data }, faces)
  skin16(image, { ...blank(), portrait: p })
  for (let i = 0, j = 0; i < image.data.length; i += 3, j += 4)
    for (let c = 0; c < 3; c++) assert.equal(image.data[i + c], code(whole.data[j + c]))
})

test('同一修饰底图可重新调色，保护 RAW 的前置白平衡和硬曝光必须重算', () => {
  for (const protect of [false, true]) {
    const source = { ...frame(301, 263), scale: 1 as const, protect }
    const cache: SkinCache = {}
    const edit = { ...blank(), portrait: portrait({ acne: 72, spots: 46, rosy: 22 }), rotation: 1, mirror: true }
    const plate = () => {
      const cooked = prepareSkin(source, edit, cache)
      assert.equal(needsSkin(cooked.edit), false)
      assert.deepEqual(renderCpu(cooked.input, cooked.edit, 0), renderCpu(source, edit, 0))
      return cooked.input
    }
    const first = plate()
    Object.assign(edit.values, { saturation: 30, contrast: 10, exposure: .4 })
    assert.equal(plate(), first)
    edit.values.temp = 12
    const warmed = plate()
    assert.equal(warmed === first, !protect)
    edit.softExposure = false
    const hard = plate()
    assert.equal(hard === warmed, !protect)
    edit.portrait = portrait({ acne: 95, rosy: 70 })
    const changed = plate()
    assert.notEqual(changed, hard)
    assert.notEqual(prepareSkin({ ...source }, edit, cache).input, changed)
  }
})

test('classic spot correction uses high-precision surrounding skin, leaving unrelated samples intact', () => {
  const image = frame()
  const i = 3 * (140 * 256 + 88)
  image.data.set([20512, 15001, 12013], i)
  const before = image.data.slice()
  skin16(image, { ...blank(), portrait: portrait({ spots: 83, acne: 67 }) })
  assert.ok(image.data[i] > 30000 && image.data[i] % 257)
  assert.equal(image.data[12000], before[12000])
})

test('stored learned patches blend into source RGB16, with confidence, per-face zero and mole protection', () => {
  const p = portrait({ acne: 63, spots: 50 })
  const target = { x: 88 / 256, y: 130 / 256, w: 2 / 256, h: 1 / 256, count: 2, face: 0 }
  const map = pack(2, 1, 6, Uint8Array.of(138, 138, 130, 130, 128, 128, 255, 255, 0, 0, 0, 255))
  const edit: Edit = { ...blank(), portrait: p, repair: { mode: 'neural', protect: true, patches: [{ ...target, map }] } }
  const image = frame()
  const before = image.data.slice()
  const i = 3 * (130 * image.width + 88)
  skin16(image, edit)
  assert.equal(image.data[i], before[i] + 5 * 257)
  assert.equal(image.data[i + 1], before[i + 1] + 257)
  assert.ok(image.data[i] % 257)
  assert.deepEqual(image.data.subarray(0, i), before.subarray(0, i))
  assert.deepEqual(image.data.subarray(i + 2), before.subarray(i + 2))
  const tone = { ...target, map: pack(2, 1, 3, Uint8Array.of(170, 128, 120, 128, 128, 128)) }
  const complexion = { strength: 74, texture: 55, patches: [tone] }
  const next = frame()
  skin16(next, { ...blank(), complexion: { ...complexion, people: { 0: { strength: 0, texture: 0 } } } })
  assert.deepEqual(next.data, before)
  skin16(next, { ...blank(), complexion })
  assert.ok(next.data[i] > before[i] && next.data[i] % 257)
  assert.ok(next.data[i + 1] < before[i + 1] && next.data[i + 1] % 257)
  assert.deepEqual(next.data.subarray(i + 2), before.subarray(i + 2))
})

test('semantic hair and body texture respect custom paint and layer order, including the original RGB16 outside', () => {
  const image = frame(400, 140)
  const original = image.data.slice()
  const map = regions(1, 1, 2, 2, 0, 0)
  const layers = [
    { ...defaultRegion, bits: 2, hairTexture: 46, hairGloss: 42, saturation: 8 },
    { ...defaultRegion, bits: 4, bodyEven: 38, bodyBright: 20, bodySmooth: 62, temp: -4,
      custom: pack(6, 1, 1, Uint8Array.of(255, 255, 255, 255, 0, 0)) },
    { ...defaultRegion, bits: 6, exposure: -0.19 },
  ]
  const semantic = { map, layers }
  const reference = applySemantic(asCanvas(image), semantic)
  const edit = { ...blank(), semantic }
  assert.ok(needsFabric(edit))
  fabric16(image, edit)
  const diff = difference(image, reference)
  assert.ok(diff.mean < 0.66 && diff.max < 2.7, JSON.stringify(diff))
  for (const x of [50, 200]) {
    const i = x * 3
    assert.ok(image.data[i] !== original[i] && image.data[i] % 257)
  }
  for (let y = 0; y < image.height; y++) {
    const start = 3 * (image.width * y + 305)
    assert.deepEqual(image.data.subarray(start, start + 250), original.subarray(start, start + 250))
  }
})

test('RGB16 garment windows are seamless across tile rows and columns; dye and spot filters remain local', () => {
  const image = frame(709, 692)
  const garment = { map: regions(4), dye: 42, dyeHue: 167, wrinkles: 73, edge: 32, dust: 60,
    lint: 88, sweat: 41, texture: 24, neutral: 19, saturation: 13, brightness: 11 }
  const edit = { ...blank(), garment }
  assert.ok(needsFabric(edit))
  // Repeat the same patch across and away from the tile boundaries.
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const v = ((x % 80) ^ (y % 80)) * 11 + Math.round(1850 * Math.cos((x + y) * Math.PI / 20))
      image.data.set([43000 + v, 36500 + v, 29800 + v], 3 * (y * image.width + x))
    }
  }
  const reference = applyGarment(asCanvas(image), garment)
  fabric16(image, edit)
  const diff = difference(image, reference)
  assert.ok(diff.mean < 0.7 && diff.max < 2.7, JSON.stringify(diff))
  for (const origin of [320, 640]) {
    for (let y = origin - 16; y < origin + 16; y++) {
      for (let x = origin - 16; x < origin + 16; x++) {
        const i = (y * image.width + x) * 3
        const j = i - 3 * 80 * (image.width + 1)
        for (let c = 0; c < 3; c++) assert.equal(image.data[i + c], image.data[j + c])
      }
    }
  }
  const sub = frame(100, 36)
  const before = sub.data.slice()
  const selected = { ...garment, map: regions(4, 4, 0, 0) }
  fabric16(sub, { ...blank(), garment: selected })
  assert.ok(sub.data[0] !== before[0] && sub.data[0] % 257)
  assert.deepEqual(sub.data.subarray(3 * 75, 3 * 100), before.subarray(3 * 75, 3 * 100))
})

test('portrait + per-layer texture + garment + liquify replays in order across FP16 proxy, full RGB16 and crop', () => {
  const source = { ...frame(352, 256), transfer: 'srgb' as const, scale: 1 as const }
  const initial = source.data.slice()
  // Supply a real 2D map so the face exclusion does not consume an
  // entire one-row fixture when protecting the foreground person.
  const classes = new Uint8Array(32 * 32 * 2)
  classes.fill(255, 32 * 32)
  for (let i = 0; i < 32 * 32; i++) classes[i] = i % 32 < 10 ? 6 : i % 32 < 20 ? 12 : 24
  const map = pack(32, 32, 2, classes)
  const edit: Edit = {
    ...blank(), rotation: 1, mirror: true,
    portrait: portrait({ frequency: 64, skinBalance: 33, rosy: 18, eyeSize: 17, slimFace: 41 }),
    semantic: { map, layers: [
      { ...defaultRegion, bits: 2, hairTexture: 55, exposure: 0.17 },
      { ...defaultRegion, bits: 4, bodySmooth: 45, bodyBright: 33 },
    ] },
    garment: { map, wrinkles: 47, dye: 28, texture: 16, brightness: 12 },
    warps: [{ x: 0.32, y: 0.48, dx: 0.02, dy: 0.03, r: 0.12 }],
  }
  assert.equal(unsupportedEdit(edit), undefined)
  const full = renderCpu(source, edit, 0, 27)
  const proxy = renderCpu(makeProxy(source, 512), edit, 0, 1)
  assert.deepEqual(proxy, full)
  assert.equal(full.width, source.height)
  const crop = { x: 16 / 256, y: 45 / 352, w: 196 / 256, h: 189 / 352 }
  const part = renderCpu(source, { ...edit, crop }, 0, 7)
  for (let y = 0; y < part.height; y++) {
    const start = (y + 45) * full.width + 16
    assert.deepEqual(part.data.subarray(y * part.width * 3, (y + 1) * part.width * 3),
      full.data.subarray(3 * start, 3 * (start + part.width)))
  }
  for (const omit of ['portrait', 'garment', 'semantic', 'warps'] as const) {
    const simplified = { ...edit, [omit]: omit === 'warps' ? [] : undefined }
    const result = renderCpu(source, simplified, 0)
    assert.ok(result.data.some((v, i) => v !== full.data[i]), omit)
  }
  assert.deepEqual(source.data, initial)
})

test('protected RAW does not apply profile, hard/soft exposure or white balance twice around face edits', () => {
  const source = { ...frame(), scale: 2 as const, protect: true }
  for (let i = 0; i < source.data.length; i++) source.data[i] = Math.round(source.data[i] / 3)
  for (const softExposure of [false, true]) {
    const edit: Edit = {
      ...blank(), softExposure, values: { ...blank().values, exposure: -0.32, temp: 19, tint: -5 },
      develop: { ...developDefaults, profile: { kind: 'portrait', amount: 45 } },
    }
    const plain = renderCpu(source, edit, 0)
    const skin = renderCpu(source, { ...edit, portrait: portrait({ rosy: 33, skinBalance: 45 }) }, 0)
    let changed = 0
    for (let i = 0; i < skin.data.length; i++) {
      const delta = Math.abs(skin.data[i] - plain.data[i])
      if (Math.floor(i / 3) % source.width < 27) assert.ok(delta <= 1)
      if (delta > 20) changed++
    }
    assert.ok(changed > 1000)
  }
})
