// CPU only. Synthetic pixels, no decoding, encoding, UI, GPU or disk I/O.
// Run with Node 24: node --experimental-strip-types tests/desktop/precision-bench.mjs
import assert from 'node:assert/strict'
import { blank } from '../../src/core/model.ts'
import { processImage } from '../../src/engine/imaging.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'

class Raster {
  constructor(width, height) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
  }
}
Object.assign(globalThis, { ImageData: Raster })
const width = 1920, height = 1080
const ordinary = new Raster(width, height)
const rgb = () => new Uint16Array(width * height * 3)
const srgb = { width, height, data: rgb(), scale: 1, transfer: 'srgb' }
const linear = { width, height, data: rgb(), scale: 1 }
for (let i = 0; i < width * height; i++) {
  for (let c = 0; c < 3; c++) {
    const v = (13 * i + 37 * c) % 256
    ordinary.data[i * 4 + c] = v
    srgb.data[i * 3 + c] = v * 257
    const x = v / 255
    linear.data[i * 3 + c] = Math.round(65535 * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
  }
  ordinary.data[i * 4 + 3] = 255
}
const edit = blank()
edit.softExposure = true
Object.assign(edit.values, { exposure: 0.35, temp: 12, tint: -5, contrast: 10, shadows: 14, saturation: 7 })
const cases = {
  srgb8: () => processImage(ordinary, edit.values, [], true),
  srgb16: () => renderCpu(srgb, edit, 0),
  linear16: () => renderCpu(linear, edit, 0),
  protected16: () => renderCpu({ ...linear, protect: true }, edit, 0),
}
const samples = {}
for (let i = 0; i <= 5; i++) {
  for (const [name, run] of Object.entries(cases)) {
    const start = performance.now()
    const result = run()
    const elapsed = performance.now() - start
    assert.ok(result.data[100])
    if (i) (samples[name] ??= []).push(Math.round(elapsed))
  }
}
for (const [name, ms] of Object.entries(samples)) console.log(name, ms, 'median', ms.toSorted((a, b) => a - b)[2], 'ms')
