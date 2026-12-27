// Regression for text spilling beyond the button hit areas after folding.
// All checks use the built-in album. No edits, model runs or exports.
import assert from 'node:assert/strict'
import { session, expect, workspace } from './session.mjs'

const ctx = await workspace('film-favorites')
await session(ctx, async ({ app, page, btn, screenshot }) => {
  await page.context().setOffline(true)
  page.setDefaultTimeout(6000)
  const strip = page.locator('.fs-root')
  const button = (label) => btn(label, strip)
  const dock = strip.locator('.fs-dock-heading')
  const modes = strip.locator('.fs-modes')
  const tools = page.locator('.ws-toolbox')
  const toggleTools = async (action) => {
    await btn('工作区布局').click()
    const menu = page.locator('dialog.ws-menu')
    await btn(action, menu).click()
    await btn('关闭布局', menu).click()
  }
  // Capture canceled picker calls in this disposable process only.
  await app.evaluate(({ dialog }) => {
    const pick = async (_window, { properties }) => {
      pick.calls.push(properties.includes('openDirectory') ? 'folder' : 'photos')
      return { canceled: true, filePaths: [] }
    }
    pick.calls = []
    dialog.showOpenDialog = pick
  })
  const calls = () => app.evaluate(({ dialog }) => dialog.showOpenDialog.calls)
  const check = async (label) => {
    const problems = await strip.evaluate((film) => {
      const errors = []
      const bounds = film.getBoundingClientRect()
      const outside = (r, box) =>
        r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1
      const icons = film.querySelectorAll(
        '.fs-actions button,.fs-modes button,.fs-fold,.fs-heart,.fs-import,.fs-dock-heading > button',
      )
      for (const b of icons) {
        if (!b.getClientRects().length) continue
        const r = b.getBoundingClientRect()
        const name = b.getAttribute('aria-label')
        if (outside(r, bounds)) errors.push(name + ' outside filmstrip')
        if (r.width < 20 || r.height < 20 || b.scrollWidth > b.clientWidth + 1) errors.push(name + ' clipped')
        const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)
        if (!b.contains(hit)) errors.push(name + ' obscured')
        for (const part of b.children) {
          if (part.getClientRects().length && outside(part.getBoundingClientRect(), r))
            errors.push(name + ' content overflow')
        }
      }
      for (const row of film.querySelectorAll('.fs-controls,.fs-dock-heading,.fs-actions,.fs-modes')) {
        if (row.scrollWidth > row.clientWidth + 1 || row.scrollHeight > row.clientHeight + 1)
          errors.push(row.className + ' overflow')
      }
      return errors
    })
    assert.deepEqual(problems, [], label + ' · ' + problems.join(', '))
  }

  // Wide displays used to turn the view labels on while retaining fixed 25px buttons.
  await page.setViewportSize({ width: 1840, height: 900 })
  await expect.poll(() => strip.evaluate((el) => el.clientWidth)).toBeGreaterThan(1180)
  await expect(btn('导入', tools)).toBeVisible()
  await expect(strip.locator('.fs-import')).toHaveCount(0)
  await expect(strip.locator('.fs-divider + .fs-divider')).toHaveCount(0)
  await strip.getByLabel('筛选', { exact: true }).selectOption('未收藏')
  await page.keyboard.press('Control+a')
  await button('收起胶片条').click()
  await expect(dock.locator('.fs-dock-selection')).toBeVisible()
  await expect(modes.locator('button span:visible')).toHaveCount(3)
  await check('横向宽屏折叠')
  await screenshot('film-collapsed')
  await button('对比视图').click()
  await expect(button('对比视图')).toHaveAttribute('aria-pressed', 'true')
  await button('单图视图').click()
  await button('图库').click()
  await expect(button('返回修图')).toBeVisible()
  await page.setViewportSize({ width: 1024, height: 668 })
  await button('导入照片').click()
  await expect.poll(calls).toEqual(['photos'])
  await button('导入文件夹').click()
  await expect.poll(calls).toEqual(['photos', 'folder'])
  const intact = await strip.locator('.fs-item').evaluateAll((cards) =>
    cards.every((card) => {
      const heart = card.querySelector('.fs-favorite').getBoundingClientRect()
      const image = card.querySelector('.fs-photo').getBoundingClientRect()
      return heart.top >= image.bottom && heart.bottom <= card.getBoundingClientRect().bottom
    }),
  )
  assert.ok(intact, '图库多行时收藏按钮必须留在照片下方')
  await expect(button('一键批量修图')).toHaveCount(0)
  await button('返回修图').click()
  await btn('预设', tools).click()
  await expect(page.locator('.lb-batch-scope')).toContainText('已选 13 张')
  await expect(dock).toBeVisible()
  await check('批量修图时折叠')
  await btn('关闭预设').click()
  await expect(strip.locator('.fs-import')).toHaveCount(0)
  await toggleTools('隐藏工具栏')
  await expect(tools).toHaveCount(0)
  await button('导入照片').click()
  await expect.poll(calls).toEqual(['photos', 'folder', 'photos'])
  await page.keyboard.press('Control+o')
  await expect.poll(calls).toEqual(['photos', 'folder', 'photos', 'photos'])
  await page.keyboard.press('Control+Shift+o')
  await expect.poll(calls).toEqual(['photos', 'folder', 'photos', 'photos', 'folder'])

  await page.getByRole('separator', { name: '调整参数面板宽度' }).press('End')
  await expect(modes.locator('button span:visible')).toHaveCount(0)
  await check('小窗口横向折叠')
  await button('移动胶片条').click()
  await btn('右侧', page.locator('dialog.ws-menu [data-for="film"]')).click()
  await expect(strip).toHaveAttribute('data-side', 'right')
  await expect(strip).toHaveAttribute('data-folded', 'true')
  await expect(button('导入照片')).toBeVisible()
  await check('侧边折叠')
  await button('清除筛选').click()
  await button('展开胶片条').click()
  await page.getByRole('separator', { name: '调整胶片条宽度' }).press('Home')
  await expect(strip).toHaveAttribute('data-compact', 'true')
  await expect(button('导入照片')).toBeVisible()
  await check('最窄侧栏')
  await expect(button('图库')).toBeVisible()
  await expect(button('一键批量修图')).toHaveCount(0)
  await toggleTools('显示工具栏')
  await expect(btn('导入', tools)).toBeVisible()
  await expect(strip.locator('.fs-import')).toHaveCount(0)
  await check('显示工具栏后收回重复的导入入口')
  console.log('胶片条展开与折叠状态的文字、按钮点击范围和窄栏入口通过')
})
