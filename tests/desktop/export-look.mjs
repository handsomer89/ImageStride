// node tests/desktop/export-look.mjs [path/to/ImageStride.exe]
// Isolated catalog, two generated PNGs, no installed models or network calls.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'
import { saveCurrentPreset } from '../fixtures/portrait-look.mjs'

const ctx = await workspace('export-look')
const names = ['色卡.png', '半透明.png']
const preset = '试片提亮'
const full = '合照自然精修'
const output = join(ctx.work, '独立成片')
await mkdir(output)
for (const [index, name] of names.entries()) {
  const image = new PNG({ width: 408, height: 254 })
  for (let j = 0; j < image.data.length; j += 4) image.data.set([78, 104, 132, index ? 128 : 255], j)
  await writeFile(join(ctx.work, name), PNG.sync.write(image))
}

await session(ctx, async ({ page, btn, choose, panel, numeric, screenshot }) => {
  const open = () => page.locator('.export-action').click()
  const dialog = page.getByRole('dialog', { name: '导出照片' })
  const look = dialog.getByLabel('导出时套用预设')
  const keep = dialog.getByRole('checkbox', { name: '保留手调' })
  const click = (label) => btn(label, dialog).click()
  const pick = async () => {
    await choose([output])
    await click('选择文件夹')
  }
  const saved = () => expect(page.getByText('已保存到本机', { exact: true })).toBeAttached()
  const catalog = async () =>
    page.evaluate(async (names) => {
      const lib = await window.imageStride.load()
      const project = lib.projects.find((p) => p.id === lib.active)
      return names.map((name) => {
        const { exported, edit } = project.photos.find((item) => item.name === name)
        return { exported, edit }
      })
    }, names)

  // Save a real personal preset. Its exposure should initially lose to a
  // manual edit, then take effect when protection is explicitly disabled.
  await numeric('曝光', 0.9)
  await panel('预设')
  await saveCurrentPreset(page.locator('.lb-book'))
  const form = page.getByRole('dialog', { name: '保存新预设' })
  await form.getByLabel('预设名称').fill(preset)
  await btn('保存', form).click()
  await saved()
  await panel('调色')
  await choose(names.map((name) => join(ctx.work, name)))
  await page.keyboard.press('Control+o')
  for (const name of names) await expect(btn(name)).toBeVisible()
  await btn(names[0]).click()
  await numeric('曝光', -0.9)
  await saved()
  const original = await catalog()
  assert.equal(original[0].edit.values.exposure, -0.9)
  await open()
  await expect(look).toHaveValue('')
  await look.selectOption({ label: preset })
  await expect(keep).toBeChecked()
  await expect(dialog.locator('.ex-summary')).toContainText(preset)
  await expect(dialog.locator('.ex-look')).toContainText('基础调色')
  await dialog.getByRole('checkbox', { name: '限制文件大小' }).check()
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob
    window.exportLookProof = []
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      if (type !== 'image/jpeg' || this.width !== 408 || this.height !== 254)
        return encode.call(this, done, type, quality)
      return encode.call(
        this,
        (blob) => {
          window.exportLookProof.push(blob)
          done(blob)
        },
        type,
        quality,
      )
    }
  })
  const trial = async () => {
    await click('试算本张')
    const proof = dialog.locator('.ex-jpeg-thumbnail')
    await expect(proof).toBeVisible()
    return proof.evaluate((canvas) => canvas.getContext('2d').getImageData(50, 50, 1, 1).data[1])
  }
  const dark = await trial()
  await keep.uncheck()
  await expect(dialog.locator('.ex-proof')).toHaveCount(0)
  const light = await trial()
  assert.ok(light > dark + 20, '手调保护未反映在实际 JPEG 中')
  const bytes = await page.evaluate(
    async () => new Uint8Array(await window.exportLookProof.at(-1).arrayBuffer()),
  )
  await pick()
  await screenshot('personal-proof')
  await click('导出 1 张')
  await click('完成')
  assert.equal(await page.evaluate(() => window.exportLookProof.length), 2)
  assert.ok((await readFile(join(output, '色卡_精修.jpg'))).equals(Buffer.from(bytes)))
  assert.deepEqual(await catalog(), original)
  const plans = await page.evaluate(() => localStorage.getItem('imagestride.export.v1'))
  assert.ok(plans && !plans.includes(preset))

  // A missing-model recipe still supplies its colour and denoise parameters.
  // Reject one encoder callback to exercise the locked retry snapshot.
  await btn(names[1]).click({ modifiers: ['Control'] })
  await open()
  await click('沿用上次')
  await expect(look).toHaveValue('')
  await look.selectOption({ label: full })
  const fullId = 'm/0/' + full
  await expect(look).toHaveValue(fullId)
  await expect(keep).toBeChecked()
  await expect(dialog.locator('.ex-look')).toContainText('衣物')
  await expect(dialog.locator('.ex-look')).toContainText('缺少')
  await expect(dialog.locator('.ex-look')).toContainText('可复用本张照片已有的相应选区')
  await expect(dialog.locator('.ex-look')).toContainText('无法计算的步骤会跳过')
  await expect(dialog.locator('.ex-look')).not.toContainText('混合祛瑕')
  await expect(btn('JPEG', dialog)).toBeDisabled()
  await expect(btn('PNG', dialog)).toHaveAttribute('aria-pressed', 'true')
  await page.setViewportSize({ width: 1024, height: 668 })
  await pick()
  await click('打开模型中心')
  const center = page.getByRole('dialog', { name: '模型中心' })
  await expect(center).toBeVisible()
  await expect(btn('返回设置', center)).toHaveCount(0)
  await expect(center.locator('.mc-quick .primary')).toContainText('下载所需模型')
  await btn('自定义或导入', center).click()
  await expect(center.locator('[data-model="segment"] input[type=checkbox]')).toBeChecked()
  await expect(center.locator('[data-model="face"] input[type=checkbox]')).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(center).toHaveCount(0)
  await expect(look).toHaveValue(fullId)
  await expect(btn('导出 2 张', dialog)).toBeEnabled()
  await screenshot('missing-models')
  assert.ok(
    await dialog.evaluate((el) =>
      [el, ...el.querySelectorAll('.ex-body,.ex-controls,.ex-look')].every(
        (n) => n.scrollWidth <= n.clientWidth + 1,
      ),
    ),
  )
  await page.evaluate(() => {
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      if (type !== 'image/png' || this.width !== 408 || this.height !== 254)
        return encode.call(this, done, type, quality)
      HTMLCanvasElement.prototype.toBlob = encode
      queueMicrotask(() => done(null))
    }
    const decode = window.createImageBitmap
    window.exportLookReads = 0
    window.createImageBitmap = async (...args) => {
      const result = await decode.call(window, ...args)
      if (args.length === 1 && args[0] instanceof Blob && result.width === 408 && result.height === 254)
        window.exportLookReads++
      return result
    }
  })
  await click('导出 2 张')
  await expect(btn('重试失败项', dialog)).toBeVisible()
  await expect(dialog.locator('.ex-run-items .partial')).toHaveCount(1)
  await expect(dialog.locator('.ex-run-items .failed')).toHaveCount(1)
  await click('预设提示 1')
  await expect(dialog.locator('.ex-run-items .failed')).toHaveCount(0)
  await click('调整剩余项')
  await expect(look).toBeDisabled()
  await expect(look).toHaveValue(fullId)
  await expect(keep).toBeDisabled()
  await click('预览本张')
  await expect(dialog.locator('.ex-png-thumbnail')).toBeVisible()
  await expect(dialog.locator('.ex-preview')).toContainText('预设提示')
  assert.equal((await readdir(output)).length, 2)
  await click('重试失败项')
  await expect(btn('完成', dialog)).toBeVisible()
  await expect(dialog.locator('.ex-run-items .partial')).toHaveCount(2)
  await expect(dialog.locator('.ex-status')).toContainText('2 张有预设提示')
  await screenshot('partial-receipts')
  assert.equal(await page.evaluate(() => window.exportLookReads), 3, '分析和正式渲染应共享同次解码')
  await click('完成')
  assert.equal((await readdir(output)).length, 3)
  assert.equal(PNG.sync.read(await readFile(join(output, '半透明_精修.png'))).data[3], 128)
  assert.deepEqual(await catalog(), original)
  console.log('修图预设、手调保护、临时导出与重试、跳过项、单次解码、透明度及试算字节一致')
})
