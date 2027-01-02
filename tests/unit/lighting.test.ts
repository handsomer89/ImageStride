import assert from 'node:assert/strict'
import test from 'node:test'
import { PNG } from 'pngjs'
import { readFileSync } from 'node:fs'
import {
  applyLighting,
  hasLighting,
  lightingConfig,
  lightingNeeds,
  lightingPreset,
  lightKinds,
  lightPreset,
  placeLight,
  reliefGuide,
  scaledLighting,
  studioPresets,
  studioPreset,
  transformLighting,
  validLighting,
  type Light,
  type LightingEdit,
} from '../../src/engine/lighting/index.ts'
import { pack, unpack } from '../../src/engine/masks/raster.ts'
import type { Landmarks } from '../../src/engine/portrait/types.ts'
import { installImageData } from '../fixtures/imageData.ts'

installImageData()

const picture = (w: number, h: number, sample: (x: number, y: number) => number | number[]) => {
  const image = new ImageData(w, h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const p = sample(x, y)
      image.data.set(typeof p === 'number' ? [p, p, p, 255] : p, (y * w + x) * 4)
    }
  return image
}
const mask = (w: number, h: number, sample: (x: number, y: number) => number) =>
  pack(
    w,
    h,
    1,
    Uint8Array.from({ length: w * h }, (_, i) => sample(i % w, Math.floor(i / w))),
  )
const red = (p: ImageData, x: number, y: number) => p.data[(y * p.width + x) * 4]
function delta(a: ImageData, b: ImageData) {
  let peak = 0,
    count = 0
  for (let i = 0; i < a.data.length; i++) {
    const d = Math.abs(a.data[i] - b.data[i])
    if (d) count++
    peak = Math.max(peak, d)
  }
  return { peak, count }
}
function transform(p: ImageData, rotate: boolean) {
  const { width: w, height: h } = p
  const out = new ImageData(rotate ? h : w, rotate ? w : h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const a = (y * w + x) * 4
      out.data.set(p.data.subarray(a, a + 4), 4 * (rotate ? x * h + h - 1 - y : y * w + w - 1 - x))
    }
  return out
}
const width = 192,
  height = 128
const sphere = mask(width, height, (x, y) =>
  Math.round(61 + 150 * Math.sqrt(Math.max(0, 1 - ((x - 96) / 73) ** 2 - ((y - 64) / 58) ** 2))),
)
const half = mask(width, height, (x) => (x < 96 ? 255 : 0))
const gray = picture(width, height, () => 100)
const texture = picture(width, height, (x, y) => [
  40 + ((x * 7 + y) % 180),
  65 + ((x + y * 3) % 155),
  85 + ((x * 3 + y) % 133),
  (x * 11 + y * 13) % 256,
])
const key = (light: Partial<Light> = {}): LightingEdit => ({
  ...lightingPreset('natural', true),
  depth: sphere,
  strength: 100,
  relief: 85,
  lights: [
    lightPreset('natural', {
      angle: 0,
      elevation: 29,
      temperature: 0,
      softness: 35,
      shadows: 70,
      y: 0.5,
      ...light,
    }),
  ],
})

test('布光预设只包含参数，可互换但不携带人物、深度与背景图像', () => {
  for (const kind of lightKinds) {
    const setup = lightingPreset(kind, true)
    assert.ok(validLighting(setup))
    const enriched = { ...setup, depth: sphere, matte: half }
    assert.equal(validLighting(enriched), false)
    assert.deepEqual(lightingConfig(enriched), setup)
    assert.equal(scaledLighting(setup, 50).strength, kind === 'soften' ? 50 : 35)
    assert.equal(hasLighting(scaledLighting(setup, 0)), false)
    const disabled = { ...setup, lights: [{ ...setup.lights[0], enabled: false }] }
    assert.equal(hasLighting(disabled), false)
  }
  for (const index of studioPresets.keys()) {
    const setup = studioPreset(index, true)
    assert.ok(validLighting(setup))
    assert.deepEqual(lightingNeeds(setup), { depth: true, matte: false, faces: false })
  }
  const light = lightPreset('fill')
  const setup = lightingPreset('fill')
  for (const invalid of [
    { ...setup, lights: [] },
    { ...setup, lights: Array(5).fill(light) },
    { ...setup, strength: NaN },
    { ...setup, highlights: 101 },
    { ...setup, enabled: 0 },
    { ...setup, useDepth: 'yes' },
    { ...setup, relief: -1 },
    ...[
      { payload: 'untrusted' },
      { radius: 0 },
      { color: 'url(file://test)' },
      { angle: 181 },
      { x: Infinity },
      { y: -1 },
      { target: 'private' },
      { intensity: -101 },
      { temperature: 200 },
      { kind: 'noise' },
      { shadows: 101 },
      { shadowBase: -1 },
      { shadowBase: 101 },
      { shadowBase: '55' },
      { kind: 'spot', shadowBase: 40 },
      { elevation: 91 },
      { softness: -1 },
    ].map((p) => ({ ...setup, lights: [{ ...light, ...p }] })),
  ])
    assert.equal(validLighting(invalid), false)
})

test('补光和闪光的阴影强度在正面打光时仍有层次，预设和旧灯保持原有曝光', () => {
  for (const kind of ['fill', 'flash'] as const) {
    const preset = lightPreset(kind)
    assert.equal(preset.shadowBase, preset.shadows)
    const saved = { ...preset }
    delete saved.shadowBase
    assert.ok(validLighting({ ...lightingPreset(kind), lights: [saved] }))
    for (const useDepth of [false, true]) {
      const edit = { ...lightingPreset(kind, useDepth), depth: useDepth ? sphere : undefined }
      const render = (light: Light) => applyLighting(gray, { ...edit, lights: [light] })
      assert.deepEqual(render(preset).data, render(saved).data)
      const low = render(lightPreset(kind, { shadows: 0 }))
      const mid = render(lightPreset(kind, { shadows: 50 }))
      const high = render(lightPreset(kind, { shadows: 100 }))
      let stepped = 0
      for (let i = 0; i < low.data.length; i += 4) {
        if (low.data[i] > mid.data[i] && mid.data[i] > high.data[i]) stepped++
      }
      assert.ok(stepped > width * height / 3)
      assert.ok(delta(low, high).peak >= 6)
    }
  }
})

test('零强度、停用、缺少蒙版或定位时不会把局部灯光套用到全图', () => {
  for (const edit of [
    key({ intensity: 0 }),
    key({ enabled: false }),
    { ...key(), enabled: false },
    { ...key(), strength: 0 },
    key({ target: 'subject' }),
    key({ target: 'background' }),
    key({ target: 'faces' }),
  ])
    assert.equal(applyLighting(texture, edit), texture)
  assert.deepEqual(lightingNeeds(key({ target: 'subject' })), { depth: true, matte: true, faces: false })
  assert.deepEqual(lightingNeeds(key({ target: 'faces' })), { depth: true, matte: false, faces: true })
  assert.equal(hasLighting(undefined), false)
})

test('八种光型与四种棚拍方案的像素输出互异，保留源像素、透明度和隐藏区域', () => {
  const before = texture.data.slice()
  const outputs: ImageData[] = []
  for (const setup of [
    ...lightKinds.map((k) => lightingPreset(k, true)),
    ...studioPresets.map((_, i) => studioPreset(i, true)),
  ]) {
    const out = applyLighting(texture, { ...setup, depth: sphere })
    assert.ok(delta(out, texture).count > 100)
    for (const other of outputs) assert.ok(delta(other, out).count > 100)
    for (let i = 0; i < before.length; i += 4) {
      assert.equal(out.data[i + 3], before[i + 3])
      if (!before[i + 3]) assert.deepEqual(out.data.slice(i, i + 3), before.slice(i, i + 3))
    }
    outputs.push(out)
  }
  assert.deepEqual(texture.data, before)
})

test('光向反转时球面两侧明暗关系交换，法线和深度预览可独立检查', () => {
  const east = applyLighting(gray, key({ angle: 0 }))
  const west = applyLighting(gray, key({ angle: 180 }))
  assert.ok(red(east, 150, 65) > red(east, 41, 65) + 16)
  assert.ok(red(west, 41, 65) > red(west, 150, 65) + 16)
  const guide = reliefGuide(sphere, { width, height }, 85, true)
  const depth = reliefGuide(sphere, { width, height }, 85, false)
  assert.ok(red(guide, 150, 65) > 128 && red(guide, 41, 65) < 128)
  assert.ok(red(depth, 96, 65) > red(depth, 3, 65) + 120)
  assert.equal(depth.data[1], depth.data[0])
  assert.equal(depth.data[3], 255)
})

test('窄条遮挡产生连续投影，阴影随高度缩短并可由立体程度关闭', () => {
  const w = 320,
    h = 160
  const input = picture(w, h, () => 110)
  const depth = mask(w, h, (x) => (x >= 150 && x <= 160 ? 220 : 80))
  const set = {
    ...key({ angle: 0, elevation: 42, shadows: 100, softness: 32, radius: 146, intensity: 100 }),
    depth,
    relief: 100,
  }
  const out = applyLighting(input, set)
  const elevated = applyLighting(input, { ...set, lights: [{ ...set.lights[0], elevation: 70 }] })
  assert.ok(red(out, 70, 70) > 120)
  for (let x = 105; x < 147; x++) assert.ok(red(out, x, 70) < 104, '中断的投影 ' + x)
  assert.ok(red(out, 156, 70) > 110)
  assert.ok(red(elevated, 115, 70) > red(out, 115, 70) + 30)
  assert.deepEqual(
    applyLighting(input, { ...set, relief: 0 }).data,
    applyLighting(input, { ...set, useDepth: false }).data,
  )
})

test('人物与背景独立，蒙版外不改色，半透明遮罩只使用部分增益', () => {
  const shape = mask(width, height, (x) => (x < 64 ? 255 : x < 128 ? 128 : 0))
  const subject = applyLighting(gray, { ...key({ target: 'subject' }), matte: shape })
  const background = applyLighting(gray, { ...key({ target: 'background' }), matte: shape })
  const full = applyLighting(gray, key())
  assert.equal(red(subject, 132, 70), 100)
  assert.equal(red(background, 48, 70), 100)
  assert.equal(red(subject, 48, 70), red(full, 48, 70))
  assert.equal(red(background, 132, 70), red(full, 132, 70))
  assert.ok(red(subject, 112, 70) > 100 && red(subject, 112, 70) < red(full, 112, 70))
  const complement = {
    ...key(),
    matte: shape,
    lights: [key({ target: 'subject' }).lights[0], key({ target: 'background' }).lights[0]],
  }
  assert.ok(delta(applyLighting(gray, complement), full).peak <= 1)
})

test('阴影柔化恢复暗侧低频并保留细纹，深度跳变时抑制亮背景渗光', () => {
  const input = picture(128, 96, (x) => (x < 60 ? (x % 2 ? 71 : 60) : 182))
  const plain = applyLighting(input, lightingPreset('soften'))
  const protectedShadow = applyLighting(input, {
    ...lightingPreset('soften', true),
    depth: mask(128, 96, (x) => (x < 60 ? 220 : 12)),
  })
  assert.ok(red(plain, 56, 51) > 90)
  assert.ok(red(plain, 57, 51) - red(plain, 56, 51) > 10)
  assert.equal(red(plain, 60, 51), 182)
  assert.ok(red(protectedShadow, 56, 51) < 67)
  assert.equal(red(protectedShadow, 90, 51), 182)
  const blocked = picture(128, 96, (x) => (x < 60 ? 55 : [250, 254, 249, 0]))
  assert.deepEqual(applyLighting(blocked, lightingPreset('soften')).data, blocked.data)
})

test('带保护的多灯亮部保留层次，正负色温改变暖冷方向', () => {
  const input = picture(256, 12, (x) => x)
  const edit = {
    ...key({ elevation: 90, shadows: 0, y: 0.5, intensity: 100, radius: 150, softness: 0 }),
    useDepth: false,
  }
  const protectedOut = applyLighting(input, { ...edit, highlights: 100 })
  const blown = applyLighting(input, { ...edit, highlights: 0 })
  assert.ok(red(protectedOut, 235, 6) < red(protectedOut, 247, 6))
  assert.equal(red(blown, 235, 6), 255)
  assert.equal(red(protectedOut, 255, 6), 255)
  assert.equal(red(protectedOut, 0, 6), 0)
  for (let i = 1; i < 256; i++) assert.ok(red(protectedOut, i, 5) >= red(protectedOut, i - 1, 5))
  const middle = ((height / 2) * width + width / 2) * 4
  const warm = applyLighting(gray, key({ temperature: 66 })).data
  const cool = applyLighting(gray, key({ temperature: -66 })).data
  assert.ok(warm[middle] > warm[middle + 2])
  assert.ok(cool[middle + 2] > cool[middle])
  const fill = lightPreset('fill', { intensity: 79, temperature: 61 })
  const plus = applyLighting(gray, { ...key(), lights: [fill] })
  const off = applyLighting(gray, { ...key(), lights: [fill, { ...fill, enabled: false }] })
  const cancel = applyLighting(gray, { ...key(), lights: [fill, { ...fill, intensity: -79 }] })
  assert.deepEqual(plus.data, off.data)
  assert.deepEqual(cancel.data, gray.data)
})

test('灯位拖动、光向、色板和各项强度实际影响结果，关灯不改变其他灯', () => {
  const settings = studioPreset(2, true)
  const edit = { ...settings, depth: sphere }
  const raw = applyLighting(texture, edit)
  const moved = placeLight(edit, 0, -0.2, 0.79)
  assert.equal(moved.lights[0].x, 0)
  assert.equal(moved.lights[0].y, 0.79)
  assert.equal(moved.lights[1], edit.lights[1])
  assert.equal(placeLight(edit, 9, 0, 0), edit)
  assert.equal(placeLight(edit, 0, NaN, 0), edit)
  for (const candidate of [
    moved,
    { ...edit, relief: 13 },
    { ...edit, strength: 9 },
    { ...edit, highlights: 20 },
    ...[
      { angle: 92 },
      { intensity: 14 },
      { temperature: -25 },
      { radius: 17 },
      { shadows: 92 },
      { softness: 13 },
      { elevation: 81 },
      { color: '#93a0f2' },
      { enabled: false },
    ].map((p) => ({ ...edit, lights: [{ ...edit.lights[0], ...p }, ...edit.lights.slice(1)] })),
  ])
    assert.ok(delta(raw, applyLighting(texture, candidate)).count > 30)
})

test('所有灯型、投影和蒙版可跟随水平翻转及 90 度旋转', () => {
  for (const kind of lightKinds) {
    const edit = {
      ...lightingPreset(kind, true),
      depth: sphere,
      matte: half,
      lights: [
        lightPreset(kind, { x: 0.36, y: 0.44, target: 'subject' }),
        lightPreset('beam', { angle: -41, x: 0.79, y: 0.55, target: 'background' }),
      ],
    }
    const rendered = applyLighting(texture, edit)
    for (const rotate of [false, true]) {
      const moved = transformLighting(edit, rotate)
      assert.ok(validLighting(lightingConfig(moved)))
      const result = applyLighting(transform(texture, rotate), moved)
      const expected = transform(rendered, rotate)
      assert.ok(delta(expected, result).peak <= 1, kind + ' ' + String(rotate))
    }
    let turn = edit as LightingEdit
    for (let i = 0; i < 4; i++) turn = transformLighting(turn, true)
    assert.deepEqual(lightingConfig(turn), lightingConfig(edit))
    assert.deepEqual(unpack(turn.depth!), unpack(sphere))
    assert.deepEqual(unpack(turn.matte!), unpack(half))
  }
})

function faces(): Landmarks {
  const points = Array.from({ length: 478 }, () => ({ x: 0.33, y: 0.5 }))
  const oval = [
    10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109,
  ]
  oval.forEach((n, i) => {
    const angle = (Math.PI * 2 * i) / oval.length
    points[n] = { x: 0.33 + Math.sin(angle) * 0.18, y: 0.5 - Math.cos(angle) * 0.38 }
  })
  return { faces: [points], bodies: [] }
}

test('面部光跟随关键点，颊部有立体方向，脸外与无效人脸不受影响', () => {
  const face = faces()
  const edit = { ...key({ target: 'faces' }), useDepth: false }
  const lit = applyLighting(gray, edit, face)
  assert.ok(red(lit, 84, 65) > red(lit, 41, 65) + 10)
  assert.equal(red(lit, 125, 65), 100)
  assert.equal(red(lit, 13, 65), 100)
  assert.deepEqual(applyLighting(gray, edit, { faces: [[]], bodies: [] }).data, gray.data)
  const subject = face.faces[0].map((p) => ({ x: 1 - p.x, y: p.y }))
  const flip = applyLighting(gray, transformLighting(edit, false), { faces: [subject], bodies: [] })
  assert.ok(delta(transform(lit, false), flip).peak <= 1)
})

test('极窄图、单像素和无深度的常规光型都保持合法尺寸和数值', () => {
  for (const [w, h] of [
    [1, 1],
    [1, 129],
    [245, 1],
    [2, 2],
    [3, 19],
  ]) {
    const input = picture(w, h, () => 120)
    for (const kind of lightKinds) {
      const out = applyLighting(input, lightingPreset(kind))
      assert.equal(out.width, w)
      assert.equal(out.height, h)
      assert.ok(out.data.every((n, i) => (i % 4 === 3 ? n === 255 : n > 0)))
    }
  }
})

test('高分辨率渲染与同比例预览复用归一化灯位，不丢失源像素微纹理', () => {
  const input = picture(1400, 700, (x, y) => 112 + ((x + y) % 2) * 7)
  const small = picture(700, 350, () => 112)
  const edit = { ...lightingPreset('window', true), depth: sphere }
  const full = applyLighting(input, edit)
  const preview = applyLighting(small, edit)
  for (const [x, y] of [
    [300, 125],
    [455, 205],
    [345, 111],
    [100, 130],
  ]) {
    const n = red(full, x * 2, y * 2)
    assert.ok(Math.abs(n - red(preview, x, y)) <= 2)
    assert.ok(red(full, x * 2 + 1, y * 2) - n >= 3)
  }
})

if (process.env.IMAGESTRIDE_LIGHTING_PERF === '1')
  test('可选性能对照，内置样片与 2400 万像素模拟输入', () => {
    const raw = PNG.sync.read(readFileSync(new URL('../../src/assets/summer.png', import.meta.url)))
    for (const [w, h] of [
      [1536, 1024],
      [6000, 4000],
    ]) {
      const input = w === 1536 ? raw : picture(w, h, (x, y) => 50 + ((x + y) % 150))
      for (const kind of ['natural', 'soften', 'studio'] as const) {
        const edit = {
          ...(kind === 'studio' ? studioPreset(1, true) : lightingPreset(kind, true)),
          depth: sphere,
        }
        const times: number[] = []
        for (let i = 0; i < 4; i++) {
          const t = performance.now()
          const out = applyLighting(input as ImageData, edit)
          times.push(Math.round(performance.now() - t))
          assert.notEqual(out.data, input.data)
        }
        console.log(w + '×' + h, kind, times, 'ms')
      }
    }
  })
