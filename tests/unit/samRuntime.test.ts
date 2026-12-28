// Exercise the real runtime and tensor preparation off-line with an inert
// ORT facade. Neither the native library nor any real model or GPU is opened.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { compileFunction } from 'node:vm'

function fixture(compact = false) {
  const source = new URL('../../desktop/ai/runtime.cjs', import.meta.url)
  const require = createRequire(source)
  const state = {
    attempts: [] as string[],
    reads: [] as string[],
    alive: 0,
    max: 0,
    features: 0,
    encodes: 0,
    decodes: 0,
    corrupt: '',
    invalid: false,
    failDml: false,
  }
  const known = (id: string) => Buffer.from('fixture:' + id)
  const definition = (id: string) => ({
    bytes: known(id).length,
    sha256: createHash('sha256').update(known(id)).digest('hex'),
  })
  const readFile = async (id: string) => {
    state.reads.push(id)
    const bytes = known(id)
    if (state.corrupt === id) bytes[0] ^= 1
    return bytes
  }
  class Tensor {
    type: string
    data: Float32Array
    dims: number[]
    retained = false
    constructor(type: string, data: Float32Array, dims: number[]) {
      this.type = type
      this.data = data
      this.dims = dims
    }
    dispose() {
      if (this.retained) state.features--
      this.retained = false
    }
  }
  const zero = new Float32Array(32 * 256 * 256)
  function feature(dims: number[]) {
    const t = new Tensor(
      'float32',
      zero.subarray(
        0,
        dims.reduce((a, b) => a * b),
      ),
      dims,
    )
    t.retained = true
    state.features++
    return t
  }
  const create = async (
    bytes: Buffer,
    options: { executionProviders: (string | { name: string })[]; enableCpuMemArena: boolean },
  ) => {
    const id = bytes.toString().slice('fixture:'.length)
    const ep = options.executionProviders[0]
    const provider = typeof ep === 'string' ? ep : ep.name
    assert.equal(options.enableCpuMemArena, !compact)
    state.attempts.push(provider + '/' + id)
    if (state.failDml && provider === 'dml' && id === 'sam-decoder') throw Error('injected backend error')
    state.alive++
    state.max = Math.max(state.max, state.alive)
    return {
      release: async () => {
        state.alive--
      },
      run: async (feeds: Record<string, Tensor>) => {
        if (id === 'matte') return { output: { data: new Float32Array(32 * 32) } }
        if (id === 'sam-encoder') {
          state.encodes++
          assert.deepEqual(feeds.image.dims, [1, 3, 1024, 1024])
          assert.equal(state.features, 0)
          return {
            high_res_feats_0: feature([1, 32, 256, 256]),
            high_res_feats_1: feature([1, 64, 128, 128]),
            image_embed: feature([1, 256, 64, 64]),
          }
        }
        assert.equal(id, 'sam-decoder')
        state.decodes++
        assert.deepEqual(feeds.image_embed.dims, [1, 256, 64, 64])
        assert.deepEqual(feeds.mask_input.dims, [1, 1, 256, 256])
        assert.equal(feeds.has_mask_input.data[0], 0)
        const count = feeds.point_labels.data.length
        assert.deepEqual(feeds.point_coords.dims, [1, count, 2])
        const logits = new Float32Array(256 * 256).fill(-4)
        logits.fill(4, 0, 128 * 256)
        if (state.invalid) logits[3] = Number.NaN
        return {
          low_res_masks: new Tensor('float32', logits, [1, 1, 256, 256]),
          iou_predictions: new Tensor('float32', Float32Array.of(0.8), [1, 1]),
        }
      },
    }
  }
  const inject: Record<string, unknown> = {
    'onnxruntime-node': {
      env: {}, Tensor, InferenceSession: { create },
      listSupportedBackends: () => [{ name: 'dml', bundled: true }],
    },
    'node:fs/promises': { readFile },
    '../models/manifest.cjs': { definition },
  }
  const module = { exports: {} as typeof import('../../desktop/ai/runtime.cjs') }
  const run = compileFunction(readFileSync(source, 'utf8'), ['require', 'module', 'process', 'console'])
  run((id: string) => inject[id] ?? require(id), module, { env: {} }, { warn: () => {} })
  const runtime = module.exports.createRuntime()
  const a = { x: 0.5, y: 0.2, positive: true }
  const b = { x: 0.45, y: 0.8, positive: false }
  const frame = {
    task: 'object',
    id: 'sam-decoder',
    encoderLocation: 'sam-encoder',
    location: 'sam-decoder',
    compact,
    gpu: false,
    width: 4,
    height: 2,
    rgba: new Uint8ClampedArray(32).fill(255),
    points: [a],
  }
  const infer = (inputs = {}) => runtime.infer({ ...frame, ...inputs })
  return { state, frame, infer, clear: runtime.clear, a, b }
}

test('只记忆最新的整帧特征，同像素补点复用，改尺寸、像素、任务时立即丢弃', async () => {
  const { state, frame, infer, clear, a, b } = fixture()
  const result = await infer()
  assert.equal(result.reused, false)
  assert.deepEqual(state.reads, ['sam-encoder', 'sam-decoder'])
  assert.equal(state.features, 3)
  assert.equal((await infer({ rgba: frame.rgba.slice(), points: [a, b] })).reused, true)
  assert.equal(state.encodes, 1)
  assert.equal(state.decodes, 2)
  assert.equal((await infer({ width: 2, height: 4 })).reused, false)
  assert.equal((await infer()).reused, false)
  frame.rgba[7]--
  assert.equal((await infer()).reused, false)
  assert.equal(state.reads.length, 2)
  assert.equal(state.encodes, 4)
  await infer({
    task: 'matte',
    id: 'matte',
    location: 'matte',
    width: 32,
    height: 32,
    rgba: new Uint8Array(32 * 32 * 4),
  })
  assert.equal(state.features, 0)
  assert.equal(state.alive, 1)
  assert.equal((await infer()).reused, false)
  await clear()
  assert.equal(state.alive, 0)
  assert.equal(state.features, 0)
})

test('节省模式同一时间只有一个会话，连续补点不再加载编码权重', async () => {
  const { state, infer, clear, a, b } = fixture(true)
  await infer()
  await infer({ points: [a, b] })
  assert.equal(state.encodes, 1)
  assert.equal(state.decodes, 2)
  assert.deepEqual(state.reads, ['sam-encoder', 'sam-decoder'])
  assert.equal(state.max, 1)
  assert.equal(state.alive, 1)
  await clear()
  assert.equal(state.alive, 0)
  assert.equal(state.features, 0)
})

test('编码器或解码器校验出错都停止且不走 CPU 重试，异常输出不能残留特征', async () => {
  for (const id of ['sam-encoder', 'sam-decoder']) {
    const { state, infer, clear } = fixture()
    state.corrupt = id
    await assert.rejects(infer({ gpu: true, deviceIds: [0] }), /校验失败/)
    assert.ok(!state.attempts.some((s) => s.startsWith('cpu/')))
    assert.ok(!state.attempts.includes('dml/' + id))
    assert.equal(state.alive, 0)
    assert.equal(state.features, 0)
    state.corrupt = ''
    state.invalid = true
    await assert.rejects(infer(), /结果无效/)
    assert.equal(state.alive, 0)
    assert.equal(state.features, 0)
    await clear()
  }
})

test('模拟 DirectML 解码失败时释放图特征，再在 CPU 使用同次验证的两个权重', async () => {
  const { state, infer, clear } = fixture()
  state.failDml = true
  const input = { gpu: true, deviceIds: [0] }
  const first = await infer(input)
  assert.equal(first.backend, 'CPU')
  assert.equal(first.fallback, true)
  assert.equal(state.encodes, 2)
  assert.deepEqual(state.reads, ['sam-encoder', 'sam-decoder'])
  assert.deepEqual(state.attempts, [
    'dml/sam-encoder',
    'dml/sam-decoder',
    'cpu/sam-encoder',
    'cpu/sam-decoder',
  ])
  assert.equal((await infer(input)).reused, true)
  assert.equal(state.attempts.length, 4)
  await clear()
  assert.equal(state.alive, 0)
  assert.equal(state.features, 0)
})
