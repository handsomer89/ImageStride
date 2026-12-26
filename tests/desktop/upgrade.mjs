// Run against two local portable releases. Never loads a personal library.
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { access } from 'node:fs/promises'
import { session, workspace, expect } from './session.mjs'
const [legacy, latest] = process.argv.slice(2).map((s) => resolve(s))
if (!legacy || !latest || legacy === latest) throw Error('请提供 0.4.0 和待验证的 Windows 独立程序路径')
await Promise.all([access(legacy), access(latest)])
const ctx = await workspace('upgrade', ['face', 'pose-lite', 'pose-heavy', 'yunet'])
let hash, edited
await session(
  ctx,
  async ({ page, btn, panel, numeric, digest }) => {
    await btn('模型中心', page.locator('.head-right')).click()
    const center = page.locator('.model-center')
    await expect(center.locator('.mc-state.ready')).toHaveCount(4)
    await center.getByLabel('姿态识别').selectOption('lite')
    await center.getByLabel('合照增强', { exact: true }).last().uncheck()
    await btn('关闭', center).click()
    await numeric('曝光', 0.27)
    await numeric('色温', 13)
    await panel('质感')
    await numeric('锐化', 19)
    hash = await digest()
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  },
  legacy,
)
await session(
  ctx,
  async ({ page, btn, panel, digest, numeric }) => {
    await expect.poll(digest).toBe(hash)
    await expect(page.getByRole('slider', { name: '曝光', exact: true })).toHaveValue('0.27')
    await btn('模型中心', page.locator('.head-right')).click()
    const center = page.locator('.model-center')
    await expect(center.locator('.mc-state.ready')).toHaveCount(4)
    await btn('算法选择', center).click()
    for (const name of ['轻量姿态', '基础定位', 'DRUNet', '高低频', 'Real-ESRGAN'])
      await expect(btn(name, center)).toHaveAttribute('aria-pressed', 'true')
    await btn('关闭', center).click()
    await panel('人像')
    await expect(page.locator('.portrait-models')).toContainText('轻量姿态')
    await expect(page.locator('.portrait-models')).not.toContainText('合照增强')
    await panel('调色')
    await btn('细节 · 降噪').click()
    await numeric('颜色降噪', 33)
    edited = await digest()
    assert.notEqual(edited, hash)
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  },
  latest,
)
await session(
  ctx,
  async ({ page, btn, panel, digest }) => {
    await expect.poll(digest).toBe(edited)
    await panel('质感')
    await expect(page.getByRole('slider', { name: '锐化', exact: true })).toHaveValue('19')
    await panel('调色')
    await btn('细节 · 降噪').click()
    await expect(page.getByRole('slider', { name: '颜色降噪' })).toHaveValue('33')
  },
  latest,
)
console.log('0.4.0 的调色、原有锐化像素和模型偏好保持不变，新编辑保存重开通过')
