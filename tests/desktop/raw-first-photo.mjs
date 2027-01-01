// Opt in with IMAGESTRIDE_TEST_RAW pointing to a local, supported Bayer photo
// larger than the preview. Reuse the desktop suite's disposable profile.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { expect, session, workspace } from './session.mjs'

if (!process.env.IMAGESTRIDE_TEST_RAW) throw Error('Set IMAGESTRIDE_TEST_RAW to a local camera RAW file')
const file = resolve(process.env.IMAGESTRIDE_TEST_RAW)
async function original() {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return [hash.digest('hex'), (await stat(file)).mtimeMs]
}

const ctx = await workspace('raw-first-photo')
const before = await original()
let first
await session(ctx, async ({ page, btn, choose, canvas, digest }) => {
  await choose([file])
  await btn('返回主页').click()
  await page.keyboard.press('Control+o')
  const create = page.getByRole('dialog', { name: '新建项目' })
  await expect(create).toBeVisible()
  await choose([ctx.work])
  await btn('保存位置', create).click()
  await expect(btn('保存位置', create)).toHaveText(ctx.work)
  const start = performance.now()
  await btn('创建项目', create).click()
  const shown = await page.waitForFunction((name) => {
    if (document.querySelector('dialog.blocker')) return
    const image = document.querySelector('.raw-placeholder img')
    if (image?.complete && image.naturalWidth && image.getClientRects().length) return 'thumbnail'
    if (document.querySelector('.isv-meta')?.textContent.includes(name)) return 'editor'
  }, basename(file))
  const visibleMs = Math.round(performance.now() - start)
  await expect(page.locator('.isv-meta')).toContainText(basename(file))
  await expect(canvas).toBeVisible()
  await expect(page.locator('.stage-progress')).toBeHidden()
  await expect(page.locator('dialog.blocker')).toHaveCount(0)
  await expect.poll(() => canvas.evaluate((c) => Math.max(c.width, c.height))).toBeGreaterThan(340)
  const editableMs = Math.round(performance.now() - start)
  first = await digest()
  await expect(page.locator('.isv-precision')).toHaveAttribute('title', /高精度/)
  console.log({ shown: await shown.jsonValue(), visibleMs, editableMs, canvas: await canvas.evaluate((c) => [c.width, c.height]) })
})
await assert.rejects(stat(join(ctx.profile, 'asset-cache', 'last-raw-v1.cache')), { code: 'ENOENT' })
const start = performance.now()
await session(ctx, async ({ page, canvas, digest }) => {
  await expect(page.locator('.isv-meta')).toContainText(basename(file))
  await expect(page.locator('.stage-progress')).toBeHidden()
  await expect.poll(() => canvas.evaluate((c) => Math.max(c.width, c.height))).toBeGreaterThan(340)
  const restartMs = Math.round(performance.now() - start)
  assert.equal(await digest(), first)
  console.log({ restartMs })
})
assert.deepEqual(await original(), before)
