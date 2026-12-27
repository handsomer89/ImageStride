// No model files or network access required. Set IMAGESTRIDE_TEST_DOWNLOAD=1 for a
// real domestic-first face-model download, cancellation, verification, and restart.
import { manifest } from '../../desktop/models/manifest.cjs'
import { session, workspace, expect, root, openHardware, openModels } from './session.mjs'
import { join } from 'node:path'
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const ctx = await workspace('model-center')
const live = process.env.IMAGESTRIDE_TEST_DOWNLOAD === '1'
const dir = join(ctx.profile, 'models')
let saved
await session(ctx, async ({ page, btn, panel, choose, app, screenshot, digest }) => {
  await openHardware(page)
  await expect(page.getByLabel('内存模式')).toHaveValue('auto')
  await page.getByLabel('内存模式').selectOption('compact')
  await expect(page.locator('.device-info')).toContainText('重新打开软件后生效')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await panel('人像')
  await expect(page.locator('.pt-status')).toContainText('未安装')
  await expect(btn('自然美肤')).toBeDisabled()
  await expect(page.getByRole('slider', { name: '质感磨皮' })).toBeVisible()
  await screenshot('empty')
  const dialog = await openModels(page)
  await expect(dialog.locator('[data-model]')).toHaveCount(manifest.length)
  const checked = dialog.locator('[data-model] input:checked')
  await expect(checked).toHaveCount(0)
  const encoder = dialog.locator('[data-model=sam-encoder]')
  const decoder = dialog.locator('[data-model=sam-decoder]')
  await page.setViewportSize({ width: 1024, height: 668 })
  await btn('点击选物', dialog).click()
  await expect(checked).toHaveCount(2)
  await expect(dialog.locator('footer .primary')).toHaveText('下载所选 · 147.4 MiB')
  for (const row of [encoder, decoder]) {
    await expect(row).toBeInViewport({ ratio: 0.98 })
    await expect(row.locator('input')).toBeChecked()
    await expect(row.locator('.mc-fetch')).toHaveText('下载两项')
    await expect(row.locator('.mc-fetch')).toHaveAttribute('title', /147\.4 MiB/)
  }
  await screenshot('click-selection')
  await btn('点击选物 · 编码器详情', dialog).click()
  await expect(encoder.locator('.mc-info')).toContainText('sam2.1_hiera_small_encoder.onnx')
  await expect(encoder.locator('.mc-info')).toContainText('HF 镜像 → Hugging Face')
  assert.deepEqual(
    await dialog
      .locator('.mc-plans, .mc-scroll, .mc-main, .mc-actions, footer')
      .evaluateAll((nodes) =>
        nodes.filter((node) => node.scrollWidth > node.clientWidth + 1).map((node) => node.className),
      ),
    [],
    '小窗口的模型选项和校验信息不应横向溢出',
  )
  await btn('点击选物 · 编码器详情', dialog).click()
  await encoder.locator('input').uncheck()
  await expect(checked).toHaveCount(0)
  await decoder.locator('input').check()
  await expect(checked).toHaveCount(2)
  await btn('按当前方案', dialog).click()
  await expect(encoder.locator('input')).not.toBeChecked()
  await expect(decoder.locator('input')).not.toBeChecked()
  await expect(dialog.locator('footer .primary')).toHaveText('下载所选 · 1028.8 MiB')
  for (const [name, size] of [['通用抠图', '467.0'], ['轻量抠图', '109.2']]) {
    await btn(name, dialog.locator('.mc-plans')).click()
    await expect(checked).toHaveCount(1)
    await expect(dialog.locator('footer .primary')).toHaveText('下载所选 · ' + size + ' MiB')
  }
  await btn('清空选择', dialog).click()
  await page.setViewportSize({ width: 1440, height: 900 })
  await btn('算法选择', dialog).click()
  const choices = dialog.locator('.ms-section')
  await expect(choices).toHaveCount(10)
  await expect(btn('DRUNet', dialog)).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.locator('[data-feature=noise]')).toContainText('当前使用 快速降噪')
  await expect(dialog.locator('[data-feature=upscale]')).toContainText('当前使用 双三次')
  await screenshot('strategies')
  await btn('轻量优先', dialog).click()
  await expect(btn('轻量姿态', dialog)).toHaveAttribute('aria-pressed', 'true')
  await btn('画质优先', dialog).click()
  await btn('NAFNet', dialog).click()
  await expect(btn('NAFNet', dialog)).toHaveAttribute('aria-pressed', 'true')
  await dialog
    .locator('[data-feature=noise]')
    .getByRole('button', { name: /选择下载/ })
    .click()
  await expect(dialog.locator('[data-model=denoise] input')).toBeChecked()
  await expect(dialog.locator('[data-model=drunet] input')).not.toBeChecked()
  await expect(dialog.locator('[data-model] input:checked')).toHaveCount(1)
  await btn('人像基础', dialog).click()
  await expect(dialog.getByLabel('面部精修', { exact: true })).toBeChecked()
  await expect(dialog.getByLabel('全身美型 · 轻量', { exact: true })).toBeChecked()
  await btn('清空选择', dialog).click()
  await dialog.getByLabel('AI 祛瑕', { exact: true }).check()
  await expect(dialog.getByLabel('面部精修', { exact: true })).toBeChecked()
  await expect(dialog.locator('footer .primary')).toContainText('220.')
  await screenshot('models')
  await btn('清空选择', dialog).click()
  await choose([join(root, 'package.json')])
  await btn('导入面部精修', dialog).click()
  await expect(dialog.locator('.mc-warn').first()).toBeVisible()
  assert.equal((await readdir(dir)).length, 0)
  const offline = join(ctx.work, 'offline')
  await mkdir(offline)
  await writeFile(join(offline, 'unknown.onnx'), 'unrelated')
  await choose([offline])
  await btn('导入文件夹', dialog).click()
  await expect(dialog.getByRole('status')).toContainText('未找到清单内的文件')
  await writeFile(join(offline, 'pose_landmarker_lite.task'), 'invalid model')
  await btn('导入文件夹', dialog).click()
  await expect(dialog.getByRole('status')).toContainText('失败 1 个')
  assert.equal((await readdir(dir)).length, 0)
  if (live) {
    await btn('下载面部精修', dialog).click()
    await expect(dialog.locator('[data-model=face] .mc-state')).toHaveText('已安装')
    const file = join(dir, 'face_landmarker.task')
    assert.equal(
      createHash('sha256')
        .update(await readFile(file))
        .digest('hex'),
      '64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff',
    )
    await btn('关闭', dialog).click()
    await expect(page.locator('.pt-status')).toHaveAccessibleDescription(/^1 张脸/)
    const raw = await digest()
    await btn('自然美肤').click()
    saved = await digest()
    assert.notEqual(raw, saved)
    await openModels(page)
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1 })
    })
    await btn('移除面部精修', dialog).click()
    await expect(dialog.locator('[data-model=face] .mc-state')).toHaveText('未安装')
    await btn('关闭', dialog).click()
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
    assert.equal((await readdir(dir)).length, 0)
  } else {
    await btn('关闭', dialog).click()
    await panel('背景')
    await expect(page.getByText('安装人物抠图', { exact: true })).toBeVisible()
    assert.equal((await readdir(dir)).length, 0)
  }
})
await session(ctx, async ({ page, btn }) => {
  assert.equal(await page.evaluate(() => window.imageStride.compact), true)
  const center = await openModels(page)
  await btn('算法选择', center).click()
  await expect(btn('NAFNet', center)).toHaveAttribute('aria-pressed', 'true')
  await btn('关闭', center).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await openHardware(page)
  await expect(page.getByLabel('内存模式')).toHaveValue('compact')
  await expect(page.locator('.device-info')).toContainText('2048 像素预览')
  await page.keyboard.press('Escape')
})
if (live)
  await session(ctx, async ({ digest, page, panel }) => {
    assert.equal(await digest(), saved)
    await panel('人像')
    await expect(page.locator('.pt-status')).toContainText('已保存')
  })
console.log(live ? '真实下载、校验、移除、离线复用已通过' : '空模型启动与手动导入校验通过')
