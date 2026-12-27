// Opt-in, deterministic comparison of both unmodified ONNX models on a bundled
// sample. No photos or numeric baselines are downloaded by this test.
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { PNG } from 'pngjs'
import { denoise } from '../../desktop/ai/denoise/index.cjs'
import { definition } from '../../desktop/models/manifest.cjs'

type Pixels = Uint8ClampedArray | Uint8Array
function noisyCopy(source: Pixels, sigma: number) {
  const result = new Uint8ClampedArray(source)
  let state = 667404
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296
  for (let i = 0; i < result.length; i++)
    if (i % 4 !== 3)
      result[i] += sigma * Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random())
  return result
}

function score(a: Pixels, b: Pixels, w: number, h: number) {
  const luminance = (data: Pixels, k: number) => 0.299 * data[k] + 0.587 * data[k + 1] + 0.114 * data[k + 2]
  const edge = (data: Pixels, k: number, v: number) =>
    v -
    (luminance(data, k - 4) +
      luminance(data, k + 4) +
      luminance(data, k - w * 4) +
      luminance(data, k + w * 4)) *
      0.25
  let ssim = 0,
    square = 0,
    energy = 0,
    cross = 0,
    blocks = 0
  for (let y = 0; y < h - 7; y += 8)
    for (let x = 0; x < w - 7; x += 8) {
      let u = 0,
        v = 0,
        uu = 0,
        vv = 0,
        uv = 0
      for (let j = y; j < y + 8; j++)
        for (let i = x; i < x + 8; i++) {
          const k = 4 * (j * w + i)
          const p = luminance(a, k),
            q = luminance(b, k)
          square += (p - q) ** 2
          u += p
          v += q
          uu += p * p
          vv += q * q
          uv += p * q
          if (i === 0 || j === 0 || i === w - 1 || j === h - 1) continue
          const first = edge(a, k, p)
          if (Math.abs(first) > 6) {
            energy += first * first
            cross += first * edge(b, k, q)
          }
        }
      u /= 64
      v /= 64
      uu = uu / 64 - u * u
      vv = vv / 64 - v * v
      uv = uv / 64 - u * v
      ssim += ((2 * u * v + 6.5025) * (2 * uv + 58.5225)) / ((u * u + v * v + 6.5025) * (uu + vv + 58.5225))
      blocks++
    }
  return {
    psnr: 10 * Math.log10((255 * 255 * blocks * 64) / square),
    ssim: ssim / blocks,
    edge: cross / energy,
  }
}

if (process.env.IMAGESTRIDE_COMPARE_DENOISE === '1')
  test('内置样片 · 合成噪声与高频细节对照', async () => {
    const { data, width, height } = PNG.sync.read(
      readFileSync(new URL('../../src/assets/summer.png', import.meta.url)),
    )
    process.env.ORT_DISABLE_TELEMETRY = '1'
    const ort = await import('onnxruntime-node')
    const gpu = process.env.IMAGESTRIDE_DENOISE_TEST_DML === '1'
    const tensor = (input: Float32Array, w: number, h: number, c: number) =>
      new ort.Tensor('float32', input, [1, c, h, w])
    const results = []
    for (const [model, path] of [
      ['denoise', process.env.IMAGESTRIDE_NAFNET_TEST_MODEL],
      ['drunet', process.env.IMAGESTRIDE_DRUNET_TEST_MODEL],
    ] as const) {
      assert.ok(path, '请先提供两份本地权重')
      const bytes = readFileSync(path)
      assert.equal(createHash('sha256').update(bytes).digest('hex'), definition(model).sha256)
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: [gpu ? 'dml' : 'cpu'],
        executionMode: 'sequential',
        graphOptimizationLevel: 'all',
        enableMemPattern: false,
        intraOpNumThreads: 8,
        interOpNumThreads: 1,
        logSeverityLevel: 3,
      })
      try {
        for (const sigma of [15, 5, 30]) {
          const rgba = noisyCopy(data, sigma)
          const noisy = score(data, rgba, width, height)
          const options = { session, model, tensor, rgba, width, height }
          const rect = { x: 360, y: 370, w: 188, h: 155 }
          const roi = await denoise({ ...options, rect, strength: 60 })
          for (const strength of sigma === 15 ? [60, 35, 80, 100] : [60]) {
            const t = performance.now()
            const image = await denoise({ ...options, strength })
            const ms = Math.round(performance.now() - t)
            const quality = score(data, image.rgba, width, height)
            if (strength === 60) {
              assert.ok(quality.ssim > noisy.ssim && quality.psnr > noisy.psnr)
              for (let y = 0; y < rect.h; y++) {
                const i = 4 * (width * (y + rect.y) + rect.x)
                assert.deepEqual(
                  roi.rgba.subarray(4 * y * rect.w, 4 * (y + 1) * rect.w),
                  image.rgba.subarray(i, i + 4 * rect.w),
                )
              }
            }
            results.push({
              model,
              sigma,
              strength,
              ms,
              psnr: quality.psnr.toFixed(3),
              ssim: quality.ssim.toFixed(5),
              edge: (100 * quality.edge).toFixed(2) + '%',
            })
          }
        }
      } finally {
        await session.release()
      }
    }
    console.table(results)
  })
