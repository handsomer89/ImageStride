import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import { build } from 'vite'

type Render = { hardware: boolean; encoded: boolean; accelerated?: boolean }
declare global {
  interface Window {
    hdFixture: typeof import('../fixtures/hd-preview')
    renders: Render[]
    missingPatch?: boolean
    failedLoads: number
    memoryChecks: number
    availableGiB?: number
    waitForMemory?: Promise<void>
    regions: number[]
    unblock: () => void
  }
}

test.use({ viewport: { width: 760, height: 480 }, deviceScaleFactor: 1.25 })
let script: string, style: string, grid: Buffer
const width = 769, height = 2143

test.beforeAll(async () => {
  const { PNG } = createRequire(import.meta.url)('pngjs')
  const input = new PNG({ width, height })
  for (let i = 0; i < width * height; i++)
    input.data.set([i % 197, (i & 1) * 155 + 50, (i * 19) % 251, 255], i * 4)
  grid = PNG.sync.write(input)
  const entry = fileURLToPath(new URL('../fixtures/hd-preview.tsx', import.meta.url))
  const result = await build({
    configFile: false,
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    build: { write: false, target: 'es2022', lib: { entry, formats: ['iife'], name: 'hdFixture' } },
  })
  if (!Array.isArray(result)) throw Error('构建高清预览测试入口失败')
  for (const part of result[0].output) {
    if (part.type === 'chunk' && part.isEntry) script = part.code
    if (part.type === 'asset' && part.fileName.endsWith('.css')) style = String(part.source)
  }
})

test.beforeEach(async ({ page }) => {
  const url = 'https://imagestride.invalid/'
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><body style="height:100vh;margin:0">' }),
  )
  await page.route(url + 'photo/grid**', (route) => route.fulfill({ contentType: 'image/png', body: grid }))
  await page.goto(url)
  await page.evaluate(() => {
    window.failedLoads = window.memoryChecks = 0
    Object.assign(window, {
      imageStride: {
        compact: false,
        async previewMemory() {
          return { ramGiB: 32, availableGiB: window.availableGiB ?? 15 }
        },
        async loadLayerMaster(id: string) {
          if (id === 'patch' && window.missingPatch) {
            window.failedLoads++
            throw Error('图层母版离线')
          }
          const image = document.createElement('canvas')
          image.width = image.height = 64
          const ctx = image.getContext('2d')!
          ctx.fillStyle = id === 'scene' ? '#32c770' : '#9148cc'
          ctx.fillRect(0, 0, 64, 64)
          const png = await new Promise<Blob>((resolve) => image.toBlob((blob) => resolve(blob!)))
          return new Uint8Array(await png.arrayBuffer())
        },
      },
    })
    window.renders = []
    window.regions = []
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message, ...args) {
      if (message.input && message.edit && !message.preview) {
        const record: Render = { hardware: message.hardware, encoded: message.input.file instanceof Blob }
        window.renders.push(record)
        if (message.input.region) window.regions.push(message.input.region.w * message.input.region.h)
        this.addEventListener('message', ({ data }) => {
          record.accelerated = data.accelerated
        }, { once: true })
      }
      return Reflect.apply(send, this, [message, ...args])
    }
  })
  await page.addStyleTag({ content: style })
  await page.addScriptTag({ content: script })
  // The shared DPR monitor has already captured its sampler. Count and
  // stall only explicit admission checks, independently of its timer.
  await page.evaluate(() => {
    const device = (window as any).imageStride
    const memory = device.previewMemory
    device.previewMemory = async () => {
      window.memoryChecks++
      await window.waitForMemory
      return memory()
    }
  })
})

for (const hardware of [false, true]) {
  const mode = hardware ? '硬件优先' : 'CPU'
  test('自动高清 · 裁切与平移后的可见区域逐像素匹配原尺寸多效果导出 · ' + mode, async ({ page }) => {
    const reads: string[] = []
    page.on('request', (request) => {
      const { pathname, search } = new URL(request.url())
      if (pathname === '/photo/grid') reads.push(search)
    })
    await page.evaluate((args) => window.hdFixture.mount(...args), [width, height, hardware] as const)
    await page.getByRole('button', { name: '100%', exact: true }).click()
    const tile = page.locator('.isv-pixel-tile[data-side=edited]')
    await expect(tile).toBeVisible()
    const inspect = page.getByRole('button', { name: '原片检查', exact: true })
    await expect(inspect).toBeVisible()
    await expect(inspect).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.isv-options > button.isv-check')).toHaveCount(1)
    const compare = () => tile.evaluate((node: HTMLCanvasElement) => window.hdFixture.compare(node))
    const center = await compare()
    await expect(tile).toHaveAttribute('data-image-width', String(center.width))
    await expect(tile).toHaveAttribute('data-image-height', String(center.height))
    await page.mouse.move(372, 230)
    await page.mouse.down()
    await page.mouse.move(236, 305, { steps: 5 })
    await page.mouse.up()
    const panned = await compare()
    expect(panned.x).toBeGreaterThan(center.x)
    expect(panned.y).toBeLessThan(center.y)
    for (const sample of [center, panned]) {
      expect(sample.changed).toBe(0)
      expect(sample.scene).toBeGreaterThan(100)
      expect(sample.patch).toBeGreaterThan(100)
    }
    // One reference export and one automatic preview. Panning reuses the latter.
    const renders = await page.evaluate(() => window.renders)
    console.log('高清画面和导出对照', { center, panned, renders })
    expect(renders).toHaveLength(2)
    const accelerated = hardware && renders[0].accelerated
    expect(typeof accelerated).toBe('boolean')
    if (hardware && process.env.IMAGESTRIDE_REQUIRE_GPU) expect(accelerated).toBe(true)
    expect(renders).toEqual([
      { hardware, accelerated, encoded: false },
      { hardware, accelerated, encoded: true },
    ])
    const variant = '?fbdd=1&recover=1'
    expect(reads).toEqual([variant, variant, variant + '&cacheOnly=1'])
    const stats = await page.evaluate(() => window.hdFixture.exportStats)
    expect(stats).toEqual({ total: 1, gpu: Number(accelerated) })
  })
}

test('高清图层母版离线时保留代理，恢复后仍可手动检查完整画面', async ({ page }) => {
  await page.evaluate(async ([width, height]) => {
    await window.hdFixture.mount(width, height, false)
    window.missingPatch = true
  }, [width, height])
  const viewer = page.locator('.isv-viewer')
  const tile = viewer.locator('.isv-pixel-tile[data-side=edited]')
  await page.getByRole('button', { name: '100%', exact: true }).click()
  await expect.poll(() => page.evaluate(() => window.failedLoads)).toBe(1)
  await expect(viewer).toHaveAttribute('data-preview', 'proxy')
  await expect(tile).toHaveCount(0)
  await expect(viewer.locator('.isv-photo canvas')).toBeVisible()

  await page.evaluate(() => (window.missingPatch = false))
  await expect(viewer).toHaveAttribute('data-limited', 'true')
  await expect(viewer.locator('.isv-quality')).toHaveCount(0)
  await viewer.getByRole('button', { name: '原片检查', exact: true }).click()
  await expect(viewer).toHaveAttribute('data-inspection', 'ready')
  const restored = await tile.evaluate((node: HTMLCanvasElement) => window.hdFixture.compare(node))
  expect(restored.changed).toBe(0)
  expect(restored.patch).toBeGreaterThan(100)
})

test('同一张照片切换硬件或重读时丢弃旧帧，草稿取消尚未获准的读取', async ({ page }) => {
  let reads = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === '/photo/grid') reads++
  })
  await page.clock.install()
  await page.evaluate(([w, h]) => window.hdFixture.mountLifecycle(w, h), [width, height])
  const viewer = page.locator('.isv-viewer')
  const change = async (action: Parameters<Window['hdFixture']['update']>[0]) => {
    const immediate = await viewer.evaluate((node, action) => {
      window.hdFixture.update(action)
      return node.getAttribute('data-preview')
    }, action)
    expect(immediate).toBe('proxy')
  }
  await page.getByRole('button', { name: '100%', exact: true }).click()
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  for (const action of ['hardware', 'reload'] as const) {
    await change(action)
    await expect(viewer).toHaveAttribute('data-preview', 'ready')
  }
  expect(await page.evaluate(() => window.renders.map((r) => r.hardware))).toEqual([false, true, true])

  await page.evaluate(() => {
    window.waitForMemory = new Promise<void>((resolve) => (window.unblock = resolve))
  })
  await change('reload')
  await expect.poll(() => page.evaluate(() => window.memoryChecks)).toBe(4)
  await change('draft')
  await page.evaluate(() => window.unblock())
  await page.clock.fastForward(1000)
  expect(await page.evaluate(() => window.memoryChecks)).toBe(4)
  expect(reads).toBe(4) // Initial proxy and three completed previews.
  await change('resume')
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  expect(reads).toBe(5)
})

function holdFirstRender() {
  const send = Worker.prototype.postMessage
  Worker.prototype.postMessage = function (message, ...args) {
    if (!message.automatic) return Reflect.apply(send, this, [message, ...args])
    Worker.prototype.postMessage = send
    document.body.dataset.stalled = 'true'
    window.unblock = () => Reflect.apply(send, this, [message, ...args])
    const stop = this.terminate.bind(this)
    this.terminate = () => {
      document.body.dataset.stalled = 'false'
      stop()
    }
  }
}

test('高清加载时反复缩放、平移和短暂适应仍完成原请求，手动检查复用就绪帧', async ({ page }) => {
  await page.clock.install()
  await page.evaluate(([w, h]) => window.hdFixture.mountLifecycle(w, h), [width, height])
  await page.evaluate(holdFirstRender)
  const viewer = page.locator('.isv-viewer')
  const actual = page.getByRole('button', { name: '100%', exact: true })
  await actual.click()
  await expect(page.locator('body')).toHaveAttribute('data-stalled', 'true')
  await expect(viewer).toHaveAttribute('data-preview', 'loading')
  await page.mouse.move(380, 210)
  await page.mouse.wheel(0, -180)
  await page.mouse.wheel(0, 135)
  await page.mouse.down()
  await page.mouse.move(310, 319, { steps: 5 })
  await page.mouse.up()
  await viewer.getByRole('button', { name: '适应', exact: true }).click()
  await expect(viewer).toHaveAttribute('data-preview', 'proxy')
  await actual.click()
  await viewer.getByTitle('缩小', { exact: true }).click()
  await page.clock.fastForward(500)
  await expect(page.locator('body')).toHaveAttribute('data-stalled', 'true')
  await expect(viewer).toHaveAttribute('data-preview', 'loading')
  await page.evaluate(() => window.unblock())
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  expect(await page.evaluate(() => window.memoryChecks)).toBe(1)
  await expect(viewer.locator('output')).toHaveText('80%')
  await viewer.getByRole('button', { name: '原片检查', exact: true }).click()
  await expect(viewer).toHaveAttribute('data-inspection', 'ready')
  await expect(viewer.locator('output')).toHaveText('100%')
  // An explicit inspection survives a model job even if it adopted the automatic frame.
  await page.evaluate(() => window.hdFixture.fullSize.run(undefined, async () => {}))
  await expect(viewer).toHaveAttribute('data-inspection', 'ready')
  await page.keyboard.press('Escape')
  await page.clock.fastForward(1000)
  await expect(viewer).toHaveAttribute('data-preview', 'proxy')
  await expect(viewer.locator('.isv-pixel-tile')).toHaveCount(0)
  expect(await page.evaluate(() => window.renders)).toHaveLength(1)
})

test('自动高清遇到临时内存不足会复查一次，持续不足时停住，下一次缩放可恢复', async ({ page }) => {
  await page.clock.install()
  await page.evaluate(([w, h]) => {
    window.availableGiB = 3
    return window.hdFixture.mountLifecycle(w, h)
  }, [width, height])
  const viewer = page.locator('.isv-viewer')
  await viewer.getByRole('button', { name: '100%', exact: true }).click()
  await expect(viewer).toHaveAttribute('data-limited', 'true')
  await expect(viewer).toHaveAttribute('data-preview', 'proxy')
  await expect(viewer.locator('.isv-quality')).toHaveCount(0)
  await page.evaluate(() => window.availableGiB = 8)
  await page.clock.fastForward(2000)
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  expect(await page.evaluate(() => window.memoryChecks)).toBe(2)
  await page.evaluate(() => {
    window.availableGiB = 3
    window.hdFixture.update('reload')
  })
  await expect(viewer).toHaveAttribute('data-limited', 'true')
  await expect.poll(() => page.evaluate(() => window.memoryChecks)).toBe(4)
  await page.clock.fastForward(10000)
  await expect(viewer).toHaveAttribute('data-limited', 'true')
  expect(await page.evaluate(() => window.memoryChecks)).toBe(4)
  expect(await page.evaluate(() => window.renders)).toHaveLength(1)
  await page.evaluate(() => window.availableGiB = 8)
  await viewer.getByTitle('缩小', { exact: true }).click()
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  expect(await page.evaluate(() => window.memoryChecks)).toBe(5)
})

for (const hardware of [false, true]) {
  test('普通图旋转、镜像、裁切和滤镜边界与导出一致 · ' + hardware, async ({ page }) => {
    const [w, h] = [2047, 1511]
    const bytes = await page.evaluate(([w, h]) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const ctx = c.getContext('2d')!
      const p = ctx.createImageData(w, h)
      for (let i = 0; i < p.data.length; i++) p.data[i] = i % 4 === 3 ? 255 : i * 97 % 251
      ctx.putImageData(p, 0, 0)
      return c.toDataURL().split(',')[1]
    }, [w, h])
    await page.route('https://imagestride.invalid/photo/grid', route =>
      route.fulfill({ contentType: 'image/png', body: Buffer.from(bytes, 'base64') }))
    await page.evaluate(([w, h, hw]) => window.hdFixture.mountRegion(w, h, hw, true), [w, h, hardware] as const)
    await page.getByRole('button', { name: '100%', exact: true }).click()
    const tile = page.locator('.isv-pixel-tile[data-side=edited]')
    await expect(tile).toBeVisible()
    expect(await page.evaluate(() => window.regions)).toHaveLength(1)
    expect((await tile.evaluate((c: HTMLCanvasElement) => window.hdFixture.compare(c))).changed).toBe(0)
  })

  test('自动模式 16 GiB · 调色区域跨缓存边界平移，复用解码并逐字节核对导出 · ' +
    (hardware ? '硬件优先' : 'CPU'), async ({ page }) => {
    const width = 3301, height = 2207
    const image = await page.evaluate(([w, h]) => {
      const c = document.createElement('canvas')
      c.width = w
      c.height = h
      const ctx = c.getContext('2d')!
      const p = ctx.createImageData(w, h)
      for (let i = 0; i < p.data.length; i += 4) {
        p.data[i] = i % 223
        p.data[i + 1] = (i * 7) % 253
        p.data[i + 2] = (i * 11) % 227
        p.data[i + 3] = i % 12 ? 255 : 129
      }
      ctx.putImageData(p, 0, 0)
      return c.toDataURL().split(',')[1]
    }, [width, height])
    let reads = 0
    const bytes = Buffer.from(image, 'base64')
    await page.route('https://imagestride.invalid/photo/grid', (route) => {
      reads++
      return route.fulfill({ contentType: 'image/png', body: bytes })
    })
    await page.evaluate(([w, h, hardware]) => {
      Object.assign((window as any).imageStride, {
        compact: true, memoryProfile: 'auto', previewMemory: async () => ({ ramGiB: 16, availableGiB: 3.5 }),
      })
      return window.hdFixture.mountRegion(w, h, hardware)
    }, [width, height, hardware] as const)
    const viewer = page.locator('.isv-viewer')
    const actual = viewer.getByRole('button', { name: '100%', exact: true })
    const tile = viewer.locator('.isv-pixel-tile')
    const sample = async () => {
      await expect(viewer).toHaveAttribute('data-preview', 'ready')
      const result = await tile.evaluate((node: HTMLCanvasElement) => window.hdFixture.compare(node))
      expect(result.changed).toBe(0)
      return result.x
    }
    if (!hardware) await page.evaluate(holdFirstRender)
    await actual.click()
    if (!hardware) {
      // Pan beyond overscan while the very first region is in flight.
      // Only one follow-up draw should be needed for the final viewport.
      await expect(page.locator('body')).toHaveAttribute('data-stalled', 'true')
      await page.mouse.move(110, 252)
      await page.mouse.down()
      await page.mouse.move(555, 252, { steps: 8 })
      await page.mouse.up()
      await expect(page.locator('body')).toHaveAttribute('data-stalled', 'true')
      await page.evaluate(() => window.unblock())
    }
    const x = await sample()
    await page.mouse.move(640, 252)
    await page.mouse.down()
    await page.mouse.move(563, 250, { steps: 4 })
    await page.mouse.up()
    expect(await sample()).toBeGreaterThan(x)
    await page.mouse.down()
    await page.mouse.move(120, 250, { steps: 7 })
    await expect(tile).toHaveCount(0)
    await page.mouse.up()
    expect(await sample()).toBeGreaterThan(x + 320)
    expect(reads).toBe(3) // Reference, proxy, one original in the retained worker.
    const { regions, renders } = await page.evaluate(() => ({ regions: window.regions, renders: window.renders }))
    expect(regions).toHaveLength(hardware ? 2 : 3)
    for (const pixels of regions) expect(pixels).toBeLessThan(width * height / 2)
    expect(renders.map((r) => r.encoded)).toEqual([false, true, ...Array(regions.length - 1).fill(false)])
    expect(renders.map((r) => r.accelerated)).toEqual(Array(1 + regions.length).fill(renders[0].accelerated))
    if (hardware && process.env.IMAGESTRIDE_REQUIRE_GPU) expect(renders[0].accelerated).toBe(true)
    await viewer.getByRole('button', { name: '适应', exact: true }).click()
    await expect(viewer).toHaveAttribute('data-preview', 'proxy')
    await actual.click()
    await sample()
    expect(reads).toBe(3)
    await page.evaluate(() => {
      void window.hdFixture.fullSize.run(undefined, () => new Promise<void>((done) => { window.unblock = done }))
    })
    await expect(viewer).toHaveAttribute('data-preview', 'proxy')
    await expect(tile).toHaveCount(0)
    await page.waitForTimeout(400)
    expect(reads).toBe(3)
    // Free RAM must not turn a warm reader into a second full-image job.
    await page.evaluate(() => {
      window.regions = []
      Object.assign((window as any).imageStride, {
        compact: false, previewMemory: async () => ({ ramGiB: 32, availableGiB: 9 }),
      })
      window.unblock()
    })
    const offset = await sample()
    await page.waitForTimeout(900)
    expect(await page.evaluate(() => window.regions)).toHaveLength(1)
    await page.mouse.move(110, 252)
    await page.mouse.down()
    await page.mouse.move(630, 252, { steps: 7 })
    await page.mouse.up()
    expect(await sample()).toBeLessThan(offset - 320)
    const areas = await page.evaluate(() => window.regions)
    expect(areas).toHaveLength(2)
    for (const area of areas) expect(area).toBeLessThan(width * height / 2)
    expect(reads).toBe(4)
    await page.evaluate(() => {
      window.availableGiB = 2
      ;(window as any).imageStride.previewMemory = async () => ({ ramGiB: 32, availableGiB: 2 })
    })
    await expect(viewer).toHaveAttribute('data-limited', 'true')
    await expect(tile).toHaveCount(0)
    expect(reads).toBe(4)
  })
}
