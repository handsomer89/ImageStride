import test from 'node:test'
import assert from 'node:assert/strict'
import { upscale } from '../../desktop/ai/detail/index.cjs'

const inPlane = 128 * 128
const outPlane = 512 * 512
function sample(width: number, height: number) {
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      rgba.set([x % 256, y % 256, (5 * x + 3 * y) % 256, 255], (x + y * width) * 4)
  return { rgba, width, height }
}

function pixel(image: { rgba: Uint8ClampedArray; width: number }, x: number, y: number) {
  const i = (x + image.width * y) * 4
  return [...image.rgba.subarray(i, i + 4)]
}

test('超清输入 RGB NCHW，原生 4 倍输出逐像素 2×2 面积缩至 2 倍', async () => {
  const image = { width: 1, height: 1, rgba: Uint8Array.of(17, 85, 255, 255) }
  const result = await upscale({
    ...image,
    run: async (input: Float32Array) => {
      assert.equal(input.length, 3 * inPlane)
      for (let c = 0; c < 3; c++) {
        assert.ok(
          input
            .subarray(c * inPlane, (c + 1) * inPlane)
            .every((v) => Math.abs(v - image.rgba[c] / 255) < 1e-6),
        )
      }
      const output = new Float32Array(3 * outPlane)
      for (let c = 0; c < 3; c++)
        for (let j = 0; j < 4; j++)
          for (let i = 0; i < 4; i++)
            output[c * outPlane + (136 + j) * 512 + 136 + i] = (c * 50 + i * 2 + j * 8) / 255
      return output
    },
  })
  assert.equal(result.width, 2)
  assert.equal(result.height, 2)
  assert.deepEqual(pixel(result, 0, 0), [5, 55, 105, 255])
  assert.deepEqual(pixel(result, 1, 0), [9, 59, 109, 255])
  assert.deepEqual(pixel(result, 0, 1), [21, 71, 121, 255])
  assert.deepEqual(pixel(result, 1, 1), [25, 75, 125, 255])
})

test('奇数边长逐块保留完整 34 像素上下文，内缝与全图直接计算相同', async () => {
  const image = sample(137, 83),
    before = image.rgba.slice()
  const output = new Float32Array(3 * outPlane)
  const progress: number[][] = []
  let active = false
  const result = await upscale({
    ...image,
    onProgress: (done: number, total: number) => progress.push([done, total]),
    run: async (input: Float32Array) => {
      assert.equal(active, false)
      active = true
      await Promise.resolve()
      // A mock network that reads the furthest pixel in each direction.
      for (let y = 34; y < 94; y++)
        for (let x = 34; x < 94; x++) {
          const pos = y * 128 + x
          const channels = [
            input[pos - 34],
            input[pos + 34 * 128 + inPlane],
            input[pos + 34 - 34 * 128 + 2 * inPlane],
          ]
          for (let c = 0; c < 3; c++)
            for (let j = 0; j < 4; j++) {
              const p = c * outPlane + (y * 4 + j) * 512 + x * 4
              output.fill(channels[c], p, p + 4)
            }
        }
      active = false
      return output
    },
  })
  assert.deepEqual(progress, [
    [1, 6],
    [2, 6],
    [3, 6],
    [4, 6],
    [5, 6],
    [6, 6],
  ])
  assert.equal(result.tiles, 6)
  assert.equal(result.width, 274)
  assert.equal(result.height, 166)
  const mirrored = (p: number, n: number) => (p < 0 ? -p : p >= n ? 2 * n - p - 2 : p)
  for (let j = 0; j < result.height; j++)
    for (let i = 0; i < result.width; i++) {
      const x = i >> 1,
        y = j >> 1
      const a = mirrored(x - 34, image.width)
      const b = mirrored(y + 34, image.height)
      const c = (5 * mirrored(x + 34, image.width) + 3 * mirrored(y - 34, image.height)) % 256
      assert.deepEqual(pixel(result, i, j), [a, b, c, 255])
    }
  assert.deepEqual(image.rgba, before)
})

test('零强度直接做双三次放大，中档在原图插值与模型预测之间混合，限制越界像素', async () => {
  const frame = { width: 2, height: 1, rgba: Uint8ClampedArray.of(0, 0, 0, 255, 255, 255, 255, 255) }
  const base = await upscale({ ...frame, strength: 0 })
  assert.deepEqual(
    [0, 1, 2, 3].map((i) => pixel(base, i, 0)[0]),
    [0, 52, 203, 255],
  )
  const work = async () => {
    const output = new Float32Array(3 * outPlane)
    output.fill(-2, 0, outPlane)
    output.fill(2, outPlane, 2 * outPlane)
    output.fill(0.5, 2 * outPlane)
    return output
  }
  const mix = await upscale({ ...frame, strength: 50, run: work })
  assert.deepEqual(pixel(mix, 1, 1), [26, 153, 90, 255])
  const full = await upscale({ ...frame, strength: 100, run: work })
  assert.deepEqual(pixel(full, 1, 1), [0, 255, 128, 255])
})

test('透明图不将隐藏颜色带入模型和边缘，半透明区域保持预乘插值', async () => {
  const run = async (input: Float32Array) => {
    assert.ok(input.subarray(inPlane).every((v) => v === 0))
    const out = new Float32Array(3 * outPlane)
    out.fill(1, 0, outPlane)
    return out
  }
  for (const strength of [0, 65, 100]) {
    const result = await upscale({
      width: 2,
      height: 1,
      rgba: Uint8ClampedArray.of(255, 0, 0, 255, 0, 255, 255, 0),
      run,
      strength,
    })
    assert.deepEqual(
      [0, 1, 2, 3].map((x) => pixel(result, x, 0)),
      [
        [255, 0, 0, 255],
        [255, 0, 0, 191],
        [255, 0, 0, 64],
        [0, 0, 0, 0],
      ],
    )
  }
})

test('二维分区图按输出像素中心双线性插值，覆盖全局强度', async () => {
  const frame = sample(2, 2)
  for (let i = 0; i < 4; i++) frame.rgba[i * 4] = 0
  const result = await upscale({
    ...frame,
    strength: 0,
    strengthMap: { width: 2, height: 2, data: Uint8Array.of(0, 100, 100, 0) },
    run: async () => new Float32Array(3 * outPlane).fill(1),
  })
  const reds = Array.from({ length: 4 }, (_, y) => [0, 1, 2, 3].map((x) => pixel(result, x, y)[0]))
  assert.deepEqual(reds, [
    [0, 64, 191, 255],
    [64, 96, 159, 191],
    [191, 159, 96, 64],
    [255, 191, 64, 0],
  ])
})

test('低分辨率分区图连续跨块，零强度区域跳过模型，末块保留原坐标', async () => {
  const frame = sample(181, 67)
  for (let i = 0; i < frame.rgba.length; i += 4) frame.rgba[i] = 0
  const data = Uint8Array.of(0, 0, 100)
  let calls = 0
  const white = new Float32Array(3 * outPlane).fill(1)
  const result = await upscale({
    ...frame,
    strengthMap: { width: 3, height: 1, data },
    run: async () => {
      calls++
      return white
    },
    onProgress: () => data.fill(0),
  })
  assert.equal(result.tiles, 8)
  assert.equal(calls, 6)
  for (let x = 0; x < result.width; x++) {
    const ratio = Math.min(1, Math.max(0, ((x + 0.5) / result.width - 0.5) * 3))
    for (const y of [0, 119, 120, 133]) assert.equal(pixel(result, x, y)[0], Math.round(ratio * 255))
  }
})

test('常量图与标量结果相同，异常分区图在推理前被拒绝', async () => {
  const frame = sample(9, 7)
  const run = async () => new Float32Array(3 * outPlane).fill(0.5)
  for (const strength of [0, 65, 100]) {
    const scalar = await upscale({ ...frame, run, strength })
    const mapped = await upscale({
      ...frame,
      run: strength ? run : undefined,
      strength: 100,
      strengthMap: { width: 1, height: 1, data: Uint8Array.of(strength) },
    })
    assert.deepEqual(mapped.rgba, scalar.rgba)
  }
  const valid = { width: 2, height: 1, data: Uint8Array.of(0, 100) }
  for (const strengthMap of [
    null,
    { ...valid, width: 0 },
    { ...valid, height: 2 },
    { ...valid, width: 2.5 },
    { ...valid, data: [0, 100] },
    { ...valid, data: Uint8Array.of(0, 101) },
  ])
    await assert.rejects(upscale({ ...frame, strengthMap }), /强度图/)
})

test('支持开始前、块处理中与块间取消，均不返回半张结果或启动后续块', async () => {
  for (const when of ['before', 'during', 'between']) {
    const ctl = new AbortController()
    let starts = 0,
      finished = 0
    if (when === 'before') ctl.abort()
    await assert.rejects(
      upscale({
        ...sample(140, 65),
        signal: ctl.signal,
        run: async () => {
          starts++
          if (when === 'during') ctl.abort()
          return new Float32Array(3 * outPlane)
        },
        onProgress: () => {
          finished++
          if (when === 'between') ctl.abort()
        },
      }),
      { name: 'AbortError' },
    )
    assert.equal(starts, when === 'before' ? 0 : 1)
    assert.equal(finished, when === 'between' ? 1 : 0)
  }
})

test('拒绝图像和强度越界、错误张量与非有限像素', async () => {
  const input = sample(2, 3)
  for (const invalid of [
    sample(5121, 1),
    { width: 4096, height: 2049, rgba: new Uint8Array(4096 * 2049 * 4) },
    { height: 2.5 },
    { width: 0 },
    { rgba: new Uint16Array(24) },
  ])
    await assert.rejects(upscale({ ...input, ...invalid }), /RGBA/)
  for (const strength of [Infinity, NaN, 110, -1])
    await assert.rejects(upscale({ ...input, strength }), /强度/)
  await assert.rejects(upscale({ ...input, run: async () => new Float32Array(3) }), /尺寸/)
  await assert.rejects(
    upscale({ ...input, run: async () => new Float32Array(3 * outPlane).fill(NaN) }),
    /非有限/,
  )
  await assert.rejects(
    upscale({
      ...input,
      run: async () => {
        throw Error('设备中断')
      },
    }),
    /设备中断/,
  )
})

// Opt in with a local copy of the exact model. Never download weights in tests.
const localModel = process.env.IMAGESTRIDE_DETAIL_TEST_MODEL
if (localModel) {
  test('真实超清权重在横纵切缝交点与独立窗口之间的通道偏差不超过 1', async () => {
    process.env.ORT_DISABLE_TELEMETRY = '1'
    const { readFile } = await import('node:fs/promises')
    const { createHash } = await import('node:crypto')
    const { definition } = await import('../../desktop/models/manifest.cjs')
    const model = definition('detail')
    const bytes = await readFile(localModel)
    assert.equal(bytes.length, model.bytes)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), model.sha256)
    const ort = await import('onnxruntime-node')
    const session = await ort.InferenceSession.create(bytes, {
      executionProviders: [process.env.IMAGESTRIDE_DETAIL_TEST_DML === '1' ? 'dml' : 'cpu'],
      executionMode: 'sequential',
      enableMemPattern: false,
      intraOpNumThreads: 4,
    })
    try {
      const run = async (input: Float32Array) => {
        const image = new ort.Tensor('float32', input, [1, 3, 128, 128])
        const { upscaled_image } = await session.run({ image })
        assert.deepEqual(upscaled_image.dims, [1, 3, 512, 512])
        return upscaled_image.data as Float32Array
      }
      const frame = sample(128, 128)
      const tiled = await upscale({ ...frame, run })
      const unpadded = new Float32Array(3 * inPlane)
      for (let p = 0; p < inPlane; p++)
        for (let c = 0; c < 3; c++) unpadded[c * inPlane + p] = frame.rgba[p * 4 + c] / 255
      const whole = await run(unpadded)
      // The valid central 120 × 120 region crosses both boundaries at 120.
      let maxDelta = 0
      for (let y = 68; y < 188; y++)
        for (let x = 68; x < 188; x++)
          for (let c = 0; c < 3; c++) {
            const i = c * outPlane + y * 2 * 512 + x * 2
            const mean = (whole[i] + whole[i + 1] + whole[i + 512] + whole[i + 513]) / 4
            const expected = Math.round(Math.min(1, Math.max(0, mean)) * 255)
            const actual = tiled.rgba[(y * tiled.width + x) * 4 + c]
            maxDelta = Math.max(maxDelta, Math.abs(actual - expected))
          }
      assert.ok(maxDelta <= 1, `接缝最大通道偏差为 ${maxDelta}`)
    } finally {
      await session.release()
    }
  })
}
