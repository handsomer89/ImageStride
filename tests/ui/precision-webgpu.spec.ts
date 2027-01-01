import { expect, test } from '@playwright/test'
import { build } from 'vite'
import type { LocalAdjust } from '../../src/engine/localAdjust'
import type { LinearSurface } from '../../src/engine/precision/surface'

declare global {
  interface Window {
    precisionTest: typeof import('../../src/engine/precision/webgpu') &
      typeof import('../../src/engine/precision/cpu') & typeof import('../../src/core/model') &
      typeof import('../../src/engine/lut') & typeof import('../../src/engine/localAdjust')
  }
}

// Only the explicit software test enables SwiftShader. Never pass these
// Chromium flags to the editor or count this as a hardware benchmark.
const software = process.env.IMAGESTRIDE_WEBGPU_SOFTWARE === '1'
test.use({
  launchOptions: {
    executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM,
    args: software ? ['--enable-unsafe-webgpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [],
  },
})

let script: string
test.beforeAll(async () => {
  const result = await build({
    configFile: false,
    logLevel: 'error',
    plugins: [{
      name: 'precision-test',
      resolveId(id) { if (id.endsWith('precision-test')) return '/src/precision-test.ts' },
      load(id) {
        if (id === '/src/precision-test.ts') return `
          export { renderWebGpu, createGpuSession } from '/src/engine/precision/webgpu.ts'
          export { prepareGrade, renderCpu } from '/src/engine/precision/cpu.ts'
          export { blank } from '/src/core/model.ts'
          export { parseCube } from '/src/engine/lut.ts'
          export { localDefaults } from '/src/engine/localAdjust.ts'
        `
      },
    }],
    build: { write: false, target: 'es2022', lib: { entry: 'precision-test', formats: ['iife'], name: 'precisionTest' } },
  })
  if (!Array.isArray(result)) throw Error('WebGPU test entry failed')
  script = result[0].output[0].code
})

test.beforeEach(async ({ page }) => {
  const url = 'https://precision.invalid/'
  await page.route(url, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto(url)
  await page.addScriptTag({ content: script })
  const adapter = await page.evaluate(async () => {
    const info = (await navigator.gpu?.requestAdapter())?.info
    return info && { vendor: info.vendor, arch: info.architecture, software: info.isFallbackAdapter }
  })
  console.log('WebGPU', adapter)
  if (!software && !process.env.IMAGESTRIDE_REQUIRE_GPU)
    test.skip(!adapter || adapter.software, 'Hardware WebGPU unavailable')
  expect(adapter).toBeTruthy()
  if (software) expect(adapter?.software).toBe(true)
})

test('WebGPU · RGB16, RAW shoulder, sRGB, odd rows, tiled rotation, fractional crop and area resize', async ({ page }) => {
  const report = await page.evaluate(async (allowSoftware) => {
    const { renderWebGpu, renderCpu, blank } = window.precisionTest
    const render = async (input: LinearSurface, edit = blank(), edge = 0) => {
      const result = await renderWebGpu(input, edit, edge, { allowSoftware })
      if ('reason' in result) throw Error('WebGPU fallback: ' + result.reason)
      return result.image
    }
    const ramp: LinearSurface = {
      width: 256, height: 256, scale: 1, transfer: 'srgb',
      data: Uint16Array.from({ length: 65536 * 3 }, (_, i) => i),
    }
    if (allowSoftware) {
      const auto = await renderWebGpu(ramp, blank(), 0)
      if (!('reason' in auto) || auto.reason !== 'software') throw Error('Unexpected automatic software GPU')
    }
    const identity = await render(ramp)
    if (!identity.data.every((v, i) => v === ramp.data[i])) throw Error('Lost a 16-bit code')
    const width = 3333, height = 37
    const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => i * 12143 + (i % 3) * 45)
    const differences = []
    for (let rotation = 0; rotation < 4; rotation++) {
      const source: LinearSurface = {
        width, height, data, scale: rotation === 1 ? 2 : 1, protect: rotation === 3,
        transfer: rotation === 2 ? 'srgb' : undefined,
      }
      const edit = blank()
      edit.mirror = rotation > 1
      edit.rotation = rotation
      edit.softExposure = rotation >= 2
      edit.values.exposure = rotation === 3 ? .42 : -.64
      edit.values.tint = 11
      edit.values.temp = -13
      if (rotation) {
        Object.assign(edit.values, {
          contrast: -8, shadows: 16, highlights: -21, whites: -4, blacks: 8,
          vibrance: 19, saturation: -13, vignette: 41,
        })
        edit.curves = {
          rgb: [[0, 0], [91, 110], [242, 240], [255, 252]],
          green: [[0, 2], [128, 123], [255, 254]],
        }
      }
      if (rotation === 3) {
        const lut = window.precisionTest.parseCube([
          'DOMAIN_MIN .02 0 -.1', 'DOMAIN_MAX .93 .81 1', 'LUT_3D_SIZE 2',
          '-.3 0 0', '0 0 1', '1 0 0', '1 0 1', '0 1 0', '0 1 1', '1 1 0', '1.3 1 1',
        ].join('\n'))
        edit.lut = { ...lut, strength: 64 }
      }
      if (rotation) edit.crop = { x: .103, y: .037, w: .8535, h: .8517 }
      const edge = rotation === 0 ? 0 : 1071
      if (rotation === 0) {
        delete edit.softExposure
        // Simulate an old project before the vibrance/vignette controls.
        Reflect.deleteProperty(edit.values, 'vibrance')
        Reflect.deleteProperty(edit.values, 'vignette')
      }
      const cpu = renderCpu(source, edit, edge)
      const gpu = await render(source, edit, edge)
      if (cpu.width !== gpu.width || cpu.height !== gpu.height) throw Error('Different geometry')
      let max = 0
      for (let i = 0; i < cpu.data.length; i++)
        max = Math.max(max, Math.abs(cpu.data[i] - gpu.data[i]))
      differences.push(max)
      if (rotation === 3) {
        const again = await render(source, edit, edge)
        if (!again.data.every((v, i) => v === gpu.data[i])) throw Error('Non-deterministic GPU result')
      }
    }
    return differences
  }, software)
  console.log('Max RGB16 code difference by quarter-turn', report)
  expect(Math.max(...report)).toBeLessThanOrEqual(2)
})

test('WebGPU · a rejected error scope closes the unpublished display bitmap', async ({ page }) => {
  test.skip(software, 'Direct display requires a hardware adapter')
  const report = await page.evaluate(async () => {
    const { createGpuSession, blank } = window.precisionTest
    const input: LinearSurface = { width: 32, height: 32, scale: 1, data: new Uint16Array(32 * 32 * 3) }
    const session = createGpuSession(input)
    const edit = blank()
    const pop = GPUDevice.prototype.popErrorScope
    const transfer = OffscreenCanvas.prototype.transferToImageBitmap
    let bitmap: ImageBitmap | undefined
    try {
      const initial = await session.run(input, edit, 0, false)
      if ('reason' in initial) throw Error(initial.reason)
      session.prepareDisplay()
      for (let i = 0; !session.displayReady() && i < 200; i++)
        await new Promise(done => setTimeout(done, 10))
      if (!session.displayReady()) throw Error('Direct display unavailable')
      OffscreenCanvas.prototype.transferToImageBitmap = function () {
        return bitmap = transfer.call(this)
      }
      GPUDevice.prototype.popErrorScope = async function () {
        await pop.call(this)
        throw Error('Simulated device loss')
      }
      const result = await session.run(input, edit, 0, false, true)
      return { reason: 'reason' in result ? result.reason : null, width: bitmap?.width }
    } finally {
      GPUDevice.prototype.popErrorScope = pop
      OffscreenCanvas.prototype.transferToImageBitmap = transfer
      session.dispose()
    }
  })
  expect(report).toEqual({ reason: 'device', width: 0 })
})

test('WebGPU · brightening stays continuous at both warm-colour limits without a blur pass', async ({ page }) => {
  const result = await page.evaluate(async allowSoftware => {
    const { blank, renderCpu, renderWebGpu } = window.precisionTest
    const edit = blank()
    edit.values.brighten = 100
    // Adjacent RGB16 codes straddle the upper red and yellow limits.
    const data = new Uint16Array([
      53970, 24417, 25786, 53970, 24418, 25786,
      51400, 46260, 18987, 51400, 46260, 18988,
      42000, 33000, 28000,
    ])
    const input: LinearSurface = { width: 5, height: 1, scale: 1, transfer: 'srgb', data }
    const gpu = await renderWebGpu(input, edit, 0, { allowSoftware })
    if ('reason' in gpu) throw Error('WebGPU fallback: ' + gpu.reason)
    const cpu = renderCpu(input, edit, 0).data
    return {
      agree: cpu.every((v, i) => Math.abs(v - gpu.image.data[i]) <= 2),
      jump: Math.max(Math.abs(cpu[0] - cpu[3]), Math.abs(cpu[6] - cpu[9])),
      lift: cpu[12] - data[12],
    }
  }, software)
  expect(result.agree).toBe(true)
  expect(result.jump).toBeLessThanOrEqual(2)
  expect(result.lift).toBeGreaterThan(257)
})

test('WebGPU · local colour, near-boundary pixels, inverted masks and global tile coordinates', async ({ page }) => {
  const errors = await page.evaluate(async allowSoftware => {
    const { blank, localDefaults, parseCube, renderCpu, renderWebGpu } = window.precisionTest
    const width = 3403, height = 67
    const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => i * 12791 + 43)
    const source: LinearSurface = { width, height, data, scale: 1, transfer: 'srgb' }
    const compare = async (input: LinearSurface, local: Partial<LocalAdjust>, rotation = 0, edge = 0) => {
      const edit = blank()
      edit.rotation = rotation
      edit.mirror = !!rotation
      if (input.domain) edit.values.vignette = 34
      edit.local = { ...localDefaults, exposure: 1.21, temp: -28, saturation: 35, ...local }
      if (edge) {
        edit.crop = { x: .031, y: .021, w: .83, h: .971 }
        edit.values.temp = 7
        edit.curves = { red: [[0, 1], [134, 120], [255, 251]] }
        edit.lut = parseCube('LUT_3D_SIZE 2\n0 0 0\n0 0 1\n0 1 0\n0 1 1\n1 0 0\n1 0 1\n1 1 0\n1 1 1')
      }
      const expected = renderCpu(input, edit, edge)
      const plain = renderCpu(input, { ...edit, local: undefined }, edge)
      if (!plain.data.some((v, i) => Math.abs(v-expected.data[i]) > 256))
        throw Error('Fixture must exercise the mask')
      const gpu = await renderWebGpu(input, edit, edge, { allowSoftware })
      if ('reason' in gpu) throw Error('WebGPU fallback: ' + gpu.reason)
      let max = 0
      const output = gpu.image.data
      if (output.length !== expected.data.length) throw Error('Local adjustment changed output size')
      for (let i = 0; i < output.length; i++) max = Math.max(max, Math.abs(output[i]-expected.data[i]))
      return max
    }
    const raw: LinearSurface = { width, height, data, scale: 1, protect: true }
    // A 1% ramp straddles the x=1534 seam. Rotation swaps the long axis,
    // and the second ellipse crosses a y seam in a fractional crop.
    const deltas = [
      await compare({ ...source, domain: { x: 131, y: 46, width: 3900, height: 184 } },
        { kind: 'radial', x: 45, rx: 9, ry: 32, angle: 45, feather: 15 }),
      await compare(source, { kind: 'linear', x: 45, angle: 27, feather: 1 }),
      await compare(source, { kind: 'linear', angle: -90, invert: true, feather: 68 }, 3, 1911),
      await compare(source, { kind: 'radial', x: 45, rx: 5, ry: 5, angle: 89, feather: 1 }),
      await compare(raw, { kind: 'radial', y: 47, rx: 61, ry: 4, angle: -33, invert: true }, 1, 1911),
      await compare(raw, { kind: 'luminance', low: 39, high: 59, invert: true }, 2, 2203),
    ]
    // Test every adjacent sRGB16 code through both sides of the narrowest
    // feather, including exact 40% and 60% levels.
    const ramp: LinearSurface = {
      width: 256, height: 256, scale: 1, transfer: 'srgb',
      data: Uint16Array.from({ length: 65536 * 3 }, (_, i) => Math.floor(i / 3)),
    }
    deltas.push(await compare(ramp, { kind: 'luminance', low: 40, high: 60, feather: 1 }))
    return deltas
  }, software)
  console.log('Max RGB16 differences by local mask', errors)
  expect(Math.max(...errors)).toBeLessThanOrEqual(2)
})

test('WebGPU · Luma on RGB16 ramps and saturated colors, stacked curves, Cube and tile edges', async ({ page }) => {
  const errors = await page.evaluate(async allowSoftware => {
    const { createGpuSession, blank, renderWebGpu, renderCpu, parseCube } = window.precisionTest
    const session = createGpuSession()
    const edit = blank()
    const diff: Record<string, number> = {}
    async function compare(name: string, input: LinearSurface, edge = 0) {
      const result = await renderWebGpu(input, edit, edge, { session, allowSoftware })
      if ('reason' in result) throw Error('WebGPU fallback: ' + result.reason)
      const gpu = result.image.data
      const cpu = renderCpu(input, edit, edge).data
      if (gpu.length !== cpu.length) throw Error('Different geometry')
      let max = 0
      for (let i = 0; i < gpu.length; i++) max = Math.max(max, Math.abs(cpu[i] - gpu[i]))
      diff[name] = max
      return gpu
    }
    try {
      const gray: LinearSurface = {
        width: 256, height: 256, scale: 1, transfer: 'srgb',
        data: Uint16Array.from({ length: 65536 * 3 }, (_, i) => Math.floor(i / 3)),
      }
      const width = 3101, height = 43
      const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => i * 12713 + (i % 7) * 1319)
      // All corners of the gamut, the sRGB toe and near-neutral highlights.
      const colors = [0, 1, 17, 2649, 2650, 2651, 7001, 15000, 32767, 47000, 64000, 65534, 65535]
      let i = 0
      for (const r of colors) for (const g of colors) for (const b of colors) {
        data.set([r, g, b], i)
        i += 3
      }
      const swatches: LinearSurface = { width, height, scale: 1, transfer: 'srgb', data }
      edit.curves = { luma: [[0, 0], [64, 45], [128, 128], [192, 211], [255, 255]] }
      const s = await compare('gray', gray)
      for (let i = 0; i < s.length; i += 3) {
        if (s[i] !== s[i+1] || s[i] !== s[i+2] || (i && s[i] < s[i-3])) throw Error('Gray axis drifted')
      }
      if (new Set(s).size < 46000) throw Error('Lost high-depth gradient')
      await compare('saturated', swatches)
      edit.curves.luma = [[0, 0], [123, 0], [187, 255], [255, 255]]
      await compare('steep', swatches)
      edit.curves.luma = [[0, 143], [78, 230], [255, 255]]
      await compare('lift', swatches)
      edit.curves.luma = [[0, 255], [255, 0]]
      await compare('inverted', swatches)
      // Exercise all five curve slots and a nonzero Cube minimum at once.
      edit.curves = {
        rgb: [[0, 4], [123, 96], [255, 251]],
        luma: [[0, 19], [120, 160], [255, 252]],
        red: [[0, 5], [100, 130], [255, 251]],
        green: [[0, 11], [90, 64], [255, 248]],
        blue: [[0, 31], [112, 129], [255, 230]],
      }
      edit.lut = parseCube([
        'DOMAIN_MIN .2 .02 -.1', 'DOMAIN_MAX .8 .95 1', 'LUT_3D_SIZE 2',
        '0 0 0', '0 0 1', '1 0 0', '1 0 1', '0 1 0', '0 1 1', '1 1 0', '1 1 1',
      ].join('\n'))
      edit.rotation = 1
      edit.mirror = true
      edit.crop = { x: .012, y: .01, w: .95, h: .94 }
      const raw: LinearSurface = { width, height, scale: 1, protect: true, data }
      const first = await compare('stacked', raw, 1873)
      edit.curves.luma = [[0, 0], [72, 72], [255, 255]]
      const identity = await compare('identity', raw, 1873)
      if (!first.some((v, j) => Math.abs(v - identity[j]) > 256)) throw Error('Luma had no effect')
      delete edit.curves.luma
      const cleared = await compare('cleared', raw, 1873)
      if (!cleared.every((v, j) => v === identity[j])) throw Error('Stale Luma curve after reset')
      return diff
    } finally {
      session.dispose()
    }
  }, software)
  console.log('Max RGB16 differences by Luma case', errors)
  expect(Math.max(...Object.values(errors))).toBeLessThanOrEqual(2)
})

test('WebGPU · Luma keeps one uploaded table until knots, allocation or layout change', async ({ page }) => {
  const uploads = await page.evaluate(async allowSoftware => {
    const { createGpuSession, blank, renderWebGpu, renderCpu } = window.precisionTest
    const session = createGpuSession()
    const input: LinearSurface = {
      width: 41, height: 3, scale: 1, transfer: 'srgb',
      data: Uint16Array.from({ length: 41 * 3 * 3 }, (_, i) => i * 179),
    }
    const edit = blank()
    edit.curves = { luma: [[0, 0], [120, 152], [255, 244]] }
    const writes: number[] = []
    const original = GPUQueue.prototype.writeBuffer
    let count = 0
    GPUQueue.prototype.writeBuffer = function (...args) {
      // Master and per-channel curves also use 65536 floats, but their
      // entries represent 0…255 rather than linear Y in 0…1.
      const values = args[2]
      if (values instanceof Float32Array && values.length === 65536 && values[65535] <= 1) count++
      return original.apply(this, args)
    }
    async function render() {
      const gpu = await renderWebGpu(input, structuredClone(edit), 0, { session, allowSoftware })
      if ('reason' in gpu) throw Error(gpu.reason)
      const expected = renderCpu(input, edit, 0)
      if (!expected.data.every((v, i) => Math.abs(v - gpu.image.data[i]) <= 2)) throw Error('Stale Luma table')
      writes.push(count)
    }
    try {
      await render()
      edit.values.exposure = -.5
      await render()
      edit.curves.luma![1][1] = 82
      await render()
      edit.curves.red = [[0, 11], [255, 200]]
      await render()
      delete edit.curves.red
      await render()
      return writes
    } finally {
      GPUQueue.prototype.writeBuffer = original
      session.dispose()
    }
  }, software)
  expect(uploads).toEqual([1, 1, 2, 3, 4])
})

test('WebGPU · smoothing on a cropped RGB16 plate agrees across tiles and at the screen boundary', async ({ page }) => {
  const report = await page.evaluate(async allowSoftware => {
    const { renderWebGpu, renderCpu, blank, prepareGrade, createGpuSession } = window.precisionTest
    const values = { smooth: 85, even: 64, brighten: 13, exposure: .3, temp: 15, highlights: 30 }
    let peak = 0, different = 0, seam = 0, changed = 0
    for (const [width, height] of [[3109, 63], [63, 3109]]) {
      const input: LinearSurface = {
        width, height, scale: 1, transfer: 'srgb',
        data: Uint16Array.from({ length: width * height * 3 }, (_, i) =>
          [42300, 34000, 29800][i % 3] + ((i * 3761) % 16384) - 8192),
      }
      const edit = blank()
      Object.assign(edit.values, values)
      const plate = prepareGrade({ input, edit })
      const session = createGpuSession(plate.input)
      const gpu = async (source: LinearSurface) => {
        const rendered = await renderWebGpu(source, plate.edit, 0, { allowSoftware, session })
        if ('reason' in rendered) throw Error('WebGPU fallback ' + rendered.reason)
        return rendered.image.data
      }
      try {
        const full = await gpu(plate.input)
        const cpu = renderCpu(input, edit, 0).data
        for (let i = 0; i < cpu.length; i++) {
          const delta = Math.abs(cpu[i] - full[i])
          peak = Math.max(peak, delta)
          different += Number(delta > 1)
        }
        // Shift the same scene across the first tile boundary, retaining
        // the original radius. Compare all RGB16 codes away from its halo.
        const x = width > height ? 1410 : 0, y = x ? 0 : 1410
        const w = x ? 250 : width, h = y ? 250 : height
        const data = new Uint16Array(w * h * 3)
        for (let i = 0; i < h; i++) {
          const row = ((i + y) * width + x) * 3
          data.set(input.data.subarray(row, row + w * 3), i * w * 3)
        }
        const patch = await gpu({ ...input, width: w, height: h, data, domain: { x, y, width, height } })
        for (let j = 12; j < h - 12; j++) for (let i = 12; i < w - 12; i++) {
          for (let c = 0; c < 3; c++)
            seam += Number(patch[(j * w + i) * 3 + c] !== full[((j + y) * width + i + x) * 3 + c])
        }
        Object.assign(plate.edit.values, { smooth: 0, even: 0, brighten: 0 })
        const reset = await gpu(plate.input)
        changed += Number(reset.some((v, i) => Math.abs(v - full[i]) > 256))
        Object.assign(plate.edit.values, values)
        const again = await gpu(plate.input)
        if (!again.every((v, i) => v === full[i])) throw Error('Reused a tile with a different radius')
      } finally { session.dispose() }
    }
    return { peak, different, seam, changed }
  }, software)
  console.log('RGB16 smoothing', report)
  expect(report.changed).toBe(2)
  expect(report.seam).toBe(0)
  expect(report.peak).toBeLessThanOrEqual(2)
})

test('WebGPU workspace · only a stable preview can reuse the last RGB16 source tile', async ({ page }) => {
  const writes = await page.evaluate(async allowSoftware => {
    const { createGpuSession, blank, renderWebGpu } = window.precisionTest
    const original = GPUQueue.prototype.writeBuffer
    const bytes: number[] = []
    GPUQueue.prototype.writeBuffer = function (...args) {
      if (args[2] instanceof Uint16Array) bytes.push(args[2].byteLength)
      return original.apply(this, args)
    }
    async function check(width: number) {
      const stable: LinearSurface = {
        width, height: 9, scale: 1, protect: true,
        data: Uint16Array.from({ length: width * 9 * 3 }, (_, i) => i * 1301),
      }
      const session = createGpuSession(stable)
      const reference = createGpuSession()
      const edit = blank()
      const uploads: number[][] = []
      async function render(input = stable, edge = 0) {
        const expected = await renderWebGpu(input, edit, edge, { session: reference, allowSoftware })
        bytes.length = 0
        const result = await renderWebGpu(input, edit, edge, { session, allowSoftware })
        if ('reason' in result || 'reason' in expected) throw Error('Unexpected CPU fallback')
        if (result.image.width !== expected.image.width || result.image.height !== expected.image.height ||
          !result.image.data.every((v, i) => v === expected.image.data[i])) throw Error('Stale RGB16 tile')
        uploads.push(bytes.slice())
      }
      try {
        await render()
        edit.values.exposure = -.7
        await render()
        edit.values.temp = 14
        await render()
        await render({ ...stable, data: stable.data.slice().reverse() })
        await render()
        edit.mirror = true
        await render()
        edit.rotation = 1
        await render()
        await render()
        edit.crop = { x: .1, y: .1, w: .7, h: .7 }
        await render(stable, 131)
        edit.crop = null
        await render()
        const plate = { ...stable, data: stable.data.slice().reverse() }
        session.selectPreview(plate)
        await render(plate)
        session.selectPreview(plate)
        await render(plate)
        session.selectPreview(stable)
        await render()
        return uploads
      } finally {
        session.dispose()
        reference.dispose()
      }
    }
    try {
      return [await check(41), await check(1541)]
    } finally {
      GPUQueue.prototype.writeBuffer = original
    }
  }, software)
  expect(writes[0].map(frame => frame.length)).toEqual([1, 0, 0, 1, 1, 1, 1, 0, 1, 1, 1, 0, 1])
  expect(writes[1].map(frame => frame.length)).toEqual([2, 1, 1, 2, 2, 2, 2, 1, 1, 2, 2, 1, 2])
  const [first, last] = writes[1][0]
  expect(first).toBeGreaterThan(last)
  expect(writes[1].slice(1, 3)).toEqual([[first], [last]])
})

test('WebGPU workspace · reuse, resized crops, software policy, loss and memory errors', async ({ page }) => {
  const report = await page.evaluate(async allowSoftware => {
    const { createGpuSession, renderWebGpu, renderCpu, blank } = window.precisionTest
    const session = createGpuSession()
    let device: GPUDevice | undefined
    let pipelines = 0, buffers = 0, textures = 0, destroyed = 0
    const proto = GPUDevice.prototype
    const compile = proto.createComputePipelineAsync
    proto.createComputePipelineAsync = function (descriptor) {
      device = this
      pipelines++
      return compile.call(this, descriptor)
    }
    const buffer = proto.createBuffer
    proto.createBuffer = function (descriptor) {
      buffers++
      return buffer.call(this, descriptor)
    }
    const texture = proto.createTexture
    proto.createTexture = function (descriptor) {
      textures++
      return texture.call(this, descriptor)
    }
    const destroy = proto.destroy
    proto.destroy = function () {
      destroyed++
      destroy.call(this)
    }
    const input: LinearSurface = {
      width: 501, height: 179, scale: 1,
      data: Uint16Array.from({ length: 501 * 179 * 3 }, (_, i) => i * 37),
    }
    const edit = blank()
    let max = 0
    async function compare() {
      const cpu = renderCpu(input, edit, 0)
      const result = await renderWebGpu(input, edit, 0, { session, allowSoftware })
      if ('reason' in result) throw Error(result.reason)
      if (cpu.data.length !== result.image.data.length) throw Error('Unexpected preview dimensions')
      for (let i = 0; i < cpu.data.length; i++) max = Math.max(max, Math.abs(cpu.data[i] - result.image.data[i]))
    }
    await compare()
    const first = { pipelines, buffers, textures }
    edit.values.exposure = -0.7
    input.data.reverse()
    await compare()
    edit.crop = { x: .13, y: .2, w: .4, h: .5 }
    await compare()
    const reused = { pipelines, buffers, textures }
    if (allowSoftware) {
      const normal = await renderWebGpu(input, edit, 0, { session })
      if (!('reason' in normal) || normal.reason !== 'software') throw Error('Leaked software opt-in')
    }
    // Trigger actual device loss, then inject an out-of-memory scope result
    // on a fresh session without exhausting the host.
    const lostDevice = device!
    lostDevice.destroy()
    await lostDevice.lost
    const lost = await renderWebGpu(input, edit, 0, { session, allowSoftware })
    const other = createGpuSession()
    const pop = proto.popErrorScope
    proto.popErrorScope = async function () {
      await pop.call(this)
      return new GPUOutOfMemoryError('simulated')
    }
    const oom = await renderWebGpu(input, edit, 0, { session: other, allowSoftware })
    proto.popErrorScope = pop
    const retry = await renderWebGpu(input, edit, 0, { session: other, allowSoftware })
    const before = destroyed
    other.dispose()
    session.dispose()
    return { max, first, reused, lost, oom, retry, before, destroyed, pipelines }
  }, software)
  console.log('Workspace WebGPU', report)
  expect(report.first).toEqual({ pipelines: 3, buffers: 7, textures: 1 })
  expect(report.reused).toEqual(report.first)
  expect(report.max).toBeLessThanOrEqual(2)
  for (const result of [report.lost, report.oom, report.retry]) expect(result).toEqual({ reason: 'device' })
  expect(report.pipelines).toBe(6)
  expect(report.before).toBeGreaterThanOrEqual(2)
  expect(report.destroyed).toBe(report.before)
})
