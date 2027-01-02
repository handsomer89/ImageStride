// End-to-end export in a disposable catalog. Only synthetic pixels leave the app.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('export-presets')
const folder = join(ctx.work, '成片')
await mkdir(folder)
const inputs = ['同名.png', '同名.jpg', '云.png', '雨.png', '雪.png', '透明.png']
const originals = []
for (const [index, file] of inputs.entries()) {
  const image = new PNG({ width: 256, height: 128 })
  for (let i = 0; i < image.data.length; i += 4) {
    const alpha = file === '透明.png' ? ((i / 4) % 256 < 128 ? 0 : 128) : 255
    image.data.set([index * 30, 140, 255, alpha], i)
  }
  // The importer sniffs content, including a PNG carrying a .jpg extension.
  originals.push(PNG.sync.write(image))
  await writeFile(join(ctx.work, file), originals[index])
}
const sentinel = join(folder, '礼_宴_0042.jpg')
await writeFile(sentinel, '保留已有成片', { flag: 'wx' })
const preset = '婚礼交付'
const key = 'imagestride.export.v1'

async function open({ page, btn }) {
  await page.locator('.export-action').click()
  const dial = page.getByRole('dialog', { name: '导出照片' })
  await expect(dial).toBeVisible()
  await expect(btn('选择文件夹', dial)).toBeVisible()
  await expect(dial.locator('.ex-primary')).toBeDisabled()
  const plan = dial.getByLabel('导出方案', { exact: true })
  const edge = dial.getByLabel('长边像素')
  const list = dial.getByRole('group', { name: '批量命名预览' })
  const click = (label) => btn(label, dial).click()
  return { dial, plan, edge, list, click }
}
async function checkLayout(dial) {
  const fits = await dial.evaluate((el) => {
    const rect = el.getBoundingClientRect()
    return (
      rect.top >= 0 &&
      rect.bottom <= innerHeight + 1 &&
      [el, ...el.querySelectorAll('.ex-body,.ex-plan,.ex-controls')].every(
        (n) => n.scrollWidth <= n.clientWidth + 1,
      )
    )
  })
  assert.ok(fits, '导出面板或底部按钮被遮挡')
}

await session(ctx, async (args) => {
  const { page, btn, choose, screenshot } = args
  await choose(inputs.map((name) => join(ctx.work, name)))
  await page.keyboard.press('Control+o')
  for (const name of inputs) await expect(btn(name)).toBeVisible()
  await btn(inputs[0]).click()
  for (const name of inputs.slice(1, -1)) await btn(name).click({ modifiers: ['Control'] })

  const { dial, plan, edge, list, click } = await open(args)
  await expect(btn('沿用上次', dial)).toHaveCount(0)
  await expect(list).toContainText('1 张同名已编号')
  await expect(list).toContainText('同名_精修_2.jpg')
  await plan.selectOption({ label: '快速预览 · 长边 1600 px' })
  await expect(edge).toHaveValue('1600')
  await expect(dial.getByRole('slider', { name: '图片质量' })).toHaveValue('85')
  await expect(list).toContainText('同名_预览_2.jpg')
  await choose([folder])
  await click('选择文件夹')
  await edge.fill('0')
  await expect(btn('保存方案', dial)).toBeDisabled()
  await expect(btn('导出 5 张', dial)).toBeDisabled()
  await edge.fill('128')
  await dial.getByLabel('文件命名').selectOption('base')
  await dial.getByRole('textbox').fill('礼/宴')
  const first = dial.getByLabel('起始序号')
  await first.fill('0')
  await expect(btn('导出 5 张', dial)).toBeDisabled()
  await first.fill('42')
  await dial.getByLabel('序号位数').selectOption('4')
  await expect(list).toContainText('礼_宴_0042.jpg')
  await click('下一组文件名')
  await expect(dial.locator('.ex-filename')).toHaveText('礼_宴_0046.jpg')
  await click('上一组文件名')
  await click('保存方案')
  await page.keyboard.press('Escape')
  await expect(plan).toBeVisible()
  await click('保存方案')
  await dial.getByLabel('方案名称').fill(preset)
  await click('确认保存')
  await expect(plan).toHaveValue(preset)
  await page.setViewportSize({ width: 1024, height: 668 })
  await checkLayout(dial)
  await screenshot('batch-names')
  await click('导出 5 张')
  await expect(btn('完成', dial)).toBeVisible()
  await expect(dial.locator('.ex-filename')).toHaveText('礼_宴_0042_2.jpg')
  await expect(list).toContainText('1 张同名已编号')
  await click('完成')
  assert.equal(await readFile(sentinel, 'utf8'), '保留已有成片')
  assert.equal((await readdir(folder)).length, 6)
  const jpeg = await readFile(join(folder, '礼_宴_0042_2.jpg'))
  assert.equal(jpeg.readUInt16BE(0), 0xffd8)
  assert.deepEqual(
    await page.evaluate(async (bytes) => {
      const bitmap = await createImageBitmap(new Blob([bytes]))
      return [bitmap.width, bitmap.height]
    }, new Uint8Array(jpeg)),
    [128, 64],
  )
  const raw = await page.evaluate((name) => localStorage.getItem(name), key)
  assert.ok(raw && !raw.includes('成片') && !raw.includes('同名.png') && !raw.includes('folder'))
  assert.equal(JSON.parse(raw).last.naming.start, 42)

  // Closing a dialog with different settings must not replace the successful job.
  await open(args)
  await click('PNG')
  await click('取消')
})

await session(ctx, async (args) => {
  const { page, btn, choose, screenshot } = args
  await btn(inputs[0]).click()
  await btn(inputs[1]).click({ modifiers: ['Control'] })
  const { dial, plan, edge, list, click } = await open(args)
  await expect(dial.getByLabel('输出尺寸')).toHaveValue('full')
  await click('沿用上次')
  await expect(edge).toHaveValue('128')
  await expect(list).toContainText('礼_宴_0043.jpg')
  await expect(btn('导出 2 张', dial)).toBeDisabled()
  await plan.selectOption({ label: '无损原尺寸 · PNG' })
  await expect(list).toContainText('同名_精修_2.png')
  await plan.selectOption({ label: preset })
  await expect(list).toContainText('礼_宴_0042.jpg')
  await click('保存方案')
  await expect(dial.getByLabel('方案名称')).toHaveValue(preset)
  await expect(btn('替换同名方案', dial)).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(btn('替换同名方案', dial)).toBeVisible()
  await click('替换同名方案')
  await expect(plan.getByRole('option', { name: preset })).toHaveCount(1)
  await click('取消')

  await btn(inputs[0]).click()
  await btn(inputs.at(-1)).click({ modifiers: ['Control'] })
  await open(args)
  await plan.selectOption({ label: preset })
  await expect(btn('JPEG', dial)).toHaveAttribute('aria-pressed', 'true')
  await click('PNG')
  await expect(btn('PNG', dial)).toHaveAttribute('aria-pressed', 'true')
  await expect(list).toContainText('礼_宴_0042.png')
  await choose([folder])
  await click('选择文件夹')
  await checkLayout(dial)
  await screenshot('presets-alpha')
  await click('导出 2 张')
  await click('完成')
  const pngs = await Promise.all(
    ['礼_宴_0042.png', '礼_宴_0043.png'].map(async (name) =>
      PNG.sync.read(await readFile(join(folder, name))),
    ),
  )
  assert.ok(pngs.every((image) => image.width === 128 && image.height === 64))
  assert.ok(pngs.some(image => image.data[0] === 255 && image.data[4 * 100] >= 201))
  assert.ok(pngs.every(image => image.data.every((v, i) => i % 4 !== 3 || v === 255)))

  await open(args)
  await plan.selectOption({ label: preset })
  await click('删除导出方案')
  await click('确认删除')
  await expect(plan.getByRole('option', { name: preset })).toHaveCount(0)
  await click('取消')

  // A removed model must not silently turn a saved enhancement into a resize.
  await page.evaluate((key) => {
    const library = JSON.parse(localStorage.getItem(key))
    library.presets.push({
      name: '分区超清',
      settings: {
        ...library.last,
        size: 'detail',
        strength: 50,
        regions: { face: 40, body: 70, background: 30 },
      },
    })
    localStorage.setItem(key, JSON.stringify(library))
  }, key)
  await open(args)
  await plan.selectOption('分区超清')
  await expect(dial.getByRole('alert')).toContainText('模型中心')
  await expect(dial.getByLabel('输出尺寸')).toHaveValue('full')
  await click('删除「分区超清」')
  await click('确认删除')
  await expect(plan.getByRole('option', { name: '分区超清' })).toHaveCount(0)
  await click('取消')

  // The first image already has a 2× setting. Check mixed selection, a
  // delivery-size override, then verify both files are exactly 2×, never 4×.
  await btn(inputs[0]).click()
  await args.panel('调色')
  await args.openDevelop('超清放大')
  await btn('经典放大').click()
  await expect(btn('经典放大')).toHaveAttribute('aria-pressed', 'true')
  await btn(inputs[2]).click({ modifiers: ['Control'] })
  await open(args)
  const size = dial.getByLabel('输出尺寸')
  const dimensions = dial.locator('.ex-preview > span')
  await expect(size).toHaveValue('saved')
  await expect(size.locator('option:checked')).toContainText('1 张放大 2 倍')
  const firstName = await dial.locator('.ex-image').getAttribute('aria-label')
  await expect(dimensions).toHaveText(firstName === inputs[0] ? '512 × 256 px' : '256 × 128 px')
  await click('下一张')
  await expect(dimensions).toHaveText(firstName === inputs[0] ? '256 × 128 px' : '512 × 256 px')
  await size.selectOption('full')
  await expect(dimensions).toHaveText('256 × 128 px')
  await size.selectOption('edge')
  await edge.fill('96')
  await expect(dimensions).toHaveText('96 × 48 px')
  await size.selectOption('double')
  await expect(btn('经典放大', dial)).toHaveAttribute('aria-pressed', 'true')
  await expect(btn('安装 AI 超清', dial)).toBeVisible()
  await expect(dimensions).toHaveText('512 × 256 px')
  await click('上一张')
  await expect(dimensions).toHaveText('512 × 256 px')
  await click('PNG')
  await choose([folder])
  await click('选择文件夹')
  await click('预览本张')
  await expect(dial.locator('.ex-proof')).toContainText('预览')
  await expect(dimensions).toHaveText('512 × 256 px')
  await checkLayout(dial)
  await screenshot('double-size')
  await click('导出 2 张')
  await click('完成')
  for (const file of ['同名_精修.png', '云_精修.png']) {
    const result = PNG.sync.read(await readFile(join(folder, file)))
    assert.deepEqual([result.width, result.height], [512, 256])
  }
  await open(args)
  await expect(size).toHaveValue('saved')
  await click('沿用上次')
  await expect(size).toHaveValue('double')
  await expect(btn('经典放大', dial)).toHaveAttribute('aria-pressed', 'true')
  await click('取消')
  for (const [index, name] of inputs.entries())
    assert.ok(originals[index].equals(await readFile(join(ctx.work, name))))
  console.log('导出方案、上次参数、命名预览、重名防护、目录选择、透明 PNG 与逐张/整批 2 倍放大通过')
})
