// Local SAM 2.1 acceptance with a synthetic fixture, no personal catalogue,
// models downloaded by this test, diffusion, cloud access or PixCake usage.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'

const width = 832,
  height = 520
const left = { x: 0.29, y: 0.49 },
  right = { x: 0.74, y: 0.61 }
async function fixture({ work }) {
  const png = new PNG({ width, height })
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4) {
      const u = (x - left.x * width) / 138,
        v = (y - left.y * height) / 138
      const light = 1 - 0.18 * ((u + 0.4) ** 2 + (v + 0.5) ** 2)
      const value = 197 - (29 * y) / height
      png.data.set(
        u * u + v * v < 1
          ? [255 * light, 112 * light, 38 * light, 255]
          : Math.abs(x - right.x * width) < 87 && Math.abs(y - right.y * height) < 112
            ? [28, 104, 181, 255]
            : [value, value + 12, value + 16, 255],
        i,
      )
    }
  const file = join(work, 'held-object.png')
  await writeFile(file, PNG.sync.write(png))
  return file
}
async function setup(ctx, tools) {
  const { page, choose, canvas, panel, btn, numeric } = tools
  await choose([await fixture(ctx)])
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText('held-object.png')
  await expect(canvas).toBeVisible()
  const sample = (point) =>
    canvas.evaluate(
      (c, p) =>
        Array.from(
          c.getContext('2d').getImageData(Math.floor(p.x * c.width), Math.floor(p.y * c.height), 1, 1).data,
        ),
      point,
    )
  await expect.poll(() => sample(right)).toEqual([28, 104, 181, 255])
  const initial = { left: await sample(left), right: await sample(right) }
  await panel('衣物')
  await btn('手动选择衣物').click()
  for (const point of [left, right]) {
    const rect = await canvas.boundingBox()
    assert.ok(rect)
    const x = rect.x + rect.width * point.x,
      y = rect.y + rect.height * point.y
    await page.mouse.move(x - 4, y)
    await page.mouse.down()
    await page.mouse.move(x + 4, y, { steps: 4 })
    await page.mouse.up()
  }
  await expect(btn('清除笔画')).toBeVisible()
  await btn('结束选区笔刷').click()
  await numeric('衣物明暗', -70)
  await expect.poll(() => sample(left)).not.toEqual(initial.left)
  await expect.poll(() => sample(right)).not.toEqual(initial.right)
  return { sample, initial, edited: { left: await sample(left), right: await sample(right) } }
}

const ctx = await workspace('garment-object', ['sam-encoder', 'sam-decoder'])
let final
await session(ctx, async (tools) => {
  const { page, btn, digest, screenshot } = tools
  const { sample, initial, edited } = await setup(ctx, tools)
  const before = await digest()
  const dialog = page.getByRole('dialog', { name: '保护手持物' })
  const view = dialog.getByLabel('手持物选择画面')
  const click = (name) => btn(name, dialog).click()
  const confirm = btn('确定保护', dialog)
  async function point(p) {
    const rect = await view.boundingBox()
    assert.ok(rect)
    // The view shares the healing workspace's fit calculation (21 px inset).
    const scale = Math.min((rect.width - 42) / width, (rect.height - 42) / height)
    await page.mouse.click(
      rect.x + rect.width / 2 + (p.x - 0.5) * scale * width,
      rect.y + rect.height / 2 + (p.y - 0.5) * scale * height,
    )
  }
  await btn('保护手持物').click()
  await expect(confirm).toBeDisabled()
  await expect(btn('减选', dialog)).toBeDisabled()
  await point(left)
  await expect(confirm).toBeEnabled()
  await click('减选')
  await point(right)
  await expect(dialog).toContainText('2 / 24')
  await expect(confirm).toBeEnabled()
  await page.keyboard.press('Control+z')
  await expect(dialog).toContainText('1 / 24')
  await page.keyboard.press('Control+y')
  await expect(dialog).toContainText('2 / 24')
  await expect(confirm).toBeEnabled()
  await click('重选')
  await expect(confirm).toBeDisabled()
  await click('撤销选点')
  await expect(confirm).toBeEnabled()
  await click('放大')
  await click('适应窗口')
  await screenshot('held-selection')
  await click('保护前')
  await expect(btn('保护前', dialog)).toHaveAttribute('aria-pressed', 'true')
  await click('保护后')
  await screenshot('held-after')
  await click('取消')
  await expect(dialog).toBeHidden()
  await expect.poll(digest).toBe(before)

  await btn('保护手持物').click()
  await point(left)
  await page.keyboard.down('Alt')
  await point(right)
  await page.keyboard.up('Alt')
  await expect(dialog).toContainText('2 / 24')
  await expect(confirm).toBeEnabled()
  await page.setViewportSize({ width: 1024, height: 668 })
  assert.ok(
    await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && e.scrollHeight <= e.clientHeight + 1),
  )
  await confirm.click()
  await expect(dialog).toBeHidden()
  // The compact 1024px header hides the save state. Restore the normal
  // desktop width before checking the status and reopening this project.
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(() => sample(left)).toEqual(initial.left)
  assert.deepEqual(await sample(right), edited.right)
  final = await digest()
  assert.notEqual(final, before)
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(before)
  await page.keyboard.press('Control+y')
  await expect.poll(digest).toBe(final)
  // Closing a still-pending recognition must not create a second edit.
  await btn('保护手持物').click()
  await point(right)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(before)
  await page.keyboard.press('Control+y')
  await expect.poll(digest).toBe(final)
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
})
await session(ctx, async ({ page, btn, panel, digest }) => {
  await expect.poll(digest).toBe(final)
  await panel('衣物')
  await expect(btn('清除笔画')).toBeVisible()
  await btn('添加', page.locator('.garment-panel')).click()
  await expect(btn('结束选区笔刷')).toBeVisible()
})
const offline = await workspace('garment-object-manual')
await session(offline, async (tools) => {
  await setup(offline, tools)
  const { page, btn } = tools
  await expect(btn('查看点选模型')).toBeVisible()
  await btn('保护手持物').click()
  await expect(btn('擦除', page.locator('.garment-panel'))).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('dialog', { name: '保护手持物' })).toHaveCount(0)
  await expect(btn('结束选区笔刷')).toBeVisible()
})
console.log('衣物手持物保护、加减选、取消、历史、保存与无模型手绘回退通过')
