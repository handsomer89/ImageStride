import { test, expect } from '@playwright/test'

// Exercise the single-file build on an offline origin with a fresh profile.
// The project is deliberately named after a translated UI message.
test('离线界面 · 即时切换语言，保留项目名、照片、撤销栈与筛选标识', async ({ page }) => {
  const external: string[] = []
  page.on('request', (request) => {
    if (/^https?:/i.test(request.url())) external.push(request.url())
  })
  await page.goto(new URL('../../dist/index.html', import.meta.url).href)
  const project = page.locator('button.project')
  const settings = page.locator('button.is-settings')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const selected = page.locator('.fs-item[data-current=true] .fs-photo')
  await expect(project).toHaveText('夏日原野')
  await project.click()
  await button('重命名当前项目').click()
  await page.locator('.name-form input').fill('设置')
  await button('确认重命名').click()
  await expect(project).toHaveText('设置')
  const filename = await selected.getAttribute('aria-label')
  await page.keyboard.press('p')
  await page.getByLabel('筛选', { exact: true }).selectOption('已收藏')
  await expect(page.locator('.fs-item')).toHaveCount(1)
  await settings.click()
  await page.getByLabel('界面语言').selectOption('en-US')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US')
  await expect(page.getByRole('dialog')).toHaveAccessibleName('Settings')
  await expect(page.locator('.is-update')).toHaveCount(0)
  await button('Close').click()
  await expect(settings).toHaveAccessibleName('Settings')
  await expect(project).toHaveText('设置')
  await expect(selected).toHaveAccessibleName(filename!)
  await expect(page.getByLabel('Filter', { exact: true })).toHaveValue('已收藏')
  await selected.click({ button: 'right' })
  const menu = page.getByRole('menu')
  await expect(menu).toHaveAccessibleName(filename!)
  await expect(menu).toContainText('Photo info')
  await expect(menu).not.toContainText(/\p{Script=Han}/u)
  await page.keyboard.press('Escape')
  await button('Undo').click()
  await button('Redo').click()
  await expect(selected).toHaveAccessibleName(filename!)
  // Redo queues an asynchronous IndexedDB write. Reload only after the
  // workspace confirms this latest edit has been committed.
  await expect(page.getByText('Saved locally', { exact: true })).toBeVisible()
  await page.reload()
  await expect(settings).toHaveAccessibleName('Settings')
  await expect(project).toHaveText('设置')
  await expect(selected).toHaveAccessibleName(filename!)
  await settings.click()
  await page.locator('.is-language select').selectOption('zh-CN')
  await button('关闭').click()
  await expect(settings).toHaveAccessibleName('设置')
  await expect(project).toHaveText('设置')
  expect(external).toEqual([])
})

test('在实际工作区切换中英文后，高清状态、100% 位置与手动原片检查保持可用', async ({ page }) => {
  await page.goto(new URL('../../dist/index.html', import.meta.url).href)
  const viewer = page.locator('.isv-viewer')
  const quality = viewer.locator('.isv-quality')
  const tile = viewer.locator('.isv-pixel-tile[data-side="edited"]')
  const actual = viewer.getByRole('button', { name: '100%', exact: true })
  const selectLanguage = async (lang: string) => {
    await page.locator('button.is-settings').click()
    await page.locator('.is-language select').selectOption(lang)
    await expect(page.locator('html')).toHaveAttribute('lang', lang)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  // Wider than both proxies and small enough for the lowest browser budget.
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 3600
    canvas.height = 900
    const ctx = canvas.getContext('2d')!
    for (let x = 0; x < canvas.width; x += 2) ctx.fillRect(x, 0, 1, canvas.height)
    return canvas.toDataURL().split(',')[1]
  })
  const name = '代理预览 · 原尺寸.png'
  await page.locator('input[type=file][accept*="image/avif"]').first().setInputFiles({
    name, mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
  })
  await expect(viewer.locator('.isv-meta')).toContainText(name)
  await expect(quality).toHaveText('代理预览')
  await selectLanguage('en-US')
  await expect(quality).toHaveText('Proxy preview')
  await expect(quality).toHaveAttribute('title', /Inspect Original/)
  await expect(actual).toHaveAttribute('title', /View at 1:1/)
  await actual.click()
  await expect(quality).toHaveText('Original size')
  await expect(quality).toHaveAttribute('title', /before export upscaling/)
  await expect(tile).toHaveAttribute('data-image-width', '3600')
  const offset = await tile.getAttribute('data-offset-x')
  await selectLanguage('zh-CN')
  await expect(quality).toHaveText('原尺寸')
  await expect(viewer.locator('output')).toHaveText('100%')
  await expect(tile).toHaveAttribute('data-offset-x', offset!)
  await selectLanguage('en-US')
  await expect(quality).toHaveText('Original size')
  await viewer.getByRole('button', { name: 'Inspect Original', exact: true }).click()
  await expect(viewer).toHaveAttribute('data-inspection', 'ready')
  await expect(viewer.locator('.isv-inspection')).toContainText('Inspect Original')
  await expect(viewer.locator('.isv-meta')).toContainText(name)
  await page.keyboard.press('Escape')
  await expect(quality).toHaveText('Proxy preview')
})
