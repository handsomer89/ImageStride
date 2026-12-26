import { strict as assert } from 'node:assert'
import test from 'node:test'
import { denoise } from '../../desktop/ai/denoise/index.cjs'
import { estimateNoise, noiseLevel } from '../../desktop/ai/denoise/noise.cjs'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

type Result = { rgba: Uint8ClampedArray; width: number; height: number; tiles: number }
function image(width: number, height: number, uniform?: number) {
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < rgba.length; i++) rgba[i] = i % 4 === 3 ? 255 : (uniform ?? (i * 193) % 255)
  return { rgba, width, height }
}
const signalError = { name: 'AbortError' }
const same = (input: Float32Array, w: number, h: number) => input.subarray(0, 3 * w * h)
function crop(src: Result, x: number, y: number, w: number, h: number) {
  const out = new Uint8ClampedArray(w * h * 4)
  for (let j = 0; j < h; j++) {
    const p = ((j + y) * src.width + x) * 4
    out.set(src.rgba.subarray(p, p + w * 4), j * w * 4)
  }
  return out
}

test('双模型拒绝错误输入、过大片、非整数预览、越界范围和无效输出', async () => {
  const valid = { ...image(4, 8), run: same }
  for (const patch of [
    { model: 'other' },
    { width: 0 },
    { height: NaN },
    { width: 12001 },
    { width: 8000, height: 6001 },
    { strength: -3 },
    { strength: 150 },
    { strength: Infinity },
    { rgba: new Uint8Array(2) },
    { rect: { x: 2.1, y: 1, w: 1, h: 2 } },
    { rect: { x: 0, y: 0, w: 0, h: 4 } },
    { rect: { x: -1, y: 0, w: 1, h: 4 } },
    { rect: { x: 0, y: 2, w: 4, h: 7 } },
    { rect: { x: 3, y: 2, w: 2, h: 1 } },
  ])
    await assert.rejects(denoise({ ...valid, ...patch }))
  await assert.rejects(denoise({ ...valid, run: () => new Float32Array(1) }), /尺寸/)
  await assert.rejects(denoise({ ...valid, run: (pixels: Float32Array) => pixels.fill(NaN) }), /异常/)
})

test('零强度直通，输入只读，RGBA 完全透明时不运行网络', async () => {
  const src = image(6, 14)
  const run = () => assert.fail('不应执行模型')
  const zero = await denoise({ ...src, strength: 0, run, rect: { x: 2, y: 4, w: 3, h: 5 } })
  assert.equal(zero.tiles, 0)
  assert.deepEqual(zero.rgba, crop({ ...src, tiles: 0 }, 2, 4, 3, 5))
  for (let i = 3; i < src.rgba.length; i += 4) src.rgba[i] = 0
  const blank = await denoise({ ...src, run })
  assert.deepEqual(blank.rgba, src.rgba)
  assert.notEqual(blank.rgba, src.rgba)
})

test('反射边界适配 1 像素、奇数尺寸，输入 RGB 平面 0…1，四通道模型强度平面独立', async () => {
  for (const model of ['denoise', 'drunet']) {
    for (const [width, height] of [
      [1, 1],
      [2, 1],
      [1, 120],
      [149, 371],
      [449, 449],
      [769, 677],
    ]) {
      const src = image(width, height)
      const before = src.rgba.slice()
      const report: number[] = []
      let total = 0
      const sigma = noiseLevel(estimateNoise(src.rgba, width, height), 60)
      const output = await denoise({
        ...src,
        model,
        run: (input: Float32Array, w: number, h: number) => {
          assert.equal(w % 16, 0)
          assert.equal(h % 16, 0)
          assert.ok(w <= 512 && h <= 512)
          const n = w * h
          assert.equal(input.length, (model === 'denoise' ? 3 : 4) * n)
          if (model === 'drunet') {
            assert.ok(Math.abs(input[n * 3] - sigma / 255) < 1e-6)
            assert.ok(input.subarray(3 * n).every((n) => n === input[3 * w * h]))
          }
          return same(input, w, h)
        },
        onProgress: (done: number, count: number) => {
          report.push(done)
          total = count
        },
      })
      assert.deepEqual(src.rgba, before)
      assert.deepEqual(output.rgba, before)
      assert.deepEqual(
        report,
        Array.from({ length: total }, (_, i) => i + 1),
      )
      assert.equal(output.tiles, total)
    }
  }
})

test('重叠区按光滑权重混合，横纵接缝和四块交会不重复加深', async () => {
  const src = image(671, 548, 0)
  let i = 0
  const out = await denoise({
    ...src,
    strength: 100,
    run: (p: Float32Array) => p.fill([0.1, 0.4, 0.6, 0.9][i++]),
  })
  assert.equal(i, 4)
  const read = (x: number, y: number) => out.rgba[(x + src.width * y) * 4]
  assert.ok(Math.abs(read(0, 0) - 25.5) < 1)
  assert.ok(Math.abs(read(670, 547) - 229.5) < 1)
  assert.ok(Math.abs(read(416, 416) - 127.5) < 4)
  for (let k = 360; k < 470; k++) {
    const dx = read(k + 1, 410) - read(k, 410)
    const dy = read(416, k + 1) - read(416, k)
    assert.ok(dx >= 0 && dx <= 3)
    assert.ok(dy >= 0 && dy <= 4)
  }
})

test('原图坐标局部预览同整张成片逐字节一致，只调度相交瓦片', async () => {
  const src = image(1001, 933)
  for (const compact of [true, false]) {
    const run = (input: Float32Array, w: number, h: number) => {
      const out = same(input, w, h)
      const mean = (out[2] + out[823] + out[4782]) / 3
      for (let i = 0; i < out.length; i++) out[i] = out[i] * 0.6 + mean * 0.4
      return out
    }
    const full = await denoise({ ...src, run, compact })
    for (const [x, y, w, h] of [
      [0, 0, 1, 1],
      [999, 931, 2, 2],
      [383, 377, 205, 173],
      [320, 320, 392, 431],
      [401, 401, 2, 2],
      [500, 28, 84, 697],
    ]) {
      const piece = await denoise({ ...src, run, rect: { x, y, w, h }, compact })
      assert.ok(piece.tiles <= full.tiles)
      if (x === 0) assert.equal(piece.tiles, 1)
      assert.deepEqual(piece.rgba, crop(full, x, y, w, h))
    }
  }
})

test('透明边缘保留原色，隐藏像素不污染可见色和全图噪声估计', async () => {
  const width = 29,
    height = 41,
    src = image(width, height, 100)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < 7; x++) src.rgba.set([255, 88, 77, x === 6 ? 110 : 0], (y * width + x) * 4)
  const before = src.rgba.slice()
  const models = ['denoise', 'drunet']
  for (const model of models) {
    const result = await denoise({
      ...src,
      model,
      strength: 100,
      run: (p: Float32Array, w: number, h: number) => {
        assert.ok(p.subarray(0, 3 * w * h).every((v) => Math.abs(v - 100 / 255) < 1e-6))
        return same(p, w, h).fill(0)
      },
    })
    for (let i = 3; i < src.rgba.length; i += 4) assert.equal(result.rgba[i], before[i])
    assert.deepEqual(result.rgba.slice(0, 4 * 9), before.slice(0, 4 * 9))
    assert.ok(result.rgba[4 * 10] > 0 && result.rgba[4 * 10] < 100)
    assert.equal(result.rgba[4 * 20], 0)
    assert.equal(estimateNoise(src.rgba, width, height), 0)
  }
  assert.deepEqual(src.rgba, before)
})

test('取消发生在任务开始或任意瓦片时均拒绝输出', async () => {
  const src = image(1000, 420)
  const ctrl = new AbortController()
  let invoked = 0
  await assert.rejects(
    denoise({
      ...src,
      signal: ctrl.signal,
      run: (data: Float32Array) => {
        ++invoked
        ctrl.abort()
        return data
      },
    }),
    signalError,
  )
  await assert.rejects(denoise({ ...src, signal: ctrl.signal, run: () => ++invoked }), signalError)
  assert.equal(invoked, 1)
})

test('DRUNet 以高频中位数估计高斯噪声标准差，在平坦和倾斜底色下稳定', () => {
  let seed = 667404
  const uniform = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296
  for (const sigma of [0, 5, 15, 30]) {
    const { rgba, width, height } = image(640, 487, 128)
    for (let i = 0; i < rgba.length; i++)
      if (i % 4 !== 3)
        rgba[i] +=
          Math.round((((i / 4) % width) * 64) / width) -
          32 +
          sigma * Math.sqrt(-2 * Math.log(uniform())) * Math.cos(Math.PI * 2 * uniform())
    const measured = estimateNoise(rgba, width, height)
    assert.ok(Math.abs(measured - sigma) < 1)
  }
  assert.ok(noiseLevel(15, 35) < noiseLevel(15, 70))
  assert.ok(noiseLevel(15, 70) < noiseLevel(15, 100))
})

for (const [model, path, hash] of [
  [
    'denoise',
    process.env.IMAGESTRIDE_NAFNET_TEST_MODEL,
    '74bb136d6e78ebab8490c7db29b5bda37c270bd382a03990c66d9cc17271f581',
  ],
  [
    'drunet',
    process.env.IMAGESTRIDE_DRUNET_TEST_MODEL,
    '2ae3ab5eb15daac2ee79be984d584b908ce7f0f60b27be87d005f728c2aa0087',
  ],
] as const)
  if (path)
    test('真实降噪权重 · ' + model + ' · 检查收敛与跨块预览', async () => {
      const data = readFileSync(path)
      assert.equal(createHash('sha256').update(data).digest('hex'), hash)
      process.env.ORT_DISABLE_TELEMETRY = '1'
      const ort = await import('onnxruntime-node')
      const session = await ort.InferenceSession.create(data, {
        executionProviders: [process.env.IMAGESTRIDE_DENOISE_TEST_DML === '1' ? 'dml' : 'cpu'],
        enableMemPattern: false,
        executionMode: 'sequential',
        intraOpNumThreads: 4,
        logSeverityLevel: 3,
      })
      const tensor = (data: Float32Array, w: number, h: number, c: number) =>
        new ort.Tensor('float32', data, [1, c, h, w])
      try {
        const frame = image(525, 154, 128)
        let seed = 3371
        for (let i = 0; i < frame.rgba.length; i++)
          if (i % 4 !== 3)
            frame.rgba[i] += ((seed = (Math.imul(seed, 1664525) + 1013904223) | 0) / 2147483648) * 25
        const options = { ...frame, model, session, tensor }
        const full = await denoise(options)
        const preview = await denoise({ ...options, rect: { x: 383, y: 0, w: 66, h: 81 } })
        assert.ok(full.tiles === 2 && preview.tiles === 2)
        assert.deepEqual(preview.rgba, crop(full, 383, 0, 66, 81))
        const distance = (pixels: Uint8ClampedArray) =>
          pixels.reduce((total, v, i) => total + (i % 4 === 3 ? 0 : Math.abs(v - 128)), 0)
        assert.ok(distance(full.rgba) < distance(frame.rgba) * 0.7)
      } finally {
        await session.release()
      }
    })
