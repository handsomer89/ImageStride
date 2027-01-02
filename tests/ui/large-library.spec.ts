import { fileURLToPath } from 'node:url'
import { test, expect } from '@playwright/test'

test('大图库按可见区域挂载，跨屏选片、缩放和停靠保持完整顺序', async ({ page }) => {
  // Generate all 500 thumbnails before measuring the mounted subset.
  test.setTimeout(90_000)
  const url = 'https://imagestride.invalid/'
  const path = fileURLToPath(new URL('../../dist/index.html', import.meta.url))
  await page.route(url, (route) => route.fulfill({ path, contentType: 'text/html;charset=UTF-8' }))
  await page.goto(url)
  const rail = page.locator('.fs-rail')
  const cards = rail.getByRole('listitem')
  const current = rail.locator('[data-current=true]')
  const active = current.locator('.fs-photo')
  const first = rail.locator('.fs-photo').first()
  await expect(first).toBeVisible()
  const initial = await cards.count()
  const firstName = await first.getAttribute('aria-label')
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 48
    c.height = 32
    c.getContext('2d')!.fillRect(0, 0, c.width, c.height)
    return c.toDataURL().split(',')[1]
  })
  const buffer = Buffer.from(png, 'base64')
  const files = Array.from({ length: 500 }, (_, i) => ({
    name: 'zz-' + i + '.png',
    mimeType: 'image/png',
    buffer,
  }))
  const total = String(initial + files.length)
  await page.locator('input[type=file][accept*="image/avif"]').first().setInputFiles(files)
  await expect(current).toHaveAttribute('aria-setsize', total, { timeout: 45_000 })
  await expect(active).toHaveAttribute('aria-label', 'zz-0.png')
  await expect(active).toBeInViewport()
  expect(await cards.count()).toBeLessThan(50)

  const light = page.getByRole('button', { name: '光影', exact: true })
  if ((await light.getAttribute('aria-expanded')) === 'false') await light.click()
  const exposure = page.getByLabel('曝光数值', { exact: true })
  await exposure.fill('0.5')
  await exposure.press('Enter')
  const retired = await current.locator('canvas').elementHandle()
  await expect.poll(() => retired.getAttribute('width')).toBe('48')
  await active.click()
  await page.keyboard.press('End')
  await expect(active).toHaveAttribute('aria-label', 'zz-499.png')
  await expect(active).toBeFocused()
  await expect(current).toBeInViewport()
  await expect(current).toHaveAttribute('aria-posinset', total)
  await expect.poll(() => retired.getAttribute('width')).toBe('0')
  await retired.dispose()
  await page.locator('.fs-gallery-button').click()
  await expect(current).toBeInViewport()
  const scale = page.getByRole('slider', { name: '图库缩略图大小' })
  for (const size of ['385', '148']) {
    await scale.fill(size)
    await expect(current).toBeInViewport()
    expect(await cards.count()).toBeLessThan(100)
  }

  // Reflow across multiple column counts while the last item is selected.
  for (const width of [1180, 1490, 1024, 1180]) {
    await page.setViewportSize({ width, height: 760 })
    await expect(active).toHaveAttribute('aria-label', 'zz-499.png')
    await expect(current).toBeInViewport()
  }

  // Scroll independently of the active photo, then span unmounted rows.
  await rail.evaluate((list) => { list.scrollTop = 0 })
  await expect(first).toHaveAttribute('aria-label', firstName!)
  await expect(rail.getByRole('button', { name: 'zz-0.png' }).locator('canvas')).toBeInViewport()
  await first.click({ modifiers: ['Shift'] })
  await expect(page.locator('.fs-count')).toContainText(total + ' / ' + total)
  await page.keyboard.press('Control+d')
  await page.keyboard.press('ArrowLeft')
  await expect(active).toHaveAttribute('aria-label', 'zz-498.png')
  await expect(current).toBeInViewport()
  await page.getByLabel('排序', { exact: true }).selectOption('文件名降序')
  await expect(current).toHaveAttribute('aria-posinset', '2')
  await expect(active).toHaveAttribute('aria-label', 'zz-498.png')
  await expect(current).toBeInViewport()
  await page.keyboard.press('p')
  const filter = page.getByLabel('筛选', { exact: true })
  await filter.selectOption('已收藏')
  await expect(cards).toHaveCount(1)
  await filter.selectOption('全部照片')
  await page.keyboard.press('End')
  await expect(current).toHaveAttribute('aria-posinset', total)
  await expect(current).toBeInViewport()
  await page.keyboard.press('Enter')
  await expect(page.locator('.fs-strip')).toBeVisible()
  await expect(current).toBeInViewport()

  // Restore a two-column side dock, with the selection in the final row.
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  await page.evaluate(() => {
    localStorage.setItem('imagestride.workspace.v1', JSON.stringify({ edit: { film: 'left', filmWidth: 270 } }))
  })
  await page.reload()
  await expect(page.locator('.fs-strip[data-vertical=true]')).toBeVisible()
  await expect(current).toHaveAttribute('aria-posinset', total)
  await expect(current).toBeInViewport()
  await active.press('ArrowUp')
  await expect(current).toHaveAttribute('aria-posinset', String(Number(total) - 2))
  await active.press('Home')
  await expect(current).toHaveAttribute('aria-posinset', '1')
  await expect(active).toBeFocused()
  await expect(current).toBeInViewport()
  await page.getByRole('button', { name: '收起胶片条' }).click()
  await expect(rail.locator('.fs-photo')).toHaveCount(0)
  await page.getByRole('button', { name: '展开胶片条' }).click()
  await expect(current).toBeInViewport()
})
