import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const agreementURL = 'stride://editor/agreement.html'

// The portable ZIP normally moves its files and relaunches on first use.
// Keep the verified Windows build in place and stay in the test profile.
// update-portable.test.ts covers the real layout transition and rollback.
export function editorArgs(profile, executable, files = []) {
  const args = []
  if (!executable || executable === '-') args.push('.')
  else if (process.platform === 'win32') args.push('--keep-flat')
  return [...args, '--user-data-dir=' + profile, ...files]
}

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
  // The project index is initialized after consent. Its default folder is
  // outside userData, so isolate Documents too, before creating any sample.
  const documents = await mkdtemp(join(dirname(profile), 'documents-'))
  await application.evaluate(({ app }, dir) => app.setPath('documents', dir), documents)
  const firstChoice = !existsSync(join(profile, 'model-selection-seen.txt'))
  await page.getByRole('checkbox', { name: /我已阅读并同意/ }).check()
  await page.getByRole('button', { name: '同意并继续', exact: true }).click()
  await page.waitForURL('stride://editor/index.html', { waitUntil: 'domcontentloaded' })
  // Existing editor suites use a fresh profile. Handle only the actual
  // first-run chooser, never a mocked Windows installer selection.
  if (firstChoice && !keepChooser && process.platform !== 'win32' && await application.evaluate(({ app }) => app.isPackaged)) {
    const skip = page.locator('.mc-quick').getByRole('button', { name: '暂不下载', exact: true })
    // Current CI packages must present the chooser. Older comparison builds
    // may have no chooser at all.
    if (process.env.CI || await skip.waitFor({ timeout: 3500 }).then(() => true, () => false))
      await skip.click({ timeout: 45000 })
  }
  return true
}
