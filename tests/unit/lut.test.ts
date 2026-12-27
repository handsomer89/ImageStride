import test from 'node:test'
import assert from 'node:assert/strict'
import { applyLut, maxCubeBytes, parseCube, readCube, scaledLut, validLut } from '../../src/engine/lut.ts'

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

function image(...values: number[]) {
  const result = new ImageData(values.length / 4, 1)
  result.data.set(values)
  return result
}

function cube(size: number, map: (r: number, g: number, b: number) => number[] = (...v) => v) {
  let text = 'LUT_3D_SIZE ' + size + '\n'
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++)
        text += map(r / (size - 1), g / (size - 1), b / (size - 1)).join(' ') + '\n'
  return text
}

const invert = cube(2, (r, g, b) => [1 - r, 1 - g, 1 - b])

test('读取带 BOM、注释、标题、CRLF 及科学记数法的 Cube，恒等表不复制像素', () => {
  const content =
    '\uFEFF# 说明\r\n TITLE "中性 #1" # look\r\n' +
    cube(3).replaceAll('0.5', '+5e-1').replaceAll('\n', ' # color\r\n')
  const lut = parseCube(content, 'demo.cube')
  assert.equal(lut.name, '中性 #1')
  assert.equal(lut.size, 3)
  assert.equal(lut.strength, 100)
  assert.equal(validLut(lut), true)
  const input = image(1, 17, 245, 255)
  assert.equal(applyLut(input, lut), input)
  assert.equal(parseCube(cube(2), 'D:\\test\\暮色.CUBE').name, '暮色')
})

test('红通道变化最快，按 RGB 顺序读取，透明背景及输入不变', () => {
  const swap = parseCube(cube(2, (r, g, b) => [g, b, r]))
  const input = image(31, 154, 207, 135, 255, 0, 0, 255, 200, 160, 110, 0)
  const before = input.data.slice()
  const output = applyLut(input, swap)
  assert.deepEqual([...output.data], [154, 207, 31, 135, 0, 0, 255, 255, 200, 160, 110, 0])
  assert.deepEqual(input.data, before)
  assert.equal(applyLut(input, { ...swap, enabled: false }), input)
  assert.equal(applyLut(input, { ...swap, strength: 0 }), input)
})

test('八个顶点的三线性内插在各通道交叉项上符合解析值', () => {
  const lut = parseCube(cube(2, (r, g, b) => [r * g, g * b, r * g * b]))
  const input = new ImageData(256, 1)
  const expected = input.data.slice()
  for (let r = 0; r < 256; r++) {
    const g = (r * 43) % 256,
      b = (r * 29 + 17) % 256
    input.data.set([r, g, b, 255], r * 4)
    expected.set(
      [Math.round((r * g) / 255), Math.round((g * b) / 255), Math.round((r * g * b) / 65025), 255],
      r * 4,
    )
  }
  assert.deepEqual(applyLut(input, lut).data, expected)
})

test('支持独立 DOMAIN 和统一 Resolve 输入范围，超色域输出在插值后裁切', () => {
  const limits = parseCube('DOMAIN_MIN .25 0 -1\nDOMAIN_MAX .75 .5 1\n' + cube(2))
  const src = image(0, 32, 1, 255, 255, 201, 255, 255)
  assert.deepEqual([...applyLut(src, limits).data], [0, 64, 128, 255, 255, 255, 255, 255])
  const range = parseCube('LUT_3D_INPUT_RANGE 0 0.5\n' + cube(2))
  assert.deepEqual([...applyLut(src, range).data], [0, 64, 2, 255, 255, 255, 255, 255])
  const wide = parseCube(cube(2, (r, g, b) => [r * 3 - 1, 2 * g, b - 1]))
  assert.deepEqual([...applyLut(image(102, 34, 0, 255), wide).data], [51, 68, 0, 255])
})

test('预设只缩放强度，旧项目无 LUT 时保持空值，JSON 重载后无需外部文件', () => {
  const full = parseCube(invert)
  const source = { ...full, strength: 80 }
  const scaled = scaledLut(source, 25)!
  assert.equal(source.strength, 80)
  assert.equal(scaled.data, full.data)
  assert.equal(scaled.strength, 20)
  assert.equal(scaledLut(undefined, 100), undefined)
  assert.equal(scaledLut(source, 0), undefined)
  assert.equal(scaledLut(source, 100), source)
  assert.deepEqual(
    [...applyLut(image(50, 100, 0, 255), JSON.parse(JSON.stringify(scaled))).data],
    [81, 111, 51, 255],
  )
})

test('高阶表压缩为 33³，保留通道映射和端点，重复保存稳定', () => {
  const lut = parseCube(cube(65, (r, g, b) => [b, 1 - r, g]))
  assert.equal(lut.size, 33)
  assert.ok(lut.data.length < 16 * 1024)
  assert.equal(lut.data, parseCube(cube(33, (r, g, b) => [b, 1 - r, g])).data)
  const colors = image(255, 41, 0, 255, 31, 249, 123, 255, 0, 255, 255, 255)
  assert.deepEqual([...applyLut(colors, lut).data], [0, 0, 41, 255, 123, 224, 249, 255, 255, 255, 255, 255])
})

test('拒绝过大表、一维或混合表、重复声明、损坏数值、行数异常与非数据内容', () => {
  for (const text of [
    '',
    'LUT_1D_SIZE 2\n' + invert,
    'LUT_3D_SIZE 2\n' + invert,
    'LUT_3D_SIZE 66',
    'LUT_3D_SIZE 1',
    'LUT_3D_SIZE 2.5',
    invert + '1 1 1',
    invert.slice(0, -6),
    'TITLE broken\n' + invert,
    'DOMAIN_MAX 0 0 1\n' + invert,
    'DOMAIN_MIN 0 0 0\nLUT_3D_INPUT_RANGE 0 1\n' + invert,
    'DOMAIN_MIN .5 0\n' + invert,
    'x'.repeat(4097),
    '\0' + invert,
    '<script>alert(1)</script>\n' + invert,
    ...['1.2.3', 'null', 'NaN', 'Infinity', '0xff', '1e400', '3 4', '2; alert(1)'].map((v) =>
      invert.replace('1 1 1', '1 1 ' + v),
    ),
  ])
    assert.throws(() => parseCube(text))
})

test('损坏的项目表不会中断渲染或以错误网格复用解码缓存', () => {
  const source = image(128, 155, 245, 255)
  const lut = parseCube(invert)
  assert.equal(validLut(lut), true)
  for (const invalid of [
    { ...lut, size: 3 },
    { ...lut, size: 65535 },
    { ...lut, enabled: false, strength: -5 },
    { ...lut, data: 'cube1.not-a-table' },
    { ...lut, data: lut.data.slice(0, -4) + 'AAAA' },
    { ...lut, data: 'cube1.' + 'A'.repeat(400000) },
  ]) {
    assert.equal(validLut(invalid), false)
    assert.equal(applyLut(source, invalid), source)
  }
})

test('读取前检查文件大小和后缀，支持取消并拒绝非 UTF-8 内容', async () => {
  const file = new File([invert], '北海.CUBE')
  assert.equal((await readCube(file)).name, '北海')
  await assert.rejects(readCube(new File([invert], '北海.html')), /cube/)
  await assert.rejects(readCube(new File([new Uint8Array([255, 254, 1, 0])], '乱码.cube')), /UTF-8/)
  await assert.rejects(readCube({ name: 'a.cube', size: maxCubeBytes + 1 } as File), /16 MiB/)
  await assert.rejects(readCube(file, AbortSignal.abort()), { name: 'AbortError' })
})
