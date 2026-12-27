import { expect, test } from '@playwright/test'
import { build } from 'vite'
import type { Workflow } from '../../src/engine/generation/workflow'

declare global {
  interface Window {
    plateProbe: Pick<
      typeof import('../../src/engine/generation/compose'),
      'prepareRequest' | 'resultImage' | 'compose' | 'photoLayer'
    > &
      Pick<typeof import('../../src/engine/generation/workflow'), 'startWorkflow'> &
      Pick<typeof import('../../src/engine/generation/geometry'), 'diffusionSize'>
  }
}

// Compile the real browser compositor. Only the diffusion engine is replaced
// by synthetic RGBA results, including the under-opaque output seen in practice.
let script: string
test.beforeAll(async () => {
  const file = process.cwd().replaceAll('\\', '/') + '/src/plate-fixture.ts'
  const built = await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
      write: false,
      target: 'es2022',
      lib: { entry: 'plate-fixture', formats: ['iife'], name: 'plateProbe' },
    },
    plugins: [
      {
        name: 'plate-fixture',
        resolveId(id) {
          if (id.endsWith('plate-fixture')) return file
        },
        load(id) {
          if (id !== file) return
          return `
            export {prepareRequest, resultImage, compose, photoLayer} from '/src/engine/generation/compose'
            export {startWorkflow} from '/src/engine/generation/workflow'
            export {diffusionSize} from '/src/engine/generation/geometry'
          `
        },
      },
    ],
  })
  if (!Array.isArray(built)) throw Error('未能构建背景合成测试入口')
  script = built[0].output.find((part) => part.type === 'chunk')!.code
})

test.beforeEach(async ({ page }) => {
  // An intercepted secure origin provides crypto.randomUUID without a server.
  await page.context().setOffline(true)
  const url = 'https://imagestride.invalid/background-plate'
  await page.route(url, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto(url)
  await page.addScriptTag({ content: script })
})

test('AI 背景按原片画幅生成，只传场景描述或一张参考图，衣物继续发送局部透明层', async ({ page }) => {
  const result = await page.evaluate(() => {
    const { prepareRequest, resultImage, startWorkflow, diffusionSize } = window.plateProbe
    const solid = (width: number, height: number, color: string) => {
      const image = document.createElement('canvas')
      image.width = width
      image.height = height
      const ctx = image.getContext('2d')!
      ctx.fillStyle = color
      ctx.fillRect(0, 0, width, height)
      return image
    }
    const source = solid(151, 283, '#dc1021')
    const mask = { width: 151, height: 283, alpha: new Uint8Array(151 * 283).fill(255) }
    const cut = 151 * 100
    mask.alpha.fill(0, cut, cut * 2)
    const w: Workflow = {
      ...startWorkflow({ mode: 'background' }),
      resolution: 512,
      prompt: '把背景替换为林间溪流。保留前景人物和发丝。',
    }
    const plain = prepareRequest(w, source, mask, undefined, true)
    const inspectRef = (color: string) => {
      const ref = solid(79, 37, color)
      const { request } = prepareRequest(w, source, mask, ref, false)
      const pixels = request.frames[0].rgba
      const swatch = Array.from(pixels.slice(0, 4))
      return {
        count: request.frames.length,
        size: [request.width, request.height],
        prompt: request.prompt,
        swatch,
        uniform: pixels.every((v, i) => v === swatch[i % 4]),
      }
    }
    const garment = startWorkflow({ mode: 'edit', initialTemplate: '服装换色' })
    const { request } = prepareRequest({ ...garment, resolution: 512 }, source, mask, undefined, false)
    const frame = request.frames[0]
    const at = Math.floor(frame.height / 2) * frame.width * 4
    const sheet = resultImage(
      { ...frame, device: 'fixture', peakMiB: 0, elapsed: 0 },
      garment,
      request.frames,
    )
    const wanted = diffusionSize(source.width / source.height, w.resolution)
    return {
      target: [wanted.width, wanted.height],
      plain: {
        count: plain.request.frames.length,
        size: [plain.request.width, plain.request.height],
        prompt: plain.request.prompt,
        box: plain.box,
      },
      refs: [inspectRef('#12c270'), inspectRef('#3069c8')],
      garment: {
        kind: sheet.layer,
        selected: Array.from(frame.rgba.slice(0, 4)),
        hidden: Array.from(frame.rgba.slice(at, at + 4)),
      },
    }
  })
  expect(result.plain.count).toBe(0)
  expect(result.plain.size).toEqual(result.target)
  expect(result.plain.box).toEqual({ x: 0, y: 0, w: 1, h: 1 })
  expect(result.plain.prompt).toContain('林间溪流')
  expect(result.plain.prompt).not.toMatch(/<image\d+>|保留前景人物|RGBA/)
  for (const ref of result.refs) {
    expect(ref.count).toBe(1)
    expect(ref.size).toEqual(result.target)
    expect(ref.prompt.match(/<image\d+>/g)).toEqual(['<image1>'])
    expect(ref.uniform).toBe(true)
  }
  expect(result.refs.map((r) => r.swatch)).toEqual([
    [18, 194, 112, 255],
    [48, 105, 200, 255],
  ])
  expect(result.garment).toEqual({ kind: 'native', selected: [220, 16, 33, 255], hidden: [0, 0, 0, 0] })
})

test('完整场景覆盖旧红底和金字，半透明发丝、手绘缺口及非整数原尺寸图层受本机遮罩控制', async ({ page }) => {
  const reports = await page.evaluate(() => {
    const { prepareRequest, resultImage, startWorkflow, compose, photoLayer } = window.plateProbe
    const w: Workflow = { ...startWorkflow({ mode: 'background' }), resolution: 512 }
    const ctx = (canvas: HTMLCanvasElement) => canvas.getContext('2d', { willReadFrequently: true })!
    const read = (canvas: HTMLCanvasElement) =>
      ctx(canvas).getImageData(0, 0, canvas.width, canvas.height).data
    const photo = (width: number, height: number) => {
      const image = document.createElement('canvas')
      image.width = width
      image.height = height
      const p = ctx(image)
      p.fillStyle = '#ce0a25'
      p.fillRect(0, 0, width, height)
      // Draw block lettering without relying on the machine's font fallback.
      p.fillStyle = '#ffd642'
      for (let x = 2; x + 19 < width * 0.22; x += 26) {
        p.fillRect(x + 8, 10, 3, 23)
        for (const y of [10, 19, 30]) p.fillRect(x, y, 19, 3)
      }
      p.fillStyle = '#49322b'
      p.fillRect(Math.floor(width * 0.44), 0, Math.ceil(width * 0.12), height)
      return image
    }

    function check(mw: number, mh: number, width: number, height: number, feather: number) {
      const source = photo(mw, mh)
      const mask = { width: mw, height: mh, alpha: new Uint8Array(mw * mh).fill(255) }
      const hair = Math.floor(mw * 0.34)
      const body = Math.floor(mw * 0.4)
      const end = Math.floor(mw * 0.6)
      const hole = Math.floor(mw * 0.74) + mw * Math.floor(mh / 2)
      for (let i = 0; i < mask.alpha.length; i += mw) {
        mask.alpha.fill(128, i + hair, i + body)
        mask.alpha.fill(0, i + body, i + end)
      }
      mask.alpha[hole] = 0
      const { request, box } = prepareRequest(w, source, mask, undefined, false)
      const native = { width: request.width, height: request.height }
      const rgba = new Uint8Array(native.width * native.height * 4)
      const plate = { ...native, rgba, peakMiB: 0, elapsed: 0, device: 'fixture' }
      // The model did return colour. Its 80% alpha must not dilute the scene.
      const left = [36, 118, 208, 204]
      const right = [28, 181, 127, 204]
      for (let i = 0; i < rgba.length; i += 4)
        rgba.set((i / 4) % native.width < native.width / 2 ? left : right, i)
      const sheet = resultImage(plate, w, request.frames)
      const candidate = {
        ...sheet,
        box,
        mask,
        workflow: w,
        native,
        peakMiB: 0,
        seconds: 0,
        device: 'fixture',
      }
      const frame = photo(width, height)
      const before = read(frame)
      const flat = read(compose(frame, candidate, feather, 100))
      // A registered layer starts with the preview but must target the requested print size.
      const layer = photoLayer(source, candidate, feather, { width, height })
      const pixels = read(layer.image)
      const over = photo(width, height)
      ctx(over).drawImage(layer.image, 0, 0)
      const registered = read(over)
      let red = 0,
        gold = 0,
        holes = 0,
        people = 0,
        hairs = 0,
        leakage = 0,
        damage = 0,
        diff = 0,
        leastHair = 255,
        mostHair = 0
      for (let y = 0, i = 0; y < height; y++) {
        const row = Math.floor(((y + 0.5) * mh) / height) * mw
        for (let x = 0; x < width; x++, i += 4) {
          const u = Math.floor(((x + 0.5) * mw) / width)
          const at = row + u
          const opacity = pixels[i + 3]
          if (!mask.alpha[at]) {
            if (at === hole) holes++
            else people++
            if (opacity) damage++
            for (let c = i; c < i + 4; c++) if (before[c] !== flat[c]) damage++
          } else if (u > hair + 1 && u < body - 2) {
            hairs++
            leastHair = Math.min(leastHair, opacity)
            mostHair = Math.max(mostHair, opacity)
          } else if (u < mw * 0.22 || u > mw * 0.86) {
            if (before[i] === 206) red++
            if (before[i] === 255) gold++
            const expected = u < mw / 2 ? left : right
            if (opacity !== 255 || flat[i + 3] !== 255) leakage++
            for (let c = 0; c < 3; c++) if (Math.abs(flat[i + c] - expected[c]) > 1) leakage++
          }
          for (let c = i; c < i + 4; c++) diff = Math.max(diff, Math.abs(flat[c] - registered[c]))
        }
      }
      return {
        kind: sheet.layer,
        size: [layer.image.width, layer.image.height],
        area: layer.area,
        scene: Array.from(read(sheet.image).slice(0, 4)),
        changedSource: !read(frame).every((v, i) => before[i] === v),
        red,
        gold,
        people,
        holes,
        hairs,
        leakage,
        damage,
        diff,
        leastHair,
        mostHair,
      }
    }
    return [
      check(257, 131, 257, 131, 0),
      // Cross both the 2048-column and 384-row tile boundaries.
      check(257, 131, 2053, 1047, 12),
      check(149, 271, 353, 641, 8),
    ]
  })
  expect(reports.map((r) => r.size)).toEqual([
    [257, 131],
    [2053, 1047],
    [353, 641],
  ])
  for (const report of reports) {
    expect(report.kind).toBe('backdrop')
    expect(report.scene).toEqual([36, 118, 208, 255])
    expect(report.area).toEqual({ x: 0, y: 0, w: 1, h: 1 })
    expect(report.changedSource).toBe(false)
    expect(Math.min(report.red, report.gold, report.people, report.holes, report.hairs)).toBeGreaterThan(0)
    expect(report.leakage, '完整背景中残留了原图').toBe(0)
    expect(report.damage, '前景或擦除的缺口被覆盖').toBe(0)
    expect(report.leastHair, '半透明边缘被二次衰减').toBeGreaterThanOrEqual(115)
    expect(report.mostHair).toBeLessThanOrEqual(128)
    expect(report.diff, '图层叠加与直接合成不一致').toBeLessThanOrEqual(1)
  }
})

test('背景完全透明时拒绝合成，不显示隐藏的 RGB', async ({ page }) => {
  const message = await page.evaluate(() => {
    const { resultImage, startWorkflow } = window.plateProbe
    const rgba = new Uint8Array(128 * 128 * 4).fill(240)
    for (let i = 3; i < rgba.length; i += 4) rgba[i] = 0
    try {
      resultImage(
        { width: 128, height: 128, rgba, device: 'fixture', elapsed: 0, peakMiB: 0 },
        startWorkflow({ mode: 'background' }),
        [],
      )
    } catch (error) {
      return String(error)
    }
    return ''
  })
  expect(message).toMatch(/背景|场景/)
})
