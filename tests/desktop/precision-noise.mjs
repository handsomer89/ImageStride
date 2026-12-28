// Isolated desktop verification with real, manifest-verified local weights.
// IMAGESTRIDE_TEST_MODELS must contain both denoisers. No downloads.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { inspectOwnTiff } from '../../desktop/export-color.mjs'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, openModels, session, workspace } from './session.mjs'

const ctx = await workspace('precision-noise', ['denoise', 'drunet'])
const source = join(ctx.work, 'shadow.dng')
const original = makeDng(6, 128, 96)
let seed = 907
for (let i = 512; i < original.length; i += 2) {
  seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
  original.writeUInt16LE(490 + (i % 256) * 2 + (seed % 305), i)
}
await writeFile(source, original)
await session(ctx, async ({ page, btn, choose, openDevelop, numeric, digest }) => {
  let reads = 0
  page.on('response', response => {
    if (response.ok() && new URL(response.url()).pathname.startsWith('/linear/')) reads++
  })
  await choose([source])
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText('shadow.dng')
  const status = page.locator('.isv-precision')
  await expect(status).toHaveAttribute('title', /高精度/)
  const initial = await digest()
  await openDevelop('细节 · 降噪')
  const group = page.locator('.ac-panel')
  await btn('经典', group).click()
  await numeric('亮度降噪', 68)
  await numeric('颜色降噪', 72)
  await numeric('减少彩斑', 41)
  await numeric('锐化数量', 18)
  await expect.poll(digest).not.toBe(initial)
  const outputs = new Set()
  for (const model of ['经典', 'DRUNet', 'NAFNet']) {
    if (model !== '经典') {
      const dialog = await openModels(page)
      await btn('算法选择', dialog).click()
      await btn(model, dialog).click()
      await btn('关闭', dialog).click()
      const previous = await digest()
      await btn(model === 'DRUNet' ? 'AI 降噪' : '混合', group).click()
      await expect.poll(digest).not.toBe(previous)
    }
    await expect(status).toHaveAttribute('title', /高精度/)
    await expect(page.locator('.stage-progress')).toBeHidden()
    await btn('100% 对比').click()
    const review = page.locator('.noise-review')
    await expect(btn('应用', review)).toBeEnabled()
    const proof = await review.locator('canvas[aria-label="降噪后"]').evaluate(canvas =>
      Array.from(canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data))
    await btn('取消', review).click()
    const directory = join(ctx.work, model)
    await mkdir(directory)
    await choose([directory])
    await page.locator('.export-action').click()
    const dialog = page.getByRole('dialog', { name: '导出照片' })
    const click = (name) => btn(name, dialog).click()
    await click('选择文件夹')
    await dialog.locator('.ex-precision summary').click()
    await dialog.getByRole('checkbox', { name: '高精度处理' }).check()
    await click('TIFF')
    await click('预览本张')
    await expect(dialog.locator('.ex-precision-status')).toContainText(/CPU FP32|WebGPU/)
    await click('导出 1 张')
    await expect(dialog.locator('.ex-status')).toContainText('已导出 1 张照片')
    await click('完成')
    const files = await readdir(directory)
    assert.equal(files.length, 1)
    const bytes = await readFile(join(directory, files[0]))
    const { width, height, offset } = inspectOwnTiff(bytes)
    assert.deepEqual([width, height], [96, 128])
    assert.equal(proof.length, width * height * 4)
    const codes = new Set()
    let hash = 0
    for (let i = offset; i < bytes.length; i += 2) {
      const sample = bytes.readUInt16LE(i)
      const channel = (i - offset) / 2
      assert.equal(Math.round(sample / 257), proof[channel + Math.floor(channel / 3)])
      codes.add(sample)
      hash = (Math.imul(hash, 31) + sample) | 0
    }
    assert.ok(codes.size > 256)
    outputs.add(hash)
    console.log(model, { width, height, samples: codes.size, hash, reads })
  }
  const { events } = await page.evaluate(() => window.imageStride.diagnostics('view'))
  const records = events.map(line => JSON.parse(line))
  for (const noise of ['classic', 'neural', 'combined'])
    assert.ok(records.some(row => row.event === 'precision.output' && row.noise === noise), noise)
  for (const model of ['drunet', 'denoise'])
    assert.ok(records.some(row => row.event === 'inference.done' && row.linear && row.model === model &&
      row.modelVersion && row.backend && Number.isFinite(row.ms)), model)
  assert.ok(!events.join('').includes('shadow.dng'))
  assert.equal(outputs.size, 3)
  assert.equal(reads, 1)
  assert.deepEqual(await readFile(source), original)
})
