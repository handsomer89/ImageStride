// No model files or network access required. Set IMAGESTRIDE_TEST_DOWNLOAD=1 for a
// real domestic-first face-model download, cancellation, verification, and restart.
import { session, workspace, expect, root } from './session.mjs'
import { join } from 'node:path'
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const ctx = await workspace('model-center')
const live = process.env.IMAGESTRIDE_TEST_DOWNLOAD === '1'
const dir = join(ctx.profile, 'models')
let saved
await session(ctx, async ({ page, btn, panel, choose, app, screenshot, digest }) => {
  await btn('硬件加速').click()
  await expect(page.getByLabel('内存模式')).toHaveValue('auto')
  await page.getByLabel('内存模式').selectOption('compact')
  await expect(page.locator('.device-info')).toContainText('重新打开软件后生效')
  await page.keyboard.press('Escape')
  await panel('人像')
  await expect(page.locator('.pt-status')).toContainText('未安装')
  await expect(btn('自然美肤')).toBeDisabled()
  await expect(page.getByRole('slider', { name: '质感磨皮' })).toBeVisible()
  await screenshot('empty')
  await btn('模型中心', page.locator('.head-right')).click()
  const dialog = page.getByRole('dialog', { name: '模型中心' })
  await expect(dialog.locator('[data-model]')).toHaveCount(9)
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
    await expect(page.locator('.pt-status')).toContainText('1 张脸')
    const raw = await digest()
    await btn('自然美肤').click()
    saved = await digest()
    assert.notEqual(raw, saved)
    await btn('模型中心', page.locator('.head-right')).click()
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
    await expect(page.getByText('安装精细抠图', { exact: true })).toBeVisible()
    assert.equal((await readdir(dir)).length, 0)
  }
})
await session(ctx, async ({ page, btn }) => {
  assert.equal(await page.evaluate(() => window.imageStride.compact), true)
  await btn('硬件加速').click()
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
