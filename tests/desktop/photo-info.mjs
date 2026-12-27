// A generated JPEG with EXIF and a plain synthetic PNG, never a user library.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile, readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { jpegWithExif } from '../fixtures/photo-exif.mjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('photo-info')
const jpeg = jpegWithExif()
const plain = new PNG({ width: 160, height: 96 })
plain.data.fill(255)
const png = PNG.sync.write(plain)
const jpegName = 'test-camera.jpg'
const pngName = 'test-plain.png'
const jpegPath = join(ctx.work, jpegName)
const pngPath = join(ctx.work, pngName)
await writeFile(jpegPath, jpeg)
await writeFile(pngPath, png)

await session(ctx, async ({ page, btn, choose, screenshot, digest, savePng, canvas }) => {
  const key = (k) => page.keyboard.press(k)
  const film = page.locator('.fs-root')
  const current = film.locator('.fs-item[data-current=true] .fs-photo')
  const info = page.getByRole('region', { name: '照片信息' })
  const camera = info.locator('dl[aria-label=相机信息]')
  const command = page.getByRole('menuitem', { name: '照片信息', exact: true })
  const tools = page.locator('.tools')
  const dimensions = () => page.locator('.stage').evaluate((el) => [el.clientWidth, el.clientHeight])
  const fits = async () => {
    const bounds = await info.boundingBox()
    const viewport = page.viewportSize()
    assert.ok(
      bounds &&
        bounds.x >= 0 &&
        bounds.y >= 0 &&
        bounds.x + bounds.width <= viewport.width &&
        bounds.y + bounds.height <= viewport.height,
    )
    assert.ok(await info.evaluate((el) => el.scrollWidth - el.clientWidth <= 1))
  }
  const checkExif = async () => {
    await expect(info.getByText(jpegName, { exact: true })).toBeVisible()
    await expect(info).toContainText('320 × 240 px')
    await expect(info).toContainText(jpeg.length + ' B')
    for (const text of [
      'Canon EOS R6',
      'RF50mm F1.8 STM',
      'ISO 400',
      '50 mm',
      'ƒ/2.8',
      '1/125 s',
      '2025-05-03 14:25:36',
    ])
      await expect(camera).toContainText(text)
    assert.doesNotMatch(await info.innerText(), /PRIVATE-|2026:12:31|GPS|[A-Z]:\\/i)
  }

  await expect(info).toHaveCount(0)
  await key('i')
  await expect(info).toContainText('示例图')
  await expect(camera).toHaveCount(0)
  await expect(info.getByText('文件大小')).toHaveCount(0)
  await key('i')
  await expect(info).toHaveCount(0)
  await choose([jpegPath, pngPath])
  await btn('导入', tools).click()
  await expect(current).toHaveAttribute('aria-label', jpegName)
  await expect.poll(() => canvas.evaluate((node) => [node.width, node.height])).toEqual([320, 240])
  const stage = await dimensions()
  const original = await digest()
  await key('i')
  await checkExif()
  await fits()
  assert.deepEqual(await dimensions(), stage)
  await expect(info.getByText('未收藏', { exact: true })).toBeVisible()
  await key('6')
  await key('p')
  await expect(info.getByText('已收藏', { exact: true })).toBeVisible()
  await expect(info.getByText('红色标', { exact: true })).toBeVisible()
  await expect(info).not.toContainText(/星级|旗标|评分/)
  await expect(info).toContainText('未编辑 · 未导出')
  await screenshot('metadata')
  assert.equal(await digest(), original)
  await key('Escape')
  await expect(info).toHaveCount(0)

  // A right-click inspects its own target without changing selection.
  await btn(pngName, film).click({ button: 'right' })
  // Reading the current scroll offset shortly after opening must not dismiss
  // the menu, even if focus brought an edge thumbnail fully into view.
  await film.locator('.fs-rail').dispatchEvent('scroll')
  await expect(command).toBeVisible()
  await command.click()
  await expect(info).toContainText(pngName)
  await expect(info).toContainText('160 × 96 px')
  await expect(info).toContainText(png.length + ' B')
  await expect(camera).toHaveCount(0)
  await expect(current).toHaveAttribute('aria-label', jpegName)
  await btn('关闭照片信息', info).click()
  await btn('收藏与显示', film).click()
  await command.click()
  await checkExif()

  // Switch rapidly and wait for the final file read before checking for
  // stale lens/camera data. Active-photo navigation must still work.
  await key('ArrowRight')
  await key('ArrowLeft')
  await key('ArrowRight')
  await expect(info).toContainText(pngName)
  await expect(info).toContainText(png.length + ' B')
  await expect(camera).toHaveCount(0)
  await key('ArrowLeft')
  await checkExif()
  await btn('裁剪', tools).click()
  await page.getByLabel('裁剪比例', { exact: true }).selectOption('1:1')
  await expect(info).toBeHidden()
  await btn('应用', page.getByRole('group', { name: '裁剪工具' })).click()
  await expect(info).toContainText('240 × 240 px')
  await expect(info).toContainText('320 × 240 px')
  await expect(info).toContainText('已编辑 · 未导出')
  await savePng(join(ctx.work, 'export'), 'cropped')
  await expect(info).toContainText('已编辑 · 已导出')

  await btn('图库', film).click()
  await expect(info).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 668 })
  await fits()
  const thumb = film.getByLabel('图库缩略图大小')
  const start = Number(await thumb.inputValue())
  await key('=')
  await expect(thumb).toHaveValue(String(start + 24))
  await key('-')
  await expect(thumb).toHaveValue(String(start))
  await key('p')
  await expect(info.getByText('未收藏', { exact: true })).toBeVisible()
  await expect(info.getByText('红色标', { exact: true })).toBeVisible()
  await screenshot('gallery-info')
  await key('Control+f')
  const search = page.getByRole('dialog', { name: '搜索照片和功能' })
  await expect(search).toBeVisible()
  await expect(search.getByRole('searchbox')).toBeFocused()
  await key('i')
  await expect(search.getByRole('searchbox')).toHaveValue('i')
  await search.getByRole('searchbox').clear()
  await key('Escape')
  await expect(search).toBeHidden()
  await expect(info).toBeVisible()
  await key('Escape')
  await expect(info).toHaveCount(0)
  await expect(current).toHaveAttribute('aria-label', jpegName)
  assert.deepEqual(await readFile(jpegPath), jpeg)
  assert.deepEqual(await readFile(pngPath), png)
  console.log('图库与修图照片信息、EXIF 限定字段、收藏、右键范围、裁剪与导出、快捷键和换片隔离通过')
})
