// No private camera files or models. Exercise both a progressive RAW import
// and the real application shutdown/startup cache in a disposable profile.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, session, workspace, openSettings, reopenLegacyFixture } from './session.mjs'

const ctx = await workspace('raw-import')
const data = makeDng(6, 1200, 800)
const files = Array.from({ length: 14 }, (_, i) => join(ctx.work, 'image-' + i + '.DNG'))
const unsupported = join(ctx.work, 'bad.nef')
await writeFile(unsupported, 'not a raw photo')
for (const file of files) await writeFile(file, data)
const cache = join(ctx.profile, 'asset-cache', 'last-raw-v1.cache')
let first
await session(ctx, async ({ page, btn, choose, digest, canvas }) => {
  await choose([unsupported, ...files])
  await btn('返回主页').click()
  await page.keyboard.press('Control+o')
  const create = page.getByRole('dialog', { name: '新建项目' })
  await expect(btn('保存位置', create)).toHaveText(ctx.work)
  await btn('创建项目', create).click()
  const stop = btn('停止后续导入')
  await expect(stop).toBeVisible()
  await expect(page.locator('dialog.blocker')).toHaveCount(0)
  await expect(page.locator('.isv-meta')).toContainText('image-0.DNG')
  await page.keyboard.press('p')
  await stop.click()
  await expect(page.locator('.notice')).toContainText('已停止')
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  const summary = await page.evaluate(async () => {
    const library = await window.imageStride.load()
    const project = library.projects.find((p) => p.id === library.active)
    const photo = project.photos[0]
    return [project.photos.length, photo.favorite, photo.width, photo.height, photo.camera?.make]
  })
  assert.ok(summary[0] > 0 && summary[0] < files.length)
  assert.deepEqual(summary.slice(1), [true, 800, 1200, 'ImageStride'])
  await expect(page.locator('.isv-precision')).toHaveAttribute('aria-busy', 'false')
  await reopenLegacyFixture(page)
  assert.deepEqual(await canvas.evaluate((c) => [c.width, c.height]), [800, 1200])
  first = await digest()
})
await assert.rejects(stat(cache), { code: 'ENOENT' })
// Older releases wrote to the profile, before asset-cache was introduced.
const legacy = join(ctx.profile, 'last-raw-v1.cache')
await writeFile(legacy, 'old cache')
await session(ctx, async ({ page, btn, digest }) => {
  assert.equal(await digest(), first)
  const settings = await openSettings(page)
  await btn('高级设置', settings).click()
  const toggle = settings.getByLabel('RAW 启动缓存')
  await expect(toggle).toBeEnabled()
  await expect(toggle).not.toBeChecked()
  assert.equal(await readFile(legacy, 'utf8'), 'old cache')
  await btn('清除本机保留的旧 RAW 缓存', settings).click()
  await expect(toggle).toBeEnabled()
  await assert.rejects(stat(legacy), { code: 'ENOENT' })
  await assert.rejects(stat(cache), { code: 'ENOENT' })
  await toggle.check()
  await expect(toggle).toBeEnabled()
  await expect(toggle).toBeChecked()
})
const stored = await stat(cache)
assert.ok(stored.size > 32 && stored.size <= 128 * 1024 ** 2)
await session(ctx, async ({ page, btn, digest }) => {
  assert.equal(await digest(), first)
  await page.setViewportSize({ width: 1024, height: 668 })
  const settings = await openSettings(page)
  await btn('高级设置', settings).click()
  await expect(settings.locator('.is-cache-row')).toHaveCount(1)
  await expect(settings.getByText(/未加密/)).toBeVisible()
  assert.ok(await settings.evaluate((element) => element.scrollWidth <= element.clientWidth + 1))
  const toggle = settings.getByLabel('RAW 启动缓存')
  await expect(toggle).toBeChecked()
  await toggle.uncheck()
  await expect(toggle).toBeEnabled()
  await expect(toggle).not.toBeChecked()
  await assert.rejects(stat(cache), { code: 'ENOENT' })
})
await assert.rejects(stat(cache), { code: 'ENOENT' })
assert.deepEqual(await readFile(files[0]), data)
console.log('RAW 首张发布、后台导入可停止、竖拍与收藏保留、默认不缓存、旧缓存清理、主动启用、重开与关闭清除通过')
