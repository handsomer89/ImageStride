import assert from 'node:assert/strict'
import test from 'node:test'
import { enhanceSkin } from '../../src/engine/portrait/skin.ts'
import { texturePreservingFrequency } from '../../src/engine/portrait/frequency.ts'
import { changePortrait, selectPortrait, valuesFor } from '../../src/engine/portrait/settings.ts'
import { portraitDefaults, type Point, type Skin } from '../../src/engine/portrait/types.ts'

class TestImage {
  data: Uint8ClampedArray
  width: number
  height: number
  constructor(w: number, h: number) {
    this.width = w
    this.height = h
    this.data = new Uint8ClampedArray(w * h * 4)
  }
}
Object.assign(globalThis, { ImageData: TestImage })

function mesh(dx = 0): Point[] {
  const points = Array.from({ length: 478 }, () => ({ x: (128 + dx) / 256, y: 0.5 }))
  function ring(indices: number[], x: number, y: number, rx: number, ry: number, start = -Math.PI) {
    indices.forEach((id, i) => {
      const t = start + (2 * Math.PI * i) / indices.length
      points[id] = { x: (x + dx + rx * Math.cos(t)) / 256, y: (y + ry * Math.sin(t)) / 256 }
    })
  }
  ring(
    [10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109],
    128,
    128,
    98,
    115,
    -Math.PI / 2,
  )
  ring([33, 160, 159, 158, 133, 153, 145, 144], 88, 102, 21, 9)
  ring([263, 387, 386, 385, 362, 380, 374, 373], 168, 102, 21, 9)
  ring([70, 63, 105, 66, 107, 55, 65, 52, 53, 46], 88, 80, 25, 6)
  ring([300, 293, 334, 296, 336, 285, 295, 282, 283, 276], 168, 80, 25, 6)
  ring([61, 40, 37, 0, 267, 270, 291, 321, 314, 17, 84, 91], 128, 181, 34, 14)
  ring([78, 80, 13, 310, 308, 318, 14, 88], 128, 181, 22, 7)
  ring([98, 5, 327, 326, 2, 97], 128, 143, 19, 10)
  points[6].y = 100 / 256
  return points
}

const pore = (x: number, y: number) => ((x + y) % 2 ? 1 : -1)
const band = (x: number) => Math.cos(((x - 68) * Math.PI) / 10)

// Known, independent signals: broad lighting, 20 px unevenness and 2 px texture.
function pattern(scale = 1, chroma = false) {
  const image = new ImageData(256 * scale, 256 * scale)
  const data = image.data
  for (let x = 0; x < image.width; x++) {
    const uneven = Math.round(13 * band(x / scale))
    const ramp = Math.round((0.08 * x) / scale)
    for (let y = 0; y < image.height; y++) {
      const i = (image.width * y + x) * 4
      const light = ramp + 5 * pore(x, y)
      data[i] = 175 + light + uneven
      data[i + 1] = 130 + light + (chroma ? -uneven / 2 : uneven)
      data[i + 2] = 96 + light + (chroma ? 0 : uneven)
      data[i + 3] = 255
    }
  }
  return image
}

function sample(image: ImageData, x: number, y: number) {
  const i = (image.width * y + x) * 4
  return Array.from(image.data.subarray(i, i + 4))
}
function measure(image: ImageData, chroma = false) {
  const scale = image.width / 256
  let uneven = 0,
    detail = 0,
    count = 0
  for (let y = 123 * scale; y < 151 * scale; y++) {
    for (let x = 56 * scale; x < 96 * scale; x++) {
      const i = (image.width * y + x) * 4
      const v = image.data[i] - (chroma ? image.data[i + 1] : 0)
      uneven += v * band(x / scale)
      detail += v * pore(x, y)
      count++
    }
  }
  return { uneven: (uneven * 2) / count, detail: detail / count }
}

function run(image: ImageData, params: Partial<Skin>) {
  return enhanceSkin(image, [{ points: mesh(), params }])
}
const all = { neutralGray: 62, frequency: 44, lowFrequency: 35, highFrequency: -50 }

test('全部默认值为零，未激活时原图复用，已有祛痘流程不变', () => {
  const raw = pattern()
  const off = { frequency: 0, neutralGray: 0, lowFrequency: 0, highFrequency: 0 }
  assert.equal(run(raw, off), raw)
  for (const key of Object.keys(off) as (keyof typeof off)[]) assert.equal(portraitDefaults[key], 0)
  assert.equal(enhanceSkin(raw, [{ points: [], params: all }]), raw)
  const before = raw.data.slice()
  const classic = { acne: 90, spots: 70, darkCircles: 50, rosy: 25, eyesLight: 15, teeth: 40 }
  assert.deepEqual(run(raw, classic).data, run(raw, { ...classic, ...off }).data)
  assert.notEqual(run(raw, all), raw)
  assert.deepEqual(raw.data, before)
})

test('低频平整和高低频磨皮降低不均匀明暗，保留细纹，并可独立平整肤色', () => {
  const raw = pattern()
  const original = measure(raw)
  const master = measure(run(raw, { frequency: 100 }))
  const low = measure(run(raw, { lowFrequency: 100 }))
  const both = measure(run(raw, { frequency: 100, lowFrequency: 100 }))
  assert.ok(master.uneven < original.uneven * 0.6)
  assert.ok(low.uneven < original.uneven * 0.5)
  assert.ok(both.uneven < master.uneven)
  for (const value of [master, low, both]) assert.ok(Math.abs(value.detail - original.detail) < 0.2)
  const colored = pattern(1, true)
  assert.ok(measure(run(colored, { lowFrequency: 100 }), true).uneven < measure(colored, true).uneven * 0.5)
})

test('保纹细调介于原片和主滑杆 60 的平整度之间，轻提细纹且不改变旧默认值', () => {
  const raw = pattern()
  const original = measure(raw)
  const master = measure(run(raw, { frequency: 60 }))
  const tuned = measure(run(raw, texturePreservingFrequency))
  assert.deepEqual(texturePreservingFrequency, { frequency: 30, lowFrequency: 0, highFrequency: 18 })
  assert.ok(tuned.uneven > master.uneven && tuned.uneven < original.uneven)
  assert.ok(tuned.detail > original.detail && tuned.detail < original.detail * 1.2)
  for (const k of ['frequency', 'lowFrequency', 'highFrequency'] as const)
    assert.equal(portraitDefaults[k], 0)
})

test('保纹细调只写入当前人三项参数，覆盖零值并保留原有个人肤色、祛瑕和其他人的设置', () => {
  const points = { faces: [mesh(-52), mesh(52)], bodies: [] }
  const shared = changePortrait(undefined, points, {
    frequency: 60,
    lowFrequency: 50,
    highFrequency: 10,
    neutralGray: 16,
  })
  const before = changePortrait(shared, points, { acne: 42, rosy: 23, highFrequency: -35 }, { face: 0 })
  const tuned = changePortrait(before, points, texturePreservingFrequency, { face: 0 })
  assert.deepEqual(tuned!.people[0], { acne: 42, rosy: 23, ...texturePreservingFrequency })
  assert.equal(valuesFor(tuned, { face: 0 }).neutralGray, 16)
  assert.equal(valuesFor(tuned, { face: 0 }).lowFrequency, 0)
  assert.equal(valuesFor(before, { face: 0 }).highFrequency, -35)
  assert.deepEqual(tuned!.values, before!.values)
  assert.deepEqual(valuesFor(tuned, { face: 1 }), valuesFor(before, { face: 1 }))
})

test('高频向左独立柔化、向右增强，不显著改变低频和皮肤色相', () => {
  const raw = pattern()
  const original = measure(raw)
  const soft = measure(run(raw, { highFrequency: -100 }))
  const sharp = measure(run(raw, { highFrequency: 100 }))
  assert.ok(soft.detail < original.detail * 0.4)
  assert.ok(sharp.detail > original.detail * 1.4)
  for (const value of [soft, sharp]) assert.ok(Math.abs(value.uneven - original.uneven) < 1)
  const colored = pattern(1, true)
  const enhanced = run(colored, { highFrequency: 100 })
  assert.equal(measure(colored, true).uneven, measure(enhanced, true).uneven)
})

test('中性灰压亮补暗，保持色差和高频细纹，不抹掉整体布光', () => {
  const raw = pattern()
  const output = run(raw, { neutralGray: 100 })
  const original = measure(raw),
    result = measure(output)
  assert.ok(result.uneven < original.uneven * 0.65)
  assert.ok(Math.abs(result.detail - original.detail) < 0.15)
  for (const [x, sign] of [
    [68, -1],
    [78, 1],
  ]) {
    const a = sample(raw, x, 136),
      b = sample(output, x, 136)
    assert.ok((b[0] - a[0]) * sign > 3)
    assert.equal(a[0] - a[1], b[0] - b[1])
    assert.equal(a[1] - a[2], b[1] - b[2])
  }
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const n = 65 + Math.floor(x / 2)
      raw.data.set([n + 32, n + 10, n, 255], (y * 256 + x) * 4)
    }
  }
  const ramp = run(raw, { neutralGray: 100 })
  for (const x of [61, 85, 171, 195])
    assert.ok(Math.abs(sample(raw, x, 136)[0] - sample(ramp, x, 136)[0]) <= 1)
  const saturated = pattern()
  for (let i = 0; i < saturated.data.length; i += 4) saturated.data[i] = 254
  const gray = run(saturated, { neutralGray: 100 })
  for (const x of [68, 78]) {
    const a = sample(saturated, x, 136),
      b = sample(gray, x, 136)
    assert.equal(a[0] - a[1], b[0] - b[1])
  }
})

test('眉眼、鼻梁、嘴唇、轮廓、透明像素及画面背景均受保护', () => {
  const raw = pattern()
  raw.data.set([255, 16, 105, 0], (132 * 256 + 63) * 4)
  raw.data.set([13, 29, 37, 127], (137 * 256 + 64) * 4)
  const out = run(raw, all)
  for (const [x, y] of [
    [88, 80],
    [88, 102],
    [168, 80],
    [168, 102],
    [128, 123],
    [116, 144],
    [128, 181],
    [128, 169],
    [30, 128],
    [220, 11],
    [63, 132],
    [64, 137],
  ])
    assert.deepEqual(sample(raw, x, y), sample(out, x, y), String([x, y]))
  assert.notDeepEqual(sample(raw, 68, 136), sample(out, 68, 136))
  for (let i = 3; i < raw.data.length; i += 4) assert.equal(raw.data[i], out.data[i])
  // Neither the eye nor a fully transparent pixel may contaminate nearby skin.
  raw.data.set([1, 7, 250, 0], (132 * 256 + 63) * 4)
  raw.data.set([255, 255, 255, 255], (106 * 256 + 88) * 4)
  const changed = run(raw, all)
  for (const y of [116, 129]) {
    for (let x = 56; x < 96; x++) assert.deepEqual(sample(out, x, y), sample(changed, x, y))
  }
})

test('多人靠近时，仅选中的面部被调整，重叠区和其他人不变', () => {
  const raw = pattern()
  const left = { points: mesh(-52), params: { highFrequency: -100 } }
  const right = { points: mesh(52), params: {} }
  const result = enhanceSkin(raw, [left, right])
  assert.notDeepEqual(sample(raw, 26, 140), sample(result, 26, 140))
  assert.notDeepEqual(sample(raw, 146, 143), sample(enhanceSkin(raw, [left]), 146, 143))
  assert.deepEqual(sample(raw, 146, 143), sample(result, 146, 143))
  assert.deepEqual(sample(raw, 220, 140), sample(result, 220, 140))
  assert.deepEqual(result.data, enhanceSkin(raw, [right, left]).data)
})

test('全员、单人归零、重置与半强度预设保留独立的高低频参数', () => {
  const points = { faces: [mesh(-52), mesh(52)], bodies: [] }
  const group = changePortrait(undefined, points, all)
  const custom = changePortrait(group, points, { highFrequency: 0, lowFrequency: 81 }, { face: 1 })
  const params = selectPortrait(
    group!.values,
    ['highFrequency', 'lowFrequency', 'neutralGray', 'frequency'],
    50,
  )
  assert.deepEqual(params, { highFrequency: -25, lowFrequency: 18, neutralGray: 31, frequency: 22 })
  const synced = changePortrait(custom, points, params, undefined, 'sync')
  assert.equal(valuesFor(synced, { face: 1 }).highFrequency, 0)
  assert.equal(valuesFor(synced, { face: 1 }).lowFrequency, 81)
  assert.equal(valuesFor(synced, { face: 0 }).highFrequency, -25)
  const reset = changePortrait(synced, points, { highFrequency: 0, lowFrequency: 0 }, { face: 1 }, 'reset')
  assert.equal(valuesFor(reset, { face: 1 }).highFrequency, -25)
  assert.equal(valuesFor(reset, { face: 1 }).lowFrequency, 18)
  const protectedEdit = changePortrait(group, points, params, undefined, 'protect')
  assert.equal(valuesFor(protectedEdit).highFrequency, -50)
})

test('高分辨率使用有上限的工作网格，低频效果与预览接近', (t) => {
  const settings = { neutralGray: 45, lowFrequency: 70 }
  const small = measure(run(pattern(), settings))
  const raw = pattern(5)
  const arrays = t.mock.method(globalThis, 'Float32Array')
  const masks = t.mock.method(globalThis, 'Uint8Array')
  const large = measure(run(raw, settings))
  const floats = arrays.mock.calls.reduce((n, call) => n + call.result!.length, 0)
  assert.ok(floats > 0 && floats <= 13 * 512 ** 2 + 8 * raw.width)
  const bytes = masks.mock.calls.reduce((n, call) => n + call.result!.length, 0)
  assert.ok(bytes > 0 && bytes <= 980 * 1150 + 512 ** 2)
  assert.ok(Math.abs(small.uneven - large.uneven) < 0.65)
  assert.ok(Math.abs(small.detail - large.detail) < 0.2)
})

// Opt-in only. A large synthetic RAW-sized frame should not compete with other
// suites for memory or impose a machine-specific time threshold on CI.
if (process.env.IMAGESTRIDE_SKIN_BENCH === '1') {
  test('单脸频率分离耗时和分配量', (t) => {
    const mib = (n: number) => (n / 1048576).toFixed(2)
    for (const [width, height, faceWidth, runs] of [
      [1536, 1024, 320, 15],
      [3072, 2048, 640, 10],
      [6000, 4000, 1250, 5],
      [6000, 4000, 3000, 3],
    ]) {
      const raw = new ImageData(width, height)
      for (let i = 0; i < raw.data.length; i += 4) {
        const v = (((i * 113) >>> 2) % 15) + Math.round(11 * Math.sin((((i / 4) % width) * 12) / faceWidth))
        raw.data[i] = 174 + v
        raw.data[i + 1] = 128 + v
        raw.data[i + 2] = 94 + v
        raw.data[i + 3] = 255
      }
      const points = mesh().map((p) => ({
        x: 0.5 + ((p.x - 0.5) * faceWidth * 256) / (width * 196),
        y: 0.5 + ((p.y - 0.5) * faceWidth * 256) / (height * 196),
      }))
      const apply = () => enhanceSkin(raw, [{ points, params: all }])
      assert.notEqual(apply(), raw)
      const times: number[] = []
      for (let i = 0; i < runs; i++) {
        globalThis.gc?.()
        const start = performance.now()
        apply()
        times.push(performance.now() - start)
      }
      times.sort((a, b) => a - b)
      const median = (times[(runs - 1) >> 1] + times[runs >> 1]) / 2
      const arrays = t.mock.method(globalThis, 'Float32Array')
      const masks = t.mock.method(globalThis, 'Uint8Array')
      const output = apply()
      const grid = arrays.mock.calls.reduce((n, c) => n + c.result!.byteLength, 0)
      const mask = masks.mock.calls.reduce((n, c) => n + c.result!.byteLength, 0)
      t.mock.restoreAll()
      t.diagnostic(
        [
          width,
          height,
          faceWidth,
          runs,
          median.toFixed(1),
          mib(grid + mask),
          mib(output.data.byteLength),
        ].join(' | '),
      )
    }
  })
}
