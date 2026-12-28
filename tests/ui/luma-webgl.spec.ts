import { expect, test } from '@playwright/test'
import { build } from 'vite'
import type { Curves } from '../../src/engine/curves'

declare global {
  interface Window {
    lumaTest: typeof import('../../src/engine/pipeline') & typeof import('../../src/engine/gpu') &
      typeof import('../../src/core/model') & { useContext(gl: WebGL2RenderingContext): void }
  }
}

// Compile the production shaders on software adapters in this test only.
// Check the real hardware policy before substituting a WebGL2 context.
const software = process.env.IMAGESTRIDE_WEBGPU_SOFTWARE === '1'
test.use({
  launchOptions: {
    executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM,
    args: software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [],
  },
})
test('WebGL2 curves agree with CPU across a tile, alpha, LUT changes and reset', async ({ page }) => {
  const result = await build({
    configFile: false, logLevel: 'error',
    plugins: [{
      name: 'luma-test',
      resolveId(id) { if (id.endsWith('luma-test')) return '/src/luma-test.ts' },
      load(id) {
        if (id === '/src/luma-test.ts') return `
          export { useContext, gpuInfo } from '/src/engine/gpu.ts'
          export { setHardware, renderPixels } from '/src/engine/pipeline.ts'
          export { blank } from '/src/core/model.ts'`
      },
      transform(code, id) {
        if (id.endsWith('/src/engine/gpu.ts'))
          return code + '\nexport function useContext(gl) { renderer = createRenderer(gl) }'
      },
    }],
    build: { write: false, target: 'es2022', lib: { entry: 'luma-test', formats: ['iife'], name: 'lumaTest' } },
  })
  if (!Array.isArray(result)) throw Error('Missing renderer')
  await page.addScriptTag({ content: result[0].output[0].code })
  const measurements = await page.evaluate(() => {
    const { useContext, gpuInfo, setHardware, renderPixels, blank } = window.lumaTest
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2')
    if (!gl) return
    const policy = gpuInfo()
    useContext(gl)
    const input = new ImageData(2051, 65)
    for (let i = 0; i < input.data.length; i += 4) {
      const j = i / 4
      input.data.set([j & 255, (j >> 8) & 255, 255 - ((j >> 4) & 255), j % 17 ? 255 : j % 3 ? 50 : 0], i)
    }
    input.data.set([255, 255, 255, 255, 0, 0, 0, 255, 128, 128, 128, 255])
    const changes: Record<string, Curves> = {
      luma: { luma: [[0, 0], [64, 45], [128, 128], [192, 211], [255, 255]] },
      composite: {
        rgb: [[0, 4], [128, 135], [255, 249]],
        red: [[0, 3], [115, 139], [255, 252]], blue: [[0, 0], [128, 112], [255, 255]],
        luma: [[0, 0], [64, 45], [128, 128], [192, 211], [255, 255]],
      },
      lift: { luma: [[0, 88], [180, 219], [255, 245]] },
      steep: { luma: [[0, 0], [127, 0], [128, 255], [255, 255]] },
      reset: { luma: [[0, 0], [255, 255]] },
    }
    const rows = []
    for (const [key, curves] of Object.entries(changes)) {
      const edit = { ...blank(), curves }
      if (key === 'reset') edit.values.exposure = 0.5
      setHardware(false)
      const ref = renderPixels(input, edit).data
      setHardware(true)
      const out = renderPixels(input, edit).data
      let max = 0, alpha = 0, diff = 0
      for (let i = 0; i < out.length; i++) {
        const d = Math.abs(ref[i] - out[i])
        if (i % 4 === 3 || !input.data[(i & ~3) + 3]) alpha += d
        max = Math.max(max, d)
        diff += d
      }
      rows.push({ key, max, alpha, mean: diff / (out.length * .75) })
    }
    return { policy, rows, rendered: gpuInfo().frames - policy.frames, reason: gpuInfo().reason }
  })
  test.skip(!software && !measurements, 'No WebGL2 context')
  expect(measurements).toBeDefined()
  if (software) expect(measurements!.policy.available).toBe(false)
  console.log(measurements)
  expect(measurements!.rendered).toEqual(measurements!.rows.length)
  for (const { key, max, alpha } of measurements!.rows) {
    expect(alpha, key).toBe(0)
    expect(max, key).toBeLessThanOrEqual(1)
  }
})
