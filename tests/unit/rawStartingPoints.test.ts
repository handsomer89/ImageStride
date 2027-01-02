import assert from 'node:assert/strict'
import test from 'node:test'
import {
  manualSettings,
  automaticAI,
  detailsAdjusted,
  resetDetails,
  settingsForEditing,
} from '../../src/engine/develop/editing.ts'
import {
  classicFor,
  noiseMeasurement,
  noiseWindows,
  rememberSourceNoise,
} from '../../src/engine/develop/reference.ts'
import { estimateNoise, measuredNoise } from '../../src/engine/develop/meter.ts'
import { developCpu } from '../../src/engine/develop/noise.ts'
import { developDefaults, validDevelop, type DevelopSettings } from '../../src/engine/develop/settings.ts'
import { installImageData } from '../fixtures/imageData.ts'

installImageData()

test('legacy neural edits keep the original model during review, adjustments and save', () => {
  const previous = { ...developDefaults, neural: 55, radius: 1.8 }
  const shown = settingsForEditing(previous, 'drunet')
  assert.equal(shown.model, 'denoise')
  assert.equal(manualSettings({ ...shown, masking: 15 })?.model, 'denoise')
  assert.equal(settingsForEditing({ ...previous, model: 'drunet' }, 'denoise').model, 'drunet')
  assert.equal(settingsForEditing(undefined, 'drunet').model, 'drunet')
  assert.equal(manualSettings(settingsForEditing(undefined, 'drunet')), undefined)
  assert.ok(!('model' in previous))
})

test('resetting detail clears noise and sharpening, preserving texture, clarity and dehaze', () => {
  const defaults = { ...developDefaults, dehaze: -15, texture: 42, clarity: 36 }
  const previous: DevelopSettings = {
    ...defaults,
    amount: 98,
    masking: 67,
    radius: 2,
    sharpenDetail: 77,
    colorSmoothness: 30,
    neural: 51,
    model: 'drunet',
    colorNoise: 42,
    luminance: 44,
  }
  const reset = resetDetails(previous)
  assert.deepEqual(reset, defaults)
  assert.equal(detailsAdjusted(previous), true)
  assert.equal(detailsAdjusted(reset!), false)
  assert.equal(resetDetails({ ...previous, ...developDefaults }), undefined)
  assert.equal(previous.model, 'drunet')
})

test('automatic AI uses camera ISO to set strength and supplemental colour noise reduction', () => {
  const at = (iso?: number) => automaticAI(developDefaults, 'drunet', { iso })
  for (const iso of [undefined, 0, -1, NaN, Infinity, 1599]) {
    assert.deepEqual(at(iso), { ...developDefaults, neural: 60, model: 'drunet' })
  }
  const event = at(1600)
  assert.deepEqual([event.neural, event.colorNoise, event.blotches], [69, 48, 53])
  let previous = event
  for (const iso of [2500, 6400, 12800, 102400]) {
    const next = at(iso)
    assert.ok(validDevelop(next))
    assert.ok(next.neural >= previous.neural && next.colorNoise >= previous.colorNoise)
    previous = next
  }
  assert.deepEqual(at(102400), at(25600))
})

test('reference patches stay inside the frame and bound 2×2 sampling to 82,944 pixels', () => {
  for (const [w, h] of [
    [1, 2],
    [2, 1],
    [3, 4],
    [95, 165],
    [302, 98],
    [6041, 4033],
    [12000, 12000],
  ]) {
    for (const turn of [0, 1, 2, 3])
      for (const mirror of [true, false]) {
        const patches = noiseWindows(w, h, turn, mirror)
        assert.equal(!patches.length, w < 2 || h < 2)
        assert.ok(patches.length <= 9)
        let pixels = 0
        for (const { sx, sy, sw, sh, dx, dy } of patches) {
          assert.ok(sx >= 0 && sy >= 0 && sx + sw <= w && sy + sh <= h)
          assert.ok([dx, dy, sw, sh].every((n) => Number.isInteger(n) && n % 2 === 0))
          pixels += sw * sh
        }
        assert.ok(pixels <= 9 * 96 * 96)
      }
  }
})

test('transparent padding never biases the median, and optional readback failure leaves the photo usable', (t) => {
  const patch = new ImageData(2, 2)
  const framed = new ImageData(16, 12)
  patch.data.set([130, 140, 100, 255, 110, 115, 90, 255, 110, 115, 90, 255, 130, 140, 100, 255])
  framed.data.set(patch.data.subarray(0, 8))
  framed.data.set(patch.data.subarray(8), 16 * 4)
  assert.deepEqual(estimateNoise(framed), estimateNoise(patch))
  assert.ok(estimateNoise(framed).y > 0)
  const target = framed as unknown as HTMLCanvasElement
  const failed = { width: 4000, height: 3000 } as ImageBitmap
  globalThis.document = {
    createElement() {
      throw Error('readback unavailable')
    },
  } as unknown as Document
  t.after(() => Reflect.deleteProperty(globalThis, 'document'))
  assert.doesNotThrow(() => rememberSourceNoise(target, failed))
  globalThis.document = { createElement: fakeCanvas } as unknown as Document
  assert.deepEqual(noiseMeasurement(target), estimateNoise(patch))
  rememberSourceNoise(target, new ImageData(64, 64) as unknown as ImageBitmap)
  assert.deepEqual(noiseMeasurement(target), { y: 0, color: 0 })
})

// A CPU-only readback fixture. A downsample, full-size copy or repeated
// measurement of a cached canvas fails this test rather than passing silently.
function fakeCanvas() {
  return {
    width: 0,
    height: 0,
    getContext() {
      const atlas = new ImageData(this.width, this.height)
      assert.ok(atlas.width * atlas.height <= 9 * 96 * 96)
      return {
        drawImage(
          source: ImageData,
          x: number,
          y: number,
          w: number,
          h: number,
          dx: number,
          dy: number,
          dw: number,
          dh: number,
        ) {
          assert.equal(w, dw)
          assert.equal(h, dh)
          for (let row = 0; row < h; row++) {
            const p = ((y + row) * source.width + x) * 4
            atlas.data.set(source.data.subarray(p, p + w * 4), ((dy + row) * atlas.width + dx) * 4)
          }
        },
        getImageData: () => atlas,
      }
    },
  }
}
function orient(frame: ImageData, turn: number, mirror: boolean) {
  let src = frame
  for (let t = 0; t < turn; t++) {
    const dst = new ImageData(src.height, src.width)
    for (let y = 0; y < src.height; y++)
      for (let x = 0; x < src.width; x++) {
        const i = (y * src.width + x) * 4
        dst.data.set(src.data.subarray(i, i + 4), (x * dst.width + dst.width - y - 1) * 4)
      }
    src = dst
  }
  if (!mirror) return src
  const copy = new ImageData(src.width, src.height)
  for (let y = 0; y < src.height; y++)
    for (let x = 0; x < src.width; x++) {
      const i = (y * src.width + x) * 4
      copy.data.set(src.data.subarray(i, i + 4), (y * src.width + src.width - x - 1) * 4)
    }
  return copy
}

test('scaled preview and native 100% review use identical per-decode measurements in every orientation', (t) => {
  let draws = 0
  globalThis.document = {
    createElement() {
      draws++
      return fakeCanvas()
    },
  } as unknown as Document
  t.after(() => Reflect.deleteProperty(globalThis, 'document'))
  const image = new ImageData(347, 231)
  let seed = 95
  for (let i = 0; i < image.data.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      seed = Math.imul(seed, 1664525) + 1013904223
      image.data[i + c] = 90 + (seed >>> 27)
    }
    image.data[i + 3] = 255
  }
  const settings = { ...developDefaults, neural: 60, clarity: -10 }
  for (const turn of [0, 1, 2, 3])
    for (const mirror of [true, false]) {
      const preview = new ImageData(33, 41) as unknown as HTMLCanvasElement
      const full = orient(image, turn, mirror) as unknown as HTMLCanvasElement
      const count = draws
      rememberSourceNoise(preview, image as unknown as ImageBitmap, turn, mirror)
      rememberSourceNoise(full, image as unknown as ImageBitmap, turn, mirror)
      assert.equal(draws, count + 1)
      const native = noiseMeasurement(full)
      assert.ok(native.y > 1 && native.color > 1)
      assert.deepEqual(noiseMeasurement(preview), native)
      assert.equal(noiseMeasurement(full), native)
      assert.deepEqual(classicFor(preview, settings, 2500), classicFor(full, settings, 2500))
      assert.deepEqual(
        classicFor(preview, settings, 2500),
        measuredNoise(native, { ...settings, neural: 0 }, 2500),
      )
      assert.equal(draws, count + 2)
    }
  const current = { ...settings, colorNoise: 12 }
  assert.deepEqual(classicFor({} as HTMLCanvasElement, current, 100), { ...current, neural: 0 })
})

test('high-ISO RGB pass suppresses both noise types and retains the amplitude of fine weave', () => {
  const width = 384,
    height = 256
  const clean = new ImageData(width, height)
  const input = new ImageData(width, height)
  let seed = 43
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + 1) / 4294967297
  const normal = () => Math.sqrt(-2 * Math.log(random())) * Math.cos(2 * Math.PI * random())
  const red = Float32Array.from({ length: (width * height) / 4 }, normal)
  const blue = Float32Array.from({ length: (width * height) / 4 }, normal)
  const patches = [
    [46, 37, 31],
    [179, 125, 107],
    [211, 203, 194],
  ]
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const j = (y >> 1) * (width >> 1) + (x >> 1)
      const base = patches[x >> 7]
      const weave = y < 128 ? 0 : 5 * (x % 2 ? -1 : 1) + 4 * Math.sin((x * Math.PI) / 3)
      const l = 7 * normal(),
        r = 5 * normal() + 7 * red[j],
        b = 5 * normal() + 7 * blue[j]
      const error = [l + r, l - (0.299 * r + 0.114 * b) / 0.587, l + b]
      for (let c = 0; c < 3; c++) {
        clean.data[i + c] = base[c] + weave
        input.data[i + c] = base[c] + weave + error[c]
      }
      clean.data[i + 3] = input.data[i + 3] = 255
    }
  const lum = (d: Uint8ClampedArray, i: number) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]
  function measure(image: ImageData) {
    let luma = 0,
      chroma = 0,
      n = 0,
      signal = 0,
      energy = 0
    for (let y = 8; y < height - 8; y++)
      for (let x = 10; x < width - 10; x++) {
        if ((x + 9) % 128 < 18) continue
        const i = (y * width + x) * 4
        const dy = lum(image.data, i) - lum(clean.data, i)
        if (y < 119) {
          luma += dy ** 2
          for (const c of [0, 2]) chroma += (image.data[i + c] - clean.data[i + c] - dy) ** 2
          n++
        }
        if (y > 137) {
          const pattern = lum(clean.data, i) - lum(clean.data, (x >> 7) * 128 * 4)
          signal += pattern * (dy + pattern)
          energy += pattern * pattern
        }
      }
    return { y: Math.sqrt(luma / n), color: Math.sqrt(chroma / (2 * n)), detail: signal / energy }
  }
  assert.equal(developCpu(input, developDefaults), input)
  const raw = measure(input)
  // Exercise the same manual RGB sliders on any decoded photograph.
  const standard = measure(developCpu(input, { ...developDefaults, amount: 40, colorNoise: 25 }))
  const result = measure(developCpu(input, {
    ...developDefaults, luminance: 30, luminanceDetail: 60, luminanceContrast: 12,
    colorNoise: 45, blotches: 48, colorDetail: 48, colorSmoothness: 60,
    amount: 28, sharpenDetail: 22, masking: 58,
  }))
  assert.ok(result.y < raw.y * 0.85 && result.y < standard.y)
  assert.ok(result.color < raw.color * 0.56 && result.color < standard.color)
  assert.ok(result.detail > 0.84 && result.detail < 1.1)
})
