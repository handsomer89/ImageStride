import { strict as assert } from 'node:assert'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { createInference, validRequest } from '../../desktop/ai/client.cjs'
import { denoise } from '../../desktop/ai/denoise/index.cjs'
import { estimateNoise } from '../../desktop/ai/denoise/noise.cjs'
import { readPreview, invalidateNoise } from '../../desktop/ai/denoise/preview.mjs'
import type { PixelRect } from '../../src/platform/modelTypes'

type Model = 'drunet' | 'denoise'
type Pixels = { width: number; height: number; rgba: Uint8ClampedArray }
const models: Model[] = ['denoise', 'drunet']

function crop({ width, rgba }: Pixels, { x, y, w, h }: PixelRect) {
  const result = new Uint8ClampedArray(w * h * 4)
  for (let j = 0; j < h; j++) {
    const i = ((y + j) * width + x) * 4
    result.set(rgba.subarray(i, i + w * 4), j * w * 4)
  }
  return result
}

// A read-only decoded image with nonuniform grain and transparent cutouts.
function frame(width: number, height: number) {
  const rgba = new Uint8ClampedArray(width * height * 4)
  let seed = 81452
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      for (let c = 0; c < 3; c++) {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
        rgba[i + c] = Math.round(
          110 + ((x + 2 * y) % 41) + (seed / 4294967296 - 0.5) * (x > width / 2 ? 93 : 11),
        )
      }
      rgba[i + 3] = x === 1 ? 0 : (x + y) % 57 === 0 ? 128 : 255
    }
  return { width, height, rgba }
}

function canvas(source: Pixels) {
  return {
    width: source.width,
    height: source.height,
    getContext: () => ({
      getImageData(x: number, y: number, w: number, h: number) {
        assert.ok(x >= 0 && y >= 0 && x + w <= source.width && y + h <= source.height)
        return { data: crop(source, { x, y, w, h }), width: w, height: h }
      },
    }),
  } as unknown as HTMLCanvasElement
}
function packet(image: HTMLCanvasElement, rect: PixelRect, model: Model, compact: boolean) {
  const { image: part, denoiseWindow } = readPreview(image, rect, model, compact)
  return {
    task: 'denoise',
    gpu: true,
    variant: model,
    rect,
    denoiseWindow,
    width: part.width,
    height: part.height,
    rgba: part.data,
    strength: 60,
  }
}

// Independent reference for the original full-frame estimator. These are
// physical image coordinates, never coordinates in a shifted sample band.
function fullReference({ rgba, width, height }: Pixels) {
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / 65536)) | 1)
  const values: number[] = []
  for (let y = 1; y < height - 1; y += step)
    for (let x = 1 + ((y * 13) % step); x < width - 1; x += step) {
      const idx = 4 * (x + y * width)
      const high = [0, 0, 0]
      let opaque = true
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const p = idx + 4 * (i + j * width)
          opaque &&= rgba[p + 3] === 255
          for (let c = 0; c < 3; c++) high[c] += (i ? 1 : -2) * (j ? 1 : -2) * rgba[p + c]
        }
      if (opaque)
        for (let c = 0; c < 3; c++)
          if (rgba[idx + c] >= 5 && rgba[idx + c] <= 250) values.push(Math.abs(high[c]))
    }
  return values.length < 24 ? 0 : values.sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)]
}

test('全图噪声估计与按行采样精确等价，跨采样步长、透明边界、极窄图和视窗位置', () => {
  for (const [width, height] of [
    [1, 20],
    [31, 22],
    [321, 111],
    [1011, 847],
    [2039, 1103],
  ]) {
    const data = frame(width, height)
    const expected = fullReference(data)
    assert.equal(estimateNoise(data.rgba, width, height), expected / (6 * 0.67448975))
    const image = canvas(data)
    for (const x of [0, width - 1]) {
      const result = packet(image, { x, y: 0, w: 1, h: 1 }, 'drunet', true)
      assert.equal(result.denoiseWindow.noiseBin, expected)
    }
  }
})

// Include data from the opposite edge of the model input so an incorrectly
// padded edge or a different tiling phase is visible even far from the seam.
function run(input: Float32Array, w: number, h: number) {
  const n = w * h * 3
  const out = new Float32Array(n)
  const noise = input[n] ?? 0
  for (let i = 0; i < n; i++) out[i] = input[i] * 0.6 + input[n - i - 1] * 0.27 + noise
  return out
}

test('紧凑传输、旧全图矩形与整张导出逐字节一致，覆盖反射边缘、交叠和四块交会', async () => {
  for (const [w, h] of [
    [1, 3],
    [449, 449],
    [1511, 1183],
  ]) {
    const original = frame(w, h)
    const image = canvas(original)
    for (const compact of [false, true])
      for (const model of models) {
        const options = { ...original, strength: 60, compact, model, run }
        const full = await denoise(options)
        const size = compact ? 256 : 384
        const rects = [
          { x: w - 1, y: h - 1, w: 1, h: 1 },
          { x: 0, y: 0, w: 1, h: 1 },
        ]
        if (w > 500)
          rects.push(
            { x: size - 4, y: size - 3, w: 90, h: 89 },
            { x: w - 189, y: 554, w: 189, h: 223 },
            { x: 398, y: 451, w: 768, h: 640 },
            { x: 915, y: 646, w: 37, h: 69 },
          )
        for (const rect of rects) {
          const data = packet(image, rect, model, compact)
          assert.equal(validRequest(data, compact), true)
          const minimal = await denoise({ ...data, model, compact, run })
          const legacy = await denoise({ ...options, rect })
          assert.equal(minimal.tiles, legacy.tiles)
          assert.deepEqual(minimal.rgba, legacy.rgba)
          assert.deepEqual(minimal.rgba, crop(full, rect))
          const zero = await denoise({ ...data, model, compact, run, strength: 0 })
          assert.deepEqual(zero.rgba, crop(original, rect))
        }
      }
  }
})

test('反射回读超过半块时仍使用最小矩形，不截断末块上下文', () => {
  const image = canvas(frame(449, 449))
  const req = packet(image, { x: 448, y: 448, w: 1, h: 1 }, 'denoise', false)
  // Tile 2 reads [352,863], folded around the last real pixel 448.
  assert.deepEqual(req.denoiseWindow, { fullWidth: 449, fullHeight: 449, x: 33, y: 33 })
  assert.equal(req.width, 416)
  assert.equal(req.height, 416)
})

test('48 MP 照片局部传输只包括必要瓦片，原图噪声仅首次读取短带，NAFNet 不读统计', () => {
  for (const compact of [false, true]) {
    const calls: PixelRect[] = []
    const full = {
      width: 12000,
      height: 4000,
      getContext: () => ({
        getImageData(x: number, y: number, w: number, h: number) {
          calls.push({ x, y, w, h })
          assert.ok(w * h <= 1664 * 1280)
          return { data: new Uint8ClampedArray(w * h * 4).fill(255), width: w, height: h }
        },
      }),
    } as unknown as HTMLCanvasElement
    const step = compact ? 256 : 384
    const rect = { x: 10 * step + 63, y: 3 * step + 63, w: 768, h: 640 }
    const base = packet(full, rect, 'denoise', compact)
    assert.equal(calls.length, 1)
    assert.equal(base.rgba.byteLength, compact ? 1408 * 1152 * 4 : 1664 * 1280 * 4)
    assert.equal(base.denoiseWindow.noiseBin, undefined)
    const cached = packet(full, rect, 'drunet', compact)
    const reads = calls.length
    assert.ok(reads > 2)
    assert.ok(calls.slice(1, -1).every((c) => c.w === 12000 && c.h === 3))
    assert.equal(cached.denoiseWindow.noiseBin, 0)
    assert.equal(validRequest(cached, compact), true)
    const moved = packet(full, { ...rect, x: rect.x + 411 }, 'drunet', compact)
    assert.equal(calls.length, reads + 1)
    assert.notEqual(cached.denoiseWindow.x, moved.denoiseWindow.x)
    invalidateNoise(full)
    packet(full, rect, 'drunet', compact)
    assert.equal(calls.length, reads * 2)
    const ctrl = new AbortController()
    ctrl.abort()
    assert.throws(() => readPreview(full, rect, 'drunet', compact, ctrl.signal), { name: 'AbortError' })
    assert.equal(calls.length, reads * 2)
  }
})

test('IPC 和模型进程独立拒绝伪造矩形、错误统计、错用内存配置和大底层缓冲区', async () => {
  const image = canvas(frame(1823, 1271))
  const req = packet(image, { x: 965, y: 650, w: 91, h: 67 }, 'drunet', false)
  assert.equal(validRequest(req), true)
  assert.equal(validRequest(req, true), false)
  assert.equal(validRequest({ ...req, variant: 'denoise' }), false)
  assert.equal(validRequest({ ...req, rect: undefined }), false)
  assert.equal(validRequest({ ...req, task: 'faces', variant: undefined, rect: undefined }), false)
  assert.equal(validRequest({ ...req, rect: { ...req.rect, x: 2000 } }), false)
  assert.equal(validRequest({ ...req, rect: { ...req.rect, w: 22.3 } }), false)
  assert.equal(
    validRequest({ ...req, width: req.width + 1, rgba: new Uint8Array((req.width + 1) * req.height * 4) }),
    false,
  )
  assert.equal(validRequest({ ...req, rgba: new Uint8Array(req.rgba.length + 8).subarray(8) }), false)
  assert.equal(validRequest(null), false)
  for (const patch of [
    { x: req.denoiseWindow.x + 1 },
    { x: -1 },
    { y: Infinity },
    { y: 0.5 },
    { fullWidth: 12001 },
    { fullWidth: 12000, fullHeight: 5334 },
    { noiseBin: undefined },
    { noiseBin: NaN },
    { noiseBin: 3.5 },
    { noiseBin: -1 },
    { noiseBin: 2041 },
    { unexpected: 'external' },
  ]) {
    const invalid = { ...req, denoiseWindow: { ...req.denoiseWindow, ...patch } }
    assert.equal(validRequest(invalid), false)
    await assert.rejects(denoise({ ...invalid, model: 'drunet', run }), RangeError)
  }
  const legacy = { task: 'denoise', gpu: true, ...frame(400, 361), strength: 60 }
  assert.equal(validRequest(legacy), true)
  assert.equal(validRequest({ ...legacy, rect: { x: 310, y: 300, w: 90, h: 61 } }), true)
  assert.equal(validRequest({ ...legacy, rect: { x: 310, y: 300, w: 91, h: 61 } }), false)
})

test('推理队列仅将验证过的紧凑数据传给子进程，原图尺寸与强度不混淆', async () => {
  const image = canvas(frame(1811, 1287))
  const req = packet(image, { x: 1183, y: 817, w: 113, h: 94 }, 'drunet', true)
  class Worker extends EventEmitter {
    kill() { this.emit('exit', 0) }
    postMessage(msg: Record<string, unknown>) {
      assert.equal(msg.id, 'drunet')
      assert.equal(msg.compact, true)
      assert.equal(msg.strength, 60)
      assert.equal(msg.rgba, req.rgba)
      assert.deepEqual(msg.rect, req.rect)
      assert.deepEqual(msg.denoiseWindow, req.denoiseWindow)
      assert.equal(msg.extra, undefined)
      this.emit('message', { ms: 4, backend: 'CPU', fallback: false })
    }
  }
  const worker = new Worker()
  const inference = createInference({
    utilityProcess: { fork: () => worker },
    store: { path: async () => '' },
    compact: true,
  })
  try {
    const result = await inference.infer({ ...req, extra: 'skip', compact: false })
    assert.equal(result.ms, 4)
    assert.throws(() => inference.infer({ ...req, denoiseWindow: { ...req.denoiseWindow, x: 37 } }))
  } finally {
    inference.close()
  }
})

for (const [model, location] of [
  ['denoise', process.env.IMAGESTRIDE_NAFNET_TEST_MODEL],
  ['drunet', process.env.IMAGESTRIDE_DRUNET_TEST_MODEL],
] as const)
  if (location)
    test('真实推理进程 · ' + model + ' · 两种内存配置的最小窗口与全图逐像素一致', async () => {
      const { createRuntime } = await import('../../desktop/ai/runtime.cjs')
      const gpu = process.env.IMAGESTRIDE_DENOISE_TEST_DML === '1'
      const source = frame(603, 145)
      const image = canvas(source)
      const rect = { x: 522, y: 6, w: 81, h: 138 }
      const runtime = createRuntime()
      try {
        for (const compact of [false, true]) {
          const options = { task: 'denoise', location, id: model, gpu, deviceIds: gpu ? [0] : [], compact, strength: 60 }
          const full = await runtime.infer({ ...options, ...source })
          assert.equal(full.backend, gpu ? 'DirectML' : 'CPU')
          const data = packet(image, rect, model, compact)
          assert.ok(data.rgba.length < source.rgba.length)
          assert.ok(data.denoiseWindow.x > 0)
          assert.equal(validRequest(data, compact), true)
          const piece = await runtime.infer({ ...data, ...options })
          assert.equal(piece.backend, full.backend)
          assert.ok(piece.tiles < full.tiles)
          assert.deepEqual(piece.rgba, crop(full, rect))
        }
      } finally {
        await runtime.clear()
      }
    })
