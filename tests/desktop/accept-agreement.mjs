import assert from 'node:assert/strict'
import { realpath } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const agreementURL = 'stride://editor/agreement.html'

// Keep earlier executables usable by the comparison and migration suites.
// Consent is exercised by clicking the real UI, only in an isolated test profile.
export async function acceptAgreement(page, application) {
  await page.waitForURL((u) => u.href !== 'about:blank', { waitUntil: 'domcontentloaded' })
  if (page.url() !== agreementURL) return false
  const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
  const profile = await realpath(await application.evaluate(({ app }) => app.getPath('userData')))
  const path = relative(root, profile)
  assert.ok(!isAbsolute(path) && path.startsWith('.local' + sep), '只允许在隔离的测试资料目录确认协议')
  await page.getByRole('checkbox', { name: /我已阅读并同意/ }).check()
  await page.getByRole('button', { name: '同意并继续', exact: true }).click()
  await page.waitForURL('stride://editor/index.html', { waitUntil: 'domcontentloaded' })
  return true
}
