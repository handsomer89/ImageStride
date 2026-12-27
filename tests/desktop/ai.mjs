// Reuses only explicitly provisioned model files. No network or private photos.
import { expect, offlineHub, session, workspace, root, openHardware, openModels } from './session.mjs'
import assert from 'node:assert/strict'
import { writeFile, readFile, readdir, rename } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { manifest } from '../../desktop/models/manifest.cjs'
const ctx = await workspace('ai')
const output = join(ctx.work, 'output')
const stats = {}
let saved
await session(
  ctx,
  async ({ app, page, btn, panel, canvas, choose, digest, screenshot, savePng, numeric, work }) => {
    const baseline = await digest()
    const center = await openModels(page)
    await choose([process.env.IMAGESTRIDE_TEST_MODELS || join(root, '.local', 'models')])
    await btn('导入文件夹', center).click()
    await expect(center.getByRole('status')).toContainText(`导入 ${manifest.length} 个`)
    await expect(center.locator('.mc-state.ready')).toHaveCount(manifest.length)
    await btn('导入文件夹', center).click()
    await expect(center.getByRole('status')).toContainText(`跳过已安装或进行中 ${manifest.length} 个`)
    await btn('关闭', center).click()
    await openModels(page)
    await btn('算法选择', center).click()
    await expect(btn('合照增强', center)).toHaveAttribute('aria-pressed', 'true')
    await screenshot('01-models')
    await btn('关闭', center).click()
    await panel('人像')
    await expect(page.locator('.pt-status')).toHaveAccessibleDescription(/^1 张脸/)
    await expect(btn('算法·模型选择')).toHaveAccessibleDescription(/精细姿态/)
    await btn('AI 匀肤').click()
    await expect(page.getByRole('slider', { name: '匀肤强度' })).toHaveValue('65')
    const smooth = await digest()
    assert.notEqual(smooth, baseline)
    await numeric('匀肤强度', 0)
    assert.equal(await digest(), baseline)
    await numeric('匀肤强度', 65)
    await btn('人物 1').click()
    await numeric('匀肤强度', 0)
    assert.equal(await digest(), baseline)
    await btn('重置此人').click()
    assert.equal(await digest(), smooth)
    await btn('所有人').click()
    await btn('AI 祛瑕').click()
    await expect(btn('与经典对比')).toBeVisible()
    await expect(page.getByRole('slider', { name: '祛痘', exact: true })).toHaveValue('75')
    await btn('面部重塑').click()
    await btn('脸型预设 · 经典').click()
    await numeric('预设程度', 65)
    await screenshot('02-shape')
    await panel('局部')
    const regions = page.locator('.ai-regions')
    await btn('识别人物与背景').click()
    await expect(btn('面部皮肤', regions)).toBeVisible()
    await btn('头发', regions).click()
    await btn('显示选区', regions).click()
    const face = await digest()
    await numeric('选区曝光', 0.7)
    assert.notEqual(await digest(), face)
    await btn('新建蒙版', regions).click()
    await btn('衣服', regions).click()
    await numeric('选区色温', -80)
    await screenshot('03-masks')
    await btn('擦除', regions).click()
    const mark = await canvas.boundingBox()
    const overlay = await digest()
    await page.mouse.move(mark.x + mark.width * 0.6, mark.y + mark.height * 0.82)
    await page.mouse.down()
    await page.mouse.move(mark.x + mark.width * 0.6, mark.y + mark.height * 0.92, { steps: 4 })
    await page.mouse.up()
    await expect(regions).toContainText('笔刷')
    await btn('结束选区笔刷').click()
    await btn('显示选区', regions).click()
    assert.notEqual(await digest(), overlay)
    await btn('显示选区', regions).click()
    await panel('背景')
    await expect(btn('一键抠图')).toHaveAttribute('title', '通用抠图')
    await btn('一键抠图').click()
    await expect(btn('纯色')).toHaveAttribute('aria-pressed', 'true')
    const solid = await digest()
    await btn('渐变').click()
    await numeric('渐变角度', 70)
    assert.notEqual(await digest(), solid)
    await btn('虚化').click()
    await numeric('虚化强度', 61)
    assert.notEqual(await digest(), solid)
    await btn('纯色').click()
    await btn('收藏颜色').click()
    await screenshot('04-background')
    await btn('保存预设').click()
    const options = page.locator('.sy-dialog')
    await options.getByLabel('预设名称').fill('分区与修补')
    for (const label of ['AI 匀肤', '背景', '智能选区'])
      await expect(options.getByRole('checkbox', { name: label, exact: true })).toBeChecked()
    await btn('保存', options).click()
    const lib = await page.evaluate(() => window.imageStride.load())
    const preset = lib.presets[0]
    assert.ok(preset.semantic?.length === 2 && preset.background && preset.complexion)
    assert.equal(preset.background.quality, 'biref')
    assert.doesNotMatch(JSON.stringify(preset), /"(matte|custom|landmarks|payload|patches)":/)
    await btn('IMG_3025.JPG').click({ modifiers: ['Control'] })
    await btn('批量同步设置').click()
    await btn('同步至 1 张', options).click()
    await expect(page.locator('.blocker')).toBeHidden()
    await btn('IMG_3025.JPG').click()
    await expect(btn('纯色')).toHaveAttribute('aria-pressed', 'true')
    await panel('局部')
    await expect(regions.locator('.mask-list>div')).toHaveCount(2)
    await expect(regions.locator('.mask-list')).not.toContainText('笔刷')
    await page.keyboard.press('Control+z')
    await expect(btn('识别人物与背景')).toBeVisible()
    await page.keyboard.press('Control+y')
    await expect(regions.locator('.mask-list>div')).toHaveCount(2)
    await btn('IMG_3023.JPG').click()
    await expect(page.locator('.isv-meta')).toContainText('IMG_3023.JPG')
    await panel('调色')
    await btn('滤镜 · LUT').click()
    const cube =
      'LUT_3D_SIZE 2\n' +
      Array.from({ length: 8 }, (_, i) => [(i >> 2) & 1, i & 1, (i >> 1) & 1].join(' ')).join('\n')
    const noLut = await digest()
    await page
      .getByLabel('选择 Cube 文件')
      .setInputFiles({ name: 'rgb.cube', mimeType: 'text/plain', buffer: Buffer.from(cube) })
    await numeric('滤镜强度', 17)
    assert.notEqual(noLut, await digest())
    await btn('启用滤镜').click()
    assert.equal(noLut, await digest())
    await btn('启用滤镜').click()
    await panel('预设')
    await offlineHub(app)
    await expect(page.locator('.lb-rows .lb-name')).toHaveCount(8)
    const before = await digest()
    await btn('导入', page.locator('.lb-book .preset-files')).click()
    const hub = page.locator('.hub-dialog[data-kind="preset"]')
    await hub.getByLabel('选择 XMP 或 ISLOOK 预设').setInputFiles({
      name: 'contrast.xmp',
      mimeType: 'application/xml',
      buffer: Buffer.from(
        '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Exposure2012="0.75" crs:Contrast2012="+22"/></rdf:RDF>',
      ),
    })
    await expect(hub).toHaveCount(0)
    await expect(page.locator('.lb-rows .lb-name')).toHaveCount(9)
    assert.equal(before, await digest())
    await panel('人像')
    await expect(page.locator('.pt-status')).toContainText('已保存')
    saved = await digest()
    const png = await savePng(output, 'portrait')
    assert.equal(png.width, 1536)
    assert.equal(png.height, 1024)
    assert.equal(
      png.data.reduce((s, v) => (Math.imul(31, s) + v) | 0, 3),
      saved,
      '全分辨率 PNG 应与同尺寸预览一致',
    )
    await openHardware(page)
    stats.hardware = await page.locator('.device-info').innerText()
    if (/NVIDIA/.test(stats.hardware)) {
      for (const name of ['合照增强', 'AI 祛瑕', 'AI 匀肤', '通用抠图'])
        assert.ok(stats.hardware.includes(name + ' · DirectML'), name + ' 未走显卡')
    }
    await page.keyboard.press('Escape')
    await choose([output])
    await page.locator('.export-action').click()
    const dialog = page.getByRole('dialog', { name: '导出照片' })
    await btn('选择文件夹', dialog).click()
    await btn('PNG', dialog).click()
    await dialog.getByLabel('输出尺寸').selectOption('double')
    await btn('AI 超清', dialog).click()
    await expect(dialog).toContainText('3072 × 2048')
    await btn('分区增强', dialog).click()
    await expect(dialog.getByLabel('面部皮肤超清强度')).toHaveValue('40')
    await dialog.getByLabel('背景超清强度').press('Home')
    await screenshot('05-upscale')
    await btn('预览细节', dialog).click()
    const review = page.getByRole('dialog', { name: '高清细节对比' })
    await expect(review).toBeVisible()
    await expect(review.getByRole('slider', { name: '对比位置' })).toBeHidden()
    await btn('预览选区', review).click()
    await expect(review.getByRole('slider', { name: '对比位置' })).toBeVisible()
    const sample = await review
      .locator('canvas[aria-label="AI 超清"]')
      .evaluate((c) => c.toDataURL('image/png'))
    const preview = PNG.sync.read(Buffer.from(sample.split(',')[1], 'base64'))
    await screenshot('06-preview')
    await btn('完成', review).click()
    await expect(review).toBeHidden()
    const start = Date.now()
    await btn('导出 1 张', dialog).click()
    await expect(btn('完成', dialog)).toBeVisible({ timeout: 180000 })
    stats.upscaleMs = Date.now() - start
    await btn('完成', dialog).click()
    const large = (await readdir(output)).find((x) => x !== 'portrait.png')
    const file = PNG.sync.read(await readFile(join(output, large)))
    assert.equal(file.width, 3072)
    assert.equal(file.height, 2048)
    const offsetX = (file.width - preview.width) / 2,
      offsetY = (file.height - preview.height) / 2
    let largest = 0,
      changed = 0
    for (let y = 0; y < preview.height; y++)
      for (let x = 0; x < preview.width; x++)
        for (let c = 0; c < 4; c++) {
          const gap = Math.abs(
            file.data[((y + offsetY) * file.width + x + offsetX) * 4 + c] -
              preview.data[(y * preview.width + x) * 4 + c],
          )
          largest = Math.max(gap, largest)
          if (gap) changed++
        }
    stats.preview = { largest, changed, pixels: preview.width * preview.height }
    console.log('分区超清预览与整图', stats.preview)
    assert.ok(largest <= 2, '局部预览应与分区超清成片匹配')
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
    await writeFile(join(work, 'report.json'), JSON.stringify(stats, null, 2))
    console.log(
      stats.hardware.split('\n').filter((s) => s.includes(' ms')),
      stats.upscaleMs,
    )
  },
)
// Remove only the temporary test cache from the active path. Reopening an
// edited image must use its cached corrections with zero models installed.
await rename(join(ctx.profile, 'models'), join(ctx.profile, 'offline-models'))
await session(ctx, async ({ page, panel, digest }) => {
  await expect.poll(digest).toBe(saved)
  await panel('人像')
  await expect(page.locator('.pt-status')).toContainText('已保存')
  console.log('人像、匀肤、选区、换底、LUT、超清与离线恢复通过')
})
