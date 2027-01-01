import assert from 'node:assert/strict'
import test from 'node:test'
import { blank } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'
import { developPrecision } from '../../src/engine/precision/noise.ts'
import { streamNoise16, networkInput } from '../../src/engine/precision/noiseNetwork.ts'
import { previewNoise } from '../../src/engine/precision/noisePreview.ts'
import { display16, code16 } from '../../desktop/ai/denoise/transfer.mjs'
import { denoise } from '../../desktop/ai/denoise/index.cjs'
import { validRequest } from '../../desktop/ai/client.cjs'
import { createRuntime } from '../../desktop/ai/runtime.cjs'

function frame(width: number, height: number, seed = 97): LinearSurface {
  const data = new Uint16Array(3 * width * height)
  const noise = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5)
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const base = 600 + 1550 * x / width + noise() * 400
      for (let c = 0; c < 3; c++) data[p++] = Math.round(base + noise() * 350)
    }
  }
  return { width, height, scale: 1, data }
}

function error({ data, width, height }: LinearSurface) {
  let brightness = 0, chroma = 0
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p += 3) {
      const expected = 600 + 1550 * x / width
      const light = data[p] * 0.299 + data[p + 1] * 0.587 + data[p + 2] * 0.114
      brightness += (light - expected) ** 2
      chroma += ((data[p] - data[p + 1]) ** 2 + (data[p + 2] - data[p + 1]) ** 2) / 2
    }
  }
  const rmse = (v: number) => Math.sqrt(v / (width * height))
  return { luma: rmse(brightness), chroma: rmse(chroma) }
}

const detail = { ...developDefaults, luminance: 76, colorNoise: 83, colorSmoothness: 100,
  blotches: 71, amount: 22, masking: 8, radius: 3, brightDetail: 91, clarity: 43, texture: 29, dehaze: -12 }

test('linear and perceptual noise transfers round-trip all 65536 codes, including one-stop headroom', () => {
  for (const transfer of ['linear', 'srgb'] as const) {
    const display = display16(transfer)
    const encode = code16(transfer)
    for (let i = 0; i <= 65535; i++) assert.equal(encode(display[i]), i)
    assert.equal(encode(-37), 0)
    assert.equal(encode(287), 65535)
  }
  const source: LinearSurface = { ...frame(127, 81), scale: 2, protect: true }
  source.data.fill(65201)
  assert.equal(developPrecision(source, developDefaults), source)
  const filtered = developPrecision(source, { ...detail, dehaze: 0 })
  assert.deepEqual(filtered, source)
  assert.notEqual(filtered.data, source.data)
})

test('linear encoding preserves interpolated Float32 samples on both sides of every code boundary', () => {
  const encode = code16('linear')
  const table = Float32Array.from({ length: 65536 }, (_, i) => {
    const v = i / 65535
    return 65535 * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  })
  for (let i = 0; i < 65535; i++) {
    for (const part of [0.001, 0.5, 0.999]) {
      const x = Math.fround((i + part) / 257)
      const j = Math.min(65534, Math.floor(x * 257))
      assert.equal(encode(x), Math.round(table[j] + (table[j + 1] - table[j]) * (x * 257 - j)))
    }
  }
})

test('classic shadow gradient keeps sub-byte values and independently lowers luminance and chroma noise', () => {
  const input = frame(256, 128)
  const copy = input.data.slice()
  const luma = developPrecision(input, { ...developDefaults, luminance: 80 })
  const chroma = developPrecision(input, { ...developDefaults, colorNoise: 81 })
  const both = developPrecision(input, { ...developDefaults, luminance: 80, colorNoise: 81 })
  const baseline = error(input), y = error(luma), c = error(chroma), result = error(both)
  console.log({ baseline, y, c, result, unique: new Set(both.data).size })
  assert.ok(y.luma < baseline.luma / 2)
  assert.ok(c.chroma < baseline.chroma / 2)
  // Independence is defined in the perceptual working space. Inverse
  // transfer is nonlinear, so the linear RMSE of the other signal can move.
  const display = display16('linear')
  for (let i = 0; i < input.data.length; i += 3) {
    const change = (out: LinearSurface, k: number) => display[out.data[i+k]] - display[input.data[i+k]]
    assert.ok(Math.abs(change(luma, 0) - change(luma, 1)) < 0.051)
    assert.ok(Math.abs(change(luma, 2) - change(luma, 1)) < 0.051)
    assert.ok(Math.abs(0.299 * change(chroma, 0) + 0.587 * change(chroma, 1) + 0.114 * change(chroma, 2)) < 0.026)
  }
  assert.ok(result.luma < baseline.luma / 2 && result.chroma < baseline.chroma / 2)
  assert.ok(new Set(both.data).size > 1500)
  assert.deepEqual(input.data, copy)
})

test('combined bilateral, chroma regression, texture and detail match a single tile along edges and corners', () => {
  for (const [w, h] of [[1, 74], [90, 1], [263, 185]]) {
    const input = frame(w, h)
    for (let i = 0; i < input.data.length; i++) {
      if ((Math.floor(i / 3) % w) / w > 0.7) input.data[i] += 50000
    }
    for (const transfer of ['srgb', undefined] as const) {
      const src = { ...input, transfer }
      const single = developPrecision(src, detail)
      const tiled = developPrecision(src, detail, 53)
      assert.deepEqual(tiled.data, single.data)
      assert.notDeepEqual(tiled.data, input.data)
    }
  }
})

test('preview caches one developed proxy across grading and re-applies changed detail once', async () => {
  const input = frame(240, 150)
  const edit = { ...blank(), develop: { ...detail, recover: true as const, fbdd: 2 } }
  const prepare = previewNoise()
  const before = await prepare(input, edit, false, false)
  const graded = await prepare(input, { ...edit, values: { ...edit.values, exposure: -1 } }, false, false)
  assert.equal(before.input, graded.input)
  assert.equal(graded.edit.values.exposure, -1)
  assert.equal(graded.edit.develop!.recover, true)
  assert.equal(graded.edit.develop!.fbdd, 2)
  assert.equal(graded.edit.develop!.luminance, 0)
  assert.equal(graded.edit.develop!.blotches, undefined)
  const changed = await prepare(input, { ...edit, develop: { ...edit.develop, texture: -32 } }, false, false)
  assert.notDeepEqual(changed.input.data, before.input.data)
  await assert.rejects(networkInput(input, { ...edit, develop: { ...detail, neural: 64 } }), /模型中心/)
})

test('classic release moves the completed RGB16 draft into history and still renders the final grade', async () => {
  const { renderCpu } = await import('../../src/engine/precision/cpu.ts')
  const source = frame(57, 39)
  const prepare = previewNoise()
  const a = { ...blank(), develop: { ...developDefaults, luminance: 35, colorNoise: 75 } }
  const b = { ...a, develop: { ...a.develop, luminance: 36 } }
  const drag = await prepare(source, a, false, true)
  const final = { ...a, values: { ...a.values, exposure: 0.7 } }
  const commit = await prepare(source, final, false, false)
  assert.equal(commit.input, drag.input)
  assert.deepEqual(renderCpu(commit.input, commit.edit, 0), renderCpu(source, final, 0))
  assert.equal(prepare.bytes(), source.data.byteLength)
  assert.equal(prepare.denoised(), undefined)
  const next = await prepare(source, b, false, true)
  assert.equal((await prepare(source, b, false, false)).input, next.input)
  assert.equal((await prepare(source, a, false, true)).input, drag.input)
  assert.equal((await prepare(source, a, false, false)).input, drag.input)
  assert.equal((await prepare(source, b, false, false)).input, next.input)
  assert.equal(prepare.bytes(), 2 * source.data.byteLength)
  // A committed history hit in the middle of a drag must not evict its draft.
  const c = { ...a, develop: { ...a.develop, luminance: 37 } }
  const pending = await prepare(source, c, false, true)
  assert.equal((await prepare(source, b, false, true)).input, next.input)
  assert.equal((await prepare(source, c, false, true)).input, pending.input)
  assert.equal((await prepare(source, c, false, false)).input, pending.input)
})

test('classic release misses on a different source, grid, decode, filter or evicted draft', async () => {
  const source = frame(47, 33)
  const edit = { ...blank(), develop: { ...developDefaults, luminance: 35, colorNoise: 75 } }
  const check = async (input: LinearSurface, develop = edit.develop, evict = false) => {
    const prepare = previewNoise()
    const drag = await prepare(source, edit, false, true)
    if (evict) {
      prepare.resize(0)
      assert.equal(prepare.bytes(), 0)
      prepare.resize(source.data.byteLength)
    }
    const next = await prepare(input, { ...edit, develop }, false, false)
    assert.notEqual(next.input, drag.input)
    assert.deepEqual(next.input, developPrecision(input, develop))
    // Only a parameter change on the same grid can leave two reusable passes.
    const passes = input === source && !evict ? 2 : 1
    assert.equal(prepare.bytes(), passes * input.data.byteLength)
  }
  await check(frame(47, 33, 123))
  await check(frame(95, 67))
  await check({ ...source, transfer: 'srgb' })
  await check({ ...source, scale: 2, protect: true })
  for (const key of ['fbdd', 'luminance', 'luminanceDetail', 'luminanceContrast',
    'colorNoise', 'colorDetail', 'colorSmoothness'] as const) {
    await check(source, { ...edit.develop, [key]: edit.develop[key] + 1 })
  }
  await check(source, edit.develop, true)
})

test('release reuses fully developed sharpening, texture and AI passes on the same grid', async () => {
  const source = frame(47, 33)
  const { port1, port2 } = new MessageChannel()
  let calls = 0
  port1.onmessage = ({ data }) => {
    data.rgb16.fill(++calls * 1000)
    port1.postMessage(data.rgb16, [data.rgb16.buffer])
  }
  try {
    for (const settings of [{ amount: 20 }, { luminance: 35, texture: 10 }, { luminance: 35, neural: 60 }]) {
      const edit = { ...blank(), develop: { ...developDefaults, ...settings } }
      const prepare = previewNoise()
      const run = (draft: boolean) => prepare(source, edit, false, draft, { port: port2, compact: true })
      const drag = await run(true)
      const commit = await run(false)
      assert.equal(commit.input, drag.input)
      if (edit.develop.neural) {
        assert.equal(commit.input.data[0], 1000)
        // Under pressure keep the expensive model pass ahead of its
        // downstream classic result, even if room shrinks mid-gesture.
        const limited = previewNoise()
        const trial = await limited(source, edit, false, true, { port: port2, compact: true })
        limited.resize(source.data.byteLength)
        const final = await limited(source, edit, false, false, { port: port2, compact: true })
        assert.deepEqual(final.input, trial.input)
        assert.equal(limited.denoised()!.input.data[0], 2000)
      }
    }
    assert.equal(calls, 2)
  } finally {
    port1.close()
    port2.close()
  }
})

test('RGB16 inference windows preserve every code without byte conversion and validate packet geometry', async () => {
  const input = frame(2481, 94)
  for (let i = 0; i < input.data.length; i++) input.data[i] = i & 65535
  for (const model of ['denoise', 'drunet'] as const) {
    const src = model === 'drunet' ? input : { ...input, transfer: 'srgb' as const }
    let calls = 0
    const result = await streamNoise16(src, model, true, async packet => {
      const options = { ...packet, task: 'denoise', strength: 100, gpu: false, variant: model }
      assert.equal(validRequest(options, true), true)
      for (const bad of [
        { transfer: 'pq' }, { transfer: undefined }, { task: 'detail' }, { rgba: new Uint8Array(16) },
        { denoiseWindow: undefined }, { rgb16: new Uint16Array(packet.rgb16.length + 1).subarray(1) },
      ]) assert.equal(validRequest({ ...options, ...bad }, true), false)
      calls++
      const output = await denoise({ ...options, compact: true, model,
        run: (values: Float32Array, w: number, h: number) => {
          assert.equal(values.length, (model === 'drunet' ? 4 : 3) * w * h)
          assert.ok(values.some(v => Math.abs(v * 255 - Math.round(v * 255)) > 0.3))
          return values.subarray(0, w * h * 3)
        },
      })
      return output.rgb16
    })
    assert.ok(calls > 1)
    assert.deepEqual(result.data, input.data)
  }
})

test('floating model predictions retain fractional output across overlaps, malformed output fails closed', async () => {
  const source = frame(324, 334)
  const input = { ...source, transfer: 'srgb' as const }
  const out = await streamNoise16(input, 'denoise', true, async packet =>
    (await denoise({ ...packet, compact: true, strength: 100,
      run: (data: Float32Array) => data.fill(10001 / 65535),
    })).rgb16)
  assert.ok(out.data.every(v => v === 10001))
  await assert.rejects(streamNoise16(input, 'denoise', true, async () => new Uint16Array(2)), /尺寸/)
  await assert.rejects(streamNoise16(input, 'denoise', true, async packet =>
    (await denoise({ ...packet, compact: true, run: (data: Float32Array) => data.fill(NaN) })).rgb16), /异常/)
})

// Optional real ONNX verification. The utility validates each checkpoint
// against the pinned application manifest. No tests download any weights.
for (const id of ['denoise', 'drunet'] as const) {
  const location = process.env[id === 'denoise' ? 'IMAGESTRIDE_NAFNET_TEST_MODEL' : 'IMAGESTRIDE_DRUNET_TEST_MODEL']
  if (!location) continue
  test(id + ' real ONNX on linear RGB16 shadow ramp, CPU', async () => {
    const runtime = createRuntime()
    const input = frame(128, 96)
    try {
      const output = await streamNoise16(input, id, true, async packet => {
        const result = await runtime.infer({
          ...packet, id, location, compact: true, gpu: false, task: 'denoise', strength: 75,
        })
        assert.equal(result.backend, 'CPU')
        console.log(id, { ms: result.ms, tiles: result.tiles, memory: result.memoryMiB })
        return result.rgb16
      })
      const before = error(input), after = error(output)
      console.log(id, { before, after, unique: new Set(output.data).size })
      assert.ok(after.luma < before.luma && after.chroma < before.chroma)
      assert.ok(new Set(output.data).size > 1200)
    } finally {
      await runtime.clear()
    }
  })
}

test('region and full-frame noise share tensor phase, MAD level and every post-filtered RGB16 interior code', async () => {
  const input = frame(909, 451)
  const rect = { x: 561, y: 132, w: 348, h: 319 }
  for (const compact of [true, false]) {
    const run = async (packet: import('../../src/platform/modelTypes.ts').NoisePacket16) => {
      assert.equal(validRequest({ ...packet, strength: 65, variant: 'drunet', task: 'denoise', gpu: false }, compact), true)
      const { rgb16 } = await denoise({
        ...packet, model: 'drunet', strength: 65, compact,
        run: (source: Float32Array, w: number, h: number) => {
          const n = w * h * 3
          const target = new Float32Array(n)
          for (let i = 0; i < n; i++) target[i] = source[i] * 0.67 + source[n-i-1] * 0.3 + source[n] * 0.03
          return target
        },
      })
      return rgb16
    }
    const full = developPrecision(await streamNoise16(input, 'drunet', compact, run), detail)
    const local = developPrecision(await streamNoise16(input, 'drunet', compact, run, rect), detail)
    for (let y = 64; y < rect.h; y++) {
      const row = 3 * ((rect.y + y) * input.width + rect.x)
      const start = 3 * y * rect.w
      assert.deepEqual(local.data.subarray(start + 3 * 64, start + 3 * rect.w),
        full.data.subarray(row + 3 * 64, row + 3 * rect.w))
    }
  }
})

test('a graded RGB16 preview reuses the real source and model result until denoise settings change', async () => {
  const { port1, port2 } = new MessageChannel()
  let count = 0
  port1.onmessage = ({ data }) => {
    count++
    port1.postMessage(data.rgb16, [data.rgb16.buffer])
  }
  try {
    const prepare = previewNoise()
    const original = frame(213, 101)
    const link = { port: port2, compact: true }
    const edit = { ...blank(), develop: { ...developDefaults, neural: 52 } }
    const ready = await prepare(original, edit, false, false, link)
    assert.equal(ready.edit.develop?.neural, 0)
    assert.deepEqual(ready.input, original)
    const adjusted = { ...edit, values: { ...edit.values, exposure: 0.55, temp: -15 } }
    const result = await prepare(original, adjusted, false, false, link)
    assert.equal(ready.input.data, result.input.data)
    assert.equal(result.edit.values.exposure, 0.55)
    assert.equal((await prepare(original, adjusted, false, true, link)).input, ready.input)
    assert.equal(count, 1)
    await prepare(original, { ...edit, develop: { ...edit.develop, neural: 80 } }, false, false, link)
    await prepare(original, { ...edit, develop: { ...edit.develop, neural: 80, model: 'drunet' } }, false, false, link)
    assert.equal(count, 3)
  } finally {
    port1.close()
    port2.close()
  }
})

test('切图只交接已完成的未调色降噪，调色复用而强度、设备与模型变化重算', async () => {
  const { port1, port2 } = new MessageChannel()
  let calls = 0
  port1.onmessage = ({ data }) => {
    calls++
    data.rgb16.fill(calls * 1000)
    port1.postMessage(data.rgb16, [data.rgb16.buffer])
  }
  try {
    const link = { port: port2, compact: true, adapter: 'gpu-a' }
    const source = frame(120, 96)
    const edit = { ...blank(), develop: { ...developDefaults, neural: 45, amount: 11 } }
    const prepare = previewNoise()
    await prepare(source, edit, true, false, link)
    await prepare(source, { ...edit, develop: { ...edit.develop, neural: 61 } }, true, true, link)
    const saved = prepare.denoised()!
    assert.equal(saved.input.data[0], 1000)
    const data = structuredClone(saved, { transfer: [saved.input.data.buffer] })
    assert.equal(saved.input.data.byteLength, 0)
    const resume = previewNoise(data)
    const next = { ...edit, values: { ...edit.values, exposure: 1.11, contrast: 3, shadows: -38 } }
    await resume(source, next, true, false, link)
    assert.equal(calls, 2)
    await resume(source, next, true, false, { ...link, adapter: 'gpu-b' })
    assert.equal(calls, 3)
    await resume(source, { ...edit, develop: { ...edit.develop, neural: 43 } }, true, false, link)
    await resume(source, { ...edit, develop: { ...edit.develop, model: 'drunet' } }, true, false, link)
    assert.equal(calls, 5)
    await resume(source, blank(), true, false)
    assert.equal(resume.denoised(), undefined)
  } finally {
    port1.close()
    port2.close()
  }
})

test('highlights and protected RAW profile are applied once after classic denoise', async () => {
  const { renderCpu } = await import('../../src/engine/precision/cpu.ts')
  const edit = { ...blank(), develop: { ...developDefaults, recover: true as const,
    profile: { kind: 'balanced' as const, amount: 64 } } }
  edit.values.exposure = -0.38
  edit.values.temp = 7
  const adjusted = { ...edit, develop: { ...edit.develop, luminance: 60, colorNoise: 75, blotches: 42 } }
  for (const scale of [1, 2] as const) {
    const source = { ...frame(41, 37), scale, protect: true }
    for (const code of [174, 25873, 61201, 65535]) {
      source.data.fill(code)
      assert.deepEqual(renderCpu(source, edit, 0).data, renderCpu(source, adjusted, 0).data)
    }
  }
})

test('committed AI and classic A/B/A reuse exact passes, distinguish size and trim without losing active AI', async () => {
  const { port1, port2 } = new MessageChannel()
  let calls = 0
  port1.onmessage = ({ data }) => {
    calls++
    port1.postMessage(data.rgb16, [data.rgb16.buffer])
  }
  try {
    const input = frame(80, 56)
    const prepare = previewNoise()
    const link = { port: port2, compact: true }
    const run = (neural: number, src = input, draft = false) => prepare(src,
      { ...blank(), develop: { ...developDefaults, neural, texture: 25 } }, true, draft, link)
    prepare.resize(input.data.byteLength * 3)
    const first = await run(41)
    await run(65)
    const selected = prepare.denoised()
    assert.equal((await run(41, input, true)).input, first.input)
    assert.equal(prepare.denoised(), selected)
    assert.equal(calls, 2)
    assert.equal((await run(41)).input, first.input)
    assert.equal(calls, 2)
    assert.ok(prepare.bytes() <= 3 * input.data.byteLength)
    prepare.resize(0)
    assert.equal(prepare.bytes(), 0)
    await run(41)
    assert.equal(calls, 2)
    await run(65)
    assert.equal(calls, 3)
    assert.equal((await run(65, frame(40, 28), true)).input.width, 40)
    assert.equal(prepare.denoised(), undefined)
    assert.equal((await run(65, frame(60, 42), true)).input.width, 60)
    await run(65, frame(120, 84))
    assert.equal(calls, 6)
  } finally {
    port1.close()
    port2.close()
  }
})
