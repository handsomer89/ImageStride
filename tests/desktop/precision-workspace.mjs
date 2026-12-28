// Optional local CC0 sample via IMAGESTRIDE_TEST_RW2. Otherwise synthesize
// 48 MP. Report only timings, dimensions and route, never image samples.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('precision-workspace')
const external = process.env.IMAGESTRIDE_TEST_RW2
const source = external ? resolve(external) : join(ctx.work, '48mp.dng')
if (!external) await writeFile(source, makeDng(1, 8000, 6000))
const wait = { timeout: 180000 }
await session(ctx, async ({ page, choose, openDevelop, numeric }) => {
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
  await openDevelop('光线')
  const slider = page.getByRole('slider', { name: '曝光', exact: true })
  await slider.scrollIntoViewIfNeeded()
  const box = await slider.boundingBox()
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width * 0.5, y)
  const probe = await preview.evaluateHandle(canvas => {
    let live = true, previous = 0
    const intervals = [], widths = new Set()
    const observer = new MutationObserver(() => widths.add(canvas.width))
    observer.observe(canvas, { attributes: true, attributeFilter: ['width'] })
    function frame(time) {
      if (previous) intervals.push(time - previous)
      previous = time
      if (live) requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
    return () => {
      live = false
      observer.disconnect()
      intervals.sort((a, b) => a - b)
      const at = q => Math.round(intervals[Math.floor(intervals.length * q)] * 10) / 10
      return { frames: intervals.length, p50: at(0.5), p95: at(0.95), widths: [...widths] }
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
  assert.ok(report.drag.widths.some(width => width < report.proxy[0]))
  await numeric('曝光', -0.25)
  await ready()
  assert.equal(report.linear, 1)
  const inspect = performance.now()
  await page.locator('.isv-check').click()
  await expect(page.locator('.isv-viewer')).toHaveAttribute('data-inspection', 'ready', wait)
  report.manualMs = Math.round(performance.now() - inspect)
  await expect(page.locator('.isv-pixel-tile[data-side=edited]')).toBeVisible()
  await page.keyboard.press('Escape')
  await ready()
  console.log('inspection', JSON.stringify(report))
  assert.equal(report.ordinary, 0)
  assert.equal(report.linear, 1)
})
