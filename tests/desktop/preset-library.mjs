// Run against an isolated profile with just the bundled sample pictures.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('preset-library')
const photoPreset = '喜宴正红'
const mixed = '喜宴正红＋人像精修'
const renamed = '喜宴轻修'
const folder = '婚礼客片'
const suite = '影棚'
await session(ctx, async ({ app, page, panel, btn, work, numeric, digest, screenshot }) => {
  const dialog = page.locator('.lb-dialog')
  const book = page.locator('.lb-book')
  const search = book.getByLabel('搜索预设')
  const kind = book.getByLabel('预设类型')
  const picker = book.getByLabel('选择 XMP 或 ISLOOK 预设')
  const click = async (txt) => btn(txt, book).click()
  const popup = book.locator('.lb-popover')
  const fromMenu = async (menu, action) => {
    await click(menu)
    await btn(action, popup).click()
    await expect(popup).toHaveCount(0)
  }
  const share = (action) => fromMenu('分享预设', action)
  const inside = async (txt) => btn(txt, dialog).click()
  const leave = async () => page.mouse.move(0, 0)
  const tile = book.locator('.look-grid button')
  const checkFit = async () => {
    const spill = await book.evaluate((el) =>
      [el, el.querySelector('.lb-scroll'), ...el.querySelectorAll('.lb-tools,.lb-apply')].map(
        (n) => n.scrollWidth - n.clientWidth,
      ),
    )
    assert.ok(
      spill.every((x) => x <= 1),
      'Horizontal overflow: ' + spill,
    )
  }
  const exported = async (action, file) => {
    const target = join(work, file)
    await app.evaluate(({ session }, target) => {
      session.defaultSession.once('will-download', (_e, item) => item.setSavePath(target))
    }, target)
    await action()
    await expect
      .poll(async () =>
        readFile(target, 'utf8')
          .then((s) => s.length)
          .catch(() => 0),
      )
      .toBeGreaterThan(20)
    const content = await readFile(target, 'utf8')
    return file.endsWith('.xmp') ? content : JSON.parse(content)
  }
  const raw = await digest()
  await panel('预设')
  await expect(btn('推荐', book)).toHaveAttribute('aria-pressed', 'true')
  await expect(book.locator('.lb-group')).toHaveCount(16)
  await expect(tile).toHaveCount(12)
  for (const name of ['一键出片', '婚礼跟拍'])
    await expect(book.getByRole('region', { name, exact: true }).locator('.look-grid button')).toHaveCount(6)
  await expect
    .poll(() =>
      book
        .locator('.lb-cell canvas')
        .first()
        .evaluate((c) => c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some(Boolean)),
    )
    .toBe(true)
  await checkFit()
  await screenshot('recommended')
  await click('红幕双人精修')
  await click('查看预设效果')
  const checklist = dialog.getByRole('group', { name: '选择应用的效果' })
  for (const effect of [
    '基础调色',
    '调色细节',
    '皮肤调整',
    '五官',
    '身形',
    '衣物',
    '液化保护',
    '光影',
    '智能选区',
  ])
    await expect(checklist.getByRole('checkbox', { name: effect, exact: true })).toBeChecked()
  await screenshot('whole-preset')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  const full = (await exported(() => share('导出预设'), 'portrait.islook')).preset
  assert.ok(full.values.exposure && full.softExposure && full.develop.colorNoise)
  assert.ok(full.portrait.skinBalance && full.portrait.slimFace && full.portrait.shoulderLift)
  assert.ok(full.garment.wrinkles && full.guard.enabled && full.repair.protect)
  assert.ok(full.semantic.some((layer) => layer.bits === 2))
  assert.doesNotMatch(JSON.stringify(full), /landmarks|payload|patches|custom|freeze|libraryId/)
  const scopes = book.getByRole('group', { name: '快速筛选预设' })
  await expect(btn('全部', scopes)).toHaveAttribute('aria-pressed', 'true')
  for (const [scope, match, exclude] of [
    ['全效果', '暖灯婚宴精修', '飞羽留纹'],
    ['五官', '自然脸型', '站姿修长'],
    ['身形', '肩颈舒展', '自然脸型'],
    ['衣物', '衣物去皱', '站姿修长'],
  ]) {
    await btn(scope, scopes).click()
    await expect(btn(scope, scopes)).toHaveAttribute('aria-pressed', 'true')
    await expect(btn('红幕双人精修', book)).toBeVisible()
    await expect(btn(match, book)).toBeVisible()
    await expect(btn(exclude, book)).toHaveCount(0)
  }
  await btn('全部', scopes).click()
  await search.fill('自然生态')
  await expect(tile).toHaveCount(4)
  await expect(btn('飞羽留纹', book)).toBeVisible()
  await search.fill('五官 体态 衣物 降噪')
  await expect(btn('红幕双人精修', book)).toBeVisible()
  await expect(btn('合照自然精修', book)).toHaveCount(0)
  await search.clear()
  await leave()
  await expect.poll(digest).toBe(raw)
  await expect(btn('导入预设', book)).toBeVisible()
  await expect(btn('导出预设', book)).toHaveCount(0)
  await expect(btn('新建分类', book)).toHaveCount(0)
  await expect(kind).toHaveCount(0)
  await click('分享预设')
  await expect(btn('导出预设', popup)).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(popup).toHaveCount(0)
  await expect(book).toBeVisible()
  await click('分享预设')
  await book.locator('.panel-title strong').click()
  await expect(popup).toHaveCount(0)
  // Pointerdown on a menu command must not dismiss it before the click.
  await fromMenu('更多导入方式', '口令导入')
  await expect(btn('口令导入', dialog)).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(book).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(book).toHaveCount(0)
  const quick = btn('预设', page.locator('.tools'))
  await quick.click()
  await expect(quick).toHaveAttribute('aria-expanded', 'true')
  await click('关闭预设')
  await expect(quick).toHaveAttribute('aria-expanded', 'false')
  await panel('预设')
  await click('暖灯纪实')
  await leave()
  await expect.poll(digest).toBe(raw)
  await expect(btn('应用「暖灯纪实」', book)).toBeVisible()
  await btn(photoPreset, book).hover()
  await expect.poll(digest).not.toBe(raw)
  await leave()
  await expect.poll(digest).toBe(raw)
  await click('收藏「' + photoPreset + '」')
  await click('收藏')
  await expect(tile).toHaveCount(1)
  const single = await exported(() => share('导出预设'), 'one.islook')
  assert.equal(single.preset.name, photoPreset)
  await share('导出 XMP')
  await expect(dialog).toContainText('HSL')
  const xmp = await exported(() => inside('保存 XMP'), 'color-check.xmp')
  assert.match(xmp, /crs:Exposure2012="0.28"/)
  assert.doesNotMatch(xmp, /RawFileName|landmarks|libraryId/)
  await click('推荐')
  await btn('婚礼跟拍', book).click({ button: 'right' })
  await expect(dialog).toContainText('已选 6 款')
  await inside('批量口令')
  await expect(dialog.getByLabel('ImageStride 口令')).toHaveValue(/^IS1\./)
  await inside('完成')
  await btn(photoPreset, book).click({ button: 'right' })
  await inside('分享预设')
  await expect(dialog.getByLabel('ImageStride 口令')).toHaveValue(/^IS1\./)
  await inside('完成')
  await search.fill('婚礼 高感')
  await expect(tile).toHaveCount(1)
  await expect(tile).toHaveText('高感夜宴')
  await expect(book.locator('.lb-dependency')).toHaveCount(0)
  await search.fill('近景精修')
  const models = page.locator('.model-center')
  await expect(book.locator('.lb-dependency')).toContainText('补装 3 款模型')
  await book.locator('.lb-dependency').click()
  await expect(models.locator('[data-model] input:checked')).toHaveCount(3)
  for (const id of ['face', 'abpn', 'smooth'])
    await expect(models.locator('[data-model="' + id + '"] input')).toBeChecked()
  await btn('关闭', models).click()
  await expect.poll(digest).toBe(raw)
  await search.fill('不存在的预设')
  await click('清空筛选')
  // 0.7 opens on a whole portrait recipe. Explicitly pick the prior colour
  // component when testing the 0.6 split-look interaction.
  await click(photoPreset)
  await click('组合预设')
  await numeric('色彩强度', 63)
  await click('选择组合人像')
  await click('筛选与排序')
  await kind.selectOption('full')
  await page.keyboard.press('Escape')
  await click('人像精修')
  await numeric('人像强度', 45)
  await screenshot('stack')
  await click('保存组合')
  await expect(tile).toHaveCount(1)
  await expect(tile).toHaveText(mixed)
  await share('导出 XMP')
  await expect(dialog).toContainText('人像精修')
  await screenshot('xmp')
  await inside('取消')
  await click('应用「' + mixed + '」')
  await expect.poll(digest).not.toBe(raw)
  await panel('调色')
  await expect(page.getByRole('slider', { name: '曝光', exact: true })).toHaveValue('0.18')
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(raw)
  await panel('预设')
  await click('最近')
  await expect(tile).toHaveCount(1)
  await click('我的')
  await fromMenu('更多导入方式', '新建分类')
  await dialog.getByLabel('分类名称').fill(folder)
  await inside('新建')
  await share('管理预设')
  await dialog.getByLabel('预设名称').fill(renamed)
  await dialog.getByLabel('移动到分类').selectOption(folder)
  await inside('保存')
  await expect(tile).toHaveText(renamed)
  await share('预设口令')
  const area = dialog.getByLabel('ImageStride 口令')
  await expect(area).toHaveValue(/^IS1\./)
  const code = await area.inputValue()
  await inside('口令导入')
  await area.fill(code.slice(0, -1))
  await inside('导入到我的')
  await expect(dialog.getByRole('alert')).toBeVisible()
  await area.fill(code)
  await inside('导入到我的')
  await expect(tile).toHaveCount(2)
  await expect(btn(renamed + ' (2)', book)).toBeVisible()
  await share('导出预设包')
  await inside('全选')
  await screenshot('export-pack')
  const pack = await exported(() => inside('导出 2 款'), 'two.ispack')
  assert.equal(pack.format, 'ImageStridePack')
  assert.equal(pack.entries.length, 2)
  assert.ok(pack.entries.some((e) => e.folder === folder))
  assert.equal(pack.entries[0].preset.values.smooth, 29)
  assert.equal(pack.entries[0].preset.values.even, 23)
  assert.equal(pack.entries[0].preset.values.sharpness, undefined)
  await picker.setInputFiles([
    { name: 'two.ispack', mimeType: 'application/octet-stream', buffer: Buffer.from(JSON.stringify(pack)) },
    { name: 'broken.islook', mimeType: 'application/json', buffer: Buffer.from('{') },
    {
      name: 'color.xmp',
      mimeType: 'application/xml',
      buffer: Buffer.from(
        '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Exposure2012="0.45"/></rdf:RDF>',
      ),
    },
  ])
  await expect(tile).toHaveCount(5)
  await expect(book.locator('.pf-notice')).toContainText('1 个文件导入失败')
  await click('关闭预设提示')
  await expect.poll(digest).toBe(raw)
  await click('筛选与排序')
  await popup.getByLabel('分类内排序').selectOption('name')
  await popup.getByLabel('筛选预设分类').selectOption(folder)
  await page.keyboard.press('Escape')
  await expect(tile).toHaveCount(2)
  await click('移除分类与类型筛选')
  await expect(tile).toHaveCount(5)
  await fromMenu('筛选与排序', '批量移动')
  await dialog.getByLabel('移动到分类').selectOption(folder)
  await dialog.getByLabel('查找待移动预设').fill('color')
  await inside('全选结果')
  await inside('移动 1 款')
  await expect(book.getByRole('region', { name: folder }).locator('.look-grid button')).toHaveCount(3)
  await click('管理分类「' + folder + '」')
  await dialog.getByLabel('分类名称').fill(suite)
  await inside('保存')
  await expect(btn(suite, book)).toBeVisible()
  await click('列表视图')
  await page.setViewportSize({ width: 1024, height: 668 })
  await checkFit()
  await screenshot('compact')
  await click('管理分类「' + suite + '」')
  await inside('删除分类')
  await inside('确认删除')
  await expect(tile).toHaveCount(5)
  await expect(btn(suite, book)).toHaveCount(0)
  await share('管理预设')
  await inside('删除预设')
  await inside('确认删除')
  await expect(tile).toHaveCount(4)
  await click('缩略图视图')
  await expect.poll(digest).toBe(raw)
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
})

await session(ctx, async ({ page, panel, btn, digest }) => {
  const book = page.locator('.lb-book')
  await panel('预设')
  await btn('我的', book).click()
  await expect(book.locator('.look-grid button')).toHaveCount(4)
  await btn('筛选与排序', book).click()
  await expect(book.getByLabel('分类内排序')).toHaveValue('name')
  await page.keyboard.press('Escape')
  await btn('收藏', book).click()
  await expect(btn(photoPreset, book)).toBeVisible()
  const before = await digest()
  await btn(photoPreset, book).dblclick()
  await page.mouse.move(0, 0)
  await expect.poll(digest).not.toBe(before)
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(before)
  await btn('一键应用「' + photoPreset + '」', book).click()
  await expect.poll(digest).not.toBe(before)
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(before)
  await btn('IMG_3022.JPG').click({ modifiers: ['Control'] })
  await expect(btn('仅应用当前照片', book)).toBeVisible()
  await btn('应用到 2 张', book).click()
  await expect(page.locator('.notice')).toContainText('已应用到 2 张')
  await page.keyboard.press('Control+z')
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  console.log('模板预览、组合强度、批量导入、口令、文件与分类管理、撤销及重启通过')
})
