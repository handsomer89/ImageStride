// Exercise the actual secondary BrowserWindow and its parent with a private,
// disposable catalog. No export, photo import, inference or network needed.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { workspace, session, expect as base } from './session.mjs'
const ctx = await workspace('inspector-window')
const expect = base.configure({ timeout: 6500 })
await session(ctx, async ({ app, page, btn, screenshot, digest }) => {
  page.setDefaultTimeout(7500)
  await page.context().setOffline(true)
  const before = await digest()
  const stage = () => page.locator('.stage').evaluate((n) => n.clientWidth)
  const startWidth = await stage()
  const displays = () =>
    app.evaluate(({ BrowserWindow, screen }) => {
      const all = BrowserWindow.getAllWindows()
      const main = all.find((win) => win.webContents.getURL().startsWith('stride:'))
      const inspector = all.find((win) => win !== main)
      return {
        count: screen.getAllDisplays().length,
        windows: all.length,
        separate:
          !!inspector &&
          screen.getDisplayMatching(inspector.getBounds()).id !==
            screen.getDisplayMatching(main.getBounds()).id,
        windowsOnScreen: all.every((w) => {
          const r = w.getBounds()
          return screen
            .getAllDisplays()
            .some(
              ({ workArea: a }) =>
                r.x < a.x + a.width - 40 &&
                r.x + r.width > a.x + 40 &&
                r.y + 28 >= a.y &&
                r.y < a.y + a.height - 28,
            )
        }),
      }
    })
  async function open(action) {
    const pending = app.waitForEvent('window', { timeout: 8000 })
    await action()
    const child = await pending
    child.setDefaultTimeout(6800)
    await expect(child.locator('.ws-native .panel-rail')).toBeVisible()
    await expect(page.locator('.panel-rail')).toHaveCount(0)
    assert.equal(await child.evaluate(() => typeof window.imageStride), 'undefined')
    assert.equal(await child.evaluate(() => window.opener === null), true)
    assert.equal(child.url(), 'about:blank')
    return child
  }
  const menu = page.locator('.ws-menu')
  await expect(btn('独立参数窗口')).toHaveCount(0)
  await btn('工作区布局').click()
  const child = await open(() => btn('独立窗', menu).click())
  await expect(menu).toHaveCount(0)
  const status = await displays()
  console.log('Displays and placement', status)
  assert.equal(status.windows, 2)
  if (status.count > 1) assert.ok(status.separate)
  assert.ok(status.windowsOnScreen)
  assert.ok((await stage()) > startWidth + 200)
  await expect.poll(digest).toBe(before)
  await btn('光线', child).click()
  const value = child.getByLabel('曝光数值', { exact: true })
  await value.fill('0.67')
  await value.press('Enter')
  await expect.poll(digest).not.toBe(before)
  const after = await digest()
  await expect(child.getByRole('slider', { name: '曝光', exact: true })).toHaveValue('0.67')
  await expect(child.locator('[data-panel="调色"]')).toHaveAttribute('data-adjusted', 'true')
  const rail = child.locator('.panel-rail button[data-panel]')
  const order = await rail.allTextContents()
  await btn('曲线', child).click({ button: 'right' })
  await expect(child.getByRole('menu')).toHaveCount(0)
  assert.deepEqual(await rail.allTextContents(), order)
  await expect(child.locator('[data-panel="调色"]')).toHaveAttribute('aria-current', 'page')
  await child.keyboard.press('Control+z')
  await expect.poll(digest).toBe(before)
  await btn('重做').click()
  await expect.poll(digest).toBe(after)
  await btn('预设', page.locator('.ws-toolbox')).click()
  await expect(page.locator('.ws-standalone-shelf')).toBeVisible()
  await expect(value).toBeVisible()
  await btn('关闭预设').click()
  await btn('设置', page.locator('.head-right')).click()
  await expect(child.locator('.ws-native-blocker')).toBeVisible()
  await page.getByRole('radio', { name: '晴蓝' }).click()
  await expect(child.locator('html')).toHaveAttribute('data-theme', 'sky')
  await page.getByRole('radio', { name: '葱绿' }).click()
  await page.keyboard.press('Escape')
  await expect(child.locator('.ws-native-blocker')).toHaveCount(0)
  await screenshot('main-screen')
  await child.screenshot({ path: join(ctx.work, 'inspector.png'), scale: 'css' })
  await btn('切换屏幕', child).click()
  if (status.count === 2) await expect.poll(async () => (await displays()).separate).toBe(false)
  await expect.poll(async () => (await displays()).windowsOnScreen).toBe(true)
  // Native title-bar close must not leave a gap in the editor.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((w) => w.webContents.getURL() === 'about:blank')
      .close()
  })
  await expect(page.locator('.ac-panel')).toBeVisible()
  await expect.poll(stage).toBe(startWidth)
  await expect.poll(digest).toBe(after)
  await expect(page.getByLabel('曝光数值', { exact: true })).toHaveValue('+0.67')
  await btn('工作区布局').click()
  await btn('浮动', menu).click()
  await btn('关闭布局', menu).click()
  const next = await open(() => btn('独立参数窗口').click())
  await btn('收回主窗', next).click()
  await expect(page.locator('.ws-panel[data-edge="floating"] .ac-panel')).toBeVisible()
  await expect.poll(async () => (await displays()).windows).toBe(1)
  await expect.poll(digest).toBe(after)
  await btn('撤销').click()
  await expect.poll(digest).toBe(before)
  console.log('独立参数窗、同图调色、跨屏撤销、主题联动、弹窗互锁和收回通过')
})
