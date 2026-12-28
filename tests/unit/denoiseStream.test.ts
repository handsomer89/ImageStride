import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { validRequest } from '../../desktop/ai/client.cjs'
import { denoise } from '../../desktop/ai/denoise/index.cjs'
import { denoisePlan, validSize } from '../../desktop/ai/denoise/grid.mjs'
import { networkCapable, readPreview } from '../../desktop/ai/denoise/preview.mjs'
import { exportWindows, streamDenoise } from '../../desktop/ai/denoise/stream.mjs'
import type { PixelRect } from '../../src/platform/modelTypes'

const cameras = [
  [6040, 4032],
  [8256, 5504],
  [8688, 5792],
  [8000, 8000],
  [12000, 5333],
]

test('6400 万仅用于原图坐标，整帧 IPC 上限不变，每次至多 7 × 7 块', () => {
  assert.ok(networkCapable(8000, 8000))
  assert.ok(validSize(12000, 4000))
  assert.ok(!validSize(12000, 4001))
  assert.ok(!validSize(8000, 8000))
  for (const [width, height] of [
    [8000, 8001],
    [12000, 5334],
    [12001, 2],
    [0, 10],
  ]) {
    assert.equal(networkCapable(width, height), false)
    assert.throws(() => exportWindows(width, height, true), RangeError)
  }
  for (const [w, h] of cameras)
    for (const [width, height] of [
      [w, h],
      [h, w],
    ])
      for (const compact of [false, true]) {
        const jobs = exportWindows(width, height, compact)
        let x = 0
        let y = 0
        for (const { rect, tiles, box } of jobs) {
          assert.equal(rect.x, x)
          assert.equal(rect.y, y)
          x += rect.w
          if (x === width) {
            x = 0
            y += rect.h
          }
          assert.ok(tiles > 0 && tiles <= 49)
          assert.ok(Math.max(box.w, box.h) <= (compact ? 1920 : 2816))
          const plan = denoisePlan({
            width: box.w,
            height: box.h,
            compact,
            rect,
            model: 'drunet',
            denoiseWindow: { fullWidth: width, fullHeight: height, x: box.x, y: box.y, noiseBin: 37 },
          })
          assert.equal(plan.xs.segments.length * plan.ys.segments.length, tiles)
        }
        assert.equal(x, 0)
        assert.equal(y, height)
      }
})

const intersects = (a: PixelRect, b: PixelRect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

function pixels(width: number, height: number, data = new Uint8ClampedArray(width * height * 4)) {
  return { width, height, data } as ImageData
}

// The same mutable backing array services both reads and writes. A delayed
// halo that is committed even one packet too early makes this test fail.
function memoryCanvas(width: number, height: number, opaque = false) {
  const rgba = new Uint8ClampedArray(width * height * 4)
  let seed = 91
  for (let i = 0; i < rgba.length; i += 4) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    rgba[i] = (seed >>> 26) + 50
    rgba[i + 1] = (seed & 63) + 150
    rgba[i + 2] = ((seed >> 8) & 63) + 96
    rgba[i + 3] = !opaque && i % 3584 < 8 ? (i % 3584 ? 128 : 0) : 255
  }
  const writes: PixelRect[] = []
  const reads: PixelRect[] = []
  const context = {
    createImageData: pixels,
    getImageData(x: number, y: number, w: number, h: number) {
      const rect = { x, y, w, h }
      assert.ok(
        writes.every((area) => !intersects(area, rect)),
        '不能取用已经降噪的像素',
      )
      assert.ok(x >= 0 && y >= 0 && x + w <= width && y + h <= height)
      reads.push(rect)
      const result = pixels(w, h)
      for (let j = 0; j < h; j++) {
        const start = ((y + j) * width + x) * 4
        result.data.set(rgba.subarray(start, start + w * 4), j * w * 4)
      }
      return result
    },
    putImageData(input: ImageData, x: number, y: number, sx: number, sy: number, w: number, h: number) {
      const rect = { x, y, w, h }
      assert.ok(
        writes.every((area) => !intersects(area, rect)),
        '不得重复写入',
      )
      assert.ok(!sx && !sy && w === input.width && h > 0 && h <= input.height)
      writes.push(rect)
      for (let j = 0; j < h; j++)
        rgba.set(input.data.subarray(j * w * 4, (j + 1) * w * 4), ((y + j) * width + x) * 4)
    },
  }
  const canvas = { width, height, getContext: () => context } as unknown as HTMLCanvasElement
  return { rgba, canvas, writes, reads }
}

// Depend on both reflected boundaries and the DRUNet plane. Reordering or
// independently padding a window changes pixels even far from a join.
function run(input: Float32Array, width: number, height: number) {
  const n = 3 * width * height
  const output = new Float32Array(n)
  const sigma = input[n] ?? 0
  for (let i = 0; i < n; i++) output[i] = 0.54 * input[i] + 0.39 * input[n - 1 - i] + sigma
  return output
}

for (const [model, compact] of [
  ['denoise', false],
  ['drunet', true],
] as const)
  test(model + ' 分包与旧整帧逐字节一致，含透明边、交会处、末端镜像与进度', async () => {
    const step = compact ? 256 : 384
    const width = 7 * step + 65
    const height = 7 * step + 113
    const { canvas, rgba, reads, writes } = memoryCanvas(width, height)
    const options = { model, compact, run, strength: 71 }
    const reference = await denoise({ ...options, width, height, rgba })
    const jobs = exportWindows(width, height, compact)
    assert.equal(jobs.length, 4)
    const expected = jobs.reduce((sum, job) => sum + job.tiles, 0)
    const estimates = new Set()
    let done = 0
    let calls = 0
    await streamDenoise(
      canvas,
      model,
      compact,
      async ({ image, denoiseWindow }, rect, progress) => {
        const req = {
          task: 'denoise',
          variant: model,
          gpu: false,
          rgba: image.data,
          width: image.width,
          height: image.height,
          rect,
          denoiseWindow,
          strength: options.strength,
        }
        assert.ok(validRequest(req, compact))
        assert.deepEqual(rect, jobs[calls++].rect)
        estimates.add(denoiseWindow.noiseBin)
        const result = await denoise({ ...options, ...req, onProgress: progress })
        progress?.(1, result.tiles) // Simulate a retry after a late progress event.
        return pixels(result.width, result.height, result.rgba)
      },
      {
        progress: (n, total) => {
          assert.equal(total, expected)
          assert.ok(n > done && n <= total)
          done = n
        },
      },
    )
    assert.equal(done, expected)
    assert.equal(calls, jobs.length)
    assert.equal(estimates.size, 1)
    assert.equal(estimates.has(undefined), model === 'denoise')
    assert.equal(reads.filter((r) => r.h > 3).length, jobs.length)
    assert.equal(
      writes.reduce((sum, r) => sum + r.w * r.h, 0),
      width * height,
    )
    assert.deepEqual(rgba, reference.rgba)
  })

test('取消和错误立即停止，失败不报告完成，也不复用修改前的全图噪声估计', async () => {
  for (const abort of [false, true]) {
    const { canvas, reads, writes } = memoryCanvas(4210, 66)
    const controller = new AbortController()
    const progress: number[] = []
    let calls = 0
    await assert.rejects(
      streamDenoise(
        canvas,
        'drunet',
        true,
        async (_, rect, tick) => {
          calls++
          if (calls === 2) {
            if (abort) controller.abort()
            tick?.(1, 1)
            return pixels(1, 1)
          }
          return pixels(rect.w, rect.h)
        },
        {
          signal: controller.signal,
          progress: (done, total) => progress.push(done / total),
        },
      ),
      abort ? { name: 'AbortError' } : /输出尺寸错误/,
    )
    assert.equal(calls, 2)
    assert.ok(writes.length > 0)
    assert.ok(progress.length && progress.every((n) => n < 1))
    writes.length = 0
    reads.length = 0
    readPreview(canvas, { x: 0, y: 0, w: 1, h: 1 }, 'drunet', true)
    assert.ok(reads.length > 1)
  }
})

// Optional stress suite. Keep one RGBA canvas and a digest in the test,
// never a second full frame for comparison. The deterministic stand-in
// flips every channel. A missing, duplicated or shifted write fails parity.
if (process.env.IMAGESTRIDE_DENOISE_STREAM_TEST === '1') {
  for (const [width, height] of cameras)
    for (const compact of [false, true])
      test(`原尺寸读写 ${width} × ${height} · ${compact ? '紧凑' : '常规'}`, async (t) => {
        const { canvas, rgba } = memoryCanvas(width, height, true)
        const digest = () => createHash('sha256').update(rgba).digest('hex')
        const before = digest()
        const model = compact ? 'drunet' : 'denoise'
        let peak = 0
        let total = 0
        await streamDenoise(canvas, model, compact, async ({ image, denoiseWindow }, rect) => {
          const request = {
            task: 'denoise',
            gpu: false,
            variant: model,
            rgba: image.data,
            width: image.width,
            height: image.height,
            strength: 100,
            denoiseWindow,
            rect,
          }
          assert.ok(validRequest(request, compact))
          peak = Math.max(peak, image.data.byteLength)
          const result = await denoise({
            ...request,
            compact,
            model,
            run(input: Float32Array, w: number, h: number) {
              const output = input.subarray(0, 3 * w * h)
              for (let i = 0; i < output.length; i++) output[i] = 1 - output[i]
              return output
            },
          })
          total += result.tiles
          return pixels(result.width, result.height, result.rgba)
        })
        for (let i = 0; i < rgba.length; i++) if (i % 4 !== 3) rgba[i] = 255 - rgba[i]
        assert.equal(digest(), before)
        assert.ok(peak <= (compact ? 1920 : 2816) ** 2 * 4)
        t.diagnostic(`最大输入 ${peak} 字节，共执行 ${total} 块`)
      })
}

// A thin strip crosses an actual packet boundary without requiring hundreds
// of CPU inferences. Use the same provider for the reference and both packets.
for (const [model, location] of [
  ['denoise', process.env.IMAGESTRIDE_NAFNET_TEST_MODEL],
  ['drunet', process.env.IMAGESTRIDE_DRUNET_TEST_MODEL],
] as const)
  if (location)
    test('真实推理 · ' + model + ' · 流式与旧整图输出逐字节一致', async () => {
      const { createRuntime } = await import('../../desktop/ai/runtime.cjs')
      const gpu = process.env.IMAGESTRIDE_DENOISE_TEST_DML === '1'
      const runtime = createRuntime()
      try {
        for (const compact of [false, true]) {
          const width = 7 * (compact ? 256 : 384) + 65
          const height = 97
          const { canvas, rgba } = memoryCanvas(width, height)
          const options = { task: 'denoise', location, id: model, gpu, deviceIds: gpu ? [0] : [], compact, strength: 60 }
          const reference = await runtime.infer({ ...options, width, height, rgba })
          assert.equal(reference.backend, gpu ? 'DirectML' : 'CPU')
          let calls = 0
          await streamDenoise(canvas, model, compact, async ({ image, denoiseWindow }, rect) => {
            calls++
            const result = await runtime.infer({
              ...options,
              rgba: image.data,
              width: image.width,
              height: image.height,
              rect,
              denoiseWindow,
            })
            assert.equal(result.backend, reference.backend)
            return pixels(result.width, result.height, result.rgba)
          })
          assert.equal(calls, 2)
          assert.deepEqual(rgba, reference.rgba)
        }
      } finally {
        await runtime.clear()
      }
    })
