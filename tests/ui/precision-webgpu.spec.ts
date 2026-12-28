import { expect, test } from '@playwright/test'
import { build } from 'vite'
import type { LinearSurface } from '../../src/engine/precision/surface'

declare global {
  interface Window {
    precisionTest: typeof import('../../src/engine/precision/webgpu') &
      typeof import('../../src/engine/precision/cpu') & typeof import('../../src/core/model') &
      typeof import('../../src/engine/lut')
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

test('WebGPU · RGB16, RAW shoulder, sRGB, odd rows, tiled rotation, fractional crop and area resize', async ({ page }) => {
  const result = await build({
    configFile: false,
    logLevel: 'error',
    plugins: [{
      name: 'precision-test',
      resolveId(id) { if (id.endsWith('precision-test')) return '/src/precision-test.ts' },
      load(id) {
        if (id === '/src/precision-test.ts') return `
          export { renderWebGpu } from '/src/engine/precision/webgpu.ts'
          export { renderCpu } from '/src/engine/precision/cpu.ts'
          export { blank } from '/src/core/model.ts'
          export { parseCube } from '/src/engine/lut.ts'
        `
      },
    }],
    build: { write: false, target: 'es2022', lib: { entry: 'precision-test', formats: ['iife'], name: 'precisionTest' } },
  })
  if (!Array.isArray(result)) throw Error('WebGPU test entry failed')
  const url = 'https://precision.invalid/'
  await page.route(url, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto(url)
  await page.addScriptTag({ content: result[0].output[0].code })
  const adapter = await page.evaluate(async () => {
    const info = (await navigator.gpu?.requestAdapter())?.info
    return info && { vendor: info.vendor, arch: info.architecture, software: info.isFallbackAdapter }
  })
  console.log('WebGPU', adapter)
  if (!software && !process.env.IMAGESTRIDE_REQUIRE_GPU)
    test.skip(!adapter || adapter.software, 'Hardware WebGPU unavailable')
  expect(adapter).toBeTruthy()
  if (software) expect(adapter?.software).toBe(true)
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
