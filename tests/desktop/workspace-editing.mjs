// Composition and command routing that cross the boundaries of multiple docks.
// Local face and body models make the portrait inspector tall enough to scroll.
// Only bundled sample photos are used, without imports or exports.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { workspace, session, expect as check } from './session.mjs'
const expect = check.configure({ timeout: 6500 })
const choices = ['portrait', 'shortcut', 'pin', 'resize', 'keyboard']
const run = new Set(process.argv.length > 3 ? process.argv.slice(3) : choices)
for (const c of run) assert.ok(choices.includes(c))
const ctx = await workspace('workspace-editing', run.has('shortcut') ? ['face', 'pose-lite', 'segment'] : [])
const stats = {}
await session(ctx, async ({ page, btn, panel, screenshot, digest, work }) => {
  await page.context().setOffline(true)
  page.setDefaultTimeout(6600)
  const menu = page.locator('dialog.ws-menu')
  const trigger = btn('工作区布局')
  const open = async () => {
    await trigger.click()
    await expect(menu).toBeVisible()
  }
  const select = async (n) => {
    await btn(n, menu).click()
    await btn('关闭布局', menu).click()
  }
  const key = (k) => page.keyboard.press(k)
  const tool = (name) => btn(name, page.locator('.ws-toolbox'))
  const box = async (item) => {
    const bounds = await item.boundingBox()
    assert.ok(bounds)
    return bounds
  }
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height })
    await expect.poll(() => page.locator('.work').evaluate((el) => el.clientWidth)).toBe(width)
  }
  const search = async (value) => {
    await key('Control+f')
    const field = page.locator('.find-tools input[type=search]')
    await field.fill(value)
    await field.press('Enter')
    await expect(field).toHaveCount(0)
  }
  const sizes = async (title) => {
    await screenshot(title)
    const photo = await box(page.locator('.isv-photo'))
    const stage = await box(page.locator('.stage'))
    stats[title] = {
      photo: [photo.width, photo.height].map(Math.round),
      stage: [stage.width, stage.height].map(Math.round),
    }
    assert.ok(Math.abs(photo.width / photo.height - 2 / 3) < 0.003)
  }
  if (run.has('portrait')) {
    console.log('▶ portrait')
    await tool('裁剪').click()
    await page.getByLabel('裁剪比例', { exact: true }).selectOption('2:3')
    await key('Enter')
    await expect(page.locator('.isv-selection')).toHaveCount(0)
    await sizes('crop-bottom')
    const before = await digest()
    await open()
    await select('竖片')
    await sizes('crop-side')
    assert.ok(stats['crop-side'].photo[1] > stats['crop-bottom'].photo[1] + 110)
    await open()
    await select('大画布')
    await sizes('crop-wide')
    await open()
    await select('横排')
    await sizes('crop-top')
    assert.equal(await digest(), before)
    await writeFile(join(work, 'dimensions.json'), JSON.stringify(stats, null, 2))
    console.log('crop metrics', JSON.stringify(stats))
    await key('Control+z')
    await expect(btn('撤销')).toBeDisabled()
    await open()
    await select('标准')
  }
  if (run.has('shortcut')) {
    console.log('▶ shortcut')
    await search('布局')
    await expect(menu).toBeVisible()
    const r = await box(menu)
    assert.ok(r.y >= 46 && r.y < 75, 'menu not adjacent to trigger')
    await screenshot('layout-chooser')
    await btn('隐藏工具栏', menu).click()
    await key('Escape')
    await expect(page.locator('.ws-toolbox')).toHaveCount(0)
    await search('液化')
    await expect(btn('结束液化')).toBeVisible()
    await btn('结束液化').click()
    const scroller = page.locator('.inspector:has(.guard-panel)')
    await expect(page.locator('.guard-panel')).toBeVisible()
    await expect.poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(75)
    await scroller.evaluate((el) => {
      el.scrollTop = el.scrollHeight
    })
    const jump = btn('返回液化背景修复')
    await expect(jump).toBeVisible()
    await screenshot('guard-shortcut')
    await jump.click()
    await expect(page.locator('.guard-header')).toBeInViewport()
    await expect(jump).toHaveCount(0)
    await search('背景保护')
    await expect(btn('液化背景修复')).toHaveAttribute('aria-expanded', 'true')
    await screenshot('guard-details')
    await open()
    await select('恢复默认')
    await panel('调色')
  }
  if (run.has('resize')) {
    console.log('▶ resize')
    await resize(1024, 668)
    await panel('图层')
    await open()
    await select('竖片')
    await expect(page.locator('.cr-layers')).toBeVisible()
    const checkHeader = () =>
      page.evaluate(() => {
        const q = (s) => document.querySelector(s),
          r = (s) => q(s).getBoundingClientRect()
        return {
          left: q('.head-left').scrollWidth <= q('.head-left').clientWidth + 1,
          right: r('.head-right').right <= innerWidth - 135,
          center: r('.head-left').right <= r('.head-right').x + 1,
        }
      })
    await screenshot('layers-compact')
    assert.deepEqual(await checkHeader(), { left: true, right: true, center: true })
    await resize(1840, 1000)
    await panel('调色')
    await open()
    await btn('浮动', menu).click()
    await btn('关闭布局', menu).click()
    const active = page.locator('.ws-panel')
    await expect(active).toHaveAttribute('data-edge', 'floating')
    await screenshot('floating-side')
    await resize(1024, 668)
    await expect
      .poll(async () => {
        const b = await box(active)
        return b.x >= 0 && b.y >= 44 && b.x + b.width <= 1024 && b.y + b.height <= 668
      })
      .toBe(true)
    await btn('停靠到右侧').click()
    await resize(1440, 900)
  }
  if (run.has('keyboard')) {
    console.log('▶ keyboard')
    await key('Control+Shift+l')
    const profiles = menu.locator('.ws-starters')
    const base = btn('标准', profiles)
    await base.focus()
    await key('ArrowRight')
    await expect(btn('竖片', profiles)).toBeFocused()
    await key('ArrowDown')
    await expect(btn('左侧', menu.locator('[data-for=tools]'))).toBeFocused()
    await key('ArrowRight')
    await key('Enter')
    await key('Escape')
    await expect(page.locator('.ws-toolbox')).toHaveAttribute('data-side', 'top')
    await expect(page.locator('.isv-meta')).toContainText('IMG_3023.JPG')
    await tool('抓手').click()
    await key('Tab')
    await expect(page.locator('.exit-zen')).toBeVisible()
    await key('Tab')
    await expect(page.locator('.ws-toolbox')).toBeVisible()
    await open()
    await select('恢复默认')
  }
  if (run.has('pin')) {
    console.log('▶ pin')
    await open()
    const options = menu.locator('[data-for=presets]')
    await expect(btn('左侧', options)).toHaveAttribute('aria-pressed', 'true')
    await btn('右侧', options).click()
    await expect(page.locator('.look-shelf')).toHaveAttribute('data-dual', 'true')
    await btn('保存当前布局', menu).click()
    await menu.getByLabel('布局名称').fill('常用预设')
    await btn('保存', menu).click()
    await btn('关闭布局', menu).click()
    await panel('人像')
    await expect(page.locator('.guard-panel')).toBeVisible()
    await expect(page.locator('.look-shelf')).toBeVisible()
    await btn('图库', page.locator('.fs-root')).click()
    await expect(page.locator('.look-shelf')).toHaveCount(0)
    await btn('返回修图', page.locator('.fs-root')).click()
    await expect(page.locator('.look-shelf')).toHaveAttribute('data-dual', 'true')
    await btn('关闭预设').click()
    await expect(page.locator('.look-shelf')).toHaveCount(0)
    await open()
    await btn('恢复默认', menu).click()
    await expect(btn('左侧', options)).toHaveAttribute('aria-pressed', 'true')
    await btn('常用预设', menu).click()
    await expect(menu).toHaveCount(0)
    await expect(page.locator('.look-shelf')).toHaveAttribute('data-dual', 'true')
  }
})
if (run.has('pin'))
  await session(ctx, async ({ page, btn }) => {
    await expect(page.locator('.look-shelf')).toHaveAttribute('data-dual', 'true')
    const stage = await page.locator('.work>.stage').boundingBox()
    const shelf = await page.locator('.look-shelf').boundingBox()
    assert.ok(stage && shelf && shelf.x >= stage.x + stage.width - 1)
    await btn('关闭预设').click()
    await expect(page.locator('.ac-panel')).toBeVisible()
  })
console.log('工作区照片构图、定位及持久化', [...run].join(', '))
