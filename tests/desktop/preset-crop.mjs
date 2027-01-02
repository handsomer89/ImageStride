// node tests/desktop/preset-crop.mjs [path/to/ImageStride.exe]
// Off-centre built-in crop and two synthetic charts in a disposable catalog.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { session, workspace, expect } from './session.mjs'
import { hoverUnchanged, inspectPreset } from './preset-steps.mjs'
import { saveCurrentPreset } from '../fixtures/portrait-look.mjs'

const ctx = await workspace('preset-crop')
const names = ['横图色卡.png', '竖图色卡.png']
const name = '取景四比五'
const folder = join(ctx.work, '成片')
await mkdir(folder)
for (const [i, file] of names.entries()) {
  const chart = new PNG({ width: i ? 900 : 1200, height: i ? 1200 : 900 })
  for (let y = 0; y < chart.height; y++) {
    for (let x = 0; x < chart.width; x++)
      chart.data.set([x % 240, y % 240, 135, 255], (y * chart.width + x) * 4)
  }
  await writeFile(join(ctx.work, file), PNG.sync.write(chart))
}
await session(ctx, async ({ page, btn, panel, canvas, choose, screenshot }) => {
  const size = () => canvas.evaluate((c) => [c.width, c.height])
  const crop = async (ratio, nudge = false) => {
    await btn('裁剪').click()
    await page.getByLabel('裁剪比例', { exact: true }).selectOption(ratio)
    if (nudge) await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('Enter')
    await expect(page.getByRole('group', { name: '裁剪工具' })).toBeHidden()
  }
  const saved = async () => {
    await expect(page.getByText('已保存到本机', { exact: true })).toBeAttached()
    return page.evaluate(async (names) => {
      const lib = await window.imageStride.load()
      const project = lib.projects.find((item) => item.id === lib.active)
      const photos = names.map((name) => {
        const photo = project.photos.find((item) => item.name === name)
        return (
          photo && {
            crop: photo.edit.crop,
            synced: photo.edit.syncedEffects?.includes('crop') ?? false,
            exported: photo.exported,
          }
        )
      })
      return { photos, preset: lib.presets[0] }
    }, names)
  }
  const book = page.locator('.lb-book')
  const form = page.getByRole('dialog', { name: '保存新预设' })
  const check = (scope) => scope.getByRole('checkbox', { name: '裁剪比例', exact: true })
  const undo = () => page.keyboard.press('Control+z')
  const showPresets = async () => {
    if (!(await book.isVisible())) await panel('预设')
    await btn('全部', book.locator('.look-tab')).click()
    await expect(btn(name, book)).toBeVisible()
  }
  await crop('4:5', true)
  await expect.poll(size).toEqual([819, 1024])
  await panel('预设')
  await saveCurrentPreset(book)
  await form.getByLabel('预设名称').fill(name)
  await expect(check(form)).not.toBeChecked()
  await expect(form).toContainText('4∶5 · 竖图')
  await check(form).check()
  await btn('整套已调', form).click()
  await expect(check(form)).not.toBeChecked()
  await btn('清空', form).click()
  await expect(btn('保存', form)).toBeDisabled()
  await check(form).check()
  await expect(form.locator('.sy-summary')).toContainText('裁剪比例')
  await screenshot('capture-only-ratio')
  await btn('保存', form).click()
  await expect(btn(name, book)).toBeVisible()
  assert.deepEqual((await saved()).preset, { name, values: {}, cropRatio: 0.8 })

  await choose(names.map((file) => join(ctx.work, file)))
  await page.keyboard.press('Control+o')
  for (const file of names) await expect(btn(file)).toBeVisible()
  await btn(names[0]).click()
  await expect.poll(size).toEqual([1200, 900])
  await showPresets()
  const tile = btn(name, book)
  await hoverUnchanged(tile, size)
  await tile.click()
  await expect.poll(size).toEqual([720, 900])
  await undo()
  await expect.poll(size).toEqual([1200, 900])
  await inspectPreset(page, name)
  assert.deepEqual(await size(), [1200, 900])
  const details = page.getByRole('dialog', { name: '预设效果', exact: true })
  await expect(check(details)).toBeChecked()
  await expect(details).toContainText('4∶5 · 竖图')
  await btn('应用勾选效果', details).click()
  await expect.poll(size).toEqual([720, 900])
  const applied = (await saved()).photos[0]
  assert.equal(applied.synced, true)
  assert.ok(Math.abs(applied.crop.x - 0.2) < 1e-8, '目标照片借用了样片的偏移')
  await undo()
  await expect.poll(size).toEqual([1200, 900])
  await btn(names[1]).click()
  await crop('1:1')
  await expect.poll(size).toEqual([900, 900])
  const baseline = await saved()
  await btn(names[0]).click({ modifiers: ['Control'] })
  await showPresets()
  await inspectPreset(page, name, true)
  assert.deepEqual(await saved(), baseline)
  await expect(book.locator('.lb-batch-scope')).toContainText('已选 2 张')
  await tile.click()
  await expect.poll(saved).toMatchObject({ photos: [applied, baseline.photos[1]] })
  await btn(names[0]).click()
  await undo()
  await expect.poll(saved).toEqual(baseline)

  const dialog = page.getByRole('dialog', { name: '导出照片' })
  const open = async () => {
    await page.locator('.export-action').click()
    await dialog.getByLabel('导出时套用预设').selectOption({ label: name })
    await expect(dialog.locator('.ex-look')).toContainText('4∶5 · 竖图')
  }
  const dimensions = dialog.locator('.ex-preview')
  const click = (label) => btn(label, dialog).click()
  await btn(names[1]).click()
  await open()
  await expect(dimensions).toContainText('900 × 900 px')
  await expect(dimensions).toContainText('已保留手动裁剪')
  await dialog.getByRole('checkbox', { name: '保留手调' }).uncheck()
  await expect(dimensions).toContainText('805 × 1006 px')
  await click('取消')
  await btn(names[0]).click()
  await open()
  await expect(dimensions).toContainText('720 × 900 px')
  await dialog.getByRole('checkbox', { name: '限制文件大小' }).check()
  await click('试算本张')
  await expect(dialog.locator('.ex-jpeg-thumbnail')).toBeVisible()
  await dialog.getByLabel('输出尺寸').selectOption('edge')
  await dialog.getByLabel('长边像素').fill('450')
  await expect(dialog.locator('.ex-proof')).toHaveCount(0)
  await expect(dimensions).toContainText('360 × 450 px')
  await click('试算本张')
  const proof = dialog.locator('.ex-jpeg-thumbnail')
  await expect(proof).toBeVisible()
  assert.deepEqual(await proof.evaluate((c) => [c.width, c.height]), [360, 450])
  await choose([folder])
  await click('选择文件夹')
  await screenshot('crop-proof')
  await click('导出 1 张')
  await click('完成')
  const jpeg = await readFile(join(folder, '横图色卡_精修.jpg'))
  assert.deepEqual(
    await page.evaluate(async (bytes) => {
      const image = await createImageBitmap(new Blob([bytes]))
      const dims = [image.width, image.height]
      image.close()
      return dims
    }, new Uint8Array(jpeg)),
    [360, 450],
  )
  assert.deepEqual(await saved(), baseline)

  await btn('IMG_3023.JPG').click()
  await btn(names[0]).click({ modifiers: ['Control'] })
  await btn('批量同步设置').click()
  const sync = page.getByRole('dialog', { name: '批量同步设置' })
  await expect(check(sync)).not.toBeChecked()
  await btn('清空', sync).click()
  await check(sync).check()
  await btn('同步至 1 张', sync).click()
  await expect.poll(saved).toMatchObject({ photos: [applied, baseline.photos[1]] })
  await btn(names[0]).click()
  await undo()
  await expect.poll(saved).toEqual(baseline)
  await showPresets()
  await inspectPreset(page, name, true)
  await btn('组合预设', book).click()
  const combined = book.getByRole('checkbox', { name: '组合裁剪比例' })
  await expect(combined).not.toBeChecked()
  await expect(book.locator('.lb-pair-crop')).toContainText('4∶5 · 竖图 · 色彩预设')
  await expect(btn('保存组合', book)).toBeDisabled()
  await combined.check()
  await btn('保存组合', book).click()
  await expect.poll(async () => (await saved()).preset.name).not.toBe(name)
  assert.equal((await saved()).preset.cropRatio, 0.8)
  console.log('预设只存宽高比、悬停不改图、单击生效、手调保护、批量和同步撤销、导出试算与成片尺寸均通过')
})
