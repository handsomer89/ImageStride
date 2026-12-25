import { test, expect } from '@playwright/test'

test.beforeEach(async ({ page }) => {
  await page.goto(new URL('../../dist/index.html', import.meta.url).href)
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
})

test('左右键按筛选结果导航，原片对照和参考视图独立', async ({ page }) => {
  const mark = page.locator('.fs-item[data-current=true]')
  await page.keyboard.press('5')
  await page.locator('.fs-photo').first().click()
  await page.keyboard.press('5')
  await page.getByLabel('筛选', { exact: true }).selectOption('五星')
  await page.keyboard.press('ArrowRight')
  await expect(mark.locator('.fs-photo')).toHaveAttribute('aria-label', 'IMG_3023.JPG')
  await page.keyboard.press('Control+a')
  await expect(page.locator('.fs-item[data-selected=true]')).toHaveCount(2)
  await page.getByLabel('对比视图').click()
  await expect(page.locator('.isv-photo')).toHaveCount(2)
  await page.getByLabel('参考视图').click()
  await page.locator('.references button').first().click()
  await expect(page.getByText('更换参考图')).toBeVisible()
  await page.getByText('图库', { exact: true }).click()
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

test('划动与数值输入、保存 HSL 预设、刷新复用、移出副本', async ({ page }) => {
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
  await expect(page.getByText('已保存到本机')).toBeVisible()
  await page.reload()
  await page.locator('.fs-photo').first().click()
  await page.locator('.panel-rail').getByText('预设').click()
  await page.getByText('我的', { exact: true }).click()
  await page.getByText('蓝天', { exact: true }).dblclick()
  await page.getByText('混色', { exact: true }).click()
  await page.getByLabel('蓝色', { exact: true }).click()
  await expect(page.getByLabel('明度数值')).toHaveValue('-60')
  await page.locator('.fs-photo').first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '移出项目' }).click()
  await page.getByText('确认移出', { exact: true }).click()
  await expect(page.locator('.fs-photo')).toHaveCount(12)
})
