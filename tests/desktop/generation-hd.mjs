// node tests/desktop/generation-hd.mjs - 1024 1280 1536
// Offline synthetic benchmark. Qwen and detail runs are explicit opt-ins.
// Set IMAGESTRIDE_TEST_GENERATION=1, IMAGESTRIDE_HD_MODEL=detail|quick|none.
import assert from 'node:assert/strict'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, workspace, session } from './session.mjs'
import { pickTemplate } from './template-picker.mjs'

const real = process.env.IMAGESTRIDE_TEST_GENERATION === '1'
const model = process.env.IMAGESTRIDE_HD_MODEL || 'detail'
const levels = process.argv.length > 3 ? process.argv.slice(3) : ['1024', '1280', '1536']
assert.ok(['detail', 'quick', 'none'].includes(model))
assert.ok(levels.length && levels.every((level) => ['512', '768', '1024', '1280', '1536'].includes(level)))
const ctx = await workspace('generation-hd', real && model !== 'none' ? [model] : [])
const file = (name) => join(ctx.work, name)
const large = process.env.IMAGESTRIDE_HD_CAMERA === '45'
const asLayer = process.env.IMAGESTRIDE_HD_LAYER === '1'
const picture = new PNG(large ? { width: 8256, height: 5504 } : { width: 4992, height: 3328 })
const brick = [155, 94, 62],
  joint = [181, 161, 139]
for (let y = 0, i = 0; y < picture.height; y++) {
  const row = Math.floor(y / 124),
    v = y % 124
  const shift = (row % 2) * 157
  for (let x = 0; x < picture.width; x++, i += 4) {
    const u = (x + shift) % 314
    const color = u < 7 || v < 7 ? joint : brick
    const relief = u === 9 || v === 9 ? 12 : u === 6 || v === 6 ? -15 : 0
    const grain = (((x & 31) * 19 + (y & 31) * 11 + ((x * y) & 63)) % 19) - 9
    const delta =
      relief +
      grain +
      ((row * 3 + Math.floor((x + shift) / 314) * 7) % 17) -
      8 +
      Math.floor((15 * x) / picture.width)
    for (let k = 0; k < 3; k++) picture.data[i + k] = color[k] + delta
    picture.data[i + 3] = 255
  }
}
const encode = (image) => PNG.sync.write(image, { deflateLevel: 3, deflateStrategy: 0, filterType: 2 })
await writeFile(file('clean.png'), encode(picture))
for (let y = picture.height / 2 - 474; y < picture.height / 2 + 456; y++) {
  const centre = Math.floor(
    picture.width / 2 - 16 + Math.sin(y / 51) * 93 + Math.sin(y / 13) * 22 + Math.sin(y / 3) * 4,
  )
  for (let x = -20; x <= 20; x++) {
    const start = (y * picture.width + centre + x) * 4
    picture.data.set(Math.abs(x) > 13 ? [210, 181, 150, 255] : [43, 35, 34, 255], start)
  }
}
await writeFile(file('wall.png'), encode(picture))
const records = []
function compare(before, after, mask) {
  assert.deepEqual([before.width, before.height], [after.width, after.height])
  let inside = 0,
    outside = 0,
    changed = 0,
    delta = 0
  for (let y = 0, p = 0; y < before.height; y++) {
    const j = Math.floor(((y + 0.5) * mask.height) / before.height) * mask.width
    for (let x = 0; x < before.width; x++, p += 4) {
      const u = j + Math.floor(((x + 0.5) * mask.width) / before.width)
      const active = mask.data[4 * u + 3] > 0
      if (active) inside++
      const diff =
        Math.abs(before.data[p] - after.data[p]) +
        Math.abs(before.data[p + 1] - after.data[p + 1]) +
        Math.abs(before.data[p + 2] - after.data[p + 2])
      if (diff || before.data[p + 3] !== after.data[p + 3]) {
        if (active) {
          changed++
          delta += diff
        } else outside++
      }
    }
  }
  assert.equal(outside, 0)
  assert.ok(inside > 30000 && changed > 500)
  return { inside, changed, outside, meanChange: delta / (3 * inside) }
}

await session(ctx, async ({ page, btn, choose, screenshot, digest, canvas, savePng }) => {
  await choose([file('wall.png')])
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText('wall.png')
  await expect.poll(() => canvas.evaluate((c) => c.width)).toBeGreaterThanOrEqual(2048)
  const initial = await digest()
  await btn('AI 生成', page.locator('.tools')).click()
  const d = page.getByRole('dialog', { name: '生成工作流' })
  const press = (label) => btn(label, d).click()
  const frame = d.locator('.gw-frame')
  const snapshot = async (name, index = -1) => {
    const pixels = await frame
      .locator('canvas')
      .nth(index)
      .evaluate((c) => c.toDataURL('image/png'))
    const bytes = Buffer.from(pixels.split(',')[1], 'base64')
    await writeFile(file(name + '.png'), bytes)
    return PNG.sync.read(bytes)
  }
  const summary = async () => writeFile(file('measurements.json'), JSON.stringify(records, null, 2))
  await pickTemplate(d, '建筑修复')
  await press('套索')
  const bounds = await frame.boundingBox()
  const move = (x, y) =>
    page.mouse.move(bounds.x + bounds.width * x, bounds.y + bounds.height * y, { steps: 4 })
  await move(0.32, 0.32)
  await page.mouse.down()
  await move(0.68, 0.32)
  await move(0.68, 0.68)
  await move(0.32, 0.68)
  await move(0.32, 0.32)
  await page.mouse.up()
  await expect(btn('定位选区', d)).toBeVisible()
  const before = await snapshot('source', 0)
  const mask = await snapshot('mask', 1)
  await press('完成选区')
  await d.locator('.gw-advanced summary').click()
  await press('选择超清算法')
  const models = page.getByRole('dialog', { name: '模型中心' })
  await expect(btn('算法选择', models)).toHaveAttribute('aria-pressed', 'true')
  await expect(models.locator('[data-feature=upscale].is-relevant')).toBeVisible()
  await btn('关闭', models).click()
  await expect(d).toBeVisible()
  if (process.env.IMAGESTRIDE_HD_TEXTURE === '1') await d.getByLabel('超分保留细纹').check()
  await d.getByLabel('每次使用随机种子').uncheck()
  await d.getByLabel('生成种子').fill('42')
  if (process.env.IMAGESTRIDE_HD_COMPACT !== undefined)
    await d.getByLabel('节省显存').setChecked(process.env.IMAGESTRIDE_HD_COMPACT === '1')
  const compact = await d.getByLabel('节省显存').isChecked()
  const select = d.getByLabel('生成分辨率')
  await select.selectOption('auto')
  console.log(
    '自动',
    await select.locator('option:checked').innerText(),
    await d.locator('.gw-sample-info').innerText(),
  )
  const errors = d.locator('.gw-error')
  for (const level of levels) {
    await select.selectOption(level)
    const planned = await d.locator('.gw-sample-info').innerText()
    console.log(level, planned)
    assert.match(planned, /原片取景/)
    if (!real) continue
    const row = { level, planned, compact, seed: 42, preserve: process.env.IMAGESTRIDE_HD_TEXTURE === '1' }
    records.push(row)
    const started = Date.now()
    await press(records.length === 1 ? '开始生成' : '再生成')
    await expect(d.locator('.gw-job')).toBeVisible()
    await expect(d.locator('.gw-job')).toBeHidden({ timeout: 720000 })
    if (await errors.count()) {
      row.error = await errors.first().innerText()
      await summary()
      throw Error(row.error)
    }
    row.elapsedMs = Date.now() - started
    const details = d.locator('.gw-detail')
    row.native = await details.locator('[data-native]').innerText()
    row.target = await details.locator('[data-target]').innerText()
    row.stats = await d.locator('[data-step=mix] p').first().innerText()
    row.input = await details.innerText()
    const native = await snapshot(level + '-preview')
    row.nativeChanges = compare(before, native, mask)
    await screenshot(level + '-native-ui')
    console.log(row)
    await summary()
    if (model === 'none') {
      await expect(btn('原片细节', d)).toBeDisabled()
      await expect(btn('查看超清模型', d)).toBeVisible()
      continue
    }
    await expect(btn('原片细节', d)).toBeEnabled()
    await press('原片细节')
    await expect(d.locator('[data-enhanced],.gw-error').first()).toBeVisible({ timeout: 360000 })
    assert.deepEqual(await errors.allTextContents(), [])
    row.enhanced = await details.locator('[data-enhanced]').innerText()
    row.model = await details.innerText()
    const hd = await snapshot(level + '-hd-preview')
    row.hdChanges = compare(before, hd, mask)
    assert.ok(!hd.data.equals(native.data))
    await press('原生成')
    assert.ok((await snapshot(level + '-reverted')).data.equals(native.data))
    await press('AI 超分')
    await press('细节对比')
    await expect(btn('原像素查看', d)).toBeVisible()
    const raw = await snapshot(level + '-native', 0)
    const enhanced = await snapshot(level + '-enhanced', 1)
    assert.equal(row.native, raw.width + ' × ' + raw.height)
    assert.equal(row.enhanced, enhanced.width + ' × ' + enhanced.height)
    assert.ok(enhanced.width > raw.width && enhanced.height > raw.height)
    await press('原像素查看')
    await screenshot(level + '-100pct')
    await press('看合成结果')
    await expect(btn('原像素查看', d)).toHaveCount(0)
    await summary()
    console.log(level, row.enhanced, row.model, row.hdChanges)
  }
  if (!real) {
    await screenshot('settings')
    await press('关闭工作流')
    assert.equal(await digest(), initial)
    return
  }
  await press(asLayer ? '添加为图层' : '加入项目')
  await expect(d).toBeHidden({ timeout: 180000 })
  if (asLayer) {
    await expect(page.locator('.cr-layers')).toContainText('建筑修复')
    if (large) await expect(page.locator('.cr-master')).toBeVisible()
    await expect(page.locator('.isv-meta')).toContainText('wall.png')
  } else await expect(page.locator('.isv-meta')).not.toContainText('wall.png')
  const final = await savePng(ctx.work, 'full-resolution')
  assert.deepEqual([final.width, final.height], [picture.width, picture.height])
  records.at(-1).final = compare(picture, final, mask)
  await summary()
  console.log('原片尺寸合成', records.at(-1).final)
})
if (asLayer && real) {
  await session(ctx, async ({ page, savePng }) => {
    await expect(page.locator('.isv-meta')).toContainText('wall.png')
    const reopened = await savePng(ctx.work, 'reopened')
    const mask = PNG.sync.read(await readFile(file('mask.png')))
    assert.deepEqual(compare(picture, reopened, mask), records.at(-1).final)
    console.log('贴合图层重开，原尺寸选区逐像素复核通过')
  })
}
