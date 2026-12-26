import assert from 'node:assert/strict'
import test from 'node:test'
import { enhanceSkin } from '../../src/engine/portrait/skin.ts'
import { changePortrait, valuesFor } from '../../src/engine/portrait/settings.ts'
import { neckKeys, portraitDefaults, type Point, type Skin } from '../../src/engine/portrait/types.ts'
import { blank, scaledPreset } from '../../src/core/model.ts'
import { capturePreset } from '../../src/core/presets/capture.ts'
import { portraitPresetGroups } from '../../src/core/presets/sections.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'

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

// Synthetic, normalized mesh. Each cheek-to-cheek span is exactly one unit.
function mesh(input: ImageData, s: number, cx: number, cy: number) {
  const point = (x: number, y: number) => ({ x: (cx + x * s) / input.width, y: (cy + y * s) / input.height })
  const points = Array.from({ length: 478 }, () => point(0, -0.59))
  function ring(ids: number[], x: number, y: number, rx: number, ry: number, start = -Math.PI) {
    ids.forEach((id, i) => {
      const t = start + (2 * Math.PI * i) / ids.length
      points[id] = point(x + rx * Math.cos(t), y + ry * Math.sin(t))
    })
  }
  ring(
    [10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109],
    0,
    -0.59,
    0.5,
    0.59,
    -Math.PI / 2,
  )
  ring([33, 160, 159, 158, 133, 153, 145, 144], -0.205, -0.71, 0.1, 0.045)
  ring([263, 387, 386, 385, 362, 380, 374, 373], 0.205, -0.71, 0.1, 0.045, 0)
  ring([70, 63, 105, 66, 107, 55, 65, 52, 53, 46], -0.21, -0.83, 0.12, 0.032)
  ring([300, 293, 334, 296, 336, 285, 295, 282, 283, 276], 0.21, -0.83, 0.12, 0.032)
  ring([61, 40, 37, 0, 267, 270, 291, 321, 314, 17, 84, 91], 0, -0.3, 0.16, 0.06)
  ring([78, 80, 13, 310, 308, 318, 14, 88], 0, -0.3, 0.11, 0.03)
  ring([98, 5, 327, 326, 2, 97], 0, -0.5, 0.085, 0.05)
  points[6] = point(0, -0.68)
  return points
}
function local(x: number, y: number, s: number, cx: number, cy: number) {
  const u = (x + 0.5 - cx) / s
  const v = (y + 0.5 - cy) / s
  const d = v + 0.59 * (1 - Math.sqrt(Math.max(0, 1 - 4 * u * u)))
  return { u, v, d }
}
function scene(s = 192, rgb = [191, 133, 101], folds = true, primary = 0.26) {
  const input = new ImageData(2 * s, 2 * s)
  const cx = s,
    cy = Math.round(s * 1.33)
  const line = (d: number, r: number) => Math.exp(-((d / r) ** 2))
  for (let y = 0, i = 0; y < input.height; y++)
    for (let x = 0; x < input.width; x++, i += 4) {
      const { u, v, d } = local(x, y, s, cx, cy)
      const face = (u / 0.5) ** 2 + ((v + 0.59) / 0.59) ** 2 <= 1
      const neck = Math.abs(u) < 0.27 && v >= -0.11 && v < 0.41
      if (!face && !neck) input.data.set(v > 0.4 ? [233, 235, 244, 255] : [109, 15, 32, 255], i)
      else {
        const texture = x % 2 ? -2 : 2
        const shade =
          0.99 -
          0.08 * u -
          0.12 * v -
          primary * line(d - 0.012, 0.016) -
          (folds ? 0.29 * line(d - 0.108, 0.018) + 0.21 * line(v - 0.268 + 0.04 * u, 0.009) : 0)
        input.data.set([rgb[0] * shade + texture, rgb[1] * shade + texture, rgb[2] * shade + texture, 255], i)
      }
    }
  const points = mesh(input, s, cx, cy)
  return { input, points, s, cx, cy }
}
const full = { neckLines: 100, jawContour: 100 }
const run = (input: ImageData, points: Point[], params: Partial<Skin> = full) =>
  enhanceSkin(input, [{ points, params }])
function delta(pic: ReturnType<typeof scene>, out: ImageData) {
  const { input, s, cx, cy } = pic
  let primary = 0,
    jaw = 0,
    neck = 0,
    other = 0,
    changed = 0
  for (let y = 0, i = 0; y < input.height; y++)
    for (let x = 0; x < input.width; x++, i += 4) {
      const move = out.data[i + 1] - input.data[i + 1]
      if (!move) continue
      changed++
      const { d, v, u } = local(x, y, s, cx, cy)
      if (d < 0.034) primary = Math.max(primary, Math.abs(move))
      else if (Math.abs(u) > 0.27 || v > 0.41 || v < -0.11) other = Math.max(other, Math.abs(move))
      else if (d < 0.18) jaw = Math.max(jaw, move)
      else if (d > 0.21) neck = Math.max(neck, move)
    }
  return { primary, jaw, neck, other, changed }
}

test('两种局部调整独立、连续，保留下颌主阴影、脸和领口', () => {
  const p = scene(),
    source = p.input.data.slice()
  assert.equal(run(p.input, p.points, { neckLines: 0, jawContour: 0 }), p.input)
  const detail = delta(p, run(p.input, p.points))
  assert.ok(detail.primary === 0 && detail.other === 0 && detail.jaw > 21 && detail.neck > 12)
  const narrow = delta(p, run(p.input, p.points, { neckLines: 100 }))
  assert.equal(narrow.jaw, 0)
  assert.equal(narrow.neck, detail.neck)
  const under = delta(p, run(p.input, p.points, { jawContour: 100 }))
  assert.equal(under.neck, 0)
  assert.equal(under.jaw, detail.jaw)
  const light = delta(p, run(p.input, p.points, { neckLines: 40, jawContour: 36 }))
  assert.ok(light.jaw >= 7 && light.jaw <= 12 && light.neck >= 3 && light.neck <= 8)
  assert.ok(light.changed > 700)
  assert.deepEqual(p.input.data, source)
})

test('不同肤色、红光和局部区域尺寸，折线减轻且没有越界提亮', () => {
  for (const rgb of [
    [231, 192, 157],
    [191, 133, 101],
    [114, 73, 51],
    [78, 53, 40],
    [180, 102, 82],
  ]) {
    const p = scene(192, rgb)
    const result = delta(p, run(p.input, p.points))
    assert.equal(result.primary, 0)
    assert.equal(result.other, 0)
    assert.ok(result.jaw >= 8 && result.jaw <= 33 && result.neck >= 4 && result.neck <= 24)
  }
  for (const s of [64, 96, 384, 640]) {
    const p = scene(s)
    const result = delta(p, run(p.input, p.points))
    assert.equal(result.primary, 0)
    assert.equal(result.other, 0)
    assert.ok(result.jaw > 6 && result.neck > 0)
  }
})

test('侧脸、低置信关键点、裁掉下巴、断裂网格和小脸均不推断缺失颈部', () => {
  const p = scene()
  const invalid = [
    { id: 5, patch: { x: 0.69 } },
    { id: 33, patch: { visibility: 0.4 } },
    { id: 152, patch: { y: 0.98 } },
    { id: 400, patch: { x: 0.15 } },
    { id: 176, patch: { y: NaN } },
  ]
  for (const { id, patch } of invalid) {
    const points = p.points.slice()
    points[id] = { ...points[id], ...patch }
    assert.equal(run(p.input, points), p.input)
  }
  assert.equal(run(p.input, p.points.slice(0, 460)), p.input)
  const small = scene(48)
  assert.equal(run(small.input, small.points), small.input)
  const flat = scene(192, undefined, false)
  assert.equal(run(flat.input, flat.points), flat.input)
})

test('细暗发丝、透明像素、深色痣、近肤色硬边项链和遮挡后的衣物不卷入修饰', () => {
  const p = scene()
  const i = (x: number, y: number) => (y * p.input.width + x) * 4
  const covers = [
    [18, 14, 11, 255],
    [243, 236, 233, 255],
    [113, 15, 34, 255],
    [72, 32, 22, 0],
  ]
  for (let y = p.cy - 4; y < p.cy + 75; y++)
    for (let n = 0; n < 4; n++)
      for (let dx = 0; dx < 4; dx++) p.input.data.set(covers[n], i(p.cx - 35 + 20 * n + dx, y))
  const out = run(p.input, p.points)
  for (let y = p.cy - 4; y < p.cy + 75; y++)
    for (let n = 0; n < 4; n++)
      for (let dx = 0; dx < 4; dx++) {
        const k = i(p.cx - 35 + 20 * n + dx, y)
        assert.deepEqual(out.data.subarray(k, k + 4), p.input.data.subarray(k, k + 4))
      }
  const collar = scene()
  for (let y = collar.cy + 32; y <= collar.cy + 41; y++)
    for (let x = 0; x < collar.input.width; x++) collar.input.data.set([19, 15, 19, 255], i(x, y))
  const result = delta(collar, run(collar.input, collar.points))
  assert.ok(result.jaw > 10 && result.neck === 0)
  for (const object of ['dot', 'thin', 'thick'])
    for (const rgb of [
      [95, 58, 37],
      [111, 78, 47],
      [133, 96, 68],
    ]) {
      const clean = scene(192, undefined, false)
      for (let y = -5; y <= 5; y++)
        for (let x = -60; x <= 60; x++) {
          const hit = object === 'dot' ? Math.hypot(x, y) <= 3 : Math.abs(y) <= (object === 'thin' ? 1 : 4)
          if (hit) clean.input.data.set(rgb, i(clean.cx + x, clean.cy + 52 + y))
        }
      assert.deepEqual(run(clean.input, clean.points).data, clean.input.data)
    }
})

test('只有一道阴影时不误当第二道折线，出现高感颗粒时仍保留主阴影', () => {
  const first = scene(192, undefined, true, 0)
  assert.equal(run(first.input, first.points, { jawContour: 100 }), first.input)
  const p = scene(384)
  let seed = 1990
  for (let i = 0; i < p.input.data.length; i += 4) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const noise = (seed / 4294967296 - 0.5) * 24
    for (let c = 0; c < 3; c++) p.input.data[i + c] += noise
  }
  const result = delta(p, run(p.input, p.points, { neckLines: 40, jawContour: 36 }))
  assert.equal(result.primary, 0)
  assert.equal(result.other, 0)
  assert.ok(result.changed > 2500 && result.jaw > 6 && result.neck > 3)
})

test('下颌两道阴影靠近时，以中间回升的皮肤为参考，保留第一道和单道阴影', () => {
  for (const primary of [false, true]) {
    const p = scene(384, [218, 181, 152], false, 0)
    const { s, cx, cy, input } = p
    for (let y = cy - 56; y < cy + 64; y++)
      for (let x = cx - 92; x < cx + 92; x++) {
        const { d } = local(x, y, s, cx, cy)
        const shadow = (center: number, depth: number) => depth * Math.exp(-(((d - center) / 0.012) ** 2))
        const loss = (primary ? shadow(0.032, 41) : 0) + shadow(0.073, 27)
        const i = (y * input.width + x) * 4
        for (let k = 0; k < 3; k++) input.data[i + k] -= loss
      }
    const result = run(input, p.points, { jawContour: 100 })
    const paired = run(input, p.points, { doubleChin: 100 })
    const { jaw, other, primary: first } = delta(p, result)
    assert.equal(first, 0)
    assert.equal(other, 0)
    if (primary) {
      assert.ok(jaw >= 12 && jaw <= 26)
      assert.ok(
        result.data[((cy + 28) * input.width + cx) * 4 + 1] >
          input.data[((cy + 28) * input.width + cx) * 4 + 1] + 9,
      )
      const pair = delta(p, paired)
      assert.equal(pair.other, 0)
      assert.equal(pair.neck, 0)
      assert.ok(pair.primary > 10 && pair.jaw > 12)
      const half = delta(p, run(input, p.points, { doubleChin: 50 }))
      assert.ok(half.primary > 0 && half.primary < pair.primary)
      const together = run(input, p.points, { doubleChin: 100, jawContour: 100 })
      for (let i = 0; i < input.data.length; i += 4) {
        assert.equal(together.data[i + 3], input.data[i + 3])
        assert.ok(together.data[i + 1] <= Math.max(paired.data[i + 1], result.data[i + 1]) + 2)
      }
      const held = enhanceSkin(input, [
        { points: p.points, params: { doubleChin: 100 } },
        { points: mesh(input, s, cx, cy + 95), params: {} },
      ])
      assert.deepEqual(held.data, input.data)
      const bounds = 4 * ((cy + 10) * input.width + cx)
      for (let i = bounds; i < bounds + input.width * 38 * 4; i += input.width * 4)
        input.data.set([16, 17, 18, 0], i)
      const untouched = run(input, p.points, { doubleChin: 100 })
      for (let i = bounds; i < bounds + input.width * 38 * 4; i += input.width * 4)
        assert.deepEqual(untouched.data.subarray(i, i + 4), input.data.subarray(i, i + 4))
    } else {
      assert.equal(jaw, 0)
      assert.equal(paired, input)
    }
  }
})

test('旋转和翻转后的颌下方向与原图一致', () => {
  const p = scene()
  const reference = run(p.input, p.points)
  const size = p.input.width
  for (const rotate of [true, false]) {
    const target = new ImageData(size, size)
    const map = (x: number, y: number) =>
      rotate ? (x * size + size - 1 - y) * 4 : (y * size + size - 1 - x) * 4
    for (let y = 0, i = 0; y < size; y++)
      for (let x = 0; x < size; x++, i += 4) target.data.set(p.input.data.subarray(i, i + 4), map(x, y))
    const points = p.points.map(({ x, y }) => (rotate ? { x: 1 - y, y: x } : { x: 1 - x, y }))
    const out = run(target, points)
    let peak = 0
    for (let y = 0, i = 0; y < size; y++)
      for (let x = 0; x < size; x++, i += 4) {
        const j = map(x, y)
        for (let c = 0; c < 4; c++) peak = Math.max(peak, Math.abs(reference.data[i + c] - out.data[j + c]))
      }
    assert.ok(peak <= 1, '旋转或翻转后偏差 ' + peak)
  }
})

test('双人独立处理，单人归零、重置跟随和遮挡人脸保护', () => {
  const a = scene(),
    b = scene(192, [104, 68, 46])
  const input = new ImageData(a.input.width * 2, a.input.height)
  const row = a.input.width * 4
  for (let y = 0; y < input.height; y++) {
    input.data.set(a.input.data.subarray(y * row, (y + 1) * row), 2 * y * row)
    input.data.set(b.input.data.subarray(y * row, (y + 1) * row), 2 * y * row + row)
  }
  const faces = [mesh(input, a.s, a.cx, a.cy), mesh(input, b.s, b.cx + a.input.width, b.cy)]
  const marks = { faces, bodies: [] }
  const shared = changePortrait(undefined, marks, full)
  const off = { neckLines: 0, jawContour: 0 }
  const one = changePortrait(shared, marks, off, { face: 1 })
  const reset = changePortrait(one, marks, off, { face: 1 }, 'reset')
  const render = (edit: typeof shared) =>
    enhanceSkin(
      input,
      faces.map((points, face) => ({ points, params: valuesFor(edit, { face }) })),
    )
  const both = render(shared),
    only = render(one)
  assert.deepEqual(both.data, render(reset).data)
  assert.notDeepEqual(both.data, only.data)
  for (let y = 0; y < input.height; y++) {
    const i = 2 * y * row
    assert.deepEqual(only.data.subarray(i, i + row), both.data.subarray(i, i + row))
    assert.deepEqual(only.data.subarray(i + row, i + 2 * row), input.data.subarray(i + row, i + 2 * row))
  }
  const neighbour = mesh(a.input, a.s, a.cx, a.cy + 90)
  const held = enhanceSkin(a.input, [
    { points: a.points, params: full },
    { points: neighbour, params: {} },
  ])
  assert.deepEqual(held.data, a.input.data)
})

test('全套预设能包含颈部、肤色、体态和曝光，单人零值也可保存', () => {
  const p = scene()
  const marks = { faces: [p.points], bodies: [] }
  const base = changePortrait(undefined, marks, { ...full, skinLift: 18, slimFace: 12, doubleChin: 60 })
  const override = changePortrait(base, marks, { jawContour: 0, neckLines: 26 }, { face: 0 })
  const edit = { ...blank(), portrait: override }
  edit.values.exposure = 0.3
  const saved = capturePreset(edit, '自然颌下', { person: 0 })
  assert.equal(saved.portrait?.jawContour, 0)
  assert.equal(saved.portrait?.neckLines, 26)
  assert.equal(saved.values.exposure, 0.3)
  assert.equal(saved.portrait?.skinLift, 18)
  const preset = { ...saved, portrait: { ...saved.portrait, waist: 8 } }
  const parsed = parsePresetFile('test.islook', serializePreset(preset)).preset
  assert.deepEqual(parsed, preset)
  assert.equal(scaledPreset(parsed, 50).portrait?.neckLines, 13)
  assert.equal(scaledPreset(parsed, 50).portrait?.doubleChin, 30)
  for (const key of neckKeys) {
    assert.equal(portraitDefaults[key], 0)
    assert.equal(portraitPresetGroups.find((g) => g.keys.includes(key))?.title, '皮肤调整')
    for (const value of [-1, 101])
      assert.throws(() => serializePreset({ ...preset, portrait: { [key]: value } }))
  }
})
