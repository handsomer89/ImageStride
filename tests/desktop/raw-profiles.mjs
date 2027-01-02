// Synthetic Bayer input, no camera files needed. Exercise decoding, history,
// catalogue persistence and exports using the same path as ordinary RAW edits.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeDng } from '../fixtures/dng.mjs'
import { importLooks, rawLook } from '../fixtures/portrait-look.mjs'
import { hoverUnchanged } from './preset-steps.mjs'
import { expect, offlineHub, workspace, session, reopenLegacyFixture } from './session.mjs'
const precise = process.env.IMAGESTRIDE_TEST_LINEAR !== '0'
const ctx = await workspace('raw-profiles')
const source = join(ctx.work, 'portrait.dng')
const bytes = makeDng(6)
await writeFile(source, bytes)
const hash = (image) => image.data.reduce((n, b) => (Math.imul(31, n) + b) | 0, 3)
let result
// Exercise the on-disk boundary, including settings no longer exposed in the UI.
async function savedDetails(page, legacy = false) {
  return page.evaluate(async old => {
    const lib = await window.imageStride.load()
    const project = lib.projects.find(p => p.id === lib.active)
    const { develop } = project.photos.find(row => row.id === project.current).edit
    if (old) {
      Object.assign(develop, { fbdd: 2, profile: { kind: 'portrait', amount: 80 }, recover: true })
      await window.imageStride.save(lib)
    }
    return develop
  }, legacy)
}
await session(
  ctx,
  async ({ app, page, choose, canvas, btn, panel, openDevelop, numeric, digest, savePng, screenshot, work }) => {
    await offlineHub(app)
    await choose([source])
    await page.keyboard.press('Control+o')
    await expect(page.locator('.isv-meta')).toContainText('portrait.dng')
    if (!precise) await reopenLegacyFixture(page)
    await openDevelop('细节 · 降噪')
    await expect(page.locator('.ac-profile, .ac-raw-start, .ac-recover')).toHaveCount(0)
    await expect(page.getByLabel('RAW 降噪', { exact: true })).toHaveCount(0)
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
    const reads = []
    page.on('request', r => {
      const url = new URL(r.url())
      if (url.pathname.startsWith(precise ? '/linear/' : '/photo/')) reads.push(url.pathname)
    })
    await panel('预设')
    const book = page.locator('.lb-book')
    await importLooks(book, rawLook)
    const look = btn(rawLook.name, book)
    await hoverUnchanged(look, digest)
    assert.deepEqual(reads, [], '悬停不应触发 RAW 重新解码')
    await look.click()
    await expect(look).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('[data-look-pending]')).toHaveCount(0)
    await expect.poll(digest).not.toBe(original)
    await page.keyboard.press('Control+z')
    await expect.poll(digest).toBe(original)
    await panel('调色')
    await openDevelop('细节 · 降噪')
    await numeric('亮度降噪', 42)
    await expect.poll(digest).not.toEqual(original)
    await ready()
    const defined = await digest()
    await page.keyboard.press('Control+z')
    await expect.poll(digest).toBe(original)
    await page.keyboard.press('Control+y')
    await expect.poll(digest).toBe(defined)
    assert.deepEqual(reads, [], '预设、调节和撤销不重新解码 RAW')
    await numeric('亮部细节', 83)
    await expect.poll(digest).not.toBe(defined)
    await btn('重置锐化').click()
    await expect(page.getByLabel('亮部细节数值')).toHaveValue('0')
    await expect.poll(digest).toBe(defined)
    await numeric('颜色降噪', 63)
    await ready()
    await expect.poll(digest).not.toEqual(defined)
    await screenshot('raw-details-panel')
    const out = await savePng(work, 'raw-details')
    assert.deepEqual([out.width, out.height], [80, 120])
    result = hash(out)
    assert.equal(result, await digest())
    await btn('重置细节与降噪').click()
    await ready()
    await expect.poll(digest).toBe(original)
    await page.keyboard.press('Control+z')
    await expect.poll(digest).toBe(result)
    await ready()
    const legacy = await savedDetails(page, true)
    assert.deepEqual(await savedDetails(page), legacy)
  },
)
await session(ctx, async ({ page, digest, openDevelop, numeric }) => {
  await expect(page.locator('.isv-meta')).toContainText('portrait.dng')
  await openDevelop('细节 · 降噪')
  await expect(page.getByLabel('亮度降噪数值')).toHaveValue('42')
  await expect(page.getByLabel('颜色降噪数值')).toHaveValue('63')
  await expect.poll(digest).toBe(result)
  await numeric('亮度降噪', 43)
  await expect.poll(async () => {
    const d = await savedDetails(page)
    return [d.luminance, d.colorNoise, 'fbdd' in d, 'profile' in d, 'recover' in d]
  }).toEqual([43, 63, false, false, false])
})
assert.deepEqual(await readFile(source), bytes)
console.log('RAW 统一解码、后期降噪、撤销、预览导出与重开通过')
