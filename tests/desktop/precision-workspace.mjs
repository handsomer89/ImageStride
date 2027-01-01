// Optional local CC0 sample via IMAGESTRIDE_TEST_RW2. Otherwise synthesize
// 48 MP. Report only timings, dimensions and route, never image samples.
import assert from 'node:assert/strict'
import { readdir, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { PNG } from 'pngjs'
import { decodeRawLinear } from '../../desktop/raw.cjs'
import { blank } from '../../src/core/model.ts'
import { fromRawFrame } from '../../src/engine/precision/surface.ts'
import { makeProxy } from '../../src/engine/precision/proxy.ts'
import { renderPrecision } from '../../src/engine/precision/pipeline.ts'
import { decodeOwnTiff, encodeRgb16 } from '../../src/engine/precision/encode.ts'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('precision-workspace')
const external = process.env.IMAGESTRIDE_TEST_RW2
const source = external ? resolve(external) : join(ctx.work, '48mp.dng')
if (!external) await writeFile(source, makeDng(1, 8000, 6000))
const wait = { timeout: 180000 }
let checkColors
await session(ctx, async ({ app, page, choose, openDevelop, numeric, btn }) => {
  const report = { linear: 0, ordinary: 0, indexed: 0 }
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (url.pathname.startsWith('/photo/') && response.ok()) report.ordinary++
    if (!url.pathname.startsWith('/linear/') || !response.ok()) return
    const frame = JSON.parse(response.headers()['x-imagestride-frame'])
    report.decoder = frame.variant.decoder
    report.linear++
    if (url.searchParams.has('index')) report.indexed++
    report.full = [frame.width, frame.height]
  })
  const status = page.locator('.isv-precision')
  const preview = page.locator('.isv-photo canvas').first()
  const ready = async () => {
    await expect(status).toHaveAttribute('title', /高精度/, wait)
    await expect(status).toHaveAttribute('aria-busy', 'false', wait)
  }
  await choose([source])
  const start = performance.now()
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText(basename(source), wait)
  await ready()
  report.importMs = Math.round(performance.now() - start)
  report.proxy = await preview.evaluate(c => [c.width, c.height])
  report.backend = await status.getAttribute('title')
  report.graphics = await app.evaluate(({ app }) => {
    const { '2d_canvas': canvas, gpu_compositing, webgpu } = app.getGPUFeatureStatus()
    return { canvas, gpu_compositing, webgpu }
  })
  assert.equal(report.linear, 1)
  if (process.env.IMAGESTRIDE_REQUIRE_NATIVE) assert.equal(report.decoder, 'libraw-native')
  console.log('import', report)
  const viewer = page.locator('.isv-viewer')
  const memory = await page.evaluate(async () => ({
    ...await window.imageStride.previewMemory(), compact: window.imageStride.compact,
  }))
  report.memory = memory
  if (report.full[0] * report.full[1] <= (memory.compact ? 25e6 : 48e6)) {
    const scale = viewer.locator('.isv-footer output')
    const fit = await scale.innerText()
    const zoom = async () => {
      const actual = btn('100%', viewer)
      await actual.evaluate((button, [width, height]) => {
        const viewer = button.closest('.isv-viewer')
        window.zoomMs = null
        button.addEventListener('click', () => {
          const start = performance.now()
          const observer = new MutationObserver(() => {
            const tile = viewer.querySelector('.isv-pixel-tile[data-side=edited]')
            if (Number(tile?.dataset.imageWidth) !== width || Number(tile.dataset.imageHeight) !== height) return
            window.zoomMs = Math.round((performance.now() - start) * 10) / 10
            observer.disconnect()
          })
          observer.observe(viewer, { childList: true, subtree: true, attributeFilter: ['data-image-width', 'data-image-height'] })
        }, { once: true, capture: true })
      }, report.full)
      await actual.click()
      await page.waitForFunction(() => window.zoomMs !== null, null, wait)
      await expect(viewer).toHaveAttribute('data-preview', 'ready', wait)
      const value = await page.evaluate(() => window.zoomMs)
      assert.equal(typeof value, 'number')
      await btn('适应', viewer).click()
      // A high-DPR fit can still display an already loaded native tile.
      await expect(scale).toHaveText(fit)
      await expect(viewer).toHaveAttribute('data-preview', /^(proxy|ready)$/)
      return value
    }
    report.autoMs = await zoom()
    report.warmMs = await zoom()
  }
  await openDevelop('光线')
  const slider = page.getByRole('slider', { name: '曝光', exact: true })
  await slider.scrollIntoViewIfNeeded()
  const box = await slider.boundingBox()
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width * 0.5, y)
  const probe = await preview.evaluateHandle(canvas => {
    let live = true, previous = 0
    const intervals = [], grids = new Map(), callbacks = [], updates = []
    let last = 0
    function input() {
      const now = performance.now()
      if (last) callbacks.push(now - last)
      last = now
    }
    document.addEventListener('input', input, true)
    let displayed = 0
    // Measure actual draws, including those that never resize the canvas.
    const context = CanvasRenderingContext2D.prototype
    const draw = context.drawImage
    const sample = ctx => [0.2, 0.5, 0.8].map(t => ctx.getImageData(
      Math.floor(ctx.canvas.width * t), Math.floor(ctx.canvas.height * (1 - t)), 1, 1).data.join()).join()
    let previousPixels = sample(canvas.getContext('2d'))
    context.drawImage = function (...args) {
      draw.apply(this, args)
      const canvas = this.canvas
      if (!canvas.isConnected || !canvas.matches('.isv-photo canvas:not(.isv-pixel-tile)')) return
      const rect = canvas.getBoundingClientRect()
      const grid = { pixels: [canvas.width, canvas.height], css: [rect.width, rect.height], dpr: devicePixelRatio }
      grids.set(JSON.stringify(grid), grid)
      const pixels = sample(this)
      if (last && displayed !== last && pixels !== previousPixels) {
        updates.push(performance.now() - last)
        displayed = last
      }
      previousPixels = pixels
    }
    function frame(time) {
      if (previous) intervals.push(time - previous)
      previous = time
      if (live) requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
    return () => {
      live = false
      document.removeEventListener('input', input, true)
      callbacks.sort((a,b) => a - b)
      updates.sort((a,b) => a - b)
      context.drawImage = draw
      intervals.sort((a, b) => a - b)
      const at = q => Math.round(intervals[Math.floor(intervals.length * q)] * 10) / 10
      return { updates: updates.length, newestInputToCanvas: [0.5, 0.95].map(q =>
          Math.round(updates[Math.floor(updates.length * q)] * 10) / 10),
        events: callbacks.length + 1, inputIntervalMs: callbacks.length ? Math.round(callbacks[callbacks.length >> 1] * 10) / 10 : undefined, frames: intervals.length, p50: at(0.5), p95: at(0.95), grids: [...grids.values()] }
    }
  })
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.68, y, { steps: 45 })
  await ready()
  report.drag = await probe.evaluate(stop => stop())
  const exposure = Number(await slider.inputValue())
  assert.ok(exposure > 0)
  // Keep the two acceptance snapshots in memory, outside the timing probe.
  const capture = () => preview.evaluate(c => {
    const rect = c.getBoundingClientRect()
    return {
      pixels: [c.width, c.height], css: [rect.width, rect.height], dpr: devicePixelRatio,
      png: c.toDataURL().split(',')[1], graded: !!c.dataset.colorFit,
      backend: document.querySelector('.isv-precision').title,
    }
  })
  const moving = await capture()
  const release = performance.now()
  await page.mouse.up()
  await ready()
  report.releaseMs = Math.round(performance.now() - release)
  const committed = await capture()
  assert.equal(Number(await slider.inputValue()), exposure)
  assert.ok(report.drag.updates && report.drag.grids.length)
  // The on-screen rectangle already includes zoom. Extra samples can be
  // dropped on either backend only while both physical axes remain covered.
  for (const { pixels, css, dpr } of [...report.drag.grids, moving, committed]) {
    assert.ok(css.every(n => n > 0) && dpr > 0)
    assert.ok(pixels.every((n, i) => n >= Math.min(report.full[i], Math.ceil(css[i] * dpr))),
      JSON.stringify({ pixels, css, dpr }))
  }
  // Run the independent CPU export after closing Electron. Use the exact
  // input grid, never compare grade-before-resize with resize-before-grade.
  checkColors = async () => {
    const raw = fromRawFrame(await decodeRawLinear(source))
    const stable = makeProxy(raw, Math.max(...report.proxy))
    const edit = blank()
    edit.values.exposure = exposure
    for (const [phase, { png, graded, backend }] of Object.entries({ moving, committed })) {
      const { width, height, data } = PNG.sync.read(Buffer.from(png, 'base64'))
      const edge = Math.max(width, height)
      const input = graded ? raw : edge === Math.max(...report.proxy) ? stable : makeProxy(stable, edge)
      const { image: codes } = await renderPrecision(input, edit, 0, false)
      const image = graded ? makeProxy({ ...codes, transfer: 'srgb', scale: 1 }, edge) : codes
      const output = decodeOwnTiff(await (await encodeRgb16(image, 'tiff')).arrayBuffer())
      assert.deepEqual([width, height], [output.width, output.height])
      let peak = 0
      for (let i = 0, j = 0; i < data.length; i += 4) {
        for (let c = 0; c < 3; c++) peak = Math.max(peak, Math.abs(data[i + c] - Math.round(output.data[j++] / 257)))
        if (data[i + 3] !== 255) assert.fail('Transparent RAW preview')
      }
      console.log('same-grid TIFF', { phase, exposure, backend, graded, width, height, peak })
      assert.ok(peak <= (backend.includes('WebGPU') ? 1 : 0))
    }
  }
  await numeric('曝光', -0.25)
  await ready()
  assert.equal(report.linear, 1)
  const inspect = performance.now()
  await btn('100%', viewer).click()
  await expect(viewer).toHaveAttribute('data-preview', 'ready', wait)
  report.editedMs = Math.round(performance.now() - inspect)
  await expect(page.locator('.isv-pixel-tile[data-side=edited]')).toBeVisible()
  await page.keyboard.down('Space')
  await expect(viewer.locator('.isv-pixel-tile[data-side=original]')).toBeVisible(wait)
  await page.keyboard.up('Space')
  await expect(viewer.locator('.isv-pixel-tile[data-side=edited]')).toBeVisible(wait)
  await btn('适应', viewer).click()
  await ready()
  console.log('auto zoom', JSON.stringify(report))
  assert.equal(report.ordinary, 0)
  assert.equal(report.linear, 1)
})
const entries = await readdir(ctx.profile, { recursive: true })
const cacheFiles = entries.filter(name => name.includes('last-raw') || /[.]rgb16$/i.test(name))
console.log('RAW cache files after close', cacheFiles.length)
assert.equal(cacheFiles.length, 0)
await checkColors()
