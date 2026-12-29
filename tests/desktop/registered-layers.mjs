// No weight or CUDA prerequisite. Seed a transparent result on a known crop
// in a fresh catalog, then exercise the editor and real PNG export normally.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { openLibrary } from '../../desktop/library.cjs'
import { blank } from '../../src/core/model.ts'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('registered-layers')
const name = 'scene.png'
const other = 'other.png'
const legacy = 'old-project.png'
const inputs = [name, other, legacy]
const blue = [0, 0, 255, 255]
const background = new PNG({ width: 150, height: 100 })
background.data.fill(Buffer.from(blue))
const bytes = PNG.sync.write(background)
for (const item of inputs) await writeFile(join(ctx.work, item), bytes)
const mark = new PNG({ width: 120, height: 60 })
mark.data.fill(0)
for (let y = 6; y < 18; y++)
  for (let x = 12; x < 36; x++) {
    mark.data.set([255, 0, 0, 255], 4 * (120 * y + x))
    mark.data.set([0, 255, 0, 128], 4 * (120 * (y + 36) + x + 72))
  }

// The layer was generated for [15,20] .. [135,80] on a 150 x 100 photo.
const area = { x: 0.1, y: 0.2, w: 0.8, h: 0.6 }
const layer = {
  id: 'generated-sky',
  name: '天空测试层',
  kind: 'image',
  src: 'data:image/png;base64,' + PNG.sync.write(mark).toString('base64'),
  photoFrame: { area, turns: 0, mirrored: false },
  visible: true,
  opacity: 1,
  x: 0.5,
  y: 0.5,
  size: 1,
  rotation: 0,
  blend: 'source-over',
  text: '',
  color: '#ffffff',
  font: 'Microsoft YaHei',
  bold: false,
}
// A different PNG forces the second project's artwork to perform its own decode.
mark.data.set([255, 255, 255, 255], 0)
const watermark = 'data:image/png;base64,' + PNG.sync.write(mark).toString('base64')
// Seed both projects before launch. The editor migrates the catalog into
// separate documents, and a normal save only updates the active one.
await mkdir(ctx.profile, { recursive: true })
const catalog = openLibrary(join(ctx.profile, 'library.sqlite3'), { rawExtensions: [] })
try {
  const photos = await catalog.scan(inputs.map(item => join(ctx.work, item)))
  for (const photo of photos) {
    const data = await catalog.read(photo.id)
    Object.assign(photo, { width: background.width, height: background.height, edit: blank(),
      thumb: 'data:image/png;base64,' + data.toString('base64'), exported: false })
  }
  const [current, target, old] = photos
  current.edit.layers = [layer]
  current.edit.crop = old.edit.crop = area
  const stamp = { ...layer, id: 'old-watermark', name: '旧水印', src: watermark }
  delete stamp.photoFrame
  old.edit.layers = [
    stamp,
    { ...stamp, name: '受损素材', id: 'damaged', src: 'data:image/png;base64,iVBORw0KGgo=' },
  ]
  await catalog.saveDelta({ deltaV2: true, full: true, packet: {
    active: 'scene', presets: [], presetEdition: 2, projects: [
      { id: 'scene', name: '贴合图层', current: current.id, photos: [current, target] },
      { id: 'old-catalog', name: '旧图层项目', current: old.id, photos: [old] },
    ],
  } })
} finally { await catalog.close() }

const pixel = (png, x, y) =>
  Array.from(png.data.subarray(4 * (y * png.width + x), 4 * (y * png.width + x + 1)))
async function markers(
  opts,
  width,
  height,
  red,
  green,
  targets = [opts.canvas, opts.btn(name).locator('canvas')],
) {
  for (const target of targets) {
    await expect
      .poll(() =>
        target.evaluate(
          (canvas, [red, green]) => {
            const ctx = canvas.getContext('2d')
            const [r, g, b] = ctx.getImageData(red[0], red[1], 1, 1).data
            const [u, v, w] = ctx.getImageData(green[0], green[1], 1, 1).data
            return [
              canvas.width,
              canvas.height,
              r > 240 && g < 15 && b < 15,
              u < 15 && Math.abs(v - 128) < 4 && Math.abs(w - 127) < 4,
            ]
          },
          [red, green],
        ),
      )
      .toEqual([width, height, true, true])
  }
}

await session(ctx, async (opts) => {
  const { btn, page, canvas, savePng, work } = opts
  const key = (k) => page.keyboard.press(k)
  const rotate = () => markers(opts, 100, 100, [68, 14], [32, 86])
  const reflect = () => markers(opts, 100, 100, [32, 14], [68, 86])
  await markers(opts, 120, 60, [24, 12], [96, 48])
  await btn('裁剪').click()
  await btn('重置裁剪').click()
  await key('Enter')
  await markers(opts, 150, 100, [39, 32], [111, 68])
  await btn('裁剪').click()
  await page.getByLabel('裁剪比例', { exact: true }).selectOption('1:1')
  await key('Enter')
  await markers(opts, 100, 100, [14, 32], [86, 68])
  await btn('旋转').click()
  await rotate()
  await btn('水平翻转').click()
  await reflect()
  await key('Control+z')
  await rotate()
  await key('Control+y')
  await reflect()

  await opts.panel('图层')
  const frame = await canvas.boundingBox()
  await page.mouse.move(frame.x + frame.width * 0.32, frame.y + frame.height * 0.14)
  await page.mouse.down()
  await page.mouse.move(frame.x + frame.width * 0.44, frame.y + frame.height * 0.24, { steps: 6 })
  await page.mouse.up()
  await markers(opts, 100, 100, [44, 24], [80, 96])
  const horizontal = page.getByRole('slider', { name: '水平 (%)', exact: true })
  assert.ok(Math.abs(Number(await horizontal.inputValue()) - 70) < 1)
  await page.getByTitle('恢复原图贴合').click()
  await reflect()
  await opts.panel('调色')
  const out = await savePng(join(work, 'out'), 'registered')
  assert.deepEqual([out.width, out.height], [100, 100])
  assert.deepEqual(pixel(out, 32, 14), [255, 0, 0, 255])
  assert.deepEqual(pixel(out, 68, 14), blue)
  assert.deepEqual(pixel(out, 50, 50), blue)
  const translucent = pixel(out, 68, 86)
  assert.ok(
    translucent[0] === 0 && Math.abs(translucent[1] - 128) <= 1 && Math.abs(translucent[2] - 127) <= 1,
  )
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
})

await session(ctx, async (opts) => {
  const { btn, page } = opts
  await markers(opts, 100, 100, [32, 14], [68, 86])
  await btn(other).click({ modifiers: ['Control'] })
  await opts.panel('图层')
  const dialog = page.getByRole('dialog', { name: '批量同步设置' })
  const sync = btn('同步图层', page.locator('.sync-bar'))
  await sync.click()
  await expect(dialog.getByRole('checkbox', { name: '图层', exact: true })).toBeDisabled()
  await expect(btn('同步至 1 张', dialog)).toBeDisabled()
  await btn('取消', dialog).click()
  await btn('添加文字').click()
  await sync.click()
  await expect(dialog.getByRole('checkbox', { name: '图层', exact: true })).toBeChecked()
  await btn('同步至 1 张', dialog).click()
  await expect(dialog).toBeHidden()
  await expect
    .poll(() =>
      page.evaluate(async (name) => {
        const lib = await window.imageStride.load()
        const project = lib.projects.find((p) => p.id === lib.active)
        return project.photos.find((p) => p.name === name).edit.layers?.map((l) => l.kind)
      }, other),
    )
    .toEqual(['text'])
  // The inactive project only serves its unedited thumbnail. Its damaged
  // layer must not block the other project or the cover appearing.
  await opts.panel('调色')
  await page.getByTitle('返回主页', { exact: true }).click()
  const cover = btn('打开项目「旧图层项目」')
  const check = (...targets) => markers(opts, 120, 60, [24, 12], [96, 48], targets)
  const thumb = cover.locator('img')
  await expect(thumb).toHaveJSProperty('naturalWidth', background.width)
  await expect(thumb).toHaveJSProperty('naturalHeight', background.height)
  await cover.click()
  await expect(page.locator('.isv-meta')).toContainText(legacy)
  await check(opts.canvas, btn(legacy).locator('canvas'))
  await page.getByTitle('返回主页', { exact: true }).click()
  await check(cover.locator('canvas'))
  await cover.click()

  const dir = join(ctx.work, 'broken-export')
  await mkdir(dir)
  await opts.choose([dir])
  await page.locator('.export-action').click()
  const win = page.getByRole('dialog', { name: '导出照片' })
  await btn('选择文件夹', win).click()
  await btn('PNG', win).click()
  await check(win.locator('.ex-image canvas'))
  await btn('导出 1 张', win).click()
  await expect(btn('重试失败项', win)).toBeVisible()
  await expect(win.locator('.ex-run-items .failed')).toContainText('无法读取图片图层「受损素材」')
  assert.deepEqual(await readdir(dir), [])
  await btn('结束任务', win).click()
  await expect(win).toBeHidden()

  await opts.panel('图层')
  await page.locator('.cr-item').filter({ hasText: '受损素材' }).getByTitle('隐藏图层').click()
  await opts.panel('调色')
  const restored = await opts.savePng(dir, 'intact')
  assert.deepEqual(pixel(restored, 24, 12), [255, 0, 0, 255])
  for (const item of inputs) assert.ok(bytes.equals(await readFile(join(ctx.work, item))))
})
console.log('透明层贴合、裁剪、旋转翻转、撤销重做、导出、重开、同步隔离、旧项目坏图层和首页封面通过')
