// Synthetic Bayer images only. Stall one real RGB16 transfer to exercise
// motion during the first render even on fast machines.
import assert from 'node:assert/strict'
import { open, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('raw-navigation')
const names = ['first.dng', 'second.dng']
const files = names.map(name => join(ctx.work, name))
await writeFile(files[0], makeDng(1, 4200, 2800))
await writeFile(files[1], makeDng(1, 4000, 2600))

await session(ctx, async ({ app, page, choose, btn, numeric, digest }) => {
  const viewer = page.locator('.isv-viewer')
  const status = viewer.locator('.isv-precision')
  const quality = viewer.locator('.isv-quality')
  const wait = { timeout: 90000 }
  const reads = { linear: 0, revision: 0 }
  page.on('request', request => {
    const { pathname } = new URL(request.url())
    if (pathname.startsWith('/linear/')) reads.linear++
    if (pathname.startsWith('/linear-revision/')) reads.revision++
  })
  const ready = async name => {
    await expect(viewer.locator('.isv-meta')).toContainText(name, wait)
    await expect(status).toHaveAttribute('title', /高精度/, wait)
    await expect(status).toHaveAttribute('aria-busy', 'false', wait)
    await expect(btn('100%', viewer)).toBeEnabled(wait)
  }
  await choose(files)
  await page.keyboard.press('Control+o')
  await ready(names[0])
  await expect(btn(names[1])).toBeVisible(wait)
  await expect(btn('停止后续导入')).toBeHidden(wait)
  await numeric('曝光', 0.35)
  await ready(names[0])
  const memory = await page.evaluate(() => window.imageStride.previewMemory())
  console.log('校验前的请求', reads, memory)
  await page.evaluate(() => {
    window.displays = []
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (data) {
      if (data?.display) this.addEventListener('message', event => {
        const frame = event.data?.result
        if (frame instanceof ImageBitmap) window.displays.push([frame.width, frame.height])
      }, { once: true })
      return Reflect.apply(send, this, arguments)
    }
  })
  const stall = () => page.evaluate(() => {
    window.resumeRaw = null
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (data, transfer) {
      if (data?.source?.format !== 'rgb16' || !data.edit) return Reflect.apply(send, this, arguments)
      Worker.prototype.postMessage = send
      // The original buffer really does change owners. Deliver the message
      // only after the last gesture, just as if the worker were busy.
      const held = structuredClone(data, { transfer })
      window.rawPixels = held.source.width * held.source.height
      window.resumeRaw = () => this.postMessage(held, [held.source.data])
    }
  })
  await stall()
  const actual = btn('100%', viewer)
  await actual.click()
  await page.waitForFunction(() => !!window.resumeRaw)
  await expect(viewer).toHaveAttribute('data-preview', 'loading')
  await expect(quality).toHaveCount(0)
  assert.ok(await page.evaluate(() => window.rawPixels <= 8_000_000))
  const pane = await viewer.locator('.isv-pane').boundingBox()
  await page.mouse.move(pane.x + pane.width * 0.78, pane.y + pane.height / 2)
  await page.mouse.wheel(0, -210)
  await page.mouse.wheel(0, 120)
  await page.mouse.down()
  await page.mouse.move(pane.x + pane.width * 0.15, pane.y + pane.height * 0.33, { steps: 8 })
  await page.mouse.up()
  await btn('适应', viewer).click()
  await actual.click()
  await btn('放大', viewer).click()
  await page.mouse.move(pane.x + pane.width * 0.80, pane.y + pane.height / 2)
  await page.mouse.down()
  await page.mouse.move(pane.x + pane.width * 0.1, pane.y + pane.height * 0.27, { steps: 9 })
  await page.mouse.up()
  await page.evaluate(() => window.resumeRaw())
  await expect(viewer).toHaveAttribute('data-preview', 'ready', { timeout: 12000 })
  await expect(quality).toHaveCount(0)
  console.log('连续缩放和平移后高清就绪', reads)
  assert.equal(reads.linear, 1)
  await expect(viewer.locator('output')).toHaveText('125%')
  const tile = viewer.locator('.isv-pixel-tile')
  assert.ok(Number(await tile.getAttribute('data-offset-x')) > 2000)
  // Headroom must not promote this reader to an idle full-image pass.
  const initialDisplay = await digest()
  await page.waitForTimeout(900)
  const sizes = await page.evaluate(() => window.displays)
  assert.ok(sizes.length && sizes.every(([w, h]) => w < 4200 && h < 2800))
  // Hold an old edit until a newer commit has arrived. A late completion
  // cannot replace the visible tile, and the latest edit must still run.
  await stall()
  await numeric('曝光', 0.6)
  await page.waitForFunction(() => !!window.resumeRaw)
  await numeric('曝光', 0.25)
  await ready(names[0])
  await expect(viewer).toHaveAttribute('data-preview', 'loading')
  assert.equal(await digest(), initialDisplay)
  const before = await page.evaluate(() => {
    const count = window.displays.length
    window.resumeRaw()
    return count
  })
  await expect.poll(digest).not.toBe(initialDisplay)
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  await page.waitForFunction(n => window.displays.length >= n + 2, before)
  assert.equal(await page.evaluate(() => window.displays.length), before + 2)
  assert.equal(reads.linear, 1)
  await btn('适应', viewer).click()
  await expect(viewer).toHaveAttribute('data-preview', 'proxy')
  const hash = await digest()
  const initial = reads.linear
  const times = []
  for (const index of [1, 0, 1, 0]) {
    const start = performance.now()
    await btn(names[index]).click()
    await ready(names[index])
    times.push(Math.round(performance.now() - start))
  }
  console.log('切换 B → A → B → A（毫秒）', times, reads)
  assert.equal(reads.linear, initial + 1)
  assert.equal(await digest(), hash)
  // Reuse the original preview worker for new edits and automatic detail.
  await numeric('曝光', -0.4)
  await ready(names[0])
  assert.notEqual(await digest(), hash)
  await actual.click()
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  assert.equal(reads.linear, initial + 1)
  // Replace the synthetic second file's sensor rows in place. The size,
  // path and photo ID stay the same, but the parked revision is obsolete.
  // Stay outside the project's identity samples (first/middle/last 16 KiB).
  const handle = await open(files[1], 'r+')
  try {
    await handle.write(Buffer.alloc(4000 * 100 * 2, 8), 0, 4000 * 100 * 2, 64 * 1024)
  } finally {
    await handle.close()
  }
  await btn(names[1]).click()
  await ready(names[1])
  assert.equal(reads.linear, initial + 2)
  console.log('编辑抢占、已缓存图重调和原片变更失效通过', reads)
  // Reuse warm sources when an already loaded proxy still fits. A memory
  // change alone must not require a new proxy or a fresh LibRaw decode.
  const low = reads.linear
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('studio:previewMemory')
    ipcMain.handle('studio:previewMemory', () => ({ ramGiB: 16, availableGiB: 4 }))
  })
  await btn(names[0]).click()
  await ready(names[0])
  await btn(names[1]).click()
  await ready(names[1])
  await btn(names[0]).click()
  await ready(names[0])
  assert.equal(reads.linear, low)
  await actual.click()
  await expect(viewer).toHaveAttribute('data-preview', 'ready', wait)
  await expect(tile).toBeVisible()
  assert.equal(reads.linear, low)
  console.log('16 GiB / 可用 4 GiB 时切回和放大均复用缓存', reads)
  await btn('适应', viewer).click()
  // Simulate the renderer losing focus without taking over a real desktop.
  await page.evaluate(async () => {
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false })
    window.dispatchEvent(new Event('blur'))
    await new Promise(resolve => setTimeout(resolve, 1100))
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true })
    window.dispatchEvent(new Event('focus'))
    delete document.hasFocus
  })
  await btn(names[1]).click()
  await ready(names[1])
  assert.equal(reads.linear, low)
  await actual.click()
  await expect(viewer).toHaveAttribute('data-preview', 'ready')
  assert.equal(reads.linear, low + 1)
  console.log('切至后台回收闲置底片，返回复用预览，放大时补回一次', reads)
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('studio:previewMemory')
    ipcMain.handle('studio:previewMemory', () => ({ ramGiB: 32, availableGiB: 3.1 }))
  })
  await btn(names[0]).click()
  await ready(names[0])
  const cold = reads.linear
  await btn(names[1]).click()
  await ready(names[1])
  assert.equal(reads.linear, cold + 1)
  await actual.click()
  await expect(viewer).toHaveAttribute('data-limited', 'true')
  await expect(quality).toHaveCount(0)
  await expect(tile).toHaveCount(0)
  console.log('32 GiB / 可用 3.1 GiB 时回收旧预览，暂停自动高清', reads)
  // A different identity must not fall back to the parked RAW or be
  // silently accepted as the same original when navigating back.
  const changed = await open(files[0], 'r+')
  try {
    await changed.write(Buffer.alloc(4096, 8), 0, 4096, 512)
  } finally {
    await changed.close()
  }
  await btn(names[0]).click()
  await expect(btn('重新定位')).toBeVisible()
  assert.equal(await page.evaluate(async () => {
    const library = await window.imageStride.load()
    const project = library.projects.find(p => p.id === library.active)
    return window.imageStride.originalAvailable(project.photos.find(p => p.name === 'first.dng').id)
  }), false)
})
