import { expect, test } from '@playwright/test'
import { build } from 'vite'
import { mesh } from '../fixtures/portrait'
import type { Edit } from '../../src/core/model'

declare global {
  interface Window {
    warpTest: typeof import('../../src/engine/gpu') & typeof import('../../src/engine/guard') &
      typeof import('../../src/engine/portrait/settings') & typeof import('../../src/engine/masks/raster') &
      typeof import('../../src/core/model') & { useContext(gl: WebGL2RenderingContext): void }
  }
}

const software = process.env.IMAGESTRIDE_WEBGPU_SOFTWARE === '1'
test.use({ launchOptions: {
  executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM,
  args: software ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [],
} })

test('WebGL2 portrait drag matches CPU, protects neighbouring pixels and releases its plate', async ({ page }) => {
  const bundle = await build({
    configFile: false, logLevel: 'error',
    plugins: [{
      name: 'warp-test',
      resolveId(id) { if (id.endsWith('warp-test')) return '/src/warp-test.ts' },
      load(id) {
        if (id === '/src/warp-test.ts') return `
          export { useContext, gpuInfo, gpuPortrait } from '/src/engine/gpu.ts'
          export { reshape, guardDefaults } from '/src/engine/guard/index.ts'
          export { valuesFor } from '/src/engine/portrait/settings.ts'
          export { pack } from '/src/engine/masks/raster.ts'
          export { blank } from '/src/core/model.ts'`
      },
      transform(code, id) {
        if (id.endsWith('/src/engine/gpu.ts'))
          return code + '\nexport function useContext(gl) { renderer = createRenderer(gl) }'
      },
    }],
    build: { write: false, target: 'es2022', lib: { entry: 'warp-test', formats: ['iife'], name: 'warpTest' } },
  })
  if (!Array.isArray(bundle)) throw Error('Missing renderer')
  await page.addScriptTag({ content: bundle[0].output[0].code })
  const report = await page.evaluate(({ points, software }) => {
    const { gpuInfo, gpuPortrait, useContext, blank, reshape, valuesFor, guardDefaults, pack } = window.warpTest
    const policy = gpuInfo()
    if (!software && !policy.available) return
    if (software && policy.available) throw Error('Production accepted a software adapter')
    const gl = new OffscreenCanvas(1, 1).getContext('webgl2', { antialias: false })!
    useContext(gl)
    let uploads = 0, readbacks = 0
    for (const key of ['texImage2D', 'texSubImage2D', 'readPixels'] as const) {
      const call = gl[key]
      Object.defineProperty(gl, key, { value(...args: unknown[]) {
        if (key === 'readPixels') readbacks++
        else if (args.some(a => a instanceof ImageData || (ArrayBuffer.isView(a) && a.byteLength >= 768 * 540 * 4))) uploads++
        return Reflect.apply(call, gl, args)
      } })
    }
    const faces = [0.025, 0.525].map(dx => points.map(({ x, y }) => ({ x: dx + x * .45, y: .14 + y * .72 })))
    const mask = (value: (x: number, y: number) => number) =>
      pack(128, 90, 1, Uint8Array.from({ length: 128 * 90 }, (_, i) => value(i % 128, i / 128 | 0)))
    const guard = { ...guardDefaults, matte: mask(x => Math.min(255, Math.max(0, (x - 11) * 51))),
      freeze: mask((x, y) => x >= 45 && x <= 54 && y >= 55 && y <= 66 ? 255 : 0) }
    function plate(width: number, seed: number, height = 720) {
      const image = new ImageData(width, height)
      for (let i = 0; i < image.data.length; i += 4) {
        const p = i / 4 + seed
        image.data.set([p * 17 & 255, p >> 3 & 255, p * 71 & 255, 255], i)
      }
      return image
    }
    const budget = 192 * 1024 ** 2
    const recipe = (slimFace: number, strength = 0): Edit => ({
      ...blank(), guard: strength ? { ...guard, strength } : undefined, portrait: {
        landmarks: { faces, bodies: [] }, values: {}, people: { 0: { slimFace } }, bodies: {}, manual: ['slimFace'],
      },
    })
    function compare(input: ImageData, slimFace: number, strength = 0) {
      const { width, height } = input
      const edit = recipe(slimFace, strength)
      const subjects = faces.map((points, face) => ({ points, params: valuesFor(edit.portrait, { face }) }))
      const ref = reshape(input, subjects, [], [], edit.guard).data
      const bitmap = gpuPortrait(input, edit, budget)
      if (!bitmap || bitmap.width !== width || bitmap.height !== height) throw Error('Missing full portrait frame')
      const ctx = new OffscreenCanvas(width, height).getContext('2d')!
      ctx.drawImage(bitmap, 0, 0)
      bitmap.close()
      const out = ctx.getImageData(0, 0, width, height).data
      let max = 0, moved = 0, locked = 0
      for (let i = 0; i < out.length; i++) {
        max = Math.max(max, Math.abs(out[i] - ref[i]))
        if (out[i] === input.data[i]) continue
        const x = ((i >> 2) % width) * 128 / width, y = (i >> 2) / width * 90 / height
        if (x >= 68 || i % 4 === 3) throw Error('Neighbour or alpha changed')
        if (x < 7 || (x >= 47 && x < 52 && y >= 57 && y < 64)) locked++
        moved++
      }
      if (!moved || (strength === 100) !== (locked === 0)) throw Error('Invalid movement or protection')
      return max
    }
    const first = plate(1024, 0), next = plate(1057, 7)
    const edit = recipe(55)
    const transparent = plate(1024, 1)
    transparent.data[transparent.data.length - 1] = 0
    const manual = { ...edit, warps: [{ x: .3, y: .5, dx: .02, dy: 0, r: .1 }] }
    const fallback = gpuPortrait(next, edit, 1024 ** 2) === null &&
      gpuPortrait(transparent, edit, budget) === null && gpuPortrait(next, manual, budget) === null
    const errors = [compare(first, 30), compare(first, 85), compare(first, 85, 100), compare(first, 85, 45)]
    const reset = gpuPortrait(first, recipe(0), budget) === null
    const shared = uploads
    errors.push(compare(plate(1024, 3), 45), compare(plate(768, 5, 540), 55), compare(next, 55, 45))
    const trimmed = gpuPortrait(next, edit, 0) === null
    errors.push(compare(next, 55))
    const loss = gl.getExtension('WEBGL_lose_context')
    loss?.loseContext()
    if (loss && gpuPortrait(next, edit, budget) !== null) throw Error('Lost context returned a frame')
    return { errors, shared, uploads, readbacks, trimmed, reset, fallback, testedLoss: !!loss }
  }, { points: mesh(), software })
  console.log(report)
  test.skip(!report && !software && !process.env.IMAGESTRIDE_REQUIRE_GPU, 'Hardware WebGL2 unavailable')
  expect(report).toMatchObject({ shared: 1, uploads: 5, readbacks: 0, trimmed: true, reset: true, fallback: true })
  for (const delta of report!.errors) expect(delta).toBeLessThanOrEqual(1)
})
