// Insert a known matte in a disposable project so we can test a new photo
// background independently of face detection and segmentation confidence.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { deflateSync } from 'fflate'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'
import { writeChart, scanPng } from '../fixtures/resolution-chart.mjs'

const ctx = await workspace('background-original')
const [width, height] = process.argv.includes('--large') ? [8256, 5504] : [3024, 2016]
const base = join(ctx.work, 'board.png')
const target = join(ctx.work, 'stripes.png')
const chart = { width, height, input: 'png' }
await writeChart(base, chart)
const stripes = new PNG({ width, height })
for (let y = 0; y < height; y++) {
  const pair = Buffer.from([255, y % 2 ? 0 : 255, 0, 255, 0, y % 2 ? 0 : 255, 255, 255])
  stripes.data.fill(pair, 4 * y * width, 4 * (y + 1) * width)
}
await writeFile(target, PNG.sync.write(stripes, { deflateLevel: 2, filterType: 0 }))
stripes.data = Buffer.alloc(0)
const alpha = new Uint8Array(32 * 32)
for (let y = 10; y < 22; y++) alpha.fill(255, y * 32 + 10, y * 32 + 22)
const mask = { w: 32, h: 32, planes: 1, payload: Buffer.from(deflateSync(alpha)).toString('base64') }
const ready = (page) => expect(page.getByText('已保存到本机', { exact: true })).toBeAttached()
await session(ctx, async ({ page, choose }) => {
  await choose([base])
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText('board.png')
  await ready(page)
  await page.evaluate(async (matte) => {
    const lib = await window.imageStride.load()
    const project = lib.projects.find((p) => p.id === lib.active)
    const row = project.photos.find((p) => p.id === project.current)
    if (row.name !== 'board.png' || project.id !== 'demo') throw Error('仅合成项目')
    row.edit.background = {
      mode: 'solid',
      color: '#438edb',
      second: '#eaf3ff',
      angle: 0,
      edge: 0,
      softness: 0,
      clean: 0,
      blur: 35,
      quality: 'semantic',
      matte,
    }
    await window.imageStride.save(lib)
  }, mask)
})
async function verify({ page, choose, btn }, name, rotated = false) {
  await choose([ctx.work])
  await page.locator('.export-action').click()
  const dialog = page.getByRole('dialog', { name: '导出照片' })
  await btn('选择文件夹', dialog).click()
  await btn('PNG', dialog).click()
  await dialog.getByLabel('输出尺寸', { exact: true }).selectOption('full')
  await dialog.getByLabel('文件命名').selectOption('base')
  await dialog.getByRole('textbox').fill(name)
  await btn('导出 1 张', dialog).click()
  await expect(btn('完成', dialog)).toBeVisible({ timeout: 150000 })
  await btn('完成', dialog).click()
  const size = rotated ? { width: height, height: width } : chart
  let count = 0,
    wrong = 0
  await scanPng(join(ctx.work, name + '.png'), size, (row, y, n) => {
    if (y === size.height / 2) assert.equal(row[(n * size.width) / 2], 96, '蒙版中心应保留旧图')
    if (y > 96 && y < size.height - 96) return
    for (let x = 0; x < size.width; x += 1) {
      const u = rotated ? y : x
      const v = rotated ? height - 1 - x : y
      const p = x * n
      if (
        row[p] !== 255 * (1 - (u % 2)) ||
        row[p + 1] !== 255 * (1 - (v % 2)) ||
        row[p + 2] !== 255 * (u % 2)
      )
        wrong++
      count++
    }
  })
  console.log(name, size, count, 'mismatches', wrong)
  assert.equal(wrong, 0)
}
await session(ctx, async (opts) => {
  const { page, panel, btn } = opts
  await panel('背景')
  await btn('我的').click()
  await page.getByLabel('导入背景照片').setInputFiles(target)
  await expect(page.getByText('导出时使用原尺寸背景照片。', { exact: false })).toBeVisible({
    timeout: 120000,
  })
  await ready(page)
  const match = await page.evaluate(async () => {
    const lib = await window.imageStride.load()
    const project = lib.projects.find((p) => p.id === lib.active)
    const row = project.photos.find((p) => p.id === project.current)
    const { w, h, master } = row.edit.background.image
    return { w, h, master }
  })
  assert.ok(match.w <= 1600 && match.h <= 1600)
  assert.deepEqual([match.master.width, match.master.height], [width, height])
  await verify(opts, 'preserved')
  await btn('旋转').click()
  await ready(page)
})
await session(ctx, async (opts) => {
  await verify(opts, 'rotated', true)
})
console.log('自定义背景原尺寸、单像素纹理、中心保护、旋转及重开验证通过')
