// Optional local CC0 sample via IMAGESTRIDE_TEST_RW2. Otherwise synthesize
// 48 MP. Report only timings, dimensions and route, never image samples.
import assert from 'node:assert/strict'
import { readdir, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('precision-workspace')
const external = process.env.IMAGESTRIDE_TEST_RW2
const source = external ? resolve(external) : join(ctx.work, '48mp.dng')
if (!external) await writeFile(source, makeDng(1, 8000, 6000))
const wait = { timeout: 180000 }
await session(ctx, async ({ page, choose, openDevelop, numeric, btn }) => {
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
  assert.equal(report.linear, 1)
  if (process.env.IMAGESTRIDE_REQUIRE_NATIVE) assert.equal(report.decoder, 'libraw-native')
  console.log('import', report)
  const viewer = page.locator('.isv-viewer')
  const memory = await page.evaluate(async () => ({
    ...await window.imageStride.previewMemory(), compact: window.imageStride.compact,
  }))
  report.memory = memory
  if (report.full[0] * report.full[1] <= 25e6) {
    const zoom = async () => {
      const actual = btn('100%', viewer)
      await actual.evaluate(button => {
        const viewer = button.closest('.isv-viewer')
        window.zoomMs = null
        button.addEventListener('click', () => {
          const start = performance.now()
          const observer = new MutationObserver(() => {
            if (viewer.dataset.preview !== 'ready') return
            window.zoomMs = Math.round((performance.now() - start) * 10) / 10
            observer.disconnect()
          })
          observer.observe(viewer, { attributes: true, attributeFilter: ['data-preview'] })
        }, { once: true, capture: true })
      })
      await actual.click()
      await expect(viewer).toHaveAttribute('data-preview', 'ready', wait)
      const value = await page.evaluate(() => window.zoomMs)
      assert.equal(typeof value, 'number')
      await btn('适应', viewer).click()
      await expect(viewer).toHaveAttribute('data-preview', 'proxy')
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
    const intervals = [], widths = new Set(), callbacks = [], updates = []
    let last = 0
    function input() {
      const now = performance.now()
      if (last) callbacks.push(now - last)
      last = now
    }
    document.addEventListener('input', input, true)
    let displayed = 0
    const observer = new MutationObserver(() => {
      widths.add(canvas.width)
      if (last && displayed !== last) {
        updates.push(performance.now() - last)
        displayed = last
      }
    })
    observer.observe(canvas, { attributes: true, attributeFilter: ['width'] })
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
      observer.disconnect()
      intervals.sort((a, b) => a - b)
      const at = q => Math.round(intervals[Math.floor(intervals.length * q)] * 10) / 10
      return { updates: updates.length, newestInputToCanvas: [0.5, 0.95].map(q =>
          Math.round(updates[Math.floor(updates.length * q)] * 10) / 10),
        events: callbacks.length + 1, inputIntervalMs: callbacks.length ? Math.round(callbacks[callbacks.length >> 1] * 10) / 10 : undefined, frames: intervals.length, p50: at(0.5), p95: at(0.95), widths: [...widths] }
    }
  })
  await page.mouse.down()
  await page.mouse.move(box.x + box.width * 0.68, y, { steps: 45 })
  report.drag = await probe.evaluate(stop => stop())
  const release = performance.now()
  await page.mouse.up()
  await ready()
  await expect(preview).toHaveJSProperty('width', report.proxy[0])
  report.releaseMs = Math.round(performance.now() - release)
  assert.ok(report.drag.widths.length && report.drag.widths.every(width => width <= report.proxy[0]))
  if (memory.compact || !report.backend.includes('WebGPU'))
    assert.ok(report.drag.widths.some(width => width < report.proxy[0]))
  await numeric('曝光', -0.25)
  await ready()
  assert.equal(report.linear, 1)
  const inspect = performance.now()
  await page.locator('.isv-check').click()
  await expect(page.locator('.isv-viewer')).toHaveAttribute('data-inspection', 'ready', wait)
  report.manualMs = Math.round(performance.now() - inspect)
  await expect(page.locator('.isv-pixel-tile[data-side=edited]')).toBeVisible()
  await page.keyboard.down('Space')
  await expect(viewer.locator('.isv-pixel-tile[data-side=original]')).toBeVisible(wait)
  await page.keyboard.up('Space')
  await expect(viewer.locator('.isv-pixel-tile[data-side=edited]')).toBeVisible(wait)
  await page.keyboard.press('Escape')
  await ready()
  console.log('inspection', JSON.stringify(report))
  assert.equal(report.ordinary, 0)
  assert.equal(report.linear, 1)
})
const entries = await readdir(ctx.profile, { recursive: true })
const cacheFiles = entries.filter(name => name.includes('last-raw') || /[.]rgb16$/i.test(name))
console.log('RAW cache files after close', cacheFiles.length)
assert.equal(cacheFiles.length, 0)
