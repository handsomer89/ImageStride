// Synthetic DNG only. Verify the displayed reference independently of
// the untouched original and the export, without installing any models.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('raw-comparison')
const source = join(ctx.work, 'noise-reference.dng')
await writeFile(source, makeDng(6))
const hash = (bytes) => bytes.reduce((n, b) => (Math.imul(31, n) + b) | 0, 3)
const read = (locator) =>
  locator.evaluate((c) => Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data))
const digestOf = async (locator) => hash(await read(locator))
const difference = (a, b) =>
  hash(Uint8ClampedArray.from(a, (v, i) => (i % 4 === 3 ? v : 4 * Math.abs(v - b[i]))))
await session(
  ctx,
  async ({ page, choose, canvas, btn, openDevelop, numeric, digest, savePng, work, screenshot }) => {
    let linearReads = 0
    page.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/linear/')) linearReads++
    })
    await choose([source])
    await page.keyboard.press('Control+o')
    await expect(page.locator('.isv-meta')).toContainText('noise-reference.dng')
    const panel = page.locator('.ac-panel')
    const review = page.locator('.noise-review')
    const left = review.locator('canvas[aria-label="降噪前"]')
    const right = review.locator('canvas[aria-label="降噪后"]')
    const status = page.locator('.isv-precision')
    const ready = async () => {
      await expect(page.locator('.stage-progress')).toBeHidden()
      await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
      await expect(canvas).toBeVisible()
      await expect(status).toHaveAttribute('aria-busy', 'false')
    }
    const open = async () => {
      await btn('100% 对比', panel).click()
      await expect(btn('应用', review)).toBeEnabled()
    }
    await ready()
    await btn('旋转').click()
    await expect.poll(() => canvas.evaluate((c) => [c.width, c.height])).toEqual([120, 80])
    await btn('水平翻转').click()
    await ready()
    // The editor's untouched original and the review both use the same
    // CPU transfer. The edited WebGPU view can round a channel differently.
    await page.getByTitle('按住查看原图', { exact: true }).focus()
    await page.keyboard.down('Space')
    await expect(page.locator('.isv-tag')).toHaveText('原图')
    const original = await digest()
    await page.keyboard.up('Space')
    await expect(page.locator('.isv-tag')).toHaveCount(0)
    await openDevelop('RAW 影调')
    await panel.getByRole('checkbox', { name: /高光保护/ }).check()
    await ready()
    await expect.poll(digest).not.toBe(original)
    await panel.getByLabel('RAW 影调', { exact: true }).selectOption('portrait')
    await numeric('影调强度', 67)
    await openDevelop('细节 · 降噪')
    await ready()
    const reference = await read(canvas)
    assert.notEqual(hash(reference), original)
    await open()
    await expect.poll(() => digestOf(left)).toBe(hash(reference))
    await expect.poll(() => digestOf(right)).toBe(hash(reference))
    await btn('差异 ×4', review).click()
    await expect.poll(() => digestOf(right)).toBe(difference(reference, reference))
    await page.keyboard.down('Space')
    await expect.poll(() => digestOf(left)).toBe(original)
    await page.keyboard.up('Space')
    await expect.poll(() => digestOf(left)).toBe(hash(reference))
    await btn('取消', review).click()
    // The editor's eye comparison deliberately uses the ordinary pipeline.
    // Capture its unfiltered right pane as an independent baseline.
    await btn('对比降噪前后').click()
    await expect(page.locator('.isv-tag').first()).toHaveText('降噪前')
    await expect(status).toHaveAttribute('title', /普通处理/)
    await ready()
    const ordinary = await digest()
    await expect.poll(() => digestOf(page.locator('.isv-photo canvas').first())).toBe(ordinary)
    await btn('对比降噪前后').click()
    await expect(status).toHaveAttribute('title', /高精度/)
    await ready()
    await panel.getByLabel('RAW 降噪', { exact: true }).selectOption('1')
    await ready()
    await numeric('亮度降噪', 45)
    await numeric('颜色降噪', 52)
    await numeric('减少彩斑', 69)
    await ready()
    const adjusted = await digest()
    assert.notEqual(adjusted, hash(reference))
    await btn('对比降噪前后').click()
    await expect(page.locator('.isv-tag').first()).toHaveText('降噪前')
    await expect.poll(() => digestOf(page.locator('.isv-photo canvas').first())).toBe(ordinary)
    assert.notEqual(await digest(), ordinary)
    await btn('对比降噪前后').click()
    await expect(status).toHaveAttribute('title', /高精度/)
    await ready()
    await open()
    await expect.poll(() => digestOf(left)).toBe(hash(reference))
    await expect.poll(() => digestOf(right)).toBe(adjusted)
    const result = await read(right)
    await btn('并排对比', review).click()
    await expect(btn('应用', review)).toBeEnabled()
    // Both FBDD and recovery are now active. A repeat hold must reuse the
    // neutral rectangle without discarding the active decode or the proof.
    const prior = linearReads
    for (let n = 0; n < 2; n++) {
      await page.keyboard.down('Space')
      await expect.poll(() => digestOf(left)).toBe(original)
      await expect.poll(() => digestOf(review.locator('.nr-result canvas:visible'))).toBe(original)
      await page.keyboard.up('Space')
      await expect.poll(() => digestOf(left)).toBe(hash(reference))
      await expect.poll(() => digestOf(right)).toBe(adjusted)
    }
    assert.ok(linearReads <= prior + 1)
    await btn('差异 ×4', review).click()
    await expect.poll(() => digestOf(right)).toBe(difference(reference, result))
    await screenshot('raw-difference')
    await btn('应用', review).click()
    const output = await savePng(work, 'adjusted')
    assert.equal(hash(output.data), hash(result))
    assert.deepEqual([output.width, output.height], [120, 80])
  },
)
console.log('RAW 100% 左右高光与影调一致、差异图、未修原片、旋转镜像、FBDD 加彩斑及实际导出通过')
