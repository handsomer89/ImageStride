import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, expect as baseExpect } from '@playwright/test'
import { acceptAgreement, openTestProject } from './accept-agreement.mjs'

const timeout = 45000
const expect = baseExpect.configure({ timeout })
const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')

async function launch(profile, kind, test) {
  const app = await _electron.launch({
    args: [
      join(root, 'tests/desktop/update-fixture.cjs'),
      '--user-data-dir=' + profile,
      '--edition=' + kind,
      '--disable-gpu',
    ],
  })
  let closed = false
  app.once('close', () => {
    closed = true
  })
  try {
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await acceptAgreement(page, app)
    await openTestProject(page)
    page.setDefaultTimeout(timeout)
    await page.locator('.is-settings').waitFor()
    await test({
      app,
      page,
      settings: page.locator('.is-settings'),
      dot: page.locator('.is-settings .is-update-badge'),
      pane: page.locator('.is-update'),
      set: (fields) => app.evaluate((_, next) => Object.assign(global.updateTest, next), fields),
      probe: () => app.evaluate(() => global.updateTest),
      button: (label) => page.getByRole('button', { name: label, exact: typeof label === 'string' }),
    })
    assert.deepEqual(errors, [])
  } finally {
    if (!closed) await app.close()
  }
}
async function exposure(page) {
  const head = page.locator('.ac-panel [data-group="光线"] .ac-toggle')
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click()
  return page.locator('.numeric[aria-label="曝光数值"], .numeric[aria-label="Exposure value"]')
}
for (const kind of ['setup', 'portable']) {
  const profile = await mkdtemp(join(local, 'updates-'))
  await launch(profile, kind, async ({ app, page, settings, dot, pane, set, probe, button }) => {
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
    const value = await exposure(page)
    await value.fill('1')
    await value.press('Enter')
    await settings.click()
    await page.getByLabel('界面语言').selectOption('en-US')
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-US')
    await expect(value).toHaveAttribute('aria-label', 'Exposure value')
    assert.equal(Number(await value.inputValue()), 1)
    await page.keyboard.press('Escape')
    await expect(button('Undo')).toBeEnabled()
    await page.keyboard.press('ControlOrMeta+f')
    await page.locator('.find-tools input').fill('exposure')
    await expect(page.locator('.find-tools')).toContainText('Develop')
    await button('Close').click()
    if (kind === 'setup') {
      await button('Workspace layout').click()
      const incoming = app.waitForEvent('window', { timeout })
      await button('Detach').click()
      const inspector = await incoming
      await expect(inspector.locator('html')).toHaveAttribute('lang', 'en-US')
      await expect(inspector).toHaveTitle('Inspector · ImageStride')
      await settings.click()
      await page.locator('.is-language select').selectOption('zh-CN')
      await expect(inspector.locator('html')).toHaveAttribute('lang', 'zh-CN')
      await expect(inspector).toHaveTitle('参数面板 · ImageStride')
      await page.locator('.is-language select').selectOption('en-US')
      await expect(inspector.locator('html')).toHaveAttribute('lang', 'en-US')
      await button('Close').click()
      await inspector.getByTitle('Dock inspector in main window').click()
      await expect(page.locator('.ac-panel')).toBeVisible()
    }
    await settings.click()
    await button('Updates').click()
    await expect(pane).toContainText(kind === 'setup' ? 'Installed' : 'Portable')
    const auto = pane.getByRole('checkbox', { name: 'Automatically check for updates' })
    await expect(auto).toBeChecked()
    await expect(dot).toBeVisible()
    assert.equal((await probe()).checks, 1)
    await auto.uncheck()
    await set({ mode: 'offline' })
    await button('Check for updates').click()
    await expect(pane.getByRole('alert')).toContainText('Cannot reach GitHub')
    assert.equal((await probe()).checks, 2)
    await expect(dot).toHaveCount(0)
    await set({ mode: 'untrusted' })
    await button('Retry').click()
    await expect(pane.getByRole('alert')).toContainText('signature')
    await expect(dot).toHaveCount(0)
    await set({ mode: 'ok' })
    await button('Retry').click()
    await expect(dot).toBeVisible()
    await expect(dot).toHaveCSS('background-color', 'rgb(152, 213, 83)')
    await expect(pane).toContainText('Update available v1.10.0')
    await expect(pane).toContainText('Release <img src="test">')
    await expect(pane.locator('img')).toHaveCount(0)
    await button('Appearance').click()
    await page.locator('.appearance-swatches label').filter({ hasText: 'Iris' }).click()
    await expect(dot).toHaveCSS('background-color', 'rgb(187, 165, 255)')
    await button('Updates').click()
    await set({ mode: 'current' })
    await button('Check for updates').click()
    await expect(pane).toContainText('Up to date')
    await expect(dot).toHaveCount(0)
    await set({ mode: 'pause' })
    await button('Check for updates').click()
    await button(/^Download update/).click()
    await expect(pane.locator('progress')).toHaveJSProperty('value', 8192)
    await pane.getByRole('button', { name: 'Cancel', exact: true }).click()
    await set({ mode: 'corrupt' })
    await button(/^Download update/).click()
    await expect(pane.getByRole('alert')).toContainText('incomplete')
    await set({ mode: 'ok' })
    await button(/^Download again/).click()
    const restart = button('Update and restart')
    await expect(restart).toBeEnabled()
    await restart.click()
    await expect.poll(async () => (await probe()).prompts.length).toEqual(1)
    assert.equal((await probe()).prompts[0].defaultId, 0)
    assert.match((await probe()).prompts[0].message, /restart/)
    await expect(restart).toBeEnabled()
    if (kind === 'setup') {
      await button('Close').click()
      await button('Crop').click()
      await expect(page.locator('.isv-crop-controls')).toBeVisible()
      await settings.click()
      await button('Updates').click()
      await expect(restart).toBeDisabled()
      await expect(pane.getByRole('alert')).toContainText('Finish editing')
      await button('Close').click()
      await page.locator('.isv-crop-controls').getByRole('button', { name: 'Cancel', exact: true }).click()
      await set({ failSave: true })
      const input = await exposure(page)
      await input.fill('2')
      await input.press('Enter')
      await expect(page.locator('.head-right .local')).toContainText('This session only')
      await settings.click()
      await button('Updates').click()
      await expect(restart).toBeDisabled()
      await expect(pane.getByRole('alert')).toContainText('unsaved')
      assert.equal((await probe()).prompts.length, 1)
      await set({ failSave: false })
      await button('Close').click()
      await input.fill('1')
      await input.press('Enter')
      await expect(page.locator('.head-right .local')).toContainText('Saved locally')
      await settings.click()
      await button('Updates').click()
      await expect(restart).toBeEnabled()
    }
    if (kind === 'portable') {
      await set({ answer: 1, mode: 'mixed' })
      await restart.click()
      await expect(pane.getByRole('alert')).toContainText('portable folder')
      await button('Show verified ZIP').click()
      await expect.poll(async () => (await probe()).revealed).toEqual(true)
    }
    await auto.check()
    await set({ mode: 'ok', answer: 1 })
    await Promise.all([app.waitForEvent('close', { timeout }), restart.click()])
  })
  const result = JSON.parse(await readFile(join(profile, 'confirmed.json'), 'utf8'))
  assert.ok(result.saves > 0)
  assert.equal(result.edition, kind)
  await launch(profile, kind, async ({ page, settings, dot, pane, button, probe }) => {
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-US')
    await expect(dot).toBeVisible()
    assert.equal((await probe()).checks, 1)
    assert.equal(Number(await (await exposure(page)).inputValue()), 1)
    await settings.click()
    await button('Updates').click()
    await expect(pane.getByRole('checkbox')).toBeChecked()
    await pane.getByRole('checkbox').uncheck()
    await button('Appearance').click()
    await page.locator('.is-language select').selectOption('zh-CN')
    await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  })
  await launch(profile, kind, async ({ page, settings, dot, pane, button, probe }) => {
    await settings.click()
    await button('更新').click()
    await expect(pane.getByRole('checkbox')).not.toBeChecked()
    await expect(pane).toContainText('尚未检查')
    await expect(dot).toHaveCount(0)
    assert.equal((await probe()).checks, 0)
    await page.keyboard.press('Escape')
    assert.equal(Number(await (await exposure(page)).inputValue()), 1)
  })
  console.log(kind, '语言切换、项目保存、签名校验、进度与取消、确认及重启偏好通过')
}

// Simulate the two non-Windows targets on any host. Keep the renderer, IPC,
// signature check and actual disk transfer. Never launch a real platform tool.
for (const kind of ['appimage', 'dmg']) {
  const profile = await mkdtemp(join(local, 'updates-'))
  await launch(profile, kind, async ({ page, settings, dot, pane, probe, button }) => {
    const mac = kind === 'dmg'
    await settings.click()
    await button('更新').click()
    await expect(pane).toContainText(mac ? 'macOS ARM64 · DMG' : 'Linux x64 · AppImage')
    await expect(pane.getByRole('checkbox', { name: '自动检查更新' })).toBeChecked()
    await expect(dot).toBeVisible()
    assert.equal((await probe()).checks, 1)
    await expect(pane).toContainText('备份旧版和用户资料')
    await button(/^下载更新/).click()
    await expect(button(mac ? '在访达中显示已校验的 DMG' : '显示已校验的 AppImage')).toBeVisible()
    await expect(button('更新并重启')).toHaveCount(0)
    assert.equal((await probe()).revealed, undefined)
    assert.equal((await probe()).quarantine, mac ? 'set' : undefined)
    await button('外观').click()
    await page.getByLabel('界面语言').selectOption('en-US')
    await button('Updates').click()
    await expect(pane).toContainText('Manual update required')
    await expect(pane).toContainText(mac ? 'Do not bypass Gatekeeper' : 'grant execute permission')
    await expect(button('Update and restart')).toHaveCount(0)
    assert.equal(await page.evaluate(() => window.imageStride.updates.requestInstall()), 'busy')
    await button(mac ? 'Show verified DMG in Finder' : 'Show verified AppImage').click()
    await expect.poll(async () => (await probe()).revealed).toBe(true)
    assert.equal((await probe()).quarantine, mac ? 'checked' : undefined)
    assert.deepEqual((await probe()).prompts, [])
  })
  console.log(kind, '模拟平台的签名下载、双语手动更新提示与仅定位通过')
}
