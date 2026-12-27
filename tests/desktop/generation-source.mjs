// node tests/desktop/generation-source.mjs -
// No downloaded models. Seed two registered results, a watermark and a hand
// mask in an isolated project, then drive the normal preview and reopen it.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { deflateSync } from 'fflate'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'
import { pickTemplate } from './template-picker.mjs'

const ctx = await workspace('generation-source')
const name = 'generation-source.png'
const original = new PNG({ width: 150, height: 100 })
original.data.fill(Buffer.from([0, 0, 255, 255]))
const bytes = PNG.sync.write(original)
const path = join(ctx.work, name)
await writeFile(path, bytes)

const area = { x: 0.1, y: 0.2, w: 0.8, h: 0.6 }
const red = new PNG({ width: 120, height: 60 }),
  green = new PNG({ width: 120, height: 60 })
red.data.fill(0)
green.data.fill(0)
function rect(image, x, y, w, h, color) {
  for (let j = y; j < y + h; j++)
    for (let i = x; i < x + w; i++) image.data.set(color, 4 * (j * image.width + i))
}
rect(red, 12, 6, 24, 12, [255, 0, 0, 255])
rect(green, 18, 8, 12, 8, [0, 255, 0, 255])
rect(green, 84, 42, 24, 12, [0, 255, 0, 255])
const design = new PNG({ width: 120, height: 60 })
design.data.fill(Buffer.from([255, 0, 255, 255]))
const layer = (name, image, opacity = 1) => ({
  id: name,
  name,
  kind: 'image',
  src: 'data:image/png;base64,' + PNG.sync.write(image).toString('base64'),
  photoFrame: { area, turns: 0, mirrored: false },
  visible: true,
  opacity,
  x: 0.5,
  y: 0.5,
  size: 1,
  rotation: 0,
  blend: 'source-over',
  text: '',
  color: '#ffffff',
  font: 'Arial',
  bold: false,
})
const watermark = layer('独立素材', design)
delete watermark.photoFrame
const layers = [
  layer('底层修复', red),
  layer('第二次修复', green, 0.5),
  { ...layer('隐藏图层', design), visible: false },
  layer('零透明度', design, 0),
  watermark,
]
const packed = (planes, values) => ({
  w: 150,
  h: 100,
  planes,
  payload: Buffer.from(deflateSync(values)).toString('base64'),
})
const mask = new Uint8Array(150 * 100)
for (let y = 22; y < 68; y++) mask.fill(255, y * 150 + 30, y * 150 + 65)
for (let y = 29; y < 35; y++) mask.fill(0, y * 150 + 38, y * 150 + 45)
const garment = { manual: true, map: packed(2, new Uint8Array(30000)), custom: packed(1, mask) }
const saved = (page) => expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
await session(ctx, async ({ page, choose }) => {
  await choose([path])
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText(name)
  await saved(page)
  await page.evaluate(
    async ({ name, area, layers, garment }) => {
      const lib = await window.imageStride.load()
      const project = lib.projects.find((p) => p.id === lib.active)
      const photo = project.photos.find((p) => p.id === project.current)
      if (photo.name !== name || photo.width !== 150 || photo.height !== 100)
        throw Error('只允许使用隔离的合成样片')
      Object.assign(photo.edit, { crop: area, layers, garment })
      await window.imageStride.save(lib)
    },
    { name, area, layers, garment },
  )
})

const pixels = (canvas, flip = false) =>
  canvas.evaluate((c, flip) => {
    const at = (x, y) => {
      const data = c.getContext('2d').getImageData(flip ? y : x, flip ? x : y, 1, 1).data
      return Array.from(data)
    }
    return [at(16, 12), at(24, 12), at(96, 48), at(60, 30)]
  }, flip)
const magenta = [255, 0, 255, 255],
  blue = [0, 0, 255, 255]
const all = (color) => Array.from({ length: 4 }, () => color)
const enter = async ({ page, btn, panel }, clothing) => {
  if (clothing) {
    await panel('衣物')
    await btn('AI 服装换色', page.locator('.garment-panel')).click()
  } else await btn('AI 生成', page.locator('.tools')).click()
  const dialog = page.getByRole('dialog', { name: '生成工作流' })
  await expect(dialog).toBeVisible()
  await expect(dialog.locator('.gw-frame canvas').first()).toBeVisible()
  return dialog
}
const checkLayers = async (d, flip) => {
  const source = d.locator('.gw-frame canvas').first()
  const [a, b, c, e] = await pixels(source, flip)
  assert.deepEqual(a, [255, 0, 0, 255])
  assert.ok(Math.abs(b[0] - 127) <= 2 && Math.abs(b[1] - 128) <= 2 && b[2] === 0, JSON.stringify(b))
  assert.ok(c[0] === 0 && Math.abs(c[1] - 128) <= 2 && Math.abs(c[2] - 127) <= 2, JSON.stringify(c))
  assert.deepEqual(e, blue)
}
const checkClothing = async ({ page, btn, screenshot }, d, flip) => {
  await expect(d.getByLabel('生效区域', { exact: true })).toHaveValue('clothing')
  await expect(d.locator('.gw-clothing-mask')).toContainText('手绘衣物选区')
  await expect(btn('重新识别', d)).toBeDisabled()
  await expect(d.locator('[data-step=region] .gw-hint')).toHaveCount(0)
  const overlay = d.locator('.gw-frame canvas').nth(1)
  await expect.poll(async () => (await pixels(overlay, flip)).map((c) => c[3])).toEqual([128, 0, 0, 0])
  await screenshot(flip ? 'rotated-mirrored-mask' : 'protected-hole')
  await btn('关闭工作流', d).click()
  await expect(d).toBeHidden()
}

await session(ctx, async (opts) => {
  const { canvas, page, btn, screenshot, digest } = opts
  await expect(page.locator('.isv-meta')).toContainText(name)
  await expect.poll(() => pixels(canvas)).toEqual(all(magenta))
  const before = await digest()
  const d = await enter(opts, false)
  await checkLayers(d, false)
  await screenshot('registered-only')
  await pickTemplate(d, '衣物去褶皱')
  await checkClothing(opts, d, false)
  // The direct AI entry must work before matting or installing any models.
  await opts.panel('背景')
  const background = btn('AI 背景', page.locator('.background-panel'))
  await expect(background).toHaveClass(/is-intensive/)
  await background.click()
  await expect(btn('更换背景', d.locator('.gw-modes'))).toHaveAttribute('aria-pressed', 'true')
  await expect(d.locator('.gw-frame canvas').first()).toBeVisible()
  await expect(d.locator('.gw-job')).toHaveCount(0)
  await btn('关闭工作流', d).click()
  await expect(d).toBeHidden()
  assert.equal(await digest(), before)
  await btn('旋转').click()
  await expect.poll(() => canvas.evaluate((c) => [c.width, c.height])).toEqual([60, 120])
  await btn('水平翻转').click()
  await saved(page)
})

await session(ctx, async (opts) => {
  const { canvas, page, btn } = opts
  await expect(page.locator('.isv-meta')).toContainText(name)
  const flow = await enter(opts, true)
  await checkLayers(flow, true)
  await checkClothing(opts, flow, true)
  await opts.panel('图层')
  for (const title of ['独立素材', '第二次修复', '底层修复']) {
    await page.locator('.cr-item').filter({ hasText: title }).getByTitle('隐藏图层').click()
  }
  await expect.poll(() => pixels(canvas, true)).toEqual(all(blue))
  await opts.panel('调色')
  await saved(page)
  await page.evaluate(async (name) => {
    const lib = await window.imageStride.load()
    const project = lib.projects.find((p) => p.id === lib.active)
    const photo = project.photos.find((p) => p.id === project.current)
    if (photo.name !== name || !photo.edit.garment?.custom) throw Error('隔离图库未保留手绘衣物')
    photo.edit.warps = [{ x: 0.45, y: 0.4, dx: 0.05, dy: 0.02, r: 0.15 }]
    await window.imageStride.save(lib)
  }, name)
})
await session(ctx, async (opts) => {
  const { btn, page, screenshot } = opts
  const d = await enter(opts, true)
  await expect(d.locator('.gw-clothing-mask')).toContainText('照片已有形变')
  const alpha = () =>
    d
      .locator('.gw-frame canvas')
      .nth(1)
      .evaluate((c) =>
        c
          .getContext('2d')
          .getImageData(0, 0, c.width, c.height)
          .data.some((v, i) => i % 4 === 3 && v > 32),
      )
  await expect.poll(alpha).toBe(false)
  await expect(d.locator('.gw-actions button.primary').first()).toBeDisabled()
  await screenshot('manual-required')
  await btn('涂抹', d).click()
  const box = await d.locator('.gw-frame').boundingBox()
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect.poll(alpha).toBe(true)
  await btn('撤销选区笔画', d).click()
  await expect.poll(alpha).toBe(false)
  await btn('关闭工作流', d).click()
})
assert.ok(bytes.equals(await readFile(path)))
console.log('生成底图叠加、缓存保护、无模型衣物选区、旋转镜像、重开与形变降级通过')
