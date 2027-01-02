// Offline checks. IMAGESTRIDE_TEST_RAW may point at a disposable high-ISO
// RAW. Never copy its image or any of its derivatives into reports.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, basename, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'
import { session, workspace, expect, root, openHardware, openModels } from './session.mjs'
import { differences, report } from './effect-report.mjs'
const ctx = await workspace('develop', ['denoise', 'drunet'])
const fixture = process.env.IMAGESTRIDE_TEST_RAW
const raw = fixture && resolve(fixture)
const hash = async (path) =>
  createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
const originalHash = raw && (await hash(raw))
const clean = PNG.sync.read(await readFile(join(root, 'src/assets/summer.png')))
const noisy = new PNG({ width: clean.width, height: clean.height })
let seed = 883
const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) + 1) / 4294967297
for (let i = 0; i < noisy.data.length; i++) {
  const n = 15 * Math.sqrt(-2 * Math.log(rnd())) * Math.sin(2 * Math.PI * rnd())
  noisy.data[i] = i % 4 === 3 ? 255 : Math.max(0, Math.min(255, Math.round(clean.data[i] + n)))
}
const name = join(ctx.work, 'ISO-TEST.png')
await writeFile(name, PNG.sync.write(noisy))
let saved
await session(
  ctx,
  async ({ page, btn, canvas, choose, screenshot, openDevelop, numeric, digest, work, savePng }) => {
    const title = page.locator('.isv-meta')
    const tab = page.locator('.ac-panel')
    const loading = page.locator('.stage-progress')
    const open = async (path) => {
      await choose([path])
      await page.keyboard.press('Control+o')
      await expect(title).toContainText(basename(path))
      await expect(canvas).toBeVisible()
      await expect(loading).toBeHidden()
    }
    const method = async (label) => {
      const dialog = await openModels(page)
      await btn('算法选择', dialog).click()
      await btn(label, dialog).click()
      await expect(btn(label, dialog)).toHaveAttribute('aria-pressed', 'true')
      await screenshot('method-' + label)
      await btn('关闭', dialog).click()
    }
    const slider = (key) => page.getByRole('slider', { name: key, exact: true })
    const openDetails = async () => {
      await openDevelop('细节 · 降噪')
      await expect(tab.locator('.ac-noise')).toBeVisible()
    }
    const waitNeural = async () => {
      await expect(slider('AI 降噪强度')).toHaveValue('60')
      await expect(loading).toBeHidden()
    }
    const original = await digest()
    await screenshot('develop')
    await openDevelop('白平衡')
    await openDevelop('光线')
    await expect(tab.getByLabel('白平衡预设')).toBeInViewport()
    assert.ok((await slider('色温').boundingBox()).y < (await slider('曝光').boundingBox()).y)
    await tab.getByLabel('白平衡预设').selectOption({ label: '阴天' })
    await numeric('饱和度', 23)
    await btn('重置白平衡', tab).click()
    await expect(slider('色温')).toHaveValue('0')
    await expect(slider('色调')).toHaveValue('0')
    await expect(slider('饱和度')).toHaveValue('23')
    await btn('重置颜色', tab).click()
    await expect.poll(digest).toBe(original)
    await btn('白平衡吸管').click()
    const box = await canvas.boundingBox()
    await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.2)
    await expect.poll(digest).not.toBe(original)
    await page.keyboard.press('Control+z')
    await expect.poll(digest).toBe(original)
    await btn('阴影剪切警告').click()
    await btn('高光溢出警告').click()
    await expect(btn('高光溢出警告')).toHaveAttribute('aria-pressed', 'true')
    await expect(btn('阴影剪切警告')).toHaveAttribute('aria-pressed', 'true')
    await btn('阴影剪切警告').click()
    await btn('高光溢出警告').click()
    await expect.poll(digest).toBe(original)
    await open(name)
    const dir = join(work, 'noise')
    const before = await savePng(dir, 'original')
    assert.equal(differences(noisy, before).changedPixels, 0)
    await openDetails()
    await btn('经典', tab).click()
    await expect(slider('亮度降噪')).not.toHaveValue('0')
    const classic = await savePng(dir, 'classic')
    await btn('自动降噪', tab).click()
    await waitNeural()
    const drunet = await savePng(dir, 'neural')
    const result = await digest()
    await btn('降噪与经典对比').click()
    await expect(page.locator('.isv-pane')).toHaveCount(2)
    await expect(page.locator('.isv-tag').first()).toHaveText('经典降噪')
    await screenshot('noise-side')
    await btn('降噪与经典对比').click()
    await btn('100% 对比').click()
    const review = page.locator('.noise-review')
    await expect(btn('应用', review)).toBeEnabled()
    const controls = review.locator('.nr-controls')
    expect(await controls.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    await expect(controls.getByRole('slider', { name: 'AI 降噪强度' })).toBeInViewport({ ratio: 0.99 })
    const right = review.locator('canvas[aria-label="降噪后"]')
    const frame = await right.evaluate((el) => {
      const rgba = el.getContext('2d').getImageData(0, 0, el.width, el.height).data
      return { w: el.width, h: el.height, hash: rgba.reduce((s, n) => (Math.imul(31, s) + n) | 0, 1) }
    })
    const crop = new PNG({ width: frame.w, height: frame.h })
    PNG.bitblt(
      drunet,
      crop,
      Math.round((drunet.width - frame.w) / 2),
      Math.round((drunet.height - frame.h) / 2),
      frame.w,
      frame.h,
      0,
      0,
    )
    assert.equal(
      frame.hash,
      crop.data.reduce((s, n) => (Math.imul(31, s) + n) | 0, 1),
      'full image vs original resolution review',
    )
    await btn('并排对比', review).click()
    await btn('200%', review).click()
    await review.getByLabel('与经典对比', { exact: true }).check()
    await expect(btn('应用', review)).toBeEnabled()
    await expect(review.getByText('经典降噪', { exact: true })).toBeVisible()
    await screenshot('noise-review')
    await btn('差异 ×4', review).click()
    await btn('滑动对比', review).click()
    await expect(btn('应用', review)).toBeEnabled()
    await screenshot('noise-difference')
    await btn('混合', review).click()
    await expect(btn('应用', review)).toBeEnabled()
    await btn('取消', review).click()
    await expect.poll(digest).toBe(result)
    await method('NAFNet')
    await expect.poll(digest).toBe(result)
    await btn('AI 降噪', tab).click()
    await waitNeural()
    await expect.poll(digest).not.toBe(result)
    const naf = await savePng(dir, 'hybrid')
    const scores = [before, classic, drunet, naf].map((img) => differences(clean, img).psnr)
    console.log('RGB PSNR dB', scores)
    for (const v of scores.slice(1)) assert.ok(v > scores[0])
    await report(
      dir,
      before,
      [classic, drunet, naf],
      ['经典自动', 'DRUNet 60', 'NAFNet 60'],
      '同一张内置样片加入固定高斯噪声。与干净图相比，原图、经典、DRUNet、NAFNet 的 RGB 峰值信噪比分别为 ' +
        scores.join(' / ') +
        ' dB。',
    )
    await btn('混合', tab).click()
    await numeric('亮度降噪', 32)
    await numeric('颜色降噪', 38)
    // The mode is also reflected by the active strengths. Passing through
    // zero must not unmount the captured control or lose the history commit.
    const dragToZero = async (label) => {
      const input = slider(label)
      await input.scrollIntoViewIfNeeded()
      const track = await input.boundingBox()
      const y = track.y + track.height / 2
      await page.mouse.move(track.x + track.width * 0.6, y)
      await page.mouse.down()
      try {
        await page.mouse.move(track.x - 4, y, { steps: 4 })
        await expect(input).toHaveValue('0', { timeout: 2500 })
        await expect(btn('混合', tab)).toHaveAttribute('aria-pressed', 'true')
      } finally {
        await page.mouse.up()
      }
      await expect(input).toHaveValue('0')
      await page.keyboard.press('Control+z')
    }
    await dragToZero('AI 降噪强度')
    await waitNeural()
    await numeric('颜色降噪', 0)
    await dragToZero('亮度降噪')
    await expect(slider('亮度降噪')).toHaveValue('32')
    await numeric('颜色降噪', 38)
    await numeric('锐化数量', 65)
    await numeric('锐化半径', 1.6)
    await numeric('锐化蒙版', 38)
    await btn('查看蒙版').click()
    const gray = await canvas.evaluate((c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data
      return d.every((n, i) => i % 4 !== 0 || (n === d[i + 1] && n === d[i + 2]))
    })
    assert.equal(gray, true)
    await btn('查看蒙版').click()
    await btn('对比降噪前后').click()
    await expect(page.locator('.isv-tag').first()).toHaveText('降噪前')
    await btn('对比降噪前后').click()
    await openDevelop('效果')
    await numeric('纹理', 19)
    await numeric('清晰度', 11)
    await numeric('去除薄雾', 8)
    await openDetails()
    await screenshot('details')
    const mixed = await digest()
    assert.notEqual(mixed, result)
    await btn('保存预设').click()
    await expect(page.getByRole('checkbox', { name: '调色细节' })).toBeChecked()
    await page.getByLabel('预设名称').fill('细节测试')
    await page.locator('.sy-confirm').click()
    await expect(page.locator('.sy-dialog')).toBeHidden()
    await openHardware(page)
    await expect(page.locator('.device-info')).toContainText('AI 降噪 ·')
    await page.keyboard.press('Escape')
    if (raw) {
      await open(raw)
      await expect(tab.locator('.ac-meta')).toContainText('ISO')
      await openDevelop('白平衡')
      await expect(btn('自动降噪', tab)).toHaveCount(1)
      await expect(btn('一键降噪', tab)).toHaveCount(0)
      await expect(tab.getByRole('button', { name: /100%/ })).toHaveCount(1)
      await expect(tab.getByLabel('白平衡预设')).toBeInViewport()
      assert.ok(await tab.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      const base = await digest()
      await openDetails()
      await btn('选择降噪算法').click()
      const algorithms = page.locator('.model-center')
      await btn('一键降噪本图对比', algorithms).click()
      const comparison = page.locator('.algorithm-review')
      const originalSampling = comparison.getByLabel('原片取样', { exact: true })
      await expect(originalSampling).toBeChecked()
      const divide = comparison.getByRole('slider', { name: '对比分割线' })
      await expect(divide).toBeVisible()
      const frameHash = () =>
        comparison
          .locator('.ar-frame canvas')
          .first()
          .evaluate((c) =>
            c
              .getContext('2d')
              .getImageData(0, 0, c.width, c.height)
              .data.reduce((s, n) => (Math.imul(31, s) + n) | 0, 1),
          )
      const atOne = await frameHash()
      await originalSampling.uncheck()
      await expect(divide).toBeVisible()
      assert.notEqual(await frameHash(), atOne)
      await originalSampling.check()
      await expect(divide).toBeVisible()
      assert.equal(await frameHash(), atOne)
      await btn('关闭本图对比', comparison).click()
      await btn('关闭', algorithms).click()
      assert.equal(await digest(), base)
      // Compare both sides on the same display grid, even when the automatic
      // fit calibration differs from the ordinary comparison canvas.
      await btn('对比降噪前后').click()
      await expect(page.locator('.isv-tag').first()).toHaveText('降噪前')
      await expect(loading).toBeHidden()
      const ordinary = await digest()
      await btn('对比降噪前后').click()
      const status = page.locator('.isv-precision')
      await expect(status).toHaveAttribute('aria-busy', 'false')
      await btn('经典', tab).click()
      await numeric('亮度降噪', 15)
      await numeric('颜色降噪', 40)
      await expect(loading).toBeHidden()
      await expect(status).toHaveAttribute('aria-busy', 'false')
      await expect.poll(digest).not.toBe(base)
      const light = await digest()
      await btn('对比降噪前后').click()
      await expect
        .poll(() =>
          page
            .locator('.isv-photo canvas')
            .first()
            .evaluate((c) =>
              c
                .getContext('2d')
                .getImageData(0, 0, c.width, c.height)
                .data.reduce((s, v) => (Math.imul(31, s) + v) | 0, 3),
            ),
        )
        .toBe(ordinary)
      await btn('对比降噪前后').click()
      await numeric('颜色降噪', 65)
      await expect(loading).toBeHidden()
      await expect(status).toHaveAttribute('aria-busy', 'false')
      await expect.poll(digest).not.toBe(light)
      await page.keyboard.press('Control+z')
      await expect(slider('颜色降噪')).toHaveValue('40')
      await expect.poll(digest).toBe(light)
      await method('DRUNet')
      await btn('细节 · 降噪', tab).click()
      await btn('一键降噪', tab).click()
      await waitNeural()
      const changed = await digest()
      assert.notEqual(changed, light)
      await btn('100% 对比').click()
      await expect(btn('应用', review)).toBeEnabled()
      const reviewBytes = await right.evaluate((c) => ({
        w: c.width,
        h: c.height,
        hash: c
          .getContext('2d')
          .getImageData(0, 0, c.width, c.height)
          .data.reduce((s, n) => (Math.imul(31, s) + n) | 0, 1),
      }))
      await btn('应用', review).click()
      const png = await savePng(join(work, 'raw-output'), 'camera')
      const sample = new PNG({ width: reviewBytes.w, height: reviewBytes.h })
      PNG.bitblt(
        png,
        sample,
        Math.round((png.width - sample.width) / 2),
        Math.round((png.height - sample.height) / 2),
        sample.width,
        sample.height,
        0,
        0,
      )
      assert.equal(
        reviewBytes.hash,
        sample.data.reduce((s, n) => (Math.imul(31, s) + n) | 0, 1),
        'the AI noise reduction crop matches its full-resolution RAW export',
      )
      assert.equal(await hash(raw), originalHash)
      console.log('RAW verified', png.width, png.height, await tab.locator('.ac-meta').textContent())
    }
    saved = await digest()
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  },
)
await session(ctx, async ({ page, digest }) => {
  await expect(page.locator('.stage-progress')).toBeHidden()
  await expect.poll(digest).toBe(saved)
  console.log('细节、原片预览、导出和编辑重开通过')
})
