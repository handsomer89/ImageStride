// node tests/desktop/pixel-inspection.mjs [path/to/ImageStride.exe]
// Optional IMAGESTRIDE_CHECK_MP=45. Synthetic one-pixel stripes and a watermark
// in an isolated profile only. No private assets or model downloads.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('pixel-inspection')
// Isolate explicit inspection from background loading, independently of host RAM.
await writeFile(join(ctx.profile, 'window.json'), JSON.stringify({ memory: 'compact' }))
const [width, height] = process.env.IMAGESTRIDE_CHECK_MP === '45' ? [8256, 5504] : [6040, 4032]
const name = 'pixel-grid.png'
const file = join(ctx.work, name)
function rgba(x, y) {
  return [x % 2 ? 188 : 39, y % 2 ? 174 : 51, (x * 3 + y * 5) % 191, 255]
}
function grid() {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x)
      const [r, g, b] = rgba(x, y)
      png.data[i] = r
      png.data[i + 1] = g
      png.data[i + 2] = b
      png.data[i + 3] = 255
    }
  return PNG.sync.write(png, { filterType: 0, deflateLevel: 1 })
}
await writeFile(file, grid())
const overlay = new PNG({ width: 48, height: 48 })
for (let i = 0; i < overlay.data.length; i += 4) overlay.data.set([0, 121, 244, 86], i)

await session(
  ctx,
  async ({ page, btn, panel, choose, canvas, numeric, work, savePng, screenshot, openDevelop, digest }) => {
    await choose([file])
    await page.keyboard.press('Control+o')
    const viewer = page.locator('.isv-viewer')
    const options = viewer.getByLabel('缩放选项', { exact: true })
    const open = viewer.locator('.isv-check button')
    const inspect = async () => {
      await options.click()
      await btn('原片检查', viewer).click()
    }
    const film = page.locator('.fs-root')
    const edited = viewer.locator('.isv-pixel-tile[data-side=edited]')
    const before = viewer.locator('.isv-pixel-tile[data-side=original]')
    const zoom = viewer.locator('.isv-options output')
    const press = (key) => page.keyboard.press(key)
    await expect(viewer.locator('.isv-meta')).toContainText(name)
    await expect(open).toBeEnabled()
    assert.ok((await canvas.evaluate((c) => c.width)) <= 3072)
    await numeric('曝光', 0.32)
    await panel('图层')
    const layers = page.locator('.cr-layers')
    await layers.getByLabel('选择图片水印').setInputFiles({
      name: 'test-marker.png',
      mimeType: 'image/png',
      buffer: PNG.sync.write(overlay),
    })
    await expect(layers.locator('.cr-item')).toHaveCount(1)
    await panel('调色')
    const output = await savePng(join(work, 'edited'), 'pixel-grid_精修.png')
    assert.deepEqual([output.width, output.height], [width, height])

    // Observe only this fixture. The stalled-worker branch exercises cancellation
    // without sending the image to a model or delaying any actual user operation.
    await page.evaluate(
      ({ width, height }) => {
        const log = (window.pixelProbe = {
          sends: 0,
          readbacks: 0,
          surfaces: [],
          patches: [],
          held: null,
          aborted: 0,
        })
        const draw = CanvasRenderingContext2D.prototype.drawImage
        CanvasRenderingContext2D.prototype.drawImage = function (src, ...args) {
          if (
            src instanceof ImageBitmap &&
            src.width === width &&
            src.height === height &&
            this.canvas.width === width &&
            this.canvas.height === height
          )
            log.surfaces.push(this.canvas)
          return draw.call(this, src, ...args)
        }
        const read = CanvasRenderingContext2D.prototype.getImageData
        CanvasRenderingContext2D.prototype.getImageData = function (x, y, w, h, ...args) {
          if (w === width && h === height) log.readbacks++
          return read.call(this, x, y, w, h, ...args)
        }
        const bitmap = window.createImageBitmap
        window.createImageBitmap = async (...args) => {
          const image = await bitmap.call(window, ...args)
          if (args.length >= 5 && args[0] instanceof Blob) log.patches.push(image)
          return image
        }
        const send = Worker.prototype.postMessage
        Worker.prototype.postMessage = function (input, ...rest) {
          if (input?.input?.width === width && input.input.height === height && input.edit) {
            log.sends++
            if (log.hold) {
              log.hold = false
              log.held = this
              return
            }
          }
          return send.call(this, input, ...rest)
        }
        const terminate = Worker.prototype.terminate
        Worker.prototype.terminate = function () {
          if (this === log.held) {
            log.aborted++
            log.held = null
          }
          return terminate.call(this)
        }
        const fetch = window.fetch
        window.fetch = (url, ...args) => {
          if (log.offline && String(url).startsWith('/photo/')) {
            log.offline = false
            return Promise.resolve(new Response(null, { status: 404 }))
          }
          return fetch.call(window, url, ...args)
        }
      },
      { width, height },
    )
    const stats = () =>
      page.evaluate(() => {
        const p = window.pixelProbe
        return {
          sends: p.sends,
          readbacks: p.readbacks,
          frames: p.surfaces.filter((c) => c.width > 0).length,
          patches: p.patches.filter((i) => i.width > 0).length,
          aborted: p.aborted,
        }
      })
    const sample = async (target, original = false) => {
      await expect(target).toBeVisible()
      const p = await target.evaluate((c) => {
        const box = c.getBoundingClientRect()
        const x = Math.floor(c.width / 2) - 24,
          y = Math.floor(c.height / 2) - 24
        return {
          w: +c.dataset.imageWidth,
          h: +c.dataset.imageHeight,
          sourceX: x + Number(c.dataset.offsetX),
          sourceY: y + Number(c.dataset.offsetY),
          physical:
            Math.abs(box.width * devicePixelRatio - c.width) <= 1 &&
            Math.abs(box.height * devicePixelRatio - c.height) <= 1,
          bytes: Array.from(c.getContext('2d').getImageData(x, y, 48, 48).data),
        }
      })
      assert.deepEqual([p.w, p.h], [width, height])
      assert.ok(p.physical)
      for (let y = 0; y < 48; y++)
        for (let x = 0; x < 48; x++) {
          const sx = p.sourceX + x,
            sy = p.sourceY + y
          const i = (sy * width + sx) * 4,
            j = (y * 48 + x) * 4
          const expected = original ? rgba(sx, sy) : output.data.subarray(i, i + 4)
          if (!expected.every((b, k) => b === p.bytes[j + k])) {
            assert.fail('实际像素与' + (original ? '原片' : '导出 PNG') + '不同，位置 ' + sx + ',' + sy)
          }
        }
      return [p.sourceX, p.sourceY]
    }
    const off = async () => {
      await expect(open).toHaveAttribute('aria-pressed', 'false')
      await expect(viewer.locator('.isv-pixel-tile')).toHaveCount(0)
      await expect.poll(async () => (await stats()).frames + (await stats()).patches).toBe(0)
    }
    await press('Control+1')
    await expect(zoom).toHaveText('100%')
    await off()
    await expect(viewer.locator('.isv-quality')).toHaveText('代理预览 · 高清受限')
    assert.equal((await stats()).sends, 0, '主动选择节省模式时，普通缩放不应触发原尺寸渲染')
    await inspect()
    await expect(viewer).toHaveAttribute('data-inspection', 'ready')
    const center = await sample(edited)
    assert.equal((await stats()).frames, 1)
    const bounds = await edited.boundingBox()
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
    await page.mouse.down()
    await page.mouse.move(bounds.x + bounds.width / 2 - 91, bounds.y + bounds.height / 2 + 34, { steps: 9 })
    await page.mouse.up()
    const moved = await sample(edited)
    assert.notDeepEqual(moved, center)
    await page.keyboard.down('Space')
    assert.deepEqual(await sample(before, true), moved)
    await page.keyboard.up('Space')
    assert.deepEqual(await sample(edited), moved)
    await btn('对比视图', film).click()
    await expect(zoom).toHaveText('100%')
    assert.deepEqual(await sample(edited), await sample(before, true))
    await screenshot('native-split')
    await btn('单图视图', film).click()
    await page.setViewportSize({ width: 1024, height: 650 })
    await expect(zoom).toHaveText('100%')
    await expect(options).toBeInViewport({ ratio: 1 })
    await sample(edited)
    await press('Control+=')
    await expect(zoom).toHaveText('125%')
    await press('Control+1')
    await expect(zoom).toHaveText('100%')
    await sample(edited)
    await screenshot('native-compact')
    assert.equal((await stats()).sends, 1, '移动、对比和缩放不应重复渲染')
    await press('Escape')
    await off()
    await page.evaluate(() => {
      window.pixelProbe.offline = true
    })
    await inspect()
    await expect(viewer).toHaveAttribute('data-inspection', 'error')
    await btn('重试', viewer).click()
    await sample(edited)
    await numeric('曝光', 0.55)
    await off()
    const old = await stats()
    assert.equal(old.sends, 2)
    await page.evaluate(() => {
      window.pixelProbe.hold = true
    })
    await inspect()
    await expect.poll(() => page.evaluate(() => !!window.pixelProbe.held)).toBe(true)
    await btn('关闭原片检查', viewer).click()
    await off()
    assert.equal((await stats()).aborted, 1)
    assert.equal((await stats()).readbacks, old.readbacks + 1, '取消后不应再启动同步回退')
    await inspect()
    await expect(edited).toBeVisible()
    await press('Control+0')
    await off()
    await inspect()
    await expect(edited).toBeVisible()
    await page.setViewportSize({ width: 1440, height: 900 })
    await btn('IMG_3023.JPG', film).click()
    await expect(viewer.locator('.isv-meta')).toContainText('IMG_3023.JPG')
    await off()
    console.log(width + ' × ' + height + ' 原片检查、成片逐像素比对、拖动、缩放、双栏、取消、重试和释放通过')

    // Verify that "original" still bypasses both RAW recovery and FBDD,
    // while preserving the camera orientation, manual rotation and mirror.
    const dng = join(work, 'native-test.dng')
    await writeFile(dng, makeDng(6))
    await choose([dng])
    await press('Control+o')
    await expect(viewer.locator('.isv-meta')).toContainText('native-test.dng')
    await btn('旋转').click()
    await expect.poll(() => canvas.evaluate((c) => [c.width, c.height])).toEqual([120, 80])
    await btn('水平翻转').click()
    await expect(open).toBeEnabled()
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
    const raw = await digest()
    await openDevelop('RAW 影调')
    await page
      .locator('.ac-panel')
      .getByRole('checkbox', { name: /高光保护/ })
      .check()
    await expect(open).toBeEnabled()
    await openDevelop('细节 · 降噪')
    await page.locator('.ac-panel').getByLabel('RAW 降噪', { exact: true }).selectOption('1')
    await expect(open).toBeEnabled()
    await numeric('曝光', 0.63)
    const developed = await savePng(join(work, 'edited'), 'native-test_精修')
    const hash = developed.data.reduce((n, b) => (Math.imul(31, n) + b) | 0, 3)
    assert.notEqual(hash, raw)
    await inspect()
    await expect(edited).toBeVisible()
    assert.equal(await digest(), hash)
    await page.keyboard.down('Space')
    await expect(before).toBeVisible()
    assert.equal(await digest(), raw)
    await page.keyboard.up('Space')
    await expect(edited).toBeVisible()
    assert.equal(await digest(), hash)
    await press('Escape')
    await off()
    console.log('旋转镜像后的 RAW 原图、高光保护、FBDD 与正式 PNG 导出通过')
  },
)
