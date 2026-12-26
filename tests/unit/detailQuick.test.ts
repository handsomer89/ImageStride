import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { buildQuick } from '../../desktop/ai/detail/quick.cjs'
import { upscale } from '../../desktop/ai/detail/index.cjs'

function input(width: number, height: number) {
  const rgba = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) rgba.set([x % 256, y % 256, (x + 3 * y) % 256, 255], 4 * (y * width + x))
  return { width, height, rgba }
}
const model = 'quick'
const plane = 128 * 128
const high = 512 * 512
// Return an exact nearest-neighbour 4× image to isolate coordinate mapping,
// valid halo cropping, final downsampling and alpha handling.
async function echo(data: Float32Array) {
  const result = new Float32Array(3 * high)
  for (let c = 0; c < 3; c++)
    for (let j = 0; j < 512; j++) {
      for (let i = 0; i < 512; i++)
        result[c * high + j * 512 + i] = data[c * plane + (j >> 2) * 128 + (i >> 2)]
    }
  return result
}
test('训练文件必须完整且摘要正确，不能加载任意张量、归档或对象', () => {
  for (const value of [null, { length: 5259689 }, Buffer.from('bad'), Buffer.alloc(5259689)]) {
    assert.throws(() => buildQuick(value), /校验/)
  }
})

test('QuickSR 每边保留 13 像素，跨块、奇数边、分区掩码均使用成片坐标', async () => {
  const photo = input(211, 123)
  const progress: number[] = []
  const result = await upscale({ ...photo, run: echo, model, onProgress: (n: number) => progress.push(n) })
  assert.equal(result.tiles, 6)
  assert.deepEqual(progress, [1, 2, 3, 4, 5, 6])
  for (let y = 0; y < result.height; y++)
    for (let x = 0; x < result.width; x++) {
      const i = (x + result.width * y) * 4,
        j = ((x >> 1) + photo.width * (y >> 1)) * 4
      for (let k = 0; k < 4; k++) assert.equal(result.rgba[i + k], photo.rgba[j + k])
    }
  const values = { width: 3, height: 1, data: Uint8Array.of(0, 65, 100) }
  const a = await upscale({ ...photo, run: echo, model, strengthMap: values })
  const b = await upscale({ ...photo, run: echo, strengthMap: values })
  assert.deepEqual(a.rgba, b.rgba)
  assert.equal(b.tiles, 12)
  assert.deepEqual(b, await upscale({ ...photo, run: echo, strengthMap: values, model: 'real' }))
  await assert.rejects(upscale({ ...photo, run: echo, model: 'unrecognized' }), /不支持/)
})

test('QuickSR 跳过零强度分区，透明边缘与原超清的合成规则一致，支持取消', async () => {
  const pic = input(209, 5)
  for (let j = 0; j < pic.height; j++)
    for (let x = 0; x < pic.width; x++) {
      if (x < 3 || x > 180) pic.rgba[(x + j * pic.width) * 4 + 3] = 0
    }
  const mask = { width: 6, height: 1, data: Uint8Array.of(0, 0, 0, 0, 90, 100) }
  let calls = 0
  const quick = await upscale({
    ...pic,
    model,
    strengthMap: mask,
    run: async (data: Float32Array) => {
      calls++
      return echo(data)
    },
  })
  assert.equal(calls, 2)
  const original = await upscale({ ...pic, strengthMap: mask, run: echo })
  assert.deepEqual(quick.rgba, original.rgba)
  assert.equal(quick.rgba.at(-1), 0)
  const controller = new AbortController()
  await assert.rejects(
    upscale({
      ...pic,
      model,
      signal: controller.signal,
      run: async (data: Float32Array) => {
        controller.abort(new Error('停止超清'))
        return echo(data)
      },
    }),
    /停止超清/,
  )
})

// Optional, real file supplied by the developer. No network requests.
const filename = process.env.IMAGESTRIDE_QUICK_TEST_MODEL
if (filename)
  test('真实 QuickSR 模型在交叠瓦片、局部预览、独立整图之间的差异不超过一个通道值', async () => {
    process.env.ORT_DISABLE_TELEMETRY = '1'
    const checkpoint = await readFile(filename)
    const graph = buildQuick(checkpoint)
    assert.equal(
      createHash('sha256').update(graph).digest('hex'),
      '9aa3765516c447e0d70a8e253ff31f780bd18122a1b134d68903cba14e091e66',
    )
    const ort = await import('onnxruntime-node')
    const session = await ort.InferenceSession.create(graph, {
      executionProviders: [process.env.IMAGESTRIDE_DETAIL_TEST_DML === '1' ? 'dml' : 'cpu'],
      executionMode: 'sequential',
      enableMemPattern: false,
      intraOpNumThreads: 4,
      logSeverityLevel: 3,
    })
    try {
      const run = async (data: Float32Array) => {
        const image = new ort.Tensor('float32', data, [1, 3, 128, 128])
        const { upscaled_image: result } = await session.run({ image })
        assert.deepEqual(result.dims, [1, 3, 512, 512])
        return result.data as Float32Array
      }
      const frame = input(128, 128)
      const output = await upscale({ ...frame, model, run })
      const tensor = new Float32Array(3 * plane)
      for (let i = 0; i < plane; i++)
        for (let c = 0; c < 3; c++) tensor[c * plane + i] = frame.rgba[i * 4 + c] / 255
      const direct = await run(tensor)
      let max = 0
      for (let y = 26; y < 230; y++)
        for (let x = 26; x < 230; x++)
          for (let c = 0; c < 3; c++) {
            const i = high * c + 2 * (512 * y + x)
            const value = Math.round(
              ((direct[i] + direct[i + 1] + direct[i + 512] + direct[i + 513]) * 255) / 4,
            )
            max = Math.max(max, Math.abs(output.rgba[(y * 256 + x) * 4 + c] - value))
          }
      assert.ok(max <= 1, '整图差异 ' + max)
      const map = { width: 2, height: 2, data: Uint8Array.of(0, 45, 65, 99) }
      const full = await upscale({ ...frame, model, run, strengthMap: map })
      const small = input(119, 107)
      for (let y = 0; y < 107; y++)
        small.rgba.set(
          frame.rgba.subarray(((y + 9) * 128 + 4) * 4, ((y + 9) * 128 + 4 + 119) * 4),
          y * 119 * 4,
        )
      const preview = await upscale({
        ...small,
        model,
        run,
        strengthMap: { ...map, area: { x: 4 / 128, y: 9 / 128, w: 119 / 128, h: 107 / 128 } },
      })
      let maxPreview = 0
      for (let y = 26; y < preview.height - 26; y++)
        for (let x = 26; x < preview.width - 26; x++) {
          const i = (y * preview.width + x) * 4,
            j = ((y + 18) * 256 + x + 8) * 4
          for (let k = 0; k < 4; k++)
            maxPreview = Math.max(maxPreview, Math.abs(preview.rgba[i + k] - full.rgba[j + k]))
        }
      assert.ok(maxPreview <= 1, '局部差异 ' + maxPreview)
    } finally {
      await session.release()
    }
  })
