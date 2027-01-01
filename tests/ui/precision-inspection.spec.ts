import { fileURLToPath } from 'node:url'
import { expect, test, type Page } from '@playwright/test'
import { build } from 'vite'
import { encodeRgb16 } from '../../src/engine/precision/encode'
import { mesh } from '../fixtures/portrait'

declare global {
  interface Window {
    inspectTest: typeof import('../fixtures/precision-inspection')
    memoryReads: number
    fitBudgetReads: number
    fitFreeGiB: number
    returnedFrames: ImageBitmap[]
    regionWorkers: Set<Worker>
  }
}

test.use({
  viewport: { width: 760, height: 480 },
  launchOptions: { executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM },
})
let script: string, style: string
test.beforeAll(async () => {
  const entry = fileURLToPath(new URL('../fixtures/precision-inspection.tsx', import.meta.url))
  const result = await build({
    configFile: false, logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    esbuild: { jsx: 'automatic' },
    build: { write: false, target: 'es2022', lib: { entry, formats: ['iife'], name: 'inspectTest' } },
  })
  if (!Array.isArray(result)) throw Error('Inspection fixture build failed')
  for (const part of result[0].output) {
    if (part.type === 'chunk' && part.isEntry) script = part.code
    if (part.type === 'asset' && part.fileName.endsWith('.css')) style = String(part.source)
  }
})

const url = 'https://imagestride.invalid/'
async function open(page: Page, mode: Parameters<Window['inspectTest']['mount']>[0], revision = 'cached') {
  const reads: string[] = []
  await page.route(url, route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><body style="height:100vh;margin:0">' }))
  await page.route(url + 'linear-revision/grid', route => route.fulfill({ body: revision }))
  await page.route(/\/(linear|photo)\/grid/, async route => {
    reads.push(new URL(route.request().url()).pathname)
    if (mode !== 'png16' && mode !== 'png16-cold') return route.fulfill({ status: 404 })
    const width = 1536, height = 960
    const data = new Uint16Array(width * height * 3).fill(32768)
    const png = await encodeRgb16({ width, height, data }, 'png')
    return route.fulfill({ contentType: 'image/png', body: Buffer.from(await png.arrayBuffer()) })
  })
  await page.goto(url)
  await page.evaluate(() => {
    window.memoryReads = 0
    window.returnedFrames = []
    window.regionWorkers = new Set()
    Object.assign(window, { imageStride: { compact: false, async previewMemory() {
      window.memoryReads++
      // Test the bounded region cache independently of the idle full frame.
      return { ramGiB: 16, availableGiB: window.fitFreeGiB ?? 6 }
    } } })
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message, ...args) {
      if (message.source && message.domain) window.regionWorkers.add(this)
      if (message.display) this.addEventListener('message', ({ data }) => {
        if (data.result instanceof ImageBitmap) window.returnedFrames.push(data.result)
      }, { once: true })
      return Reflect.apply(send, this, [message, ...args])
    }
  })
  await page.addStyleTag({ content: style })
  await page.addScriptTag({ content: script })
  await page.evaluate(mode => window.inspectTest.mount(mode), mode)
  if (mode !== 'color') await page.getByRole('button', { name: '100%', exact: true }).click()
  return reads
}

// Independent area integral of the alternating columns after +1 EV clips
// the white columns. A fractional footprint need not average to 50%.
async function calibratedSample(page: Page, nativeWidth = 2048) {
  const width = await page.locator('.isv-photo').evaluate(el =>
    Math.round(el.getBoundingClientRect().width * devicePixelRatio))
  const end = nativeWidth / width
  const white = Math.floor(end / 2) + Math.max(0, end % 2 - 1)
  const value = Math.round(255 * (1.055 * (white / end) ** (1 / 2.4) - .055))
  return [width, Math.round(width * 1344 / 2048), value]
}

test('Idle RAW grade reduces the native result to the physical fit grid without claiming 1:1', async ({ page }) => {
  const reads = await open(page, 'color')
  const canvas = page.locator('.isv-photo canvas')
  const sample = () => canvas.evaluate((c: HTMLCanvasElement) =>
    [c.width, c.height, ...c.getContext('2d')!.getImageData(0, 0, 1, 1).data])
  expect(await sample()).toEqual([1024, 672, 255, 255, 255, 255])
  await expect(canvas).toHaveAttribute('data-color-fit', 'true')
  const [w, h, value] = await calibratedSample(page)
  expect(await sample()).toEqual([w, h, value, value, value, 255])
  await expect(page.locator('.isv-viewer')).toHaveAttribute('data-preview', 'proxy')
  expect(await page.evaluate(() => window.returnedFrames.map(f => f.width))).toEqual([0])
  expect(await page.evaluate(() => window.inspectTest.resident())).toBe(true)
  expect(reads).toEqual([])
})

test('A stale revision after the fit render cannot overwrite the proxy or decode another RAW', async ({ page }) => {
  const reads = await open(page, 'color')
  let revisions = 0
  await page.route(url + 'linear-revision/grid', route => route.fulfill({ body: ++revisions === 1 ? 'cached' : 'new' }))
  await expect.poll(() => revisions).toBe(2)
  await expect.poll(() => page.evaluate(() => window.returnedFrames.map(f => f.width))).toEqual([0])
  await expect(page.locator('.isv-photo canvas')).not.toHaveAttribute('data-color-fit', 'true')
  await expect(page.locator('.isv-progress')).toHaveText('适屏校色失败')
  expect(reads).toEqual([])
})

test('A new gesture preempts idle colour work before the sensor copy', async ({ page }) => {
  const reads = await open(page, 'color')
  let resume!: () => void
  const hold = new Promise<void>(resolve => { resume = resolve })
  const request = page.waitForRequest(url + 'linear-revision/grid')
  await page.route(url + 'linear-revision/grid', async route => {
    await hold
    await route.fulfill({ body: 'cached' })
  })
  await request
  await expect(page.locator('.isv-progress')).toHaveText('正在校准适屏预览…')
  await page.mouse.down()
  resume()
  await page.mouse.up()
  await page.waitForTimeout(100)
  expect(await page.evaluate(() => window.returnedFrames.length)).toBe(0)
  expect(await page.evaluate(() => window.inspectTest.resident())).toBe(true)
  // This click did not change the edit. The same view should still settle.
  await expect(page.locator('.isv-photo canvas')).toHaveAttribute('data-color-fit', 'true')
  expect(await page.evaluate(() => window.returnedFrames.map(f => f.width))).toEqual([0])
  expect(reads).toEqual([])
})

test('Low memory leaves the fit canvas and the only RAW buffer untouched', async ({ page }) => {
  const reads = await open(page, 'color')
  let checks = 0
  await page.route(url + 'linear-revision/grid', route => { checks++; return route.fulfill({ body: 'cached' }) })
  await page.evaluate(() => {
    window.memoryReads = 0
    Object.assign((window as Window & { imageStride: object }).imageStride, { async previewMemory() {
      window.memoryReads++
      return { ramGiB: 16, availableGiB: 2 }
    } })
  })
  await expect.poll(() => page.evaluate(() => window.memoryReads)).toBeGreaterThan(0)
  expect(await page.evaluate(() => window.inspectTest.resident())).toBe(true)
  expect(await page.evaluate(() => window.returnedFrames.length)).toBe(0)
  expect(checks).toBe(0)
  expect(reads).toEqual([])
  await expect(page.locator('.isv-photo canvas')).not.toHaveAttribute('data-color-fit', 'true')
})

async function blockFirstColorPass(page: Page, cause: 'memory' | 'slot') {
  await page.clock.install()
  const reads = await open(page, 'color')
  const original = await page.locator('.isv-photo canvas').elementHandle()
  const sample = () => original.evaluate((c: HTMLCanvasElement) => [
    c === document.querySelector('.isv-photo canvas'), c.width, c.height,
    ...c.getContext('2d')!.getImageData(0, 0, 1, 1).data,
  ])
  // The shared periodic monitor already holds its read function. Count just
  // the fresh admission checks, not its unrelated periodic samples.
  const held = await page.evaluate(cause => {
    window.fitBudgetReads = 0
    window.fitFreeGiB = cause === 'memory' ? 2 : 6
    Object.assign((window as Window & { imageStride: object }).imageStride, { async previewMemory() {
      window.fitBudgetReads++
      return { ramGiB: 16, availableGiB: window.fitFreeGiB }
    } })
    return cause === 'memory' || window.inspectTest.holdPreview()
  }, cause)
  expect(held).toBe(true)
  await page.clock.fastForward(1700)
  await expect.poll(() => page.evaluate(() => window.fitBudgetReads)).toBe(1)
  expect(await sample()).toEqual([true, 1024, 672, 255, 255, 255, 255])
  expect(await page.evaluate(() => window.returnedFrames.length)).toBe(0)
  return { reads, sample }
}

for (const cause of ['memory', 'slot'] as const) {
  test('One fit pass on recovery without polling during persistent ' + cause, async ({ page }) => {
    const { reads, sample } = await blockFirstColorPass(page, cause)
    await page.clock.runFor(15_000)
    expect(await page.evaluate(() => window.fitBudgetReads)).toBe(1)
    expect(await sample()).toEqual([true, 1024, 672, 255, 255, 255, 255])
    await page.evaluate(cause => {
      if (cause === 'memory') window.fitFreeGiB = 6
      else window.inspectTest.releasePreview()
    }, cause)
    await page.clock.runFor(8_000)
    const [w, h, value] = await calibratedSample(page)
    await expect.poll(sample).toEqual([true, w, h, value, value, value, 255])
    expect(await page.evaluate(() => window.returnedFrames.length)).toBe(1)
    expect(reads).toEqual([])
  })

  test('Idle RAW grade recovers on the same canvas after temporary ' + cause + ' pressure', async ({ page }) => {
    const { reads, sample } = await blockFirstColorPass(page, cause)
    // Only restore resources. No new gesture, focus, view, edit or revision.
    await page.evaluate(cause => {
      if (cause === 'memory') window.fitFreeGiB = 6
      else window.inspectTest.releasePreview()
    }, cause)
    await page.clock.fastForward(3200)
    const [w, h, value] = await calibratedSample(page)
    await expect.poll(sample).toEqual([true, w, h, value, value, value, 255])
    expect(await page.evaluate(() => window.returnedFrames.map(f => f.width))).toEqual([0])
    expect(await page.evaluate(() => window.inspectTest.resident())).toBe(true)
    expect(reads).toEqual([])
  })
}

test('A new gesture and photo switch cancel deferred fit colour', async ({ page }) => {
  const { reads } = await blockFirstColorPass(page, 'memory')
  await page.mouse.down()
  await page.evaluate(() => { window.fitFreeGiB = 6 })
  await page.clock.fastForward(5000)
  expect(await page.evaluate(() => window.fitBudgetReads)).toBe(1)
  await page.mouse.up()
  await page.evaluate(() => window.inspectTest.mount('cold', 'other'))
  await expect(page.locator('.isv-photo canvas')).toHaveAttribute('height', '704')
  await page.clock.fastForward(15_000)
  expect(await page.evaluate(() => window.returnedFrames.length)).toBe(0)
  await expect(page.locator('.isv-photo canvas')).not.toHaveAttribute('data-color-fit', 'true')
  expect(reads).toEqual([])
})

test('Idle RAW grade stops retrying under persistent memory pressure', async ({ page }) => {
  const { reads, sample } = await blockFirstColorPass(page, 'memory')
  // A pressure subscription replaces blind retries.
  await page.clock.runFor(35_000)
  expect(await page.evaluate(() => window.fitBudgetReads)).toBe(1)
  expect(await sample()).toEqual([true, 1024, 672, 255, 255, 255, 255])
  expect(await page.evaluate(() => window.returnedFrames.length)).toBe(0)
  expect(await page.evaluate(() => window.inspectTest.resident())).toBe(true)
  expect(reads).toEqual([])
})

const tile = '.isv-pixel-tile[data-side=edited]'
for (const full of [false, true]) {
  test('Classic repair keeps the verified 1:1 view through commit · ' + (full ? 'whole frame' : 'region'), async ({ page }) => {
    if (full) await page.setViewportSize({ width: 1000, height: 840 })
    const reads = await open(page, 'portrait')
    const viewer = page.locator('.isv-viewer')
    const pixel = () => page.locator(tile).evaluate((c: HTMLCanvasElement) => c.getContext('2d')!
      .getImageData(768 - 50 - Number(c.dataset.offsetX), 480 + 16 - Number(c.dataset.offsetY), 1, 1).data[0])
    await expect(viewer).toHaveAttribute('data-preview', 'ready')
    expect(await pixel()).toBe(135)
    const first = await page.locator(tile).elementHandle()
    // Observe actual presentation, including a stale draft that might be
    // overwritten before the test gets to sample the final pixels.
    await first.evaluate(node => {
      const ctx = (node as HTMLCanvasElement).getContext('2d')!
      const draw = ctx.drawImage
      ctx.drawImage = function (...args) {
        Reflect.apply(draw, this, args)
        node.setAttribute('data-paints', String(Number(node.getAttribute('data-paints')) + 1))
      }
    })
    let resume!: () => void, checks = 0
    const hold = new Promise<void>(resolve => { resume = resolve })
    await page.route(url + 'linear-revision/grid', async route => {
      checks++
      await hold
      await route.fulfill({ body: 'cached' })
    })
    await page.evaluate(points => window.inspectTest.repair(points, 35, false), mesh())
    await expect(viewer).toHaveAttribute('data-preview', 'loading')
    await expect(viewer.locator('.isv-progress')).toHaveText('调整更新中…')
    // A wide viewport uses the same live reader as a tight face crop.
    await expect.poll(() => checks).toBe(1)
    await page.evaluate(points => window.inspectTest.repair(points, 100, true), mesh())
    await expect(viewer).toHaveAttribute('data-preview', 'loading')
    expect(await pixel()).toBe(135)
    resume()
    await expect(viewer).toHaveAttribute('data-preview', 'ready')
    await expect(viewer.locator('.isv-progress')).toHaveCount(0)
    expect(await first.evaluate(node => node.isConnected && node.getAttribute('data-paints'))).toBe('1')
    expect(await pixel()).toBe(198)
    expect(await page.evaluate(() => window.returnedFrames.filter(f => f.width).length)).toBe(1)
    expect(reads).toEqual([])
  })
}

test('1:1 waits for the RGB16 budget before retrying the same view', async ({ page }) => {
  await page.clock.install()
  // Enough for a small preview, below the RGB16 minimum of 2.5 GiB.
  await page.addInitScript(() => { window.fitFreeGiB = 2.35 })
  const reads = await open(page, 'png16')
  await expect(page.locator('.isv-viewer')).toHaveAttribute('data-limited', 'true')
  await page.evaluate(() => {
    window.fitBudgetReads = 0
    Object.assign((window as Window & { imageStride: object }).imageStride, { async previewMemory() {
      window.fitBudgetReads++
      return { ramGiB: 16, availableGiB: window.fitFreeGiB }
    } })
  })
  await page.clock.runFor(10_000)
  await expect(page.locator('.isv-progress')).toContainText('原尺寸受限')
  expect(await page.evaluate(() => window.fitBudgetReads)).toBe(0)
  await page.evaluate(() => { window.fitFreeGiB = 6 })
  await page.clock.runFor(3000)
  await expect(page.locator(tile)).toBeVisible()
  expect(await page.evaluate(() => window.returnedFrames.length)).toBe(1)
  expect(reads).toEqual([])
})

for (const mode of ['raw', 'png16'] as const) {
  test('High-depth inspection · ' + mode + ' automatic 1:1, pan and release', async ({ page }) => {
    const reads = await open(page, mode)
    const viewer = page.locator('.isv-viewer')
    const inspect = () => page.locator(tile).evaluate((canvas: HTMLCanvasElement) => window.inspectTest.measure(canvas))
    await expect(viewer).toHaveAttribute('data-preview', 'ready')
    const first = await inspect()
    expect(first.error).toBeLessThanOrEqual(1)
    await page.mouse.move(625, 180)
    await page.mouse.down()
    await page.mouse.move(115, 180, { steps: 5 })
    if (mode === 'raw') {
      await expect(viewer).toHaveAttribute('data-preview', 'loading')
      const during = await page.locator(tile).evaluate((c: HTMLCanvasElement) => ({
        overlap: window.inspectTest.measure(c, 96),
        gap: Array.from(c.getContext('2d')!.getImageData(c.width - 20, 100, 1, 1).data),
      }))
      expect(during.overlap.x).toBeGreaterThan(first.x + 400)
      expect(during.overlap.error).toBeLessThanOrEqual(1)
      expect(during.gap).toEqual([0, 255, 128, 255])
    }
    await page.mouse.up()
    await expect(viewer).toHaveAttribute('data-preview', 'ready')
    const next = await inspect()
    expect(next.x).toBeGreaterThan(first.x)
    expect(next.error).toBeLessThanOrEqual(1)
    const sizes = await page.evaluate(() => window.returnedFrames.map(frame => [frame.width, frame.height]))
    if (mode === 'raw') {
      expect(sizes).toHaveLength(2)
      expect(await page.evaluate(() => window.regionWorkers.size)).toBe(1)
      // The first region fits the cache. Returning needs no worker render.
      expect(sizes[0][0] * sizes[0][1] * 4).toBeLessThanOrEqual(32 * 1024 ** 2)
      expect(sizes[0][0]).toBeGreaterThan(0)
      await page.mouse.down()
      await page.mouse.move(625, 180, { steps: 5 })
      await page.mouse.up()
      await expect(viewer).toHaveAttribute('data-preview', 'ready')
      const restored = await inspect()
      expect(restored.x).toBe(first.x)
      expect(restored.error).toBeLessThanOrEqual(1)
      expect(await page.evaluate(() => window.returnedFrames.length)).toBe(2)
      expect(sizes[1][0]).toBeLessThan(3201)
      expect(sizes[1][1]).toBeLessThan(2201)
    }
    expect((await inspect()).error).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => window.inspectTest.resident())).toBe(true)
    await page.evaluate(() => window.inspectTest.mount('cold', 'other'))
    await expect(page.locator(tile)).toHaveCount(0)
    expect(reads).toEqual([])
    const released = await page.evaluate(() => window.returnedFrames.map(frame => frame.width))
    expect(released.length).toBeGreaterThan(0)
    expect(released.every(width => !width)).toBe(true)
  })
}

test('A late 88% render cannot replace native pixels at 131% and is reusable on return', async ({ page }) => {
  const reads = await open(page, 'raw')
  const viewer = page.locator('.isv-viewer')
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  const first = await page.locator(tile).elementHandle()
  const pane = await page.locator('.isv-pane').boundingBox()
  await page.mouse.move(pane!.x + pane!.width / 2, pane!.y + pane!.height / 2)
  let checks = 0, resume!: () => void
  let hold = new Promise<void>(done => { resume = done })
  await page.route(url + 'linear-revision/grid', async route => {
    checks++
    await hold
    await route.fulfill({ body: 'cached' })
  })
  const wheel = async (delta: number, percent: number) => {
    await page.mouse.wheel(0, delta)
    await expect(viewer.locator('output')).toHaveText(percent + '%')
  }
  await wheel(64, 88)
  await expect.poll(() => checks).toBe(1)
  await expect(viewer).toHaveAttribute('data-preview', 'loading')
  await expect(viewer.locator('.isv-progress')).toHaveText('正在更新清晰度…')
  const sample = () => first.evaluate(node => {
    const c = node as HTMLCanvasElement
    // Follow a fixed photograph point even when a wheel anchor rounds by a pixel.
    const x = Math.floor(Number(c.dataset.imageWidth) / 2) - Number(c.dataset.offsetX)
    const y = Math.floor(Number(c.dataset.imageHeight) / 2) - Number(c.dataset.offsetY)
    return Array.from(c.getContext('2d')!.getImageData(x, y, 8, 8).data)
  })
  expect((await sample()).every((value, i) => i % 4 === 3 ? value === 255 : value <= 189)).toBe(true)
  await wheel(-200, 131)
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  const native = await sample()
  resume()
  await expect.poll(() => checks).toBe(2)
  expect(await sample()).toEqual(native)
  await wheel(200, 88)
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  const previous = checks
  hold = new Promise<void>(done => { resume = done })
  await wheel(-200, 131)
  await expect.poll(() => checks).toBeGreaterThan(previous)
  await expect(viewer).toHaveAttribute('data-preview', 'loading')
  expect(await sample()).toEqual(native)
  resume()
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  expect(await first.evaluate(node => node.isConnected)).toBe(true)
  expect(await sample()).toEqual(native)
  expect(await page.evaluate(() => window.returnedFrames.length)).toBe(2)
  expect(reads).toEqual([])
})

for (const mode of ['cold', 'stale', 'large', 'png16-cold'] as const) {
  test('Automatic inspection avoids speculative decode · ' + mode, async ({ page }) => {
    const reads = await open(page, mode === 'stale' ? 'raw' : mode, 'changed')
    await expect.poll(() => page.evaluate(() => window.memoryReads)).toBeGreaterThan(0)
    if (mode === 'stale') await expect.poll(() => page.evaluate(() => window.inspectTest.resident())).toBe(false)
    await expect(page.locator('.isv-viewer')).toHaveAttribute('data-preview', 'proxy')
    expect(reads).toEqual([])
    await expect(page.locator(tile)).toHaveCount(0)
    await expect(page.locator('.isv-check')).toHaveCount(0)
  })
}

test('Busy fit colour worker is terminated on pointerdown without consuming the resident sensor', async ({ page }) => {
  const reads = await open(page, 'color')
  await page.evaluate(() => {
    const send = Worker.prototype.postMessage, terminate = Worker.prototype.terminate
    const mark = document.body.dataset
    let rendering: Worker | undefined
    Worker.prototype.postMessage = function (job, ...rest) {
      if (job.source?.data instanceof ArrayBuffer && job.maxEdge === 0 && !job.returnInput && !job.domain) {
        rendering = this
        const buffer = job.source.data
        const sent = Reflect.apply(send, this, [job, ...rest])
        mark.fitDispatched = String(buffer.byteLength === 0)
        document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
        return sent
      }
      return Reflect.apply(send, this, [job, ...rest])
    }
    Worker.prototype.terminate = function () {
      if (rendering === this) mark.fitTerminated = 'true'
      return Reflect.apply(terminate, this, [])
    }
  })
  await expect(page.locator('body')).toHaveAttribute('data-fit-dispatched', 'true')
  await expect(page.locator('body')).toHaveAttribute('data-fit-terminated', 'true')
  expect(await page.evaluate(() => window.inspectTest.resident())).toBe(true)
  expect(await page.evaluate(() => window.returnedFrames.length)).toBe(0)
  await expect(page.locator('.isv-photo canvas')).not.toHaveAttribute('data-color-fit', 'true')
  expect(reads).toEqual([])
})

async function calibratedTile(page: Page) {
  const reads = await open(page, 'color')
  const expected = await calibratedSample(page)
  await expect.poll(() => page.evaluate(() => window.inspectTest.statistic())).toEqual(expected)
  await page.getByRole('button', { name: '100%', exact: true }).click()
  await expect(page.locator(tile)).toBeVisible()
  return { reads, expected }
}

const fitAgain = (page: Page) => page.getByRole('button', { name: '适应', exact: true }).click()
const readFit = (page: Page) => page.locator('.isv-photo canvas').evaluate((c: HTMLCanvasElement) =>
  [c.width, c.height, c.getContext('2d')!.getImageData(0, 0, 1, 1).data[0]])

test('A pending edit keeps the fit pixels until its first new working frame', async ({ page }) => {
  await open(page, 'color')
  const canvas = page.locator('.isv-photo canvas')
  await expect(canvas).toHaveAttribute('data-color-fit', 'true')
  const before = await readFit(page)
  await page.evaluate(points => window.inspectTest.repair(points, 35, false), mesh())
  await expect(page.locator('.isv-progress')).toHaveText('调整更新中…')
  await expect(canvas).not.toHaveAttribute('data-color-fit', 'true')
  expect(await readFit(page)).toEqual(before)
  await page.evaluate(() => window.inspectTest.change('undo'))
  await expect(canvas).toHaveAttribute('data-color-fit', 'true')
  await expect(page.locator('.isv-progress')).toHaveCount(0)
  expect(await readFit(page)).toEqual(before)
})

test('Return to calibrated fit uses the first visible grid without another worker', async ({ page }) => {
  // Fit ratio just above the warm native inspection threshold of 0.95.
  await page.setViewportSize({ width: 1024, height: 734 })
  const { reads, expected } = await calibratedTile(page)
  const before = await page.evaluate(() => window.returnedFrames.length)
  await page.evaluate(() => {
    const view = document.querySelector('.isv-photo')!
    const observer = new MutationObserver(() => {
      const c = view.querySelector('canvas:not(.isv-pixel-tile)')
      if (!(c instanceof HTMLCanvasElement)) return
      view.setAttribute('data-first', String(c.getContext('2d')!.getImageData(0, 0, 1, 1).data[0]))
      observer.disconnect()
    })
    observer.observe(view, { childList: true })
  })
  await fitAgain(page)
  await expect(page.locator('.isv-photo')).toHaveAttribute('data-first', String(expected[2]))
  expect(await readFit(page)).toEqual(expected)
  expect(await page.evaluate(() => window.inspectTest.statistic())).toEqual(expected)
  await page.getByRole('button', { name: '100%', exact: true }).click()
  await expect(page.locator(tile)).toBeVisible()
  // The same committed photo keeps its calibrated whole-image histogram while magnified.
  expect(await page.evaluate(() => window.inspectTest.statistic())).toEqual(expected)
  expect(await page.evaluate(() => window.returnedFrames.length)).toBe(before)
  expect(reads).toEqual([])
})

test('Return to calibrated fit rejects changed sensor on disk', async ({ page }) => {
  const { reads } = await calibratedTile(page)
  await page.route(url + 'linear-revision/grid', route => route.fulfill({ body: 'replaced' }))
  await fitAgain(page)
  await expect(page.locator(tile)).toHaveCount(0)
  expect(await readFit(page)).toEqual([1024, 672, 255])
  expect(await page.evaluate(() => window.inspectTest.statistic())).toBeNull()
  expect(reads).toEqual([])
})

test('Return to calibrated fit drops the parked canvas under pressure', async ({ page }) => {
  await calibratedTile(page)
  const reads = await page.evaluate(() => { window.fitFreeGiB = 2; return window.memoryReads })
  await expect.poll(() => page.evaluate(() => window.memoryReads)).toBeGreaterThan(reads)
  await fitAgain(page)
  await expect(page.locator(tile)).toHaveCount(0)
  expect(await readFit(page)).toEqual([1024, 672, 255])
})

test('Return to calibrated fit invalidates on edit, undo, crop, reload and switch', async ({ page }) => {
  const { expected } = await calibratedTile(page)
  await page.evaluate(() => window.inspectTest.change('edit'))
  await expect.poll(() => page.evaluate(() => window.inspectTest.statistic())).toBeNull()
  await fitAgain(page)
  expect(await readFit(page)).toEqual([1024, 672, 255])
  await page.evaluate(() => window.inspectTest.change('undo'))
  await expect.poll(() => page.evaluate(() => window.inspectTest.statistic())).toEqual(expected)
  // At the previous pane size the cropped proxy would need upscaling.
  await page.setViewportSize({ width: 500, height: 340 })
  await page.evaluate(() => window.inspectTest.change('crop'))
  await expect.poll(() => readFit(page)).toEqual([512, 336, 255])
  await expect.poll(() => page.evaluate(() => window.inspectTest.statistic())).toEqual(await calibratedSample(page, 1024))
  await page.evaluate(() => window.inspectTest.change('reload'))
  await expect.poll(() => readFit(page)).toEqual([512, 336, 255])
  await page.evaluate(() => window.inspectTest.mount('cold', 'other'))
  await expect(page.locator('.isv-photo canvas')).toHaveAttribute('height', '704')
  expect(await page.evaluate(() => window.inspectTest.statistic())).toBeNull()
})

test('A later gesture cancels pending fit validation and keeps the active tile', async ({ page }) => {
  const { expected } = await calibratedTile(page)
  let resume!: () => void
  const held = new Promise<void>(resolve => { resume = resolve })
  await page.clock.install()
  await page.clock.pauseAt(new Date(Date.now() + 2000))
  const pending = page.waitForRequest(url + 'linear-revision/grid')
  await page.route(url + 'linear-revision/grid', async route => {
    await held
    await route.fulfill({ body: 'cached' })
  })
  await fitAgain(page)
  await pending
  await page.mouse.move(100, 100)
  await page.mouse.down()
  resume()
  await page.clock.fastForward(500)
  await page.mouse.up()
  await expect(page.locator(tile)).toBeVisible()
  await fitAgain(page)
  await expect.poll(() => readFit(page)).toEqual(expected)
})

for (const delay of [100, 350]) test('Fit validates the source without blocking navigation · ' + delay, async ({ page }) => {
  const { expected } = await calibratedTile(page)
  await page.clock.install()
  await page.clock.pauseAt(new Date(Date.now() + 2000))
  let resume!: () => void
  const held = new Promise<void>(resolve => { resume = resolve })
  const pending = page.waitForRequest(url + 'linear-revision/grid')
  await page.route(url + 'linear-revision/grid', async route => {
    await held
    await route.fulfill({ body: 'cached' })
  })
  await fitAgain(page)
  await pending
  await page.clock.fastForward(delay)
  if (delay > 150) {
    await expect(page.locator(tile)).toHaveCount(0)
    await expect(page.locator('.isv-photo canvas')).not.toHaveAttribute('data-color-fit', 'true')
    resume()
    await page.clock.resume()
  } else {
    await expect(page.locator(tile)).toBeVisible()
    resume()
  }
  await expect.poll(() => readFit(page)).toEqual(expected)
})

import { PNG } from 'pngjs'
for (const kind of ['png8', 'png16', 'jpeg'] as const) {
  test('Unified selected source calibrates before export · ' + kind, async ({ page }) => {
    const reads: string[] = []
    const width = 6144, height = 4000
    let bytes: Buffer
    if (kind === 'png16') {
      const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => Math.floor(i / 3) % 2 ? 65535 : 0)
      bytes = Buffer.from(await (await encodeRgb16({ width, height, data }, 'png')).arrayBuffer())
    } else {
      const png = new PNG({ width, height })
      for (let i = 0; i < png.data.length; i += 4) {
        const v = (i / 4) % 2 ? 255 : 0
        png.data.set([v, v, v, 255], i)
      }
      bytes = PNG.sync.write(png)
    }
    await page.route(url, route => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><body style="height:100vh;margin:0">' }))
    await page.route(url + 'linear-revision/grid', route => route.fulfill({ body: 'revision1' }))
    await page.goto(url)
    await page.evaluate(() => Object.assign(window, { imageStride: {
      compact: false, memoryProfile: 'auto', async previewMemory() { return { ramGiB: 16, availableGiB: 12 } },
    } }))
    if (kind === 'jpeg') {
      const encoded = await page.evaluate(async ({ width, height }) => {
        const canvas = document.createElement('canvas')
        canvas.width = width; canvas.height = height
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, width, height)
        ctx.fillStyle = '#fff'
        for (let x = 1; x < width; x += 2) ctx.fillRect(x, 0, 1, height)
        return canvas.toDataURL('image/jpeg', 1).split(',')[1]
      }, { width, height })
      bytes = Buffer.from(encoded, 'base64')
    }
    await page.route(/\/photo\/grid(?:\?.*)?$/, route => {
      reads.push('original')
      return route.fulfill({ body: bytes, contentType: kind === 'jpeg' ? 'image/jpeg' : 'image/png' })
    })
    await page.addStyleTag({ content: style })
    await page.addScriptTag({ content: script })
    page.on('console', message => console.log('browser:', message.text()))
    page.on('pageerror', error => console.log('pageerror:', error.message))
    await page.evaluate(kind => window.inspectTest.mountUnified(kind), kind)
    const initial = await page.evaluate(() => window.inspectTest.unifiedDebug())
    expect(initial.resident).toBe(true)
    console.log('unified', kind, reads, initial)
    const canvas = page.locator('.isv-photo canvas')
    await expect(canvas).toHaveAttribute('data-color-fit', 'true', { timeout: 45_000 })
    const comparison = await canvas.evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
      const reference = Array.from({ length: c.width }, (_, x) => {
        const integral = (t: number) => Math.floor(t / 2) + Math.max(0, t % 2 - 1)
        const step = 6144 / c.width
        const white = (integral((x + 1) * step) - integral(x * step)) / step
        return Math.round(255 * (1.055 * white ** (1 / 2.4) - .055))
      })
      let max = 0
      for (let i = 0; i < data.length; i += 4) {
        const expected = reference[(i / 4) % c.width]
        max = Math.max(max, Math.abs(data[i] - expected), Math.abs(data[i + 1] - expected),
          Math.abs(data[i + 2] - expected), Math.abs(data[i + 3] - 255))
      }
      return { value: data[0], width: c.width, height: c.height, max }
    })
    expect(comparison.width).toBe(await canvas.evaluate(c =>
      Math.round(c.getBoundingClientRect().width * devicePixelRatio)))
    expect(comparison.max).toBeLessThanOrEqual(kind === 'jpeg' ? 4 : 1)
    console.log('corrected', kind, comparison, reads.length)
    expect(reads).toEqual(['original'])
    expect(await page.evaluate(() => window.inspectTest.unifiedResident())).toBe(true)
  })
}

test('Unified PNG16 resumes fit colour after temporary competing work without rereading', async ({ page }) => {
  const width = 6144, height = 1024
  const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => Math.floor(i / 3) % 2 ? 65535 : 0)
  const bytes = Buffer.from(await (await encodeRgb16({ width, height, data }, 'png')).arrayBuffer())
  let reads = 0
  await page.route(url, route => route.fulfill({ contentType: 'text/html',
    body: '<!doctype html><body style="height:100vh;margin:0">' }))
  await page.route(url + 'linear-revision/grid', route => route.fulfill({ body: 'revision1' }))
  await page.route(/\/photo\/grid(?:\?.*)?$/, route => {
    reads++
    return route.fulfill({ body: bytes, contentType: 'image/png' })
  })
  await page.goto(url)
  await page.evaluate(() => Object.assign(window, { imageStride: {
    compact: false, memoryProfile: 'auto', async previewMemory() { return { ramGiB: 16, availableGiB: 12 } },
  } }))
  await page.addStyleTag({ content: style })
  await page.addScriptTag({ content: script })
  await page.evaluate(({ width, height }) => window.inspectTest.mountUnified('png16', width, height), { width, height })
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
  expect(await page.evaluate(() => window.inspectTest.unifiedResident())).toBe(true)
  expect(await page.evaluate(() => window.inspectTest.holdPreview())).toBe(true)
  const canvas = page.locator('.isv-photo canvas')
  await page.waitForTimeout(1700)
  await expect(canvas).not.toHaveAttribute('data-color-fit', 'true')
  expect(reads).toBe(1)
  await page.evaluate(() => window.inspectTest.releasePreview())
  await expect(canvas).toHaveAttribute('data-color-fit', 'true', { timeout: 30_000 })
  const [, , value] = await calibratedSample(page, 6144)
  expect(await canvas.evaluate((c: HTMLCanvasElement) =>
    Array.from(c.getContext('2d')!.getImageData(0, 0, 1, 1).data))).toEqual([value, value, value, 255])
  expect(await page.evaluate(() => window.inspectTest.unifiedResident())).toBe(true)
  expect(reads).toBe(1)
})

for (const cause of ['revision', 'pressure', 'limited fit budget'] as const) {
  test('Selected RGB16 source uses only verified pixels after ' + cause, async ({ page }) => {
    const width = 2048, height = 1344
    const png = new PNG({ width, height })
    for (let i = 0; i < png.data.length; i += 4) {
      const v = (i / 4) % 2 ? 255 : 0
      png.data.set([v, v, v, 255], i)
    }
    const bytes = PNG.sync.write(png)
    let revision = 'before', reads = 0
    await page.route(url, route => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><body style="height:100vh;margin:0">' }))
    await page.route(url + 'linear-revision/grid', route => route.fulfill({ body: revision }))
    await page.route(/\/photo\/grid(?:\?.*)?$/, route => {
      reads++
      return route.fulfill({ contentType: 'image/png', body: bytes })
    })
    if (cause === 'limited fit budget') await page.setViewportSize({ width: 1440, height: 1000 })
    else await page.clock.install()
    await page.goto(url)
    await page.evaluate(() => Object.assign(window, { imageStride: {
      compact: false, memoryProfile: 'auto', async previewMemory() { return { ramGiB: 16, availableGiB: window.fitFreeGiB ?? 12 } },
    } }))
    await page.addStyleTag({ content: style })
    await page.addScriptTag({ content: script })
    await page.evaluate(({ width, height }) => window.inspectTest.mountUnified('png8', width, height), { width, height })
    expect(await page.evaluate(() => window.inspectTest.unifiedResident())).toBe(true)
    if (cause === 'limited fit budget') {
      // The RGB16 working image is already native. Even when fit colour
      // has no room, 100% must keep the full grid without another decode.
      await page.evaluate(() => { window.fitFreeGiB = 2.8 })
      await page.getByRole('button', { name: '100%', exact: true }).click()
      await expect(page.locator('.isv-viewer')).toHaveAttribute('data-preview', 'native')
      const grid = await page.locator('.isv-photo canvas').evaluate((c: HTMLCanvasElement) =>
        [c.width, c.height, ...c.getContext('2d')!.getImageData(0, 0, 2, 1).data])
      expect(grid).toEqual([width, height, 0, 0, 0, 255, 255, 255, 255, 255])
      expect(reads).toBe(1)
      return
    }
    if (cause === 'revision') revision = 'changed'
    else await page.evaluate(() => window.inspectTest.unifiedTrim())
    await page.clock.runFor(10_000)
    await expect(page.locator('.isv-photo canvas')).not.toHaveAttribute('data-color-fit', 'true')
    expect(await page.evaluate(() => window.inspectTest.unifiedResident())).toBe(false)
    expect(reads).toBe(1)
  })
}
