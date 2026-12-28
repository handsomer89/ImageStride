// Synthetic Bayer input, no camera files needed. Exercise decoding, history,
// catalogue persistence and exports using the same path as ordinary RAW edits.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeDng } from '../fixtures/dng.mjs'
import { importLooks, rawLook } from '../fixtures/portrait-look.mjs'
import { hoverUnchanged } from './preset-steps.mjs'
import { expect, offlineHub, workspace, session, useOrdinaryRaw } from './session.mjs'
const precise = process.env.IMAGESTRIDE_TEST_LINEAR === '1'
const ctx = await workspace('raw-profiles')
const source = join(ctx.work, 'portrait.dng')
const bytes = makeDng(6)
await writeFile(source, bytes)
const hash = (image) => image.data.reduce((n, b) => (Math.imul(31, n) + b) | 0, 3)
let result
await session(
  ctx,
  async ({ app, page, choose, canvas, btn, panel, openDevelop, numeric, digest, savePng, screenshot, work }) => {
    await offlineHub(app)
    if (!precise) await useOrdinaryRaw(page)
    const raw = page.locator('.ac-profile')
    await expect(raw).toHaveCount(0)
    await choose([source])
    await page.keyboard.press('Control+o')
    await expect(page.locator('.isv-meta')).toContainText('portrait.dng')
    await openDevelop('RAW 影调')
    await expect(raw).toBeVisible()
    const ready = async () => {
      await expect(page.locator('.stage-progress')).toBeHidden()
      if (precise) {
        await expect(page.locator('.isv-precision')).toHaveAttribute('title', /高精度/)
        await expect(page.locator('.isv-precision')).toHaveAttribute('aria-busy', 'false')
      }
      await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
      await expect.poll(() => canvas.evaluate((c) => [c.width, c.height])).toEqual([80, 120])
    }
    await ready()
    const original = await digest()
    const profile = raw.getByLabel('RAW 影调', { exact: true })
    const protect = raw.getByRole('checkbox', { name: /高光保护/ })
    await expect(profile).toHaveValue('')
    await expect(protect).not.toBeChecked()
    // Hover is read-only. Clicking the whole recipe requests the protected
    // source once. A later direct toggle can reuse that same decode.
    const recovered = []
    page.on('request', (r) => {
      const url = new URL(r.url())
      if (url.pathname.startsWith(precise ? '/linear/' : '/photo/') && url.searchParams.get('recover') === '1')
        recovered.push(url.searchParams.get('fbdd'))
    })
    await panel('预设')
    const book = page.locator('.lb-book')
    await importLooks(book, rawLook)
    const look = btn(rawLook.name, book)
    await hoverUnchanged(look, digest)
    assert.deepEqual(recovered, [], '悬停不应触发 RAW 重新解码')
    await look.click()
    await expect(look).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('[data-look-pending]')).toHaveCount(0)
    await expect.poll(digest).not.toBe(original)
    assert.deepEqual(recovered, ['0'])
    await page.keyboard.press('Control+z')
    await expect.poll(digest).toBe(original)
    await panel('调色')
    await openDevelop('RAW 影调')
    await expect(protect).not.toBeChecked()
    await protect.check()
    await ready()
    await expect.poll(digest).not.toEqual(original)
    const lit = await digest()
    // The new workspace retains one sensor variant. Restoring normal
    // development by undo releases the previous protected frame.
    assert.deepEqual(recovered, precise ? ['0', '0'] : ['0'])
    await profile.selectOption('portrait')
    await expect.poll(digest).not.toEqual(lit)
    await numeric('影调强度', 67)
    await expect(raw.getByLabel('影调强度数值')).toHaveValue('67')
    await ready()
    await screenshot('profiles')
    const defined = await digest()
    await page.keyboard.press('Control+z')
    await expect(raw.getByLabel('影调强度数值')).toHaveValue('100')
    await page.keyboard.press('Control+y')
    await expect.poll(digest).toBe(defined)
    await openDevelop('细节 · 降噪')
    const chips = page.getByRole('group', { name: 'RAW 细节起点' })
    for (const item of ['标准', '高感人像', '原始']) {
      await btn(item, chips).click()
      await expect(btn(item, chips)).toHaveAttribute('aria-pressed', 'true')
      await expect(protect).toBeChecked()
      await expect(profile).toHaveValue('portrait')
      await expect(raw.getByLabel('影调强度数值')).toHaveValue('67')
    }
    await expect.poll(digest).toBe(defined)
    await numeric('亮部细节', 83)
    await expect.poll(digest).not.toBe(defined)
    await btn('重置锐化').click()
    await expect(page.getByLabel('亮部细节数值')).toHaveValue('0')
    await expect.poll(digest).toBe(defined)
    await page.getByLabel('RAW 降噪', { exact: true }).selectOption('1')
    await ready()
    await expect.poll(digest).not.toEqual(defined)
    await screenshot('starting-points')
    const out = await savePng(work, 'recovered')
    assert.deepEqual([out.width, out.height], [80, 120])
    result = hash(out)
    assert.equal(result, await digest())
    await profile.selectOption('')
    await protect.uncheck()
    await page.getByLabel('RAW 降噪', { exact: true }).selectOption('0')
    await ready()
    await expect.poll(digest).toBe(original)
    await page.keyboard.press('Control+z')
    await expect(page.getByLabel('RAW 降噪', { exact: true })).toHaveValue('1')
    await page.keyboard.press('Control+z')
    await expect(protect).toBeChecked()
    await page.keyboard.press('Control+z')
    await expect(profile).toHaveValue('portrait')
    await expect.poll(digest).toBe(result)
    await ready()
  },
)
await session(ctx, async ({ page, digest, openDevelop }) => {
  await expect(page.locator('.isv-meta')).toContainText('portrait.dng')
  await openDevelop('RAW 影调')
  await expect(page.getByLabel('RAW 影调', { exact: true })).toHaveValue('portrait')
  await expect(page.locator('.ac-profile input[type=checkbox]')).toBeChecked()
  await expect.poll(digest).toBe(result)
})
assert.deepEqual(await readFile(source), bytes)
console.log('RAW 线性高光保护、三组影调、三种细节起点、解码组合、预览导出与重开通过')
