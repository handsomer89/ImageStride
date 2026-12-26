// Synthetic fixtures only. No desktop preferences or user catalog are reused.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'

function fixture(width, height, pixel) {
  const png = new PNG({ width, height })
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) png.data.set(pixel(x, y), 4 * (y * width + x))
  return png
}
const blank = [0, 0, 0, 0]
const blue = [0, 0, 255, 255]
const bands = fixture(128, 96, (x) =>
  x < 24 ? blue : x < 40 ? [0, 255, 0, 128] : x < 88 ? blank : [255, 0, 0, 64],
)
const opaque = fixture(356, 120, () => blue)
const single = fixture(1031, 267, (x, y) => (x === 1030 && y === 266 ? [0, 0, 255, 254] : blue))

// No alpha plane, but tRNS marks pure black as transparent before IDAT.
function colourKey() {
  const rgb = fixture(380, 72, (x) => (x < 100 ? [0, 0, 0, 255] : blue))
  const png = PNG.sync.write(rgb, { colorType: 2 })
  const chunk = Buffer.alloc(18)
  chunk.writeUInt32BE(6)
  chunk.write('tRNS', 4)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 14)), 14)
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)])
}

const inputs = {
  'bands.png': PNG.sync.write(bands),
  'opaque.png': PNG.sync.write(opaque),
  'last-pixel.jpg': PNG.sync.write(single), // Renamed PNG. Alpha survives only in the final partial tile.
  'colour-key.png': colourKey(),
  'empty.png': PNG.sync.write(fixture(96, 72, () => blank)),
}
assert.equal(inputs['opaque.png'][25], 6)
assert.equal(PNG.sync.read(inputs['colour-key.png']).data[3], 0)

const ctx = await workspace('alpha')
const output = join(ctx.work, 'out')
await mkdir(output)
const files = Object.keys(inputs)
for (const name of files) await writeFile(join(ctx.work, name), inputs[name])
const original = 'bands_精修.png'
const copy = 'bands_精修_副本.png'
const jpeg = 'opaque_精修.jpg'
const exported = (name) => name.replace(/\.[^.]+$/, '_精修.png')

async function catalog(page) {
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  return page.evaluate(async () => {
    const lib = await window.imageStride.load()
    const project = lib.projects.find((p) => p.id === lib.active)
    return Object.fromEntries(
      project.photos
        .filter((p) => p.sample === undefined)
        .map((p) => [
          p.name,
          { transparent: p.transparent, thumb: p.thumb, layers: p.edit.layers?.length ?? 0 },
        ]),
    )
  })
}
function same(image, expected) {
  assert.deepEqual([image.width, image.height], [expected.width, expected.height])
  assert.ok(image.data.equals(expected.data), 'RGBA 像素发生变化')
}
function coverage(target) {
  return target.evaluate((canvas) => {
    const row = canvas.getContext('2d').getImageData(0, 48, 128, 1).data
    return [5, 32, 64, 119].map((x) => row[4 * x + 3])
  })
}
async function open({ page, btn }, alpha) {
  await page.locator('.export-action').click()
  const dialog = page.getByRole('dialog', { name: '导出照片' })
  await expect(dialog).toBeVisible()
  await expect(btn(alpha ? 'PNG' : 'JPEG', dialog)).toHaveAttribute('aria-pressed', 'true')
  if (alpha) await expect(btn('JPEG', dialog)).toBeDisabled()
  else await expect(btn('JPEG', dialog)).toBeEnabled()
  return dialog
}
async function exportSelected(opts, count, alpha) {
  const { btn, choose } = opts
  const dialog = await open(opts, alpha)
  await choose([output])
  await btn('选择文件夹', dialog).click()
  await btn('导出 ' + count + ' 张', dialog).click()
  await btn('完成', dialog).click()
  await expect(dialog).toBeHidden()
}

await session(ctx, async (opts) => {
  const { page, btn, choose, canvas, screenshot } = opts
  await choose(files.map((name) => join(ctx.work, name)))
  await page.keyboard.press('Control+o')
  for (const name of files) await expect(btn(name)).toBeVisible()
  await btn('bands.png').click()
  await expect.poll(() => coverage(canvas)).toEqual([255, 128, 0, 64])
  const photos = await catalog(page)
  for (const name of files) {
    const alpha = name !== 'opaque.png'
    assert.equal(photos[name].transparent, alpha, name)
    assert.ok(photos[name].thumb.startsWith('data:image/' + (alpha ? 'png' : 'jpeg') + ';base64,'))
  }
  same(PNG.sync.read(Buffer.from(photos['bands.png'].thumb.split(',')[1], 'base64')), bands)
  const dialog = await open(opts, true)
  await expect.poll(() => coverage(dialog.locator('.ex-image canvas'))).toEqual([255, 128, 0, 64])
  await screenshot('alpha-export')
  await btn('取消', dialog).click()

  // The active photo stays opaque. Another selected photo still forces lossless PNG.
  await btn('opaque.png').click()
  await exportSelected(opts, 1, false)
  const jpg = await readFile(join(output, jpeg))
  assert.equal(jpg.readUInt16BE(0), 0xffd8)
  for (const name of files) if (name !== 'opaque.png') await btn(name).click({ modifiers: ['Control'] })
  await exportSelected(opts, files.length, true)
  for (const name of files) {
    const image = PNG.sync.read(await readFile(join(output, exported(name))))
    same(image, PNG.sync.read(inputs[name]))
  }

  // Reimport actual exports, then add two translucent image layers to a virtual copy.
  await choose([join(output, original), join(output, jpeg)])
  await page.keyboard.press('Control+o')
  await expect(btn(jpeg)).toBeVisible()
  await btn(original).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '创建虚拟副本' }).click()
  await expect(page.locator('.isv-meta')).toContainText(copy)
  await btn('创意').click()
  await btn('图层', page.locator('.creative-switch')).click()
  const layers = page.locator('.cr-layers')
  for (const i of [1, 2]) {
    // Distinct payloads. Decoding the bottom layer on restart must not
    // accidentally prime the hidden top layer through the same source URL.
    const buffer = PNG.sync.write(fixture(48, 48, () => (i === 1 ? [255, 0, 0, 128] : [0, 255, 0, 128])))
    await layers.getByLabel('选择图片水印').setInputFiles({
      name: 'overlay-' + i + '.png',
      mimeType: 'image/png',
      buffer,
    })
    await expect(layers.locator('.cr-item')).toHaveCount(i)
    await expect.poll(() => coverage(canvas)).toEqual([255, 128, i === 1 ? 128 : 192, 64])
  }
  await layers.getByTitle('隐藏图层').first().click()
  await expect.poll(() => coverage(canvas)).toEqual([255, 128, 128, 64])
  await btn('精修').click()
  const saved = await catalog(page)
  assert.equal(saved[original].transparent, true)
  assert.equal(saved[copy].transparent, true)
  assert.equal(saved[copy].layers, 2)
  assert.equal(saved[jpeg].transparent, false)
})

await session(ctx, async (opts) => {
  const { page, canvas, btn, savePng } = opts
  await expect(page.locator('.isv-meta')).toContainText(copy)
  async function preview(alpha) {
    const expected = [255, 128, alpha, 64]
    await expect.poll(() => coverage(canvas)).toEqual(expected)
    await expect.poll(() => coverage(btn(copy).locator('canvas'))).toEqual(expected)
  }
  await preview(128)
  await btn('创意').click()
  await page.locator('.cr-layers').getByTitle('显示图层').click()
  await preview(192)
  await page.keyboard.press('Control+z')
  await preview(128)
  await page.keyboard.press('Control+y')
  await preview(192)
  await btn('精修').click()
  const shown = await canvas.evaluate((c) => c.toDataURL('image/png').split(',')[1])
  const layered = await savePng(output, 'layered')
  same(layered, PNG.sync.read(Buffer.from(shown, 'base64')))
  assert.equal(layered.data[4 * (48 * 128 + 64) + 3], 192)
  assert.equal(layered.data[4 * (48 * 128 + 32) + 3], 128)
  assert.equal(layered.data[4 * (5 * 128 + 64) + 3], 0)
  await btn(original).click()
  await expect.poll(() => coverage(canvas)).toEqual([255, 128, 0, 64])
  const dialog = await open(opts, true)
  await btn('取消', dialog).click()
  same(await savePng(output, 'reopened'), bands)
  await btn(jpeg).click()
  await btn('取消', await open(opts, false)).click()
  for (const name of files) assert.ok((await readFile(join(ctx.work, name))).equals(inputs[name]))
})
console.log('透明 PNG、逐像素检查、混合导出、JPEG、缩略图、叠加图层、虚拟副本与重开验证通过')
