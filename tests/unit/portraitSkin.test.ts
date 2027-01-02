import assert from 'node:assert/strict'
import test from 'node:test'
import { enhanceSkin } from '../../src/engine/portrait/skin.ts'
import type { Point, Skin } from '../../src/engine/portrait/types.ts'
import { installImageData } from '../fixtures/imageData.ts'

installImageData()

// 不用真人照片。以 256×256 的坐标定义带眼睛、眉毛、唇缘和鼻孔的测试网格。
function mesh(): Point[] {
  const points = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }))
  function set(rows: number[][]) {
    for (const [i, x, y] of rows) points[i] = { x: x / 256, y: y / 256 }
  }
  set([
    [10, 128, 18],
    [338, 154, 22],
    [297, 180, 32],
    [284, 201, 49],
    [389, 211, 76],
    [454, 216, 124],
    [361, 209, 166],
    [397, 194, 193],
    [379, 175, 210],
    [400, 154, 226],
    [152, 128, 234],
    [176, 102, 226],
    [150, 81, 210],
    [172, 62, 193],
    [132, 47, 166],
    [234, 40, 124],
    [162, 45, 76],
    [54, 55, 49],
    [67, 76, 32],
    [109, 102, 22],
    [98, 111, 145],
    [5, 128, 124],
    [327, 145, 145],
    [326, 142, 152],
    [2, 128, 155],
    [97, 114, 152],
    [61, 92, 180],
    [40, 106, 170],
    [37, 117, 167],
    [0, 128, 169],
    [267, 139, 167],
    [270, 150, 170],
    [291, 164, 180],
    [321, 150, 190],
    [314, 139, 193],
    [17, 128, 195],
    [84, 117, 193],
    [91, 106, 190],
    [78, 100, 180],
    [80, 112, 175],
    [13, 128, 173],
    [310, 144, 175],
    [308, 156, 180],
    [318, 144, 185],
    [14, 128, 187],
    [88, 112, 185],
  ])
  for (const [a, b, x, y] of [
    [70, 300, 62, 83],
    [63, 293, 73, 75],
    [105, 334, 87, 72],
    [66, 296, 99, 73],
    [107, 336, 112, 78],
    [55, 285, 111, 83],
    [65, 295, 99, 79],
    [52, 282, 87, 78],
    [53, 283, 73, 81],
    [46, 276, 64, 86],
    [33, 263, 66, 102],
    [160, 387, 75, 96],
    [159, 386, 88, 94],
    [158, 385, 100, 97],
    [133, 362, 111, 104],
    [153, 380, 101, 109],
    [145, 374, 88, 111],
    [144, 373, 76, 108],
  ])
    set([
      [a, x, y],
      [b, 256 - x, y],
    ])
  return points
}

function sample() {
  const img = new ImageData(256, 256)
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const pore = ((x * 13 + y * 17) % 9) - 4
      img.data.set([202 + pore, 148 + pore, 119 + pore, 255], (y * 256 + x) * 4)
    }
  }
  return img
}
function dot(img: ImageData, x: number, y: number, rgb: number[], radius = 2) {
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (dx * dx + dy * dy <= radius * radius) img.data.set(rgb, 4 * ((y + dy) * img.width + x + dx))
    }
  }
}
function pixel(img: ImageData, x: number, y: number) {
  const i = (y * img.width + x) * 4
  return Array.from(img.data.subarray(i, i + 4))
}
function run(input: ImageData, params: Partial<Skin>) {
  return enhanceSkin(input, [{ points: mesh(), params }])
}

test('zero adjustments, missing landmarks and off-image faces leave the input untouched', () => {
  const raw = sample()
  assert.equal(run(raw, {}), raw)
  assert.equal(run(raw, { acne: 0, teeth: 0 }), raw)
  assert.equal(run(raw, { acne: 100, spots: 100 }), raw)
  for (const points of [[], mesh().slice(0, 12), mesh().map((p) => ({ ...p, x: p.x + 2 }))]) {
    assert.equal(enhanceSkin(raw, [{ points, params: { spots: 100 } }]), raw)
  }
})

test('red and dark blemishes respond independently without smoothing healthy texture', () => {
  const raw = sample()
  dot(raw, 78, 144, [226, 93, 93])
  dot(raw, 166, 145, [135, 87, 66])
  const before = raw.data.slice()
  const acne = run(raw, { acne: 100 })
  const spots = run(raw, { spots: 100 })
  const both = run(raw, { acne: 100, spots: 100 })
  assert.deepEqual(raw.data, before)
  assert.deepEqual(pixel(spots, 78, 144), pixel(raw, 78, 144))
  assert.deepEqual(pixel(acne, 166, 145), pixel(raw, 166, 145))
  assert.ok(pixel(acne, 78, 144)[1] > 135)
  assert.ok(pixel(spots, 166, 145)[0] > 187)
  assert.ok(pixel(run(raw, { acne: 50 }), 78, 144)[1] < pixel(acne, 78, 144)[1])
  let changed = 0
  for (let i = 0; i < before.length; i += 4) {
    if (both.data[i + 1] !== before[i + 1]) changed++
  }
  assert.equal(changed, 26)
})

test('soft red and dark marks respond across preview sizes without a hard rim', () => {
  const gains: number[][] = [[], []]
  for (const scale of [0.5, 1, 2]) {
    const size = 256 * scale
    const raw = new ImageData(size, size)
    const skin = [198, 148, 121, 255]
    for (let i = 0; i < raw.data.length; i += 4) raw.data.set(skin, i)
    const marks = [[78, 18, -14, -8], [166, -34, -34, -34]]
    for (const [cx, dr, dg, db] of marks) {
      for (let y = 132 * scale; y < 156 * scale; y++) {
        for (let x = (cx - 12) * scale; x < (cx + 12) * scale; x++) {
          const d2 = ((x + 0.5) / scale - cx) ** 2 + ((y + 0.5) / scale - 144) ** 2
          const w = Math.exp(-d2 / (2 * 3.3 ** 2))
          raw.data.set([198 + dr * w, 148 + dg * w, 121 + db * w], 4 * (y * size + x))
        }
      }
    }
    const out = run(raw, { acne: 100, spots: 100 })
    for (const [index, [cx]] of marks.entries()) {
      let before = 0, after = 0
      for (let y = 132 * scale; y < 156 * scale; y++) {
        let previous = 0
        for (let x = cx * scale; x < (cx + 12) * scale; x++) {
          const i = 4 * (y * size + x)
          const error = (p: Uint8ClampedArray) => Math.abs(index ? p[i + 1] - 148 : p[i] - p[i + 1] - 50)
          before += error(raw.data)
          const residual = error(out.data)
          after += residual
          if (x > cx * scale) assert.ok(residual - previous <= 9)
          previous = residual
        }
      }
      gains[index].push(1 - after / before)
    }
  }
  for (const values of gains) {
    assert.ok(Math.min(...values) > 0.24)
    assert.ok(Math.max(...values) - Math.min(...values) < 0.16)
  }
})

test('slightly larger marks can be repaired without lightening a deep centre with a soft border', () => {
  const raw = sample()
  dot(raw, 78, 144, [226, 93, 93], 5)
  dot(raw, 166, 145, [135, 87, 66], 5)
  dot(raw, 128, 53, [135, 87, 66], 3)
  dot(raw, 128, 53, [46, 32, 25], 1)
  const out = run(raw, { acne: 100, spots: 100 })
  assert.ok(pixel(out, 78, 144)[1] > 135)
  assert.ok(pixel(out, 166, 145)[0] > 187)
  for (let x = 124; x <= 132; x++) assert.deepEqual(pixel(out, x, 53), pixel(raw, x, 53))
})

test('textureKeep preserves fine luminance detail within repaired spots without restoring the blemish', () => {
  for (const [key, color] of [
    ['acne', [226, 93, 93]],
    ['spots', [135, 87, 66]],
  ] as const) {
    const raw = sample()
    for (let y = 140; y < 144; y++) {
      for (let x = 76; x < 80; x++) {
        const detail = x % 2 ? -6 : 6
        dot(
          raw,
          x,
          y,
          color.map((v) => v + detail),
          0,
        )
      }
    }
    const before = raw.data.slice()
    const corrected = run(raw, { [key]: 100 })
    const half = run(raw, { [key]: 100, textureKeep: 50 })
    const full = run(raw, { [key]: 100, textureKeep: 100 })
    assert.equal(run(raw, { textureKeep: 100 }), raw)
    assert.deepEqual(run(raw, { [key]: 100, textureKeep: 0 }).data, corrected.data)
    const contrast = (photo: ImageData) => pixel(photo, 78, 141)[1] - pixel(photo, 77, 141)[1]
    assert.ok(contrast(corrected) < contrast(half) && contrast(half) < contrast(full))
    assert.ok(contrast(full) <= contrast(raw))
    const [r, g] = pixel(full, 77, 141)
    assert.ok(r - g < 70 && g > 128)
    assert.deepEqual(pixel(full, 75, 141), pixel(raw, 75, 141))
    assert.deepEqual(raw.data, before)
  }
})

test('textureKeep does not increase isolated luminance spikes', () => {
  const raw = sample()
  dot(raw, 78, 144, [135, 87, 66])
  dot(raw, 78, 144, [144, 96, 75], 0)
  const normal = run(raw, { spots: 100 })
  const keep = run(raw, { spots: 100, textureKeep: 100 })
  assert.ok(pixel(normal, 78, 144)[0] > 187)
  assert.deepEqual(pixel(keep, 78, 144), pixel(normal, 78, 144))
})

test('blemish removal protects eyebrows, eyes, nostrils, lips, long lines and background', () => {
  const raw = sample()
  for (const [x, y] of [
    [88, 75],
    [88, 102],
    [128, 143],
    [128, 174],
    [20, 120],
  ]) {
    dot(raw, x, y, [135, 87, 66])
  }
  for (let x = 64; x <= 99; x++) dot(raw, x, 151, [138, 88, 68], 0)
  dot(raw, 113, 55, [40, 62, 192])
  dot(raw, 177, 115, [160, 100, 80, 0])
  assert.deepEqual(run(raw, { acne: 100, spots: 100 }).data, raw.data)
})

test('eye and tooth adjustments exclude lips, pupils and the dark mouth cavity', () => {
  const raw = sample()
  dot(raw, 87, 101, [111, 99, 80])
  dot(raw, 171, 101, [9, 10, 12])
  dot(raw, 128, 180, [220, 206, 149])
  dot(raw, 117, 180, [35, 19, 18])
  dot(raw, 138, 180, [193, 72, 81])
  dot(raw, 128, 191, [221, 205, 166])
  const out = run(raw, { eyesLight: 100, teeth: 100 })
  assert.ok(pixel(out, 87, 101)[1] > 99)
  const tooth = pixel(out, 128, 180)
  assert.ok(tooth[2] > 149 && tooth[0] - tooth[2] < 35)
  for (const [x, y] of [
    [171, 101],
    [117, 180],
    [138, 180],
    [128, 191],
  ]) {
    assert.deepEqual(pixel(out, x, y), pixel(raw, x, y))
  }
})

test('under-eye lift and cheek color follow facial geometry and protect foreign colors', () => {
  const raw = sample()
  dot(raw, 88, 120, [120, 85, 87, 171])
  dot(raw, 176, 143, [44, 89, 220])
  const out = run(raw, { darkCircles: 100, rosy: 100 })
  assert.ok(pixel(out, 88, 120)[1] > 107)
  assert.equal(pixel(out, 88, 120)[3], 171)
  assert.ok(pixel(out, 80, 143)[0] > pixel(raw, 80, 143)[0] + 15)
  assert.deepEqual(pixel(out, 176, 143), pixel(raw, 176, 143))
  assert.deepEqual(pixel(out, 128, 40), pixel(raw, 128, 40))
})

test('face-specific strengths stay independent across a wide group portrait', () => {
  const single = sample()
  const pair = new ImageData(512, 256)
  dot(single, 78, 144, [226, 93, 93])
  dot(single, 166, 145, [135, 87, 66])
  for (let row = 0; row < 256; row++) {
    const pixels = single.data.subarray(row * 1024, (row + 1) * 1024)
    pair.data.set(pixels, row * 2048)
    pair.data.set(pixels, row * 2048 + 1024)
  }
  const left = mesh().map((p) => ({ x: p.x / 2, y: p.y }))
  const right = mesh().map((p) => ({ x: p.x / 2 + 0.5, y: p.y }))
  const out = enhanceSkin(pair, [
    { points: left, params: { acne: 100 } },
    { points: right, params: { spots: 100 } },
  ])
  assert.ok(pixel(out, 78, 144)[1] > 135)
  assert.deepEqual(pixel(out, 334, 144), pixel(pair, 334, 144))
  assert.deepEqual(pixel(out, 166, 145), pixel(pair, 166, 145))
  assert.ok(pixel(out, 422, 145)[0] > 187)
})
