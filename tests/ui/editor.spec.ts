import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto(new URL('../../dist/index.html', import.meta.url).href)
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
})

test('左右键按筛选结果导航，原片对照和参考视图独立', async ({ page }) => {
  const mark = page.locator('.fs-item[data-current=true]')
  await page.keyboard.press('p')
  await expect(mark.locator('.fs-favorite')).toHaveAttribute('aria-pressed', 'true')
  await page.locator('.fs-photo').first().click()
  await page.keyboard.press('p')
  await page.getByLabel('筛选', { exact: true }).selectOption('已收藏')
  await expect(page.locator('.fs-item')).toHaveCount(2)
  await page.keyboard.press('ArrowRight')
  await expect(mark.locator('.fs-photo')).toHaveAttribute('aria-label', 'IMG_3023.JPG')
  await page.keyboard.press('Control+a')
  await expect(page.locator('.fs-item[data-selected=true]')).toHaveCount(2)
  await page.getByLabel('对比视图').click()
  await expect(page.locator('.isv-photo')).toHaveCount(2)
  await page.getByLabel('参考视图').click()
  await page.locator('.references button').first().click()
  await expect(page.getByText('更换参考图')).toBeVisible()
  await page.locator('.fs-root').getByRole('button', { name: '图库', exact: true }).click()
  await expect(page.locator('.fs-gallery')).toBeVisible()
  await expect(page.locator('.fs-photo')).toHaveCount(2)
  await page.locator('.fs-photo').first().dblclick()
  await expect(page.locator('.isv-photo canvas').first()).toBeVisible()
})

test('人脸局部修饰、笔触和手动液化的像素变化及撤销', async ({ page }) => {
  const preview = page.locator('.isv-photo canvas')
  const sample = () =>
    preview.evaluate((node: HTMLCanvasElement) => {
      const c = node.getContext('2d')!
      const bytes = c.getImageData(
        Math.round(node.width * 0.5) - 100,
        Math.round(node.height * 0.5) - 120,
        240,
        240,
      ).data
      return bytes.reduce((sum, n, i) => (sum + n * (i % 1009)) % 1000000007, 0)
    })
  const source = await sample()
  await page.getByText('人像', { exact: true }).click()
  await page.getByText('人物 1').click()
  await page.getByText('自然美肤').click()
  const portrait = await sample()
  expect(portrait).not.toBe(source)
  await page.getByText('全部肤色', { exact: true }).click()
  await expect(page.getByLabel('肤色提亮', { exact: true })).toHaveValue('0')
  expect(await sample()).toBe(portrait)
  await page.getByText('污点修复', { exact: true }).click()
  const rect = (await preview.boundingBox())!
  const x = rect.x + rect.width * 0.5,
    y = rect.y + rect.height * 0.5
  await page.mouse.click(x, y)
  expect(await sample()).not.toBe(portrait)
  await page.keyboard.press('Control+z')
  expect(await sample()).toBe(portrait)
  await page.getByText('液化', { exact: true }).click()
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 24, y + 8, { steps: 4 })
  await page.mouse.up()
  expect(await sample()).not.toBe(portrait)
  await page.keyboard.press('Control+z')
  expect(await sample()).toBe(portrait)
  await page.getByText('重置效果', { exact: true }).click()
  expect(await sample()).toBe(source)
})

test('小图液化拖动时直方图可读取未缩放的工作线程预览', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 320
    canvas.height = 240
    const ctx = canvas.getContext('2d')!
    ctx.fillRect(0, 0, 320, 240)
    ctx.fillStyle = 'white'
    ctx.fillRect(160, 0, 160, 240)
    return canvas.toDataURL().split(',')[1]
  })
  await page.locator('input[type=file][accept*="image/avif"]').first().setInputFiles({
    name: 'small.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64'),
  })
  const preview = page.locator('.isv-photo canvas')
  await expect(preview).toHaveJSProperty('width', 320)
  await page.getByText('液化', { exact: true }).click()
  const sample = () => preview.evaluate((canvas: HTMLCanvasElement) =>
    canvas.getContext('2d')!.getImageData(162, 120, 1, 1).data[0])
  expect(await sample()).toBe(255)
  const rect = (await preview.boundingBox())!
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  try {
    await page.mouse.move(x + 26, y)
    // Wait for the draft itself. Releasing first would use the 2D commit canvas.
    await expect.poll(sample).toBe(0)
    await expect(page.locator('.histogram')).toBeVisible()
  } finally {
    await page.mouse.up()
  }
  await page.keyboard.press('Control+z')
  await expect.poll(sample).toBe(255)
  expect(errors).toEqual([])
})

test('划动与数值输入、保存 HSL 预设、刷新复用、移出副本', async ({ page }) => {
  const whiteBalance = page.getByRole('button', { name: '白平衡', exact: true })
  await expect(whiteBalance).toHaveAttribute('aria-expanded', 'false')
  await whiteBalance.click()
  const slider = page.getByRole('slider', { name: '色温', exact: true })
  const pos = (await slider.boundingBox())!
  await page.mouse.move(pos.x + pos.width * 0.5, pos.y + 1)
  await page.mouse.down()
  await page.mouse.move(pos.x + pos.width * 0.7, pos.y + 1, { steps: 3 })
  await page.mouse.up()
  expect(Number(await slider.inputValue())).toBeGreaterThan(10)
  await page.getByText('混色', { exact: true }).click()
  await page.getByLabel('蓝色', { exact: true }).click()
  await page.getByLabel('明度数值').fill('-60')
  await page.getByLabel('明度数值').press('Enter')
  await page.getByText('保存预设', { exact: true }).click()
  await page.getByLabel('预设名称').fill('蓝天')
  await page.locator('.sy-confirm').click()
  await expect(page.getByText('已保存至「预设 · 全部」', { exact: true })).toBeVisible()
  await expect(page.getByText('已保存到本机')).toBeVisible()
  await page.reload()
  await expect(whiteBalance).toHaveAttribute('aria-expanded', 'true')
  await page.locator('.fs-photo').first().click()
  await expect(whiteBalance).toHaveAttribute('aria-expanded', 'true')
  await expect(slider).toHaveValue('0')
  await expect(page.locator('.panel-rail').getByText('预设', { exact: true })).toHaveCount(0)
  await page.locator('.tools').getByRole('button', { name: '预设', exact: true }).click()
  const tabs = page.getByRole('group', { name: '预设来源' })
  await expect(tabs.getByRole('button', { name: '全部', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const preset = page.getByRole('button', { name: '蓝天', exact: true })
  await preset.click()
  await expect(preset).toHaveAttribute('aria-pressed', 'true')
  await page.getByText('混色', { exact: true }).click()
  await page.getByLabel('蓝色', { exact: true }).click()
  await expect(page.getByLabel('明度数值')).toHaveValue('-60')
  await page.locator('.fs-photo').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '移出项目' }).click()
  await page.getByText('确认移出', { exact: true }).click()
  await expect(page.locator('.fs-photo')).toHaveCount(12)
})

test('浏览器副本写入失败后只在当前页可用，刷新仍能打开已保存的原片', async ({ page }) => {
  const png = await page.evaluate(() => {
    const c = document.createElement('canvas')
    c.width = 48
    c.height = 32
    c.getContext('2d')!.fillRect(0, 0, c.width, c.height)
    return c.toDataURL().split(',')[1]
  })
  const file = page.locator('input[type=file][accept*="image/avif"]').first()
  await file.setInputFiles({ name: 'quota.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  const active = page.locator('.fs-item[data-current=true] .fs-photo')
  await expect(active).toHaveAttribute('aria-label', 'quota.png')
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  // Restrict the fault to the cloned image. The smaller manifest still fits.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'assets' && value instanceof File) throw new DOMException('full', 'QuotaExceededError')
      return put.call(this, value, key)
    }
  })
  await page.keyboard.press('Control+Quote')
  await expect(active).toHaveAttribute('aria-label', 'quota_副本.png')
  await expect(page.getByText('仅当前页面', { exact: true })).toBeVisible()
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
  await page.reload()
  await expect(active).toHaveAttribute('aria-label', 'quota.png')
  await expect(page.getByRole('button', { name: 'quota_副本.png' })).toHaveCount(0)
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
})
