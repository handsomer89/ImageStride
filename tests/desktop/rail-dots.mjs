// Offline practice album only, no imports, external services or model cache.
import assert from 'node:assert/strict'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('rail-dots')
const sample = 'IMG_3023.JPG'
const other = 'IMG_3024.JPG'

async function check(page, ...names) {
  const rail = page.getByRole('navigation', { name: '精修面板' })
  await expect(rail.locator('.rail-adjusted')).toHaveCount(names.length)
  await expect(rail.locator('button[aria-description="已调整"]')).toHaveCount(names.length)
  for (const name of names) {
    const button = rail.getByRole('button', { name, exact: true })
    await expect(button).toHaveAccessibleDescription('已调整')
    await expect(button.locator('.rail-adjusted')).toBeVisible()
  }
}

async function checkPosition(page) {
  const dots = await page.locator('.panel-rail .rail-adjusted').evaluateAll((marks) => {
    const accent = getComputedStyle(
      document.querySelector('.panel-rail button.active'),
      '::before',
    ).backgroundColor
    return marks.map((mark) => {
      const button = mark.closest('button')
      const icon = button.querySelector('svg').getBoundingClientRect()
      const area = button.getBoundingClientRect()
      const dot = mark.getBoundingClientRect()
      return {
        active: button.classList.contains('active'),
        accent,
        color: getComputedStyle(mark).backgroundColor,
        inside: dot.top >= area.top && dot.right <= area.right && dot.bottom <= area.bottom,
        corner:
          Math.abs(dot.x + dot.width / 2 - icon.right) < 5 && Math.abs(dot.y + dot.height / 2 - icon.top) < 5,
        size: dot.width === dot.height && dot.width >= 5 && dot.width <= 8,
      }
    })
  })
  assert.equal(dots.length, 2)
  assert.equal(dots.filter((dot) => dot.active).length, 1)
  for (const dot of dots) {
    assert.equal(dot.color, dot.accent)
    assert.notEqual(dot.color, 'rgba(0, 0, 0, 0)')
    assert.ok(dot.inside && dot.corner && dot.size, JSON.stringify(dot))
  }
  return dots[0].color
}

let accent
await session(ctx, async ({ page, panel, openDevelop, numeric, btn, screenshot }) => {
  const current = page.locator('.isv-meta')
  const choose = async (name) => {
    await btn(name, page.locator('.fs-root')).click()
    await expect(current).toContainText(name)
  }
  await expect(current).toContainText(sample)
  await panel('调色')
  await openDevelop('光线')
  await check(page)
  await numeric('曝光', 0.25)
  await check(page, '调色')
  await panel('混色')
  await page.keyboard.press('Control+z')
  await check(page)
  await page.keyboard.press('Control+y')
  await check(page, '调色')
  await numeric('色相', -13)
  await check(page, '调色', '混色')
  const original = await checkPosition(page)
  await btn('设置', page.locator('.head-right')).click()
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  await settings.getByText('晴蓝', { exact: true }).click()
  await btn('关闭', settings).click()
  await page.setViewportSize({ width: 1180, height: 700 })
  accent = await checkPosition(page)
  assert.notEqual(accent, original)
  await screenshot('rail-compact')
  await page.setViewportSize({ width: 1440, height: 900 })
  await choose(other)
  await check(page)
  await choose(sample)
  await check(page, '调色', '混色')
  await panel('调色')
  await numeric('曝光', 0)
  await check(page, '混色')
  await numeric('颗粒', 15)
  await check(page, '调色', '混色')
  await numeric('暗角', 12)
  await btn('效果', page.locator('.ac-panel')).click()
  await expect(btn('质感', page.locator('.panel-rail'))).toHaveCount(0)
  await expect(btn('超清放大')).toHaveAttribute('aria-expanded', 'false')
  await expect(btn('锐化与降噪')).toHaveCount(0)
  await expect(btn('重置质感')).toHaveCount(0)
  await expect(page.getByRole('slider', { name: /暗角|颗粒/ })).toHaveCount(0)
  await check(page, '调色', '混色')
  await page.keyboard.press('Control+f')
  const search = page.getByRole('dialog', { name: '搜索照片和功能' })
  for (const term of ['暗角', '颗粒']) {
    await search.getByRole('searchbox').fill(term)
    await expect(search.getByText('调色', { exact: true })).toBeVisible()
    await expect(search.getByText('质感', { exact: true })).toHaveCount(0)
  }
  await search.getByRole('searchbox').press('Enter')
  await expect(page.getByRole('slider', { name: '颗粒', exact: true })).toHaveValue('15')
  await expect(page.getByRole('slider', { name: '暗角', exact: true })).toHaveValue('12')
  await btn('重置效果组').click()
  await check(page, '混色')
  await page.keyboard.press('Control+z')
  await check(page, '调色', '混色')
  await page.keyboard.press('Control+y')
  await check(page, '混色')
  await openDevelop('超清放大')
  const upscale = page.locator('[data-group="超清放大"]')
  await expect(upscale).toHaveAttribute('data-adjusted', 'false')
  await expect(upscale.getByRole('checkbox')).toHaveCount(0)
  await btn('经典放大', upscale).click()
  await expect(upscale).toHaveAttribute('data-adjusted', 'true')
  await expect(btn('经典放大', upscale)).toHaveAttribute('aria-pressed', 'true')
  await check(page, '调色', '混色')
  await btn('重置超清放大', upscale).click()
  await expect(upscale).toHaveAttribute('data-adjusted', 'false')
  await check(page, '混色')
  await numeric('色温', 12)
  await check(page, '调色', '混色')
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  await screenshot('rail-wide')
})

await session(ctx, async ({ page, panel, numeric, btn }) => {
  await expect(page.locator('.isv-meta')).toContainText(sample)
  await panel('混色')
  await check(page, '调色', '混色')
  assert.equal(await checkPosition(page), accent)
  await btn('重置全部颜色').click()
  await check(page, '调色')
  await panel('调色')
  await expect(btn('超清放大')).toHaveAttribute('aria-expanded', 'true')
  await numeric('色温', 0)
  await check(page)
  await panel('局部')
  const local = page.locator('.local-panel')
  await btn('线性渐变', local).click()
  await check(page)
  const exposure = local.getByLabel('曝光数值', { exact: true })
  await exposure.fill('0.42')
  await exposure.press('Enter')
  await check(page, '局部')
  await btn('仅重置局部参数', local).click()
  await expect(btn('线性渐变', local)).toHaveAttribute('aria-pressed', 'true')
  await check(page)
  console.log('已调整点的状态、位置、无障碍描述、换色、重置、撤销重做、换片与重开通过')
})
