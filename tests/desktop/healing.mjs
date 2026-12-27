// Run against a packaged editor. Only bundled and synthetic fixtures in a fresh catalog.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PNG } from 'pngjs'
import { session, workspace, expect } from './session.mjs'
import { report } from './effect-report.mjs'

const digestPng = (png) => png.data.reduce((s, v) => (Math.imul(31, s) + v) | 0, 3)
function tools({ page, btn }) {
  const dialog = page.getByRole('dialog', { name: '手动精修' })
  const canvas = dialog.locator('canvas[aria-label="修复预览"]')
  const action = (name) => btn(name, dialog)
  const hash = () =>
    canvas.evaluate((c) =>
      c
        .getContext('2d')
        .getImageData(0, 0, c.width, c.height)
        .data.reduce((s, v) => (Math.imul(31, s) + v) | 0, 3),
    )
  const point = async (x, y) => {
    const b = await canvas.boundingBox()
    return [b.x + b.width * x, b.y + b.height * y]
  }
  async function origin(x, y) {
    await page.keyboard.down('Alt')
    try {
      await page.mouse.click(...(await point(x, y)))
    } finally {
      await page.keyboard.up('Alt')
    }
  }
  async function paint(x, y, x2, y2) {
    await page.mouse.move(...(await point(x, y)))
    await page.mouse.down()
    await page.mouse.move(...(await point(x2, y2)), { steps: 10 })
    await page.mouse.up()
  }
  async function open(name) {
    await btn(name).click()
    await expect(dialog).toBeVisible()
    await expect(action(name)).toHaveAttribute('aria-pressed', 'true')
    await expect(canvas).toBeVisible()
    await expect(action('应用')).toBeDisabled()
  }
  async function slider(label, width) {
    const field = dialog.getByLabel(label + '数值', { exact: true })
    await field.fill(String(width))
    await field.press('Enter')
    await expect(dialog.getByRole('slider', { name: label })).toHaveValue(String(width))
  }
  async function apply() {
    await expect(action('应用')).toBeEnabled()
    const shown = await hash()
    await action('应用').click()
    await expect(dialog).toBeHidden()
    return shown
  }
  return {
    dialog,
    canvas,
    action,
    hash,
    point,
    origin,
    paint,
    open,
    slider,
    brush: (n) => slider('画笔大小', n),
    apply,
  }
}

export async function exerciseHealing({ page, screenshot, digest, btn }) {
  const { dialog, canvas, action, hash, point, origin, paint, open, brush } = tools({ page, btn })
  const original = await digest()
  await open('仿制图章')
  await expect.poll(hash).toBe(original)
  await brush(84)
  await origin(0.793, 0.845)
  await paint(0.85, 0.88, 0.85, 0.94)
  await expect.poll(hash).not.toBe(original)
  const clone = await hash()
  await page.keyboard.down('Space')
  await expect.poll(hash).toBe(original)
  await page.keyboard.up('Space')
  await expect.poll(hash).toBe(clone)
  await paint(0.793, 0.845, 0.74, 0.8)
  await expect.poll(hash).not.toBe(clone)
  await page.keyboard.press('Control+z')
  await expect.poll(hash).toBe(clone)
  await action('撤销').click()
  await expect.poll(hash).toBe(original)
  await action('重做').click()
  await expect.poll(hash).toBe(clone)
  await action('100%').click()
  await action('放大').click()
  await btn('抓手', dialog).click()
  await paint(0.51, 0.48, 0.48, 0.42)
  await btn('抓手', dialog).click()
  await action('适应').click()
  await expect.poll(hash).toBe(clone)
  await screenshot('stamp')
  await action('取消').click()
  await expect(dialog).toBeHidden()
  await expect.poll(digest).toBe(original)
  await open('修补')
  await action('圈选').click()
  await page.mouse.move(...(await point(0.77, 0.82)))
  await page.mouse.down()
  for (const [x, y] of [
    [0.82, 0.82],
    [0.82, 0.87],
    [0.77, 0.87],
    [0.77, 0.82],
  ])
    await page.mouse.move(...(await point(x, y)), { steps: 8 })
  await page.mouse.up()
  await expect.poll(hash).not.toBe(original)
  const lasso = await hash()
  await paint(0.79, 0.85, 0.88, 0.81)
  await expect.poll(hash).not.toBe(lasso)
  await screenshot('lasso')
  await page.keyboard.press('Control+z')
  await expect.poll(hash).toBe(lasso)
  await page.keyboard.press('Control+z')
  await expect.poll(hash).toBe(original)
  await action('画笔').click()
  await brush(92)
  await action('选取样本').click()
  await page.mouse.click(...(await point(0.86, 0.84)))
  await paint(0.787, 0.841, 0.8, 0.851)
  await expect.poll(hash).not.toBe(original)
  const patched = await hash()
  await action('重选上笔样本').click()
  await page.mouse.click(...(await point(0.74, 0.78)))
  await expect.poll(hash).not.toBe(patched)
  await page.keyboard.press('Control+z')
  await expect.poll(hash).toBe(patched)
  await screenshot('patch')
  await action('应用').click()
  await expect(dialog).toBeHidden()
  await expect.poll(digest).toBe(patched)
  await open('智能消除')
  await expect.poll(hash).toBe(patched)
  await paint(0.9, 0.71, 0.9, 0.726)
  await expect.poll(hash).not.toBe(patched)
  await action('换一处').click()
  await screenshot('remove')
  const changed = await hash()
  await action('移除上一笔').click()
  await expect.poll(hash).toBe(patched)
  await page.keyboard.press('Control+z')
  await expect.poll(hash).toBe(changed)
  await action('清空笔画').click()
  await expect.poll(hash).toBe(original)
  await page.keyboard.press('Control+z')
  await expect.poll(hash).toBe(changed)
  await page.setViewportSize({ width: 960, height: 620 })
  await expect(action('应用')).toBeInViewport({ ratio: 1 })
  await expect(canvas).toBeInViewport({ ratio: 0.98 })
  await screenshot('compact')
  await action('应用').click()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect.poll(digest).toBe(changed)
  await open('仿制图章')
  await expect.poll(hash).toBe(changed)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  return { original, patched, changed }
}

async function compareTools(opts) {
  const { page, digest, work, savePng } = opts
  const { open, brush, origin, point, slider, apply } = tools(opts)
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  const demo = await page.evaluate(async () => {
    const library = await window.imageStride.load()
    const project = library?.projects.find((p) => p.id === library.active)
    const photo = project?.photos.find((p) => p.id === project.current)
    return project?.id === 'demo' && photo?.sample === -1 && photo.name === 'IMG_3023.JPG'
  })
  assert.ok(demo, '离线对照只允许内置的 IMG_3023.JPG')
  const dir = join(work, 'repair')
  const original = await savePng(dir, 'original')
  assert.deepEqual([original.width, original.height], [1536, 1024])
  const before = digestPng(original)
  await expect.poll(digest).toBe(before)
  const variants = []
  const center = { x: 0.792, y: 0.845 }
  // The four report filenames are fixed by compare-report.mjs. All three
  // methods here are local, classical operations. Supply explicit captions.
  for (const [name, slot] of [
    ['仿制图章', 'classic'],
    ['修补', 'neural'],
    ['智能消除', 'hybrid'],
  ]) {
    await open(name)
    await brush(96)
    await slider('羽化', 25)
    if (name !== '智能消除') await origin(0.86, 0.79)
    await page.mouse.click(...(await point(center.x, center.y)))
    const shown = await apply()
    assert.notEqual(shown, before)
    await expect.poll(digest).toBe(shown)
    const image = await savePng(dir, slot)
    assert.equal(digestPng(image), shown, name + '的窗口、主画布和 PNG 必须一致')
    const { width, height } = original
    const cx = center.x * width,
      cy = center.y * height
    let changed = 0
    for (let y = 0, i = 0; y < height; y++)
      for (let x = 0; x < width; x++, i += 4) {
        if (
          image.data[i] === original.data[i] &&
          image.data[i + 1] === original.data[i + 1] &&
          image.data[i + 2] === original.data[i + 2]
        )
          continue
        assert.ok(Math.hypot(x - cx, y - cy) < 52, name + '影响了选区外像素')
        changed++
      }
    assert.ok(changed > 1000)
    variants.push(image)
    await page.keyboard.press('Control+z')
    await expect.poll(digest).toBe(before)
  }
  await report(
    dir,
    original,
    variants,
    ['仿制图章 · 手动取样', '修补 · 手动取样', '智能消除 · 自动取样'],
    '同一朵黄花，直径 96、羽化 25、不透明度 100。前两项取自右上方同一处草地，第三项自动寻找样本。三种工具均在本机处理，无需模型。',
    center,
  )
}

// Use flat witness patches to test 24 MP export independently of the
// renderer. A fixed source would duplicate red on the second stamp. An
// aligned source must reach green. A clamped sample would streak orange.
async function largePhoto(opts) {
  const { page, choose, work, digest, savePng } = opts
  const { canvas, open, brush, slider, origin, point, paint, hash, apply } = tools(opts)
  const file = join(work, 'alignment.png')
  const colors = {
    background: [36, 76, 102, 255],
    red: [218, 63, 42, 255],
    green: [71, 206, 92, 255],
    orange: [241, 159, 19, 255],
  }
  const data = await page.evaluate((colors) => {
    const c = document.createElement('canvas')
    c.width = 6000
    c.height = 4000
    const g = c.getContext('2d')
    function block(x, y, w, h, color) {
      g.fillStyle = 'rgb(' + color.slice(0, 3).join(',') + ')'
      g.fillRect((x - w / 2) * c.width, (y - h / 2) * c.height, w * c.width, h * c.height)
    }
    block(0.5, 0.5, 1, 1, colors.background)
    block(0.16, 0.44, 0.06, 0.09, colors.red)
    block(0.28, 0.56, 0.06, 0.09, colors.green)
    block(0.98, 0.22, 0.04, 0.09, colors.orange)
    block(0.77, 0.35, 0.009, 0.012, [242, 235, 237])
    return c.toDataURL('image/png').split(',')[1]
  }, colors)
  const initial = Buffer.from(data, 'base64')
  await writeFile(file, initial)
  await choose([file])
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-meta')).toContainText('alignment.png')
  await expect(opts.canvas).toBeVisible()
  await expect.poll(() => opts.canvas.evaluate((c) => c.width)).toBeGreaterThan(1536)
  await expect(page.locator('.stage-progress')).toBeHidden()
  await open('仿制图章')
  const height = await canvas.evaluate((c) => c.height)
  assert.ok(height < 4000, '整图测试需经过缩放预览')
  const size = Math.round(height * 0.05)
  await brush(size)
  await slider('羽化', 0)
  await origin(0.16, 0.44)
  await page.mouse.click(...(await point(0.56, 0.44)))
  const first = await hash()
  await page.mouse.click(...(await point(0.68, 0.56)))
  const second = await hash()
  assert.notEqual(first, second)
  await origin(0.985, 0.22)
  await paint(0.44, 0.72, 0.58, 0.72)
  const third = await hash()
  assert.notEqual(second, third)
  await page.keyboard.press('Control+z')
  await expect.poll(hash).toBe(second)
  await page.keyboard.press('Control+z')
  await expect.poll(hash).toBe(first)
  await page.keyboard.press('Control+y')
  await expect.poll(hash).toBe(second)
  await page.keyboard.press('Control+y')
  await expect.poll(hash).toBe(third)
  await apply()
  await expect.poll(digest).toBe(third)
  await open('智能消除')
  await brush(size)
  await page.mouse.click(...(await point(0.77, 0.35)))
  const checks = [
    [0.56, 0.44, colors.red],
    [0.68, 0.56, colors.green],
    [0.44, 0.72, colors.orange],
    [0.5, 0.72, colors.background],
    [0.77, 0.35, colors.background],
    [0.16, 0.44, colors.red],
    [0.28, 0.56, colors.green],
  ]
  const preview = await canvas.evaluate(
    (c, list) =>
      list.map(([x, y]) =>
        Array.from(
          c.getContext('2d').getImageData(Math.floor(x * c.width), Math.floor(y * c.height), 1, 1).data,
        ),
      ),
    checks,
  )
  assert.deepEqual(
    preview,
    checks.map(([, , color]) => color),
  )
  const corrected = await apply()
  await expect.poll(digest).toBe(corrected)
  const output = await savePng(join(work, 'large'), 'aligned')
  assert.deepEqual([output.width, output.height], [6000, 4000])
  for (const [x, y, color] of checks) {
    const i = (Math.floor(y * output.height) * output.width + Math.floor(x * output.width)) * 4
    assert.deepEqual(Array.from(output.data.subarray(i, i + 4)), color)
  }
  assert.ok(initial.equals(await readFile(file)), '测试原片被修改')
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  console.log('2400 万像素导出通过，对齐取样、边界和消除的七个取样点与缩放预览一致')
  return corrected
}

async function run() {
  const ctx = await workspace('healing')
  let saved
  await session(ctx, async (opts) => {
    const { page, digest, work, savePng } = opts
    await compareTools(opts)
    const { patched, changed } = await exerciseHealing(opts)
    await page.keyboard.press('Control+z')
    await expect.poll(digest).toBe(patched)
    await page.keyboard.press('Control+y')
    await expect.poll(digest).toBe(changed)
    const output = await savePng(join(work, 'export'), 'retouched')
    assert.equal(digestPng(output), changed)
    saved = changed
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  })
  await session(ctx, async (opts) => {
    await expect.poll(opts.digest).toBe(saved)
    saved = await largePhoto(opts)
  })
  await session(ctx, async ({ digest }) => await expect.poll(digest).toBe(saved))
  console.log('手动精修取样、修补、智能消除、取消、撤销、原尺寸导出与重开通过')
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await run()
