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
await writeFile(join(ctx.profile, 'window.json'), JSON.stringify({ memory: 'standard' }))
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
    const actual = btn('100%', viewer)
    const film = page.locator('.fs-root')
    const edited = viewer.locator('.isv-pixel-tile[data-side=edited]')
    const before = viewer.locator('.isv-pixel-tile[data-side=original]')
    const zoom = viewer.locator('.isv-options output')
    const press = (key) => page.keyboard.press(key)
    await expect(viewer.locator('.isv-meta')).toContainText(name)
    await expect(actual).toBeEnabled()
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
        const read = CanvasRenderingContext2D.prototype.getImageData
        CanvasRenderingContext2D.prototype.getImageData = function (x, y, w, h, ...args) {
          if (w === width && h === height) log.readbacks++
          return read.call(this, x, y, w, h, ...args)
        }
        const send = Worker.prototype.postMessage
        Worker.prototype.postMessage = function (input, ...rest) {
          if (input?.display) this.addEventListener('message', ({ data: { result } }) => {
            if (!(result instanceof ImageBitmap)) return
            if (result.width === width && result.height === height) log.surfaces.push(result)
            else log.patches.push(result)
          }, { once: true })
          if (input?.source?.width === width && input.source.height === height && input.edit) {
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
    await press('Control+1')
    await expect(zoom).toHaveText('100%')
    await expect(viewer).toHaveAttribute('data-preview', 'ready')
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
    await expect(actual).toBeInViewport({ ratio: 1 })
    await sample(edited)
    await press('Control+=')
    await expect(zoom).toHaveText('125%')
    await press('Control+1')
    await expect(zoom).toHaveText('100%')
    await sample(edited)
    await screenshot('native-compact')
    assert.equal((await stats()).sends, 1, '移动、对比和缩放不应重复渲染')
    await page.evaluate(() => { window.pixelProbe.hold = true })
    await numeric('曝光', 0.55)
    await expect.poll(() => page.evaluate(() => !!window.pixelProbe.held)).toBe(true)
    await expect(edited).toHaveCount(0)
    const old = await stats()
    await press('Control+0')
    await expect.poll(async () => (await stats()).aborted).toBe(1)
    await expect.poll(async () => (await stats()).frames + (await stats()).patches).toBe(0)
    assert.equal((await stats()).readbacks, old.readbacks, '取消后不应启动同步回退')
    await actual.click()
    await expect(edited).toBeVisible()
    await page.setViewportSize({ width: 1440, height: 900 })
    await btn('IMG_3023.JPG', film).click()
    await expect(viewer.locator('.isv-meta')).toContainText('IMG_3023.JPG')
    await expect(viewer.locator('.isv-pixel-tile')).toHaveCount(0)
    await expect.poll(async () => (await stats()).frames).toBe(0)
    console.log(width + ' × ' + height + ' 自动高清、成片逐像素比对、拖动、缩放、双栏、取消与释放通过')

    // The same camera-balanced original underlies both views. Only the
    // edited side receives noise reduction and exposure adjustments.
    let rawReads = 0
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/linear/')) rawReads++
    })
    const dng = join(work, 'native-test.dng')
    await writeFile(dng, makeDng(6))
    await choose([dng])
    await press('Control+o')
    await expect(viewer.locator('.isv-meta')).toContainText('native-test.dng')
    await btn('旋转').click()
    await expect.poll(() => canvas.evaluate((c) => [c.width, c.height])).toEqual([120, 80])
    await btn('水平翻转').click()
    await expect(viewer.locator('.isv-precision')).toHaveAttribute('aria-busy', 'false')
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
    await page.getByTitle('按住查看原图', { exact: true }).focus()
    await page.keyboard.down('Space')
    await expect(viewer.locator('.isv-tag')).toHaveText('原图')
    const raw = await digest()
    await page.keyboard.up('Space')
    await openDevelop('细节 · 降噪')
    await numeric('颜色降噪', 40)
    await numeric('亮度降噪', 15)
    await expect(viewer.locator('.isv-precision')).toHaveAttribute('aria-busy', 'false')
    await numeric('曝光', 0.63)
    const developed = await savePng(join(work, 'edited'), 'native-test_精修')
    const hash = developed.data.reduce((n, b) => (Math.imul(31, n) + b) | 0, 3)
    assert.notEqual(hash, raw)
    await actual.click()
    await expect(viewer).toHaveAttribute('data-preview', 'native')
    assert.equal(await digest(), hash)
    await page.keyboard.down('Space')
    await expect.poll(digest).toBe(raw)
    await page.keyboard.up('Space')
    await expect.poll(digest).toBe(hash)
    assert.equal(rawReads, 1, 'RAW 调整、切换原图和导出应复用同一张底图')
    console.log('旋转镜像后的 RAW 原图、后期降噪、曝光与正式 PNG 导出通过')
  },
)
