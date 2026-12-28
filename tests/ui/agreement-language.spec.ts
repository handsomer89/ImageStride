import { expect, test } from '@playwright/test'
import { createAgreement, termsAt } from '../../desktop/agreement.cjs'

test.use({ viewport: { width: 1024, height: 668 } })

test('首次使用 · 协议页离线切换语言，保留原文，确认失败时不写设置', async ({ page }, info) => {
  const url = 'https://agreement.invalid/'
  const app = { getAppPath: () => process.cwd() }
  const terms = termsAt(app.getAppPath())
  const gate = createAgreement({ app, dir: info.outputDir })
  await page.route(url, async (route) => {
    const response = gate.page()
    await route.fulfill({ headers: Object.fromEntries(response.headers), body: await response.text() })
  })
  // Test the real CSP and controls without granting access to the editor,
  // any native service or an actual application profile.
  await page.addInitScript(() => {
    let attempt = 0
    Object.assign(window, { imageStrideAgreement: { decide: () => ++attempt === 2 } })
  })
  await page.goto(url)
  const picker = page.getByRole('combobox')
  const consent = page.getByRole('checkbox')
  const saved = () => page.evaluate(() => localStorage.getItem('imagestride.language'))
  await expect(page.locator('.intro')).toContainText('模型下载需另行确认')
  await expect(picker).toHaveValue('zh-CN')
  await expect(page.getByRole('heading')).toHaveText('欢迎使用 ImageStride')
  await picker.selectOption('en-US')
  await expect(page.locator('.intro')).toContainText('Model downloads require separate confirmation')
  await expect(picker).toHaveAccessibleName('Interface language')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US')
  await expect(page.getByRole('heading')).toHaveText('Welcome to ImageStride')
  await expect(page.getByText(/The User Agreement is in Simplified Chinese/)).toBeVisible()
  const panel = page.getByRole('tabpanel')
  expect(await panel.textContent()).toBe(terms.agreement)
  await page.getByRole('tab', { name: /Software License/ }).click()
  expect(await panel.textContent()).toBe(terms.license)
  await page.getByRole('button', { name: 'Increase text size' }).click()
  await expect(panel).toHaveCSS('font-size', '18px')
  const accept = page.getByRole('button', { name: 'Accept and continue' })
  await expect(accept).toBeDisabled()
  await expect(accept).toBeInViewport({ ratio: 1 })
  expect(await saved()).toBeNull()
  await consent.check()
  await accept.click()
  await expect(page.getByRole('alert')).toContainText('Couldn’t save your consent')
  expect(await saved()).toBeNull()
  await picker.selectOption('zh-CN')
  await expect(page.getByRole('alert')).toContainText('无法保存同意记录')
  await expect(consent).toBeChecked()
  await picker.selectOption('en-US')
  await accept.click()
  await expect.poll(saved).toBe('en-US')
  await page.reload()
  await expect(picker).toHaveValue('en-US')
  await expect(consent).not.toBeChecked()
})
