import assert from 'node:assert/strict'
import test from 'node:test'
import { microInto, noiseInto } from '../../src/engine/develop/noise.ts'
import { developDefaults as defaults } from '../../src/engine/develop/settings.ts'
import { detailTile } from '../../src/engine/precision/detailSimd.ts'
import { detailEdge, detailWasm } from '../../src/engine/precision/detailSimd.generated.ts'
import { developPrecision } from '../../src/engine/precision/noise.ts'

const classic = { ...defaults, luminance: 60, colorNoise: 70, colorSmoothness: 100, luminanceContrast: 51 }
const micro = { ...defaults, amount: 150, radius: 2.6, masking: 45, texture: -42, clarity: 81, dehaze: -33 }
const recipe = { ...classic, amount: 25, masking: 45, blotches: 50 }
const codes = (i: number) => i % 13 ? i % 29 ? Math.imul(i, 1664525) >>> 16 : 65535 : 0

test('SIMD keeps the exact float stores, including odd tails, corners and one-pixel rows', () => {
  assert.equal(detailTile(512, 511, true).run, undefined)
  assert.equal(detailTile(detailEdge + 1, 512, true).run, undefined)
  const m = new WebAssembly.Module(Buffer.from(detailWasm, 'base64'))
  assert.deepEqual(WebAssembly.Module.imports(m), [])
  const { a, b, run } = detailTile(detailEdge, detailEdge, true)
  assert.ok(run)
  assert.equal(a.buffer, b.buffer)
  assert.equal(a.byteOffset + a.byteLength, b.byteOffset)
  assert.equal(run('noise', detailEdge + 1, 1, classic), false)
  assert.equal(run('micro', 1, detailEdge + 1, micro), false)
  assert.equal(run('micro', 1, 1, { ...micro, brightDetail: 40 }), false)
  for (const [width, height] of [[1,1], [1,45], [detailEdge,1], [detailEdge-1,39], [17,detailEdge]]) {
    const n = width * height * 4
    const data = Float32Array.from({ length: n }, (_, i) => i % 4 === 3 ? 255 : codes(i) / 257)
    const src = { width, height, data }
    const dst = { width, height, data: new Float32Array(n) }
    for (const [stage, settings] of [
      ['noise', classic], ['noise', { ...classic, colorNoise: 0 }],
      ['noise', { ...classic, luminance: 0, colorSmoothness: 0 }],
      ['micro', micro], ['micro', { ...defaults, amount: 95, radius: 0.5 }],
      ['micro', { ...defaults, texture: 100 }], ['micro', { ...defaults, clarity: -100 }],
    ] as const) {
      const reverse = stage === 'micro'
      const [input, output] = reverse ? [b,a] : [a,b]
      input.set(data)
      output.fill(-999, 0, n + 4)
      if (reverse) microInto(src, dst, settings)
      else noiseInto(src, dst, settings)
      assert.ok(run(stage, width, height, settings, reverse))
      assert.deepEqual(output.subarray(0, n), dst.data)
      assert.deepEqual(input.subarray(0, n), data)
      assert.ok(output.subarray(n, n + 4).every(v => v === -999))
    }
  }
})

test('RGB16 tile seams and blotches agree with scalar development for sRGB and protected RAW', () => {
  const width = 577, height = 515
  const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => codes(i))
  const before = data.slice()
  for (const source of [{ scale: 1, transfer: 'srgb' }, { scale: 2, protect: true }] as const) {
    const input = { ...source, width, height, data }
    // Small tiles always take the TS path.
    assert.deepEqual(developPrecision(input, recipe), developPrecision(input, recipe, 127))
    assert.deepEqual(data, before)
  }
})

test('an unavailable module or a trap after partial writes falls back to the same TS stage', async t => {
  const width = 512, height = 512
  const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => codes(i))
  const input = { width, height, scale: 1 as const, data }
  const v = { ...classic, amount: 95 }
  const expected = developPrecision(input, v, 127)
  const run = (tile: ReturnType<typeof detailTile>) => {
    assert.deepEqual(developPrecision({ ...input, data: data.slice() }, v, width, { tile }), expected)
  }
  const isolated = (name: string) => import(new URL('../../src/engine/precision/detailSimd.ts?' + name, import.meta.url).href)
  const blocked = await isolated('blocked')
  const mock = t.mock.method(WebAssembly, 'Module', function () { throw new WebAssembly.CompileError() })
  const cpu = blocked.detailTile(width, height, true)
  mock.mock.restore()
  assert.equal(cpu.run, undefined)
  run(cpu)

  const trapped = await isolated('trapped')
  const Instance = WebAssembly.Instance
  let calls = 0
  t.mock.method(WebAssembly, 'Instance', function (m: WebAssembly.Module) {
    const e = new Instance(m).exports
    return { exports: { ...e, micro() {
      calls++
      // With no intermediate blotches, micro reads B and writes A.
      new Float32Array(e.memory.buffer, e.buffer(), 400).fill(255)
      throw new WebAssembly.RuntimeError()
    } } }
  })
  const tile = trapped.detailTile(width, height, true)
  run(tile)
  run(tile)
  assert.equal(calls, 1)
})
