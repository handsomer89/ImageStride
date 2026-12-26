// New, disposable profile. Intercept the exact external link before opening it.
import assert from 'node:assert/strict'
import { workspace, session, expect } from './session.mjs'

const ctx = await workspace('preferences')
const open = async (page, btn) => {
  await btn('设置', page.locator('.head-right')).click()
  const box = page.getByRole('dialog', { name: '设置', exact: true })
  await expect(box).toBeVisible()
  return box
}
await session(ctx, async ({ app, page, btn, digest, screenshot }) => {
  const pixels = await digest()
  const root = page.locator('html')
  await expect(root).toHaveAttribute('data-theme', 'scallion')
  for (const width of [1024, 1100, 1180, 1190, 1270, 1341, 1440, 1600, 1920]) {
    await page.setViewportSize({ width, height: width > 1400 ? 920 : 668 })
    const issues = await page.evaluate(() => {
      const errors = []
      for (const selector of ['.topbar', '.tools', '.head-right', '.top-tabs', '.head-left', '.panel-rail']) {
        const el = document.querySelector(selector)
        if (el.scrollWidth > el.clientWidth + 1)
          errors.push(selector + ' width ' + (el.scrollWidth - el.clientWidth))
      }
      const text = document.querySelector('.head-right .local')
      if (text.clientHeight > 22) errors.push('save text wrapping')
      const tabs = document.querySelector('.top-tabs').getBoundingClientRect()
      if (tabs.right > document.querySelector('.head-right').getBoundingClientRect().x + 1)
        errors.push('right actions overlap')
      if (document.querySelector('.head-right').getBoundingClientRect().right > innerWidth - 136)
        errors.push('caption buttons overlap')
      return errors
    })
    assert.deepEqual(issues, [], width + ' px ' + issues.join(' / '))
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await screenshot('studio')
  const box = await open(page, btn)
  await expect(box.getByRole('radio')).toHaveCount(6)
  await screenshot('themes')
  for (const color of ['晴蓝', '松石', '鸢紫', '琥珀', '银灰', '晴蓝']) {
    await box.getByText(color, { exact: true }).click()
    await expect(box.getByRole('radio', { name: color })).toBeChecked()
    const colors = await page.evaluate(() =>
      ['.is-gen-tool', '.export-action'].map(
        (selector) => getComputedStyle(document.querySelector(selector)).backgroundColor,
      ),
    )
    assert.equal(colors[0], 'rgb(203, 62, 69)')
    assert.notEqual(colors[1], colors[0])
    assert.equal(await digest(), pixels)
  }
  await btn('性能', box).click()
  await expect(box.getByText('生成模型资源', { exact: true })).toBeVisible()
  await expect(btn('自动', box)).toHaveAttribute('aria-pressed', 'true')
  await screenshot('resources')
  await btn('节省资源', box).click()
  await expect(btn('节省资源', box)).toHaveAttribute('aria-pressed', 'true')
  await expect(btn('立即释放', box)).toBeDisabled()
  await btn('关于', box).click()
  await expect(box).toContainText('handsomer89')
  await expect(box.getByRole('link')).toHaveAttribute('href', 'https://github.com/handsomer89/ImageStride')
  const localUrl = page.url()
  await app.evaluate(({ shell }) => {
    globalThis.openedByTest = []
    shell.openExternal = async (url) => {
      globalThis.openedByTest.push(url)
    }
  })
  await box.getByRole('link').click()
  await expect
    .poll(() => app.evaluate(() => globalThis.openedByTest))
    .toEqual(['https://github.com/handsomer89/ImageStride'])
  assert.equal(page.url(), localUrl)
  await box.getByText('用户协议', { exact: true }).click()
  await expect(box.locator('pre').first()).toContainText('个人免费')
  await screenshot('about')
  await btn('关闭', box).click()
  await page.keyboard.press('Control+f')
  const search = page.getByRole('dialog', { name: '搜索照片和功能' })
  await search.getByRole('searchbox').fill('显存')
  await search.getByText('硬件加速', { exact: true }).click()
  const device = page.getByRole('dialog', { name: '硬件加速' })
  await expect(device).toBeVisible()
  await btn('生成模型性能设置', device).click()
  await expect(btn('性能', box)).toHaveAttribute('aria-pressed', 'true')
  await btn('关闭', box).click()
  await btn('生成工作流', page.locator('.tools')).click()
  const gen = page.getByRole('dialog', { name: '生成工作流' })
  await expect(gen.getByLabel('节省显存')).toBeChecked()
  await expect(gen.getByLabel('生成分辨率')).toHaveValue(/^(512|768)$/)
  await btn('关闭工作流', gen).click()
})
await session(ctx, async ({ page, btn }) => {
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'sky')
  const box = await open(page, btn)
  await btn('恢复默认主题色', box).click()
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'scallion')
  await btn('性能', box).click()
  await expect(btn('节省资源', box)).toHaveAttribute('aria-pressed', 'true')
  await btn('自动', box).click()
  await expect(btn('自动', box)).toHaveAttribute('aria-pressed', 'true')
  await btn('关闭', box).click()
  console.log('6 种主题、红色启动、9 档屏宽、性能模式、关于、协议和重启通过')
})
