// Run only in isolated catalogues, with the built-in demo and offline segment model.
// node tests/desktop/garment.mjs [path/to/ImageStride.exe]
import assert from 'node:assert/strict'
import { expect, session, workspace } from './session.mjs'
import { differences, report } from './effect-report.mjs'

const digestPng = (png) => png.data.reduce((s, v) => (Math.imul(31, s) + v) | 0, 3)
const ctx = await workspace('garment', ['segment'])
let final
async function dab(page, canvas, x, y) {
  const rect = await canvas.boundingBox()
  assert.ok(rect)
  await page.mouse.move(rect.x + rect.width * x, rect.y + rect.height * y)
  await page.mouse.down()
  await page.mouse.move(rect.x + rect.width * (x + 0.045), rect.y + rect.height * (y + 0.025), { steps: 4 })
  await page.mouse.up()
}
await session(ctx, async ({ page, panel, btn, numeric, digest, savePng, work, canvas, screenshot }) => {
  await expect(page.locator('.isv-meta')).toContainText('IMG_3023.JPG')
  const area = page.locator('.garment-panel')
  const click = (name) => btn(name, area).click()
  const raw = await savePng(work, 'original')
  const before = digestPng(raw)
  await expect.poll(digest).toBe(before)
  await panel('衣物')
  await expect(area).toBeVisible()
  await expect(btn('识别衣物', area)).toBeEnabled()
  await expect(area).not.toContainText(/选择衣物后|打开生成工作流/)
  const legend = area.getByRole('group', { name: '去皱分区' })
  await expect(legend).toHaveCount(0)
  await click('自然去皱')
  await expect(area.getByLabel('去皱强度数值')).toHaveValue('53')
  await expect.poll(digest).not.toBe(before)
  await click('显示选区')
  await expect(btn('显示选区', area)).toHaveAttribute('aria-pressed', 'true')
  await expect(legend).toContainText('从上 56%')
  await expect(legend.locator('.upper')).toHaveCSS('background-color', 'rgb(255, 65, 70)')
  await expect(legend.locator('.lower')).toHaveCSS('background-color', 'rgb(65, 156, 255)')
  await screenshot('garment-mask')
  await click('衣物去皱')
  await btn('红色上衣去皱', legend).click()
  await expect(btn('上衣', area)).toHaveAttribute('aria-pressed', 'true')
  await expect(area.getByLabel('分界位置数值')).toHaveValue('56')
  await btn('蓝色下装去皱', legend).click()
  await expect(btn('下装', area)).toHaveAttribute('aria-pressed', 'true')
  await click('整体')
  await click('显示选区')
  await expect(legend).toHaveCount(0)
  await click('重置参数')
  await expect.poll(digest).toBe(before)
  const check = async (name) => {
    const png = await savePng(work, name)
    await expect.poll(digest).toBe(digestPng(png))
    assert.ok(differences(raw, png).changedPixels > 1000)
    // On this sample the protected face and background are both far from the blouse.
    for (const [x0, y0, x1, y1] of [
      [740, 230, 925, 441],
      [45, 60, 160, 765],
    ]) {
      for (let y = y0; y < y1; y++) {
        const l = (y * raw.width + x0) * 4,
          r = (y * raw.width + x1) * 4
        assert.ok(png.data.subarray(l, r).equals(raw.data.subarray(l, r)), name + ' 误改脸或背景')
      }
    }
    return png
  }
  await numeric('去皱强度', 86)
  const folded = await check('classic')
  await click('白纱提亮')
  const bright = await check('neural')
  await click('自然去皱')
  await numeric('去灰尘', 25)
  await numeric('去细毛', 27)
  await numeric('白衣提亮', 45)
  await numeric('去杂色', 27)
  await numeric('衣物饱和度', -12)
  const combined = await check('mix')
  await area.locator('summary').filter({ hasText: '本地换色' }).click()
  await click('湖蓝')
  await expect(area.getByLabel('目标色相数值')).toHaveValue('205')
  await expect(area.getByLabel('换色强度数值')).toHaveValue('72')
  await screenshot('garment-color')
  const tinted = await check('hybrid')
  assert.ok(differences(combined, tinted).changedPixels > 10000)
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(digestPng(combined))
  await report(
    work,
    raw,
    [folded, bright, tinted],
    ['去皱 86', '白纱提亮', '本地换色与精修'],
    '同一张内置样片。第 3 栏在去皱与提亮上叠加本地换色，目标色相 205°，强度 72%。不运行扩散。可观察衣领、纽扣和逆光细节。',
    { x: 0.54, y: 0.78 },
  )
  await click('上衣')
  await expect(area.getByText(/手动分界/)).toBeVisible()
  await numeric('分界位置', 72)
  await area.locator('summary').filter({ hasText: '精细调节' }).click()
  await numeric('细褶皱', 19)
  await numeric('粗褶皱', 62)
  await click('下装')
  await expect(area.getByLabel('细褶皱数值')).toHaveValue('53')
  await expect(area.getByLabel('粗褶皱数值')).toHaveValue('53')
  await click('上衣')
  await expect(area.getByLabel('细褶皱数值')).toHaveValue('19')
  await click('看分界')
  await expect(legend).toContainText('从上 72%')
  await screenshot('garment-parts')
  await click('看分界')
  await page.setViewportSize({ width: 1024, height: 668 })
  assert.ok(await area.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), '衣物面板溢出')
  await page.setViewportSize({ width: 1440, height: 900 })
  await numeric('衣物明暗', -27)
  const adjusted = await digest()
  await click('擦除')
  await dab(page, canvas, 0.49, 0.82)
  await expect(btn('清除笔画', area)).toBeVisible()
  await btn('结束选区笔刷').click()
  await expect.poll(digest).not.toBe(adjusted)
  const painted = await digest()
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(adjusted)
  await page.keyboard.press('Control+y')
  await expect.poll(digest).toBe(painted)
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  final = await digest()
  await click('AI 服装换色')
  const flow = page.getByRole('dialog', { name: '生成工作流' })
  await expect(flow.getByLabel('生效区域')).toHaveValue('clothing')
  await expect(flow.locator('.gw-job')).toHaveCount(0)
  await btn('关闭工作流', flow).click()
})
await session(ctx, async ({ page, panel, digest, btn }) => {
  await expect.poll(digest).toBe(final)
  await panel('衣物')
  await expect(btn('清除笔画', page.locator('.garment-panel'))).toBeVisible()
})
const manual = await workspace('garment-brush')
await session(manual, async ({ page, panel, btn, canvas, digest, numeric }) => {
  const raw = await digest()
  await panel('衣物')
  await btn('手动选择衣物').click()
  await dab(page, canvas, 0.48, 0.82)
  await expect(btn('清除笔画')).toBeVisible()
  await numeric('衣物明暗', -48)
  await expect.poll(digest).not.toBe(raw)
  await btn('清除笔画').click()
  await expect.poll(digest).toBe(raw)
  console.log('衣物智能分区、上下装粗细去皱、手绘、遮罩、撤销重启、无模型降级与原尺寸导出通过')
})
