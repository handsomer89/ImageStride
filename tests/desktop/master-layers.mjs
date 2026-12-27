// Native pixel test. A narrow one-pixel pattern cannot survive the preview
// proxy, even if that preview is scaled back to the correct file dimensions.
import assert from 'node:assert/strict'
import { writeFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('layer-master')
const [width, height] = process.argv.includes('--large') ? [8256, 5504] : [3072, 2048]
const file = (name) => join(ctx.work, name + '.png')
const board = file('board')
const sticker = file('detail')
const encode = (image) => PNG.sync.write(image, { deflateLevel: 1, deflateStrategy: 0, filterType: 0 })
const blue = Buffer.from([14, 32, 147, 255])
const badge = Buffer.from([239, 182, 46, 255])
const pixel = (x, y) =>
  x < 12 || y < 12 || x >= width - 12 || y >= height - 12
    ? blue
    : (x ^ y) & 1
      ? badge
      : Buffer.from([31, 85, 63, 255])
async function files() {
  const image = new PNG({ width, height })
  image.data.fill(blue)
  await writeFile(board, encode(image))
  image.data.fill(0)
  for (let y = 12; y < height - 12; y++) {
    const pair = Buffer.concat([pixel(12, y), pixel(13, y)])
    image.data.fill(pair, 4 * (y * width + 12), 4 * ((y + 1) * width - 12))
  }
  await writeFile(sticker, encode(image))
}
await files()
const saved = (page) => expect(page.getByText('已保存到本机', { exact: true })).toBeAttached()
const read = (page) =>
  page.evaluate(async () => {
    const lib = await window.imageStride.load()
    const project = lib.projects.find((p) => p.id === lib.active)
    const photo = project.photos.find((p) => p.id === project.current)
    if (photo.name !== 'board.png') throw Error('仅用于合成标靶')
    const item = photo.edit.layers[0]
    const preview = new Image()
    const small = new Map(lib.editAssetsV1).get(item.src) ?? item.src
    if (!small.startsWith('data:image/png;base64,')) throw Error('缺少图层预览')
    preview.src = small
    await preview.decode()
    return { master: item.master, width: preview.naturalWidth, height: preview.naturalHeight }
  })
function verify(out) {
  assert.deepEqual([out.width, out.height], [width, height])
  let checked = 0
  for (const x0 of [0, Math.floor(width / 2), width - 48])
    for (const y0 of [0, Math.floor(height / 2), height - 48])
      for (let y = y0; y < y0 + 48; y++)
        for (let x = x0; x < x0 + 48; x++) {
          const i = (y * width + x) * 4
          if (!out.data.subarray(i, i + 4).equals(pixel(x, y)))
            throw Error('图层高频或透明度异常 ' + x + ',' + y)
          checked++
        }
  console.log('full resolution probes', width, height, checked)
}
let descriptor
await session(ctx, async ({ page, panel, choose, numeric, savePng, screenshot }) => {
  await choose([board])
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText('board.png')
  await panel('图层')
  await page.getByLabel('选择图片水印').setInputFiles(sticker)
  await expect(page.locator('.cr-master')).toContainText(width + ' × ' + height, { timeout: 120000 })
  await numeric('图宽 (%)', 100)
  await saved(page)
  descriptor = await read(page)
  assert.ok(descriptor.width < width && descriptor.height < height)
  assert.match(descriptor.master.id, /^[a-f0-9]{64}$/)
  assert.deepEqual([descriptor.master.width, descriptor.master.height], [width, height])
  await screenshot('layers')
  await page.getByTitle('删除图层').click()
  await expect(page.locator('.cr-master')).toHaveCount(0)
  await saved(page)
  await page.keyboard.press('Control+z')
  await expect(page.locator('.cr-master')).toHaveCount(1)
  await saved(page)
  assert.deepEqual(await read(page), descriptor)
  await panel('调色')
  await expect(page.locator('.ac-panel')).toBeVisible()
  verify(await savePng(ctx.work, 'first'))
})
await session(ctx, async ({ page, savePng, btn, panel }) => {
  assert.deepEqual(await read(page), descriptor)
  verify(await savePng(ctx.work, 'reopened'))
  assert.ok((await readFile(file('first'))).equals(await readFile(file('reopened'))))
  await panel('图层')
  await expect(page.locator('.cr-master')).toContainText(width + ' × ' + height)
  await panel('历史')
  await expect(page.locator('.log')).toBeVisible()
  await panel('预设')
  await expect(page.locator('.lb-book')).toBeVisible()
  await btn('关闭预设').click()
  await expect(page.locator('.log')).toBeVisible()
  await expect(btn('AI 生成', page.locator('.tools'))).toBeVisible()
  await expect(btn('导出', page.locator('.head-right'))).toBeVisible()
})
console.log('原始格点、透明边缘、撤销恢复、重开、无损导出和图层面板切换通过')
