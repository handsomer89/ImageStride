// Only synthetic, test-local originals. Exercise the real editor protocol and canvas.
import assert from 'node:assert/strict'
import { readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { makeDng } from '../fixtures/dng.mjs'
import { jpegWithExif } from '../fixtures/photo-exif.mjs'
import { openTestProject } from './accept-agreement.mjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('thumbnails')
const png = new PNG({ width: 96, height: 64 })
for (let i = 0; i < png.data.length; i += 4) png.data.set([100, 135, 165, 128], i)
const original = PNG.sync.write(png)
const files = ['glass.png', 'offline.jpg', 'camera.DNG'].map((name) => join(ctx.work, name))
await writeFile(files[0], original)
await writeFile(files[1], jpegWithExif())
await writeFile(files[2], makeDng(6))
const copy = 'glass_副本.png'
const saved = (page) => expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
const alpha = (button) => button.locator('canvas').evaluate((c) =>
  c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3],
)
const loaded = async (image) => {
  await expect(image).toHaveAttribute('src', /^stride:\/\/editor\/thumbnail\//)
  await expect.poll(() => image.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
}
await session(ctx, async ({ page, btn, choose }) => {
  await choose(files.slice(0, 2))
  await page.keyboard.press('Control+o')
  await expect(btn('offline.jpg')).toBeVisible()
  await choose([files[2]])
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText('camera.DNG')
  await saved(page)
})
await rename(files[1], join(ctx.work, 'moved.jpg'))
let token
await session(ctx, async ({ page, btn, numeric, savePng }) => {
  // Hold the selected original while the catalogue thumbnail remains live.
  const holdRead = () => {
    const request = window.fetch.bind(window)
    window.fetch = (url, options) => {
      if (typeof url !== 'string' || !/^\/(photo|linear)\//.test(url)) return request(url, options)
      window.fetch = request
      return new Promise((resolve) => {
        window.resumeRead = () => {
          delete window.resumeRead
          resolve(request(url, options))
        }
      })
    }
  }
  const resume = async () => {
    await page.waitForFunction(() => typeof window.resumeRead === 'function')
    await page.evaluate(() => window.resumeRead())
  }
  await page.addInitScript(holdRead)
  await page.reload()
  await openTestProject(page)
  const placeholder = page.getByAltText('原片缩略图')
  await loaded(placeholder)
  const first = await placeholder.getAttribute('src')
  await resume()
  await expect(page.locator('.isv-meta')).toContainText('camera.DNG')
  const film = page.locator('.fs-root')
  const select = (name) => btn(name, film)
  await page.evaluate(holdRead)
  await select('offline.jpg').click()
  await loaded(placeholder)
  const jpeg = await placeholder.getAttribute('src')
  assert.notEqual(jpeg, first)
  await expect(select('offline.jpg').locator('img')).toHaveAttribute('src', jpeg)
  await expect(page.locator('.stage-progress')).toHaveText('正在读取照片…')
  await resume()
  await loaded(page.getByAltText('图库缩略图'))
  await select('glass.png').click()
  await expect(page.locator('.isv-meta')).toContainText('glass.png')
  const image = select('glass.png').locator('img')
  await loaded(image)
  token = await image.getAttribute('src')
  const headers = await page.evaluate(async (url) => {
    const reply = await fetch(url)
    const invalid = await fetch(url + '?path=unused')
    const unknown = await fetch('/thumbnail/' + crypto.randomUUID())
    return [
      reply.status, reply.headers.get('content-type'), reply.headers.get('cache-control'),
      reply.headers.get('x-content-type-options'), invalid.status, unknown.status,
    ]
  }, token)
  assert.deepEqual(headers, [200, 'image/jpeg', 'no-store', 'nosniff', 404, 404])
  await numeric('曝光', 0.25)
  await expect.poll(() => alpha(select('glass.png'))).toBe(255)
  await page.keyboard.press('Control+Quote')
  await expect.poll(() => alpha(select(copy))).toBe(255)
  await saved(page)
  await expect(btn('撤销')).toBeDisabled()
  const exposure = page.getByRole('slider', { name: '曝光', exact: true })
  await numeric('曝光', 0.55)
  await page.keyboard.press('Control+z')
  await expect(exposure).toHaveValue('0.25')
  await saved(page)
  await page.keyboard.press('Control+y')
  await expect(exposure).toHaveValue('0.55')
  await saved(page)
  await select('glass.png').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '移出项目', exact: true }).click()
  await btn('确认移出').click()
  await expect(select('glass.png')).toHaveCount(0)
  await saved(page)
  await page.keyboard.press('Control+z')
  await expect(exposure).toHaveValue('0.25')
  assert.equal(await page.evaluate(async (url) => (await fetch(url)).status, token), 200)
  await btn('图库', film).click()
  await expect.poll(() => alpha(select(copy))).toBe(255)
  await select(copy).dblclick()
  await expect(page.locator('.isv-meta')).toContainText(copy)
  const output = await savePng(join(ctx.work, 'out'), 'copy')
  assert.deepEqual([output.width, output.height, output.data[3]], [96, 64, 255])
})
await session(ctx, async ({ page, btn }) => {
  await expect(page.locator('.isv-meta')).toContainText(copy)
  await expect.poll(() => alpha(btn(copy, page.locator('.fs-root')))).toBe(255)
  assert.equal(await page.evaluate(async (url) => (await fetch(url)).status, token), 404)
  const thumbnail = await page.evaluate(async (name) => {
    const library = await window.imageStride.load()
    return library.projects.flatMap((p) => p.photos).find((p) => p.name === name).thumb
  }, copy)
  assert.match(thumbnail, /^data:image\/jpeg;base64,/)
})
assert.deepEqual(await readFile(files[0]), original)
console.log('RAW 与 JPEG 占位、离线原片、同源缩略图、白底副本、独立撤销重做、移出与重启导出通过')
