import assert from 'node:assert/strict'
import test from 'node:test'
import { blank } from '../../src/core/model.ts'
import { renderPrecision } from '../../src/engine/precision/pipeline.ts'
import { makeProxy, readProxy } from '../../src/engine/precision/proxy.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'

const formats = [
  { scale: 1 }, { scale: 1, protect: true }, { scale: 2 }, { scale: 1, transfer: 'srgb' },
] as const

function gray(codes: number[]): LinearSurface {
  return { width: codes.length, height: 1, scale: 1, data: Uint16Array.from(codes.flatMap(v => [v, v, v])) }
}

function toSrgb(v: number) {
  return Math.round(65535 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055))
}

test('Half proxy preserves all 65,536 levels per channel and RAW/PNG metadata at 8 bytes per pixel', () => {
  // An odd stride visits every possible code on each independent channel.
  const data = Uint16Array.from({ length: 256 * 256 * 3 }, (_, i) => 541 * i + 11)
  for (const format of formats) {
    const input: LinearSurface = { width: 256, height: 256, data, ...format }
    const proxy = makeProxy(input, 512)
    assert.equal(proxy.half.byteLength + proxy.residual.byteLength, 8 * 256 * 256)
    assert.equal(proxy.residual.some(v => v & 0x8000), false)
    const copy = readProxy(structuredClone(proxy))
    for (const field of ['width', 'height', 'scale', 'transfer', 'protect'] as const)
      assert.equal(copy[field], input[field])
    assert.deepEqual(copy.data, data)
    copy.data.fill(0)
    assert.deepEqual(readProxy(proxy).data, data)
    assert.equal(data[0], 11)
  }
})

test('Linear binary16 planes include subnormals, exact unity and highlight headroom', () => {
  const ramp = gray([0, 1, 2, 3, 32768, 65534, 65535])
  const red = (input: LinearSurface) => [...makeProxy(input, 7).half.filter((_, i) => i % 3 === 0)]
  assert.deepEqual(red(ramp), [0, 0x100, 0x200, 0x300, 0x3800, 0x3bff, 0x3c00])
  assert.deepEqual(red({ ...ramp, scale: 2 }), [0, 0x200, 0x400, 0x600, 0x3c00, 0x3fff, 0x4000])
  assert.deepEqual(red({ ...gray([0, 1, 65535]), transfer: 'srgb' }), [0, 19, 0x3c00])
})

test('Linear-light reduction handles exact ties, fractional footprints and one-pixel edges', () => {
  const bw = gray([0, 65535])
  assert.deepEqual(readProxy(makeProxy(bw, 1)).data, gray([32768]).data)
  assert.deepEqual(readProxy(makeProxy({ ...bw, transfer: 'srgb' }, 1)).data, gray([48192]).data)
  assert.deepEqual(readProxy(makeProxy(gray([0, 65535, 0]), 2)).data, gray([21845, 21845]).data)
  const strip = { width: 1, height: 65535, scale: 1 as const, data: new Uint16Array(65535 * 3).fill(1) }
  assert.deepEqual(readProxy(makeProxy({ ...strip, transfer: 'srgb' }, 1)).data, gray([1]).data)
})

test('Odd-aspect RGB reductions agree with a fractional area reference through every edge', () => {
  for (const [width, height] of [[17, 11], [11, 17]]) {
    const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => i * 9973)
    for (const format of formats) {
      const input: LinearSurface = { width, height, data, ...format }
      const out = readProxy(makeProxy(input, 7))
      assert.deepEqual([out.width, out.height], width > height ? [7, 5] : [5, 7])
      const dx = width / out.width, dy = height / out.height
      for (let y = 0; y < out.height; y++) {
        for (let x = 0; x < out.width; x++) {
          const sum = [0, 0, 0]
          for (let j = 0; j < height; j++) {
            const h = Math.max(0, Math.min(j + 1, (y + 1) * dy) - Math.max(j, y * dy))
            for (let i = 0; i < width; i++) {
              const w = Math.max(0, Math.min(i + 1, (x + 1) * dx) - Math.max(i, x * dx))
              for (let c = 0; c < 3; c++) {
                const v = data[3 * (j * width + i) + c] / 65535
                const light = !input.transfer ? v : v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
                sum[c] += light * w * h
              }
            }
          }
          for (let c = 0; c < 3; c++) {
            const value = sum[c] / (dx * dy)
            const reference = input.transfer ? toSrgb(value) : Math.round(value * 65535)
            assert.ok(Math.abs(out.data[3 * (y * out.width + x) + c] - reference) <= 1)
          }
        }
      }
    }
  }
})

test('Renderer applies EV and shoulder only after reconstructing the linear RAW proxy', async () => {
  const ramp = [0, 1, 2, 19, 32768, 45000, 65535]
  const edit = blank()
  edit.softExposure = false
  edit.values.exposure = -1
  for (const format of [{ scale: 1, protect: true }, { scale: 2 }] as const) {
    const input = { ...gray(ramp.flatMap(v => [v, v])), ...format }
    const decoded = readProxy(makeProxy(input, ramp.length))
    assert.deepEqual(decoded.data, gray(ramp).data)
    const { image } = await renderPrecision(decoded, edit, 0, false)
    for (const [x, sample] of ramp.entries()) {
      const linear = sample * format.scale / 65535 / 2
      const expected = toSrgb(linear <= 0.48 ? linear : 1 - 0.52 * Math.exp((0.48 - linear) / 0.52))
      assert.ok(Math.abs(image.data[3 * x] - expected) <= 1)
    }
  }
})

test('Invalid dimensions, formats, corrupted half values and residuals are rejected', () => {
  const input = gray([0, 65535])
  for (const edge of [0, -1, 1.5, 65536, Infinity, NaN]) assert.throws(() => makeProxy(input, edge))
  assert.throws(() => makeProxy({ ...input, transfer: 'srgb', protect: true }, 1))
  assert.throws(() => makeProxy({ ...input, width: 3 }, 1))
  const proxy = makeProxy(input, 2)
  assert.throws(() => readProxy({ ...proxy, half: proxy.half.subarray(1) }))
  assert.throws(() => readProxy({ ...proxy, residual: proxy.residual.subarray(1) }))
  for (const word of [1, 0x8000]) assert.throws(() => readProxy({ ...proxy, residual: Uint16Array.of(word, 0) }))
  for (const bits of [0x7c00, 0xfe00, 0x4000]) {
    proxy.half[0] = bits
    assert.throws(() => readProxy(proxy))
  }
})
