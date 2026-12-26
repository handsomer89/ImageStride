import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { PNG } from 'pngjs'
import { skyAlpha } from '../../src/engine/generation/sky.ts'

const width = 240,
  height = 160
const blue = [104, 174, 234],
  grass = [88, 132, 48],
  white = [245, 247, 249]
function frame(rgb: (x: number, y: number) => number[]) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const value = rgb(x, y)
      data.set(value, i * 4)
      data[i * 4 + 3] = value[3] ?? 255
    }
  return { width, height, data } as ImageData
}
const at = (x: number, y: number) => x + y * width
function fraction(alpha: Uint8Array, w: number, x: number, y: number, dx: number, dy: number) {
  let sum = 0
  for (let j = y; j < y + dy; j++) for (let i = x; i < x + dx; i++) sum += alpha[j * w + i]
  return sum / (255 * dx * dy)
}

test('天空只从画面上方连通，保留两侧云层，跳过树、衣服和倒影', () => {
  const photo = frame((x, y) => {
    if (x > 105 && x < 120) return [24, 38, 26]
    if (y >= 90) return x < 60 || y > 114 ? blue : grass
    if (y > 78) return grass
    if ((x - 51) ** 2 / 36 ** 2 + (y - 30) ** 2 / 17 ** 2 < 1) return white
    return blue
  })
  const alpha = skyAlpha(photo)
  assert.equal(alpha.length, width * height)
  assert.equal(alpha[at(40, 30)], 255)
  assert.equal(alpha[at(164, 46)], 255)
  assert.equal(alpha[at(114, 36)], 0)
  assert.equal(alpha[at(44, 114)], 0)
  assert.ok(!alpha.subarray(width * 79).some(Boolean))
  assert.ok(alpha[at(105, 40)] > 0 && alpha[at(105, 40)] < 255)
})

test('同色系的水面与天空直接相邻时识别水平分界，禁止涂到湖面', () => {
  const photo = frame((x, y) =>
    y < 72
      ? [96 + y * 0.93, 161 + y * 0.6, 227 + y * 0.16]
      : y < 128
        ? [82, 146 + 8 * Math.sin(y + x * 0.04), 201]
        : grass,
  )
  const alpha = skyAlpha(photo)
  assert.ok(fraction(alpha, width, 0, 0, width, 68) > 0.98)
  assert.ok(!alpha.subarray(width * 72).some(Boolean))
})

test('失焦的水天交界仍沿水平色带停下，不延伸到下方亮蓝倒影', () => {
  const photo = frame((x, y) => {
    const t = Math.min(1, Math.max(0, (y - 71) / 5))
    return y < 130 ? [116 - 31 * t, 173 - 28 * t + Math.sin(x * 0.3), 231 - 24 * t] : grass
  })
  const alpha = skyAlpha(photo)
  assert.ok(fraction(alpha, width, 0, 0, width, 67) > 0.98)
  assert.ok(!alpha.subarray(width * 72).some(Boolean))
})

test('晴天中的单根深发、逆光亮发、透明边缘和外部人物蒙版都受保护', () => {
  const photo = frame((x, y) => {
    if (y > 94) return grass
    if (x === 59 && y >= 16) return [33, 26, 20]
    if (x === 71 && y >= 15) return white
    if (x === 42) return [125, 185, 234, 0]
    return blue
  })
  const mask = new Uint8Array(width * height)
  for (let y = 21; y < 115; y++) for (let x = 100; x < 140; x++) mask[at(x, y)] = 255
  mask[at(144, 47)] = 96
  const source = photo.data.slice(),
    original = mask.slice()
  const alpha = skyAlpha(photo, mask)
  assert.equal(alpha[at(59, 32)], 0)
  assert.equal(alpha[at(71, 33)], 0)
  assert.equal(alpha[at(42, 44)], 0)
  assert.equal(alpha[at(51, 44)], 255)
  assert.equal(alpha[at(162, 44)], 255)
  assert.equal(alpha[at(144, 47)], 159)
  assert.equal(alpha[at(120, 45)], 0)
  assert.ok(!alpha.some((a, i) => a && mask[i] === 255))
  assert.deepEqual(photo.data, source)
  assert.deepEqual(mask, original)
  assert.throws(() => skyAlpha(photo, new Uint8Array(10)), /尺寸/)
})

test('发丝围住的半透明天空沿原蒙版恢复，保护发干、饰品及远处蓝色物件', () => {
  const mask = new Uint8Array(width * height)
  const photo = frame((x, y) => {
    if (y > 80) {
      mask[at(x, y)] = 152
      return y === 122 ? blue : grass
    }
    if (x < 100 || x >= 105) return blue
    mask[at(x, y)] = x === 101 ? 255 : 172
    if (x === 102) return [70, 105, 139]
    if (x === 103) return [20, 84, 230]
    return [31, 34, 36]
  })
  const alpha = skyAlpha(photo, mask)
  assert.ok(alpha[at(102, 44)] > 40 && alpha[at(102, 44)] <= 83)
  for (const col of [100, 101, 103, 104]) assert.equal(alpha[at(col, 44)], 0)
  assert.equal(alpha[at(100, 122)], 0)
  assert.ok(alpha.every((v, i) => v <= 255 - mask[i]))
})

test('夕阳需要跨越画面的渐变和鲜明暖色，保护地面及橘色物体', () => {
  const photo = frame((x, y) => {
    if (y >= 90) return x < 105 && y > 115 ? [230, 155, 65] : [30, 22, 24]
    const t = y / 90
    return [96 + 159 * t, 89 + 82 * t, 161 - 98 * t]
  })
  const alpha = skyAlpha(photo)
  assert.ok(fraction(alpha, width, 0, 0, width, 88) > 0.95)
  assert.ok(!alpha.subarray(width * 90).some(Boolean))
})

test('白墙、偏冷的室内光、墙上的蓝色屏幕、暖墙、整幅蓝色及无蓝天证据的阴天都留给手绘', () => {
  const scenes = [
    frame((x, y) => (x > 54 && x < 187 && y > 43 && y < 94 ? blue : [239, 239, 236])),
    frame((_, y) => (y < 108 ? [194, 212, 229] : [121, 91, 62])),
    frame((_, y) => (y < 112 ? [247, 180, 102] : grass)),
    frame(() => blue),
    frame((_, y) => (y < 86 ? [222 - y * 0.4, 228 - y * 0.4, 232 - y * 0.4] : grass)),
    frame((x, y) => (x > 43 && x < 193 && y < 88 ? [231, 172, 104] : [248, 247, 242])),
    frame((x, y) => (y >= 108 ? [99, 65, 51] : x < 45 ? blue : [225, 229, 237])),
  ]
  for (const [i, photo] of scenes.entries()) assert.ok(!skyAlpha(photo).some(Boolean), '场景 ' + i)
})

test('内置夏日样片两侧天空和大块云层可选，脸、头发、草地与白衣保持透明', () => {
  const photo = PNG.sync.read(readFileSync(new URL('../../src/assets/summer.png', import.meta.url)))
  const image = {
    width: photo.width,
    height: photo.height,
    data: new Uint8ClampedArray(photo.data),
  } as ImageData
  const alpha = skyAlpha(image)
  const area = (x: number, y: number, w: number, h: number) => fraction(alpha, image.width, x, y, w, h)
  const coverage = area(0, 0, image.width, image.height)
  assert.ok(coverage > 0.28 && coverage < 0.34)
  assert.ok(area(0, 0, 340, 452) > 0.98)
  assert.ok(area(1160, 0, 376, 472) > 0.98)
  assert.ok(area(212, 111, 96, 131) > 0.98)
  assert.equal(area(690, 180, 315, 353), 0)
  assert.equal(area(742, 75, 190, 72), 0)
  assert.equal(area(568, 303, 112, 160), 0)
  assert.equal(area(0, 530, image.width, image.height - 530), 0)
})
