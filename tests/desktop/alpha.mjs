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
          { thumb: p.thumb, layers: p.edit.layers?.length ?? 0 },
        ]),
    )
  })
}
function same(image, expected) {
  assert.deepEqual([image.width, image.height], [expected.width, expected.height])
  assert.ok(image.data.equals(expected.data), 'RGBA 像素发生变化')
}
// Base images lose alpha once, when decoded, while the two watermarks
// below still blend using their original alpha channels.
function flatten(image) {
  const out = Buffer.from(image.data)
  for (let i = 0; i < out.length; i += 4) {
    const a = out[i + 3]
    for (let c = i; c < i + 3; c++) out[c] = Math.round(out[c] * a / 255 + 255 - a)
    out[i + 3] = 255
  }
  return { ...image, data: out }
}
function coverage(target) {
  return target.evaluate((canvas) => {
    const row = canvas.getContext('2d').getImageData(0, 48, 128, 1).data
    return [5, 32, 64, 119].map((x) => row[4 * x + 2])
  })
}
async function open({ page, btn }, png) {
  await page.locator('.export-action').click()
  const dialog = page.getByRole('dialog', { name: '导出照片' })
  await expect(dialog).toBeVisible()
  await expect(btn('JPEG', dialog)).toBeEnabled()
  if (png) await btn('PNG', dialog).click()
  await expect(btn(png ? 'PNG' : 'JPEG', dialog)).toHaveAttribute('aria-pressed', 'true')
  return dialog
}
async function exportSelected(opts, count, png) {
  const { btn, choose } = opts
  const dialog = await open(opts, png)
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
  await expect.poll(() => coverage(canvas)).toEqual([255, 127, 255, 191])
  const photos = await catalog(page)
  for (const name of files) assert.ok(photos[name].thumb.startsWith('data:image/jpeg;base64,'))
  const dialog = await open(opts, true)
  await expect.poll(() => coverage(dialog.locator('.ex-image canvas'))).toEqual([255, 127, 255, 191])
  await btn('预览本张', dialog).click()
  await expect(dialog.locator('.ex-png-thumbnail')).toBeVisible()
  await expect.poll(() => coverage(dialog.locator('.ex-png-thumbnail'))).toEqual([255, 127, 255, 191])
  await screenshot('alpha-export')
  await btn('取消', dialog).click()

  // JPEG remains available even in a mixed selection.
  await btn('opaque.png').click()
  await exportSelected(opts, 1, false)
  const jpg = await readFile(join(output, jpeg))
  assert.equal(jpg.readUInt16BE(0), 0xffd8)
  for (const name of files) if (name !== 'opaque.png') await btn(name).click({ modifiers: ['Control'] })
  await exportSelected(opts, files.length, true)
  for (const name of files) {
    const image = PNG.sync.read(await readFile(join(output, exported(name))))
    assert.equal(image.depth, 16)
    same(image, flatten(PNG.sync.read(inputs[name])))
  }

  // A packaging error must not silently pass by falling back to full reads.
  await choose([join(output, jpeg)])
  const index = await page.evaluate(async () => {
    const app = window.imageStride
    const [entry] = await app.pickSources(false)
    const result = await app.photoIndex(entry.id)
    await app.discard([entry.id])
    return result
  })
  assert.deepEqual([index.width, index.height], [opaque.width, opaque.height])
  assert.match(index.thumb, /^data:image\/jpeg;base64,/)

  // Reimport actual exports, then add two translucent image layers to a virtual copy.
  await choose([join(output, original), join(output, jpeg)])
  await page.keyboard.press('Control+o')
  await expect(btn(jpeg)).toBeVisible()
  await btn(original).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '创建虚拟副本' }).click()
  await expect(page.locator('.isv-meta')).toContainText(copy)
  await opts.panel('图层')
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
    await expect.poll(() => coverage(canvas)).toEqual([255, 127, i === 1 ? 127 : 63, 191])
  }
  await layers.getByTitle('隐藏图层').first().click()
  await expect.poll(() => coverage(canvas)).toEqual([255, 127, 127, 191])
  await opts.panel('调色')
  const saved = await catalog(page)
  assert.equal(saved[copy].layers, 2)
})

await session(ctx, async (opts) => {
  const { page, canvas, btn, savePng } = opts
  await expect(page.locator('.isv-meta')).toContainText(copy)
  async function preview(centerBlue) {
    const expected = [255, 127, centerBlue, 191]
    await expect.poll(() => coverage(canvas)).toEqual(expected)
    // The catalog uses a 340px JPEG. The layer center must still match
    // exactly. Base primaries may move two codes through JPEG compression.
    await expect.poll(async () => {
      const codes = await coverage(btn(copy).locator('canvas'))
      return codes.every((code, i) => Math.abs(code - expected[i]) <= (i === 2 ? 0 : 2))
    }).toBe(true)
  }
  await preview(127)
  await opts.panel('图层')
  await page.locator('.cr-layers').getByTitle('显示图层').click()
  await preview(63)
  await page.keyboard.press('Control+z')
  await preview(127)
  await page.keyboard.press('Control+y')
  await preview(63)
  await opts.panel('调色')
  await expect(canvas).toHaveAttribute('data-color-fit', 'true')
  const shown = await canvas.evaluate((c) => c.toDataURL('image/png').split(',')[1])
  const layered = await savePng(output, 'layered')
  same(layered, PNG.sync.read(Buffer.from(shown, 'base64')))
  assert.equal(layered.data[4 * (48 * 128 + 64) + 2], 63)
  assert.ok(layered.data.every((code, i) => i % 4 !== 3 || code === 255))
  await btn(original).click()
  await expect.poll(() => coverage(canvas)).toEqual([255, 127, 255, 191])
  const dialog = await open(opts, true)
  await btn('取消', dialog).click()
  same(await savePng(output, 'reopened'), flatten(bands))
  await btn(jpeg).click()
  await btn('取消', await open(opts, false)).click()
  for (const name of files) assert.ok((await readFile(join(ctx.work, name))).equals(inputs[name]))
})
console.log('PNG 白底合成、逐像素检查、混合导出、JPEG、缩略图、叠加图层、虚拟副本与重开验证通过')
