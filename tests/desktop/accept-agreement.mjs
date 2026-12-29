import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const agreementURL = 'stride://editor/agreement.html'

// Editor suites explicitly choose the most recent fixture, or the sample on
// first use. Comparison runs may still launch an older editor without Home.
export async function openTestProject(page) {
  await page.locator('.studio').waitFor()
  const home = page.locator('.project-home')
  if (!await home.isVisible()) return
  await home.locator('.project-grid .cover').first().click()
  await home.waitFor({ state: 'hidden' })
}

// Keep earlier executables usable by the comparison and migration suites.
// Consent is exercised by clicking the real UI, only in an isolated test profile.
export async function acceptAgreement(page, application, { keepChooser = false } = {}) {
  await page.waitForURL((u) => u.href !== 'about:blank', { waitUntil: 'domcontentloaded' })
  if (page.url() !== agreementURL) return false
  const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
  const profile = await realpath(await application.evaluate(({ app }) => app.getPath('userData')))
  const path = relative(root, profile)
  assert.ok(!isAbsolute(path) && path.startsWith('.local' + sep), '只允许在隔离的测试资料目录确认协议')
  await page.getByRole('checkbox', { name: /我已阅读并同意/ }).check()
  await page.getByRole('button', { name: '同意并继续', exact: true }).click()
  await page.waitForURL('stride://editor/index.html', { waitUntil: 'domcontentloaded' })
  // Existing editor suites use a fresh profile. Handle only the actual
  // first-run chooser, never a mocked Windows installer selection.
  if (!keepChooser && process.platform !== 'win32' && await application.evaluate(({ app }) => app.isPackaged)) {
    const skip = page.locator('.mc-quick').getByRole('button', { name: '暂不下载', exact: true })
    if (await skip.isVisible() || await skip.waitFor({timeout: 3500}).then(() => true, () => false))
      await skip.click()
  }
  return true
}
