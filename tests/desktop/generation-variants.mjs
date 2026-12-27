// Opt-in: exercise the other four workflows with local weights, no downloads.
// The session creates its own catalog. Its input is always the built-in demo.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { session, workspace, expect, root } from './session.mjs'
import { pickTemplate } from './template-picker.mjs'

if (process.env.IMAGESTRIDE_TEST_GENERATION !== '1')
  throw Error('此实机测试需要已有的千问 2.1 Turbo、CUDA 运行环境和 IMAGESTRIDE_TEST_GENERATION=1')
const context = await workspace('variants', ['segment', 'matte'])
const original = PNG.sync.read(await readFile(join(root, 'src/assets/summer.png')))
const allModes = ['background', 'extend', 'fill', 'draw']
const modes = process.argv.length > 3 ? process.argv.slice(3) : allModes
assert.ok(modes.length && modes.every((m) => allModes.includes(m)))
const w = original.width,
  h = original.height
const rect = (img, x, y, other, ox, oy, width, height) => {
  let differences = 0
  for (let i = 0; i < height; i++) {
    let a = ((y + i) * img.width + x) * 4,
      b = ((oy + i) * other.width + ox) * 4
    for (let j = 0; j < width; j++, a += 4, b += 4)
      if (img.data.readUInt32LE(a) !== other.data.readUInt32LE(b)) differences++
  }
  return differences
}
await session(context, async ({ page, btn, digest, screenshot, work }) => {
  const originalDigest = await digest()
  const gw = page.getByRole('dialog', { name: '生成工作流' })
  const click = (name) => btn(name, gw).click()
  const choose = (label) => pickTemplate(gw, label)
  const stage = gw.locator('.gw-frame')
  const telemetry = []
  await btn('AI 生成', page.locator('.tools')).click()
  await expect(btn('开始生成', gw)).toBeVisible()
  const advanced = gw.locator('.gw-advanced')
  await advanced.locator('summary').click()
  for (const mode of modes) {
    await choose({ background: '影棚布景', extend: '延展画面', fill: '局部替换', draw: '生成背景素材' }[mode])
    await gw.getByLabel('生成分辨率').selectOption(mode === 'draw' ? '512' : '768')
    await gw.getByLabel('节省显存').setChecked(mode === 'draw')
    await gw.getByLabel('每次使用随机种子').uncheck()
    await gw.getByLabel('生成种子').fill('42')
    if (mode === 'draw') await gw.getByLabel('画幅比例').selectOption('1:1')
    if (mode === 'extend') await gw.getByLabel('延伸方向').selectOption('left')
    if (mode === 'fill') {
      await expect(stage.locator('.gw-draft')).toBeVisible()
      await gw.getByLabel('画笔直径').press('End')
      const b = await stage.boundingBox()
      await page.mouse.move(b.x + 0.79 * b.width, b.y + 0.74 * b.height)
      await page.mouse.down()
      await page.mouse.move(b.x + 0.82 * b.width, b.y + 0.86 * b.height, { steps: 5 })
      await page.mouse.up()
      await expect(btn('撤销选区笔画', gw)).toBeEnabled()
      await click('完成选区')
    }
    await expect(gw.locator('.gw-engine')).toContainText(/\d+ × \d+/)
    await expect(btn('开始生成', gw)).toBeEnabled()
    await click('开始生成')
    await expect(gw.locator('.gw-job')).toBeVisible()
    await expect(gw.locator('.gw-job')).toBeHidden({ timeout: 300000 })
    const error = await gw.locator('.gw-error').allTextContents()
    assert.deepEqual(error, [])
    await expect(btn('加入项目', gw)).toBeVisible()
    const timing = await gw.locator('.gw-section[data-step=mix] p').first().textContent()
    const url = await stage
      .locator('canvas')
      .last()
      .evaluate((c) => c.toDataURL('image/png'))
    const bytes = Buffer.from(url.split(',')[1], 'base64')
    await writeFile(join(work, mode + '.png'), bytes)
    const out = PNG.sync.read(bytes)
    const item = { mode, timing, size: [out.width, out.height] }
    let transparent = 0
    for (let i = 3; i < out.data.length; i += 4) if (out.data[i] < 250) transparent++
    item.transparent = transparent
    console.log(mode, timing, out.width, out.height, 'transparent', transparent)
    if (mode === 'draw') {
      assert.deepEqual([out.width, out.height], [512, 512])
      assert.ok(new Set(out.data).size > 80)
    } else if (mode === 'extend') {
      assert.deepEqual([out.width, out.height], [Math.round(w * 1.25), h])
      const dx = out.width - w
      item.protected = rect(out, dx, 0, original, 0, 0, w, h)
      assert.equal(item.protected, 0)
      // Observe the gradient at the join relative to the adjacent source edge.
      let joinSum = 0,
        neighbor = 0
      for (let i = 0; i < h; i++) {
        let p = (i * out.width + dx) * 4
        for (let k = 0; k < 3; k++) {
          joinSum += Math.abs(out.data[p + k] - out.data[p + k - 4])
          neighbor += Math.abs(out.data[p + k] - out.data[p + k + 4])
        }
      }
      item.seamDelta = +(joinSum / (3 * h)).toFixed(2)
      item.sourceDelta = +(neighbor / (3 * h)).toFixed(2)
    } else {
      assert.deepEqual([out.width, out.height], [w, h])
      item.changed = rect(out, 0, 0, original, 0, 0, w, h)
      assert.ok(item.changed > 1000)
      // Central face must be intact when the background or a distant flower changes.
      item.protected = rect(out, 790, 330, original, 790, 330, 140, 110)
      assert.equal(item.protected, 0)
      if (mode === 'fill') {
        assert.equal(rect(out, 0, 0, original, 0, 0, 1010, h), 0)
        assert.equal(rect(out, 0, 0, original, 0, 0, w, 620), 0)
      }
    }
    telemetry.push(item)
    await writeFile(join(work, 'observations.json'), JSON.stringify(telemetry, null, 2))
    await screenshot(mode + '-ui')
    assert.equal(await digest(), originalDigest)
  }
  if (modes.join(',') === allModes.join(',')) {
    await expect(gw.locator('.gw-candidates button')).toHaveCount(4)
    await click('结果 2')
    await expect(btn('局部重绘', gw)).toHaveAttribute('aria-pressed', 'true')
    await expect(btn('撤销选区笔画', gw)).toBeEnabled()
    await click('查看选区')
    await click('撤销选区笔画')
    await expect(btn('撤销选区笔画', gw)).toBeDisabled()
    await click('结果 3')
    await expect(gw.getByLabel('延伸方向')).toHaveValue('left')
    await click('结果 1')
    await expect(gw.getByLabel('画幅比例')).toHaveValue('1:1')
  }
  page.once('dialog', (d) => d.accept())
  await click('关闭工作流')
  await expect(gw).toBeHidden()
  assert.equal(await digest(), originalDigest)
  console.log('本机工作流', JSON.stringify(telemetry))
})
