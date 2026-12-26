// Same input on both paths, no personal photos or live traffic.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { session, workspace, expect, root } from './session.mjs'

const ctx = await workspace('group', ['face', 'yunet', 'abpn', 'smooth'])
const source = PNG.sync.read(await readFile(join(root, 'src/assets/summer.png')))
const grid = join(ctx.work, 'grid.png')
const double = join(ctx.work, 'pair.png')
function blank(width, height) {
  const data = Buffer.alloc(width * height * 4)
  for (let j = 0; j < data.length; j += 4) data.set([144, 154, 156, 255], j)
  return { width, height, data }
}
function portrait(image, x, y, w) {
  const h = Math.round(w * 1.2)
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      if (x + i < 0 || x + i >= image.width || y + j < 0 || y + j >= image.height) continue
      const sx = 570 + Math.floor((640 * (i + 0.5)) / w)
      const sy = 40 + Math.floor((768 * (j + 0.5)) / h)
      const a = (sx + sy * source.width) * 4
      image.data.set(source.data.subarray(a, a + 4), 4 * (x + i + (y + j) * image.width))
    }
}
const many = blank(1600, 1000)
for (const [i, w] of [340, 300, 250, 190, 150, 120, 110, 98, 80, 64, 54, 44, 38, 32, 28, 24].entries())
  portrait(
    many,
    400 * (i % 4) + 200 - Math.round(w / 2),
    Math.floor(i / 4) * 250 + 125 - Math.round(w * 0.6),
    w,
  )
const pair = blank(1280, 768)
for (const x of [0, 640]) portrait(pair, x, 0, 640)
await writeFile(grid, PNG.sync.write(many))
await writeFile(double, PNG.sync.write(pair))
let final
await session(ctx, async ({ page, btn, panel, choose, screenshot, numeric, canvas, digest }) => {
  await choose([grid])
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText('grid.png')
  const center = page.getByRole('dialog', { name: '模型中心' })
  const faces = page.locator('.pt-persons img')
  const status = page.locator('.pt-status')
  const scores = []
  for (const group of [false, true]) {
    await btn('模型中心', page.locator('.head-right')).click()
    await btn('算法选择', center).click()
    await btn(group ? '合照增强' : '基础定位', center).click()
    await btn('关闭', center).click()
    await panel('人像')
    await expect(status).toContainText(/\d+ 张脸|未发现|未检测|未识别/)
    const n = await faces.count()
    scores.push(n)
    console.log(group ? '增强' : '基础', n, await status.innerText())
    await screenshot(group ? 'group' : 'basic')
  }
  assert.ok(scores[1] > scores[0] && scores[1] <= 16)
  await writeFile(join(ctx.work, 'scores.json'), JSON.stringify(scores))
  await choose([double])
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText('pair.png')
  await panel('人像')
  await expect(faces).toHaveCount(2)
  const halves = () =>
    canvas.evaluate((c) => {
      const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height)
      const values = [0, 0]
      for (let i = 0; i < data.length; i++) {
        const side = Number(Math.floor(i / 4) % c.width >= c.width / 2)
        values[side] = (Math.imul(31, values[side]) + data[i]) | 0
      }
      return values
    })
  const baseline = await halves()
  await btn('人物 1').click()
  await btn('AI 匀肤').click()
  await expect(page.getByRole('slider', { name: '匀肤强度' })).toBeVisible()
  const edited = await halves()
  assert.notEqual(edited[0], baseline[0])
  assert.equal(edited[1], baseline[1])
  await expect(btn('人物 1')).toHaveAttribute('title', /已单独调整/)
  await btn('AI 祛瑕').click()
  await expect(btn('与经典对比')).toBeVisible()
  await page.getByLabel('保留深色痣').uncheck()
  await btn('人物 2').click()
  await expect(btn('经典')).toHaveAttribute('aria-pressed', 'true')
  assert.equal((await halves())[1], baseline[1])
  await btn('混合').click()
  await expect(btn('混合')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('保留深色痣')).toBeChecked()
  await numeric('祛痘', 0)
  await numeric('祛斑', 0)
  await btn('AI 祛瑕').click()
  await expect(page.getByRole('slider', { name: '祛痘', exact: true })).toHaveValue('0')
  await btn('人物 1').click()
  await expect(btn('AI 祛瑕')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('保留深色痣')).not.toBeChecked()
  await btn('重新识别').click()
  await expect(page.locator('.blocker')).toBeHidden()
  await expect(page.getByLabel('保留深色痣')).not.toBeChecked()
  await screenshot('individual')
  await btn('还原为所有人').click()
  await expect(btn('经典')).toHaveAttribute('aria-pressed', 'true')
  assert.deepEqual(await halves(), baseline)
  await page.keyboard.press('Control+z')
  assert.notEqual((await halves())[0], baseline[0])
  final = await digest()
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
})
await session(ctx, async ({ digest }) => assert.equal(await digest(), final))
console.log('已复核合照定位、单人祛瑕和匀肤的独立性、重新识别、撤销与重启')
