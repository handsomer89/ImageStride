// node tests/desktop/region-edit.mjs - [flowers|bird|wall]
// The dry run exercises selection and workflow controls. The explicit CUDA
// run uses the public series demo and synthetic defects, never a user photo.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { session, workspace, expect, root } from './session.mjs'
import { pickTemplate } from './template-picker.mjs'

const real = process.env.IMAGESTRIDE_TEST_GENERATION === '1'
const all = ['flowers', 'bird', 'wall']
const tasks = process.argv.length > 3 ? process.argv.slice(3) : all
assert.ok(tasks.length > 0 && tasks.every((key) => all.includes(key)))
const ctx = await workspace('region-edit', real ? ['segment'] : [])
const file = (name) => join(ctx.work, name + '.png')
const save = async (name, image) => writeFile(file(name), PNG.sync.write(image))
const clone = (source) => {
  const png = new PNG({ width: source.width, height: source.height })
  source.data.copy(png.data)
  return png
}
const cleanSky = PNG.sync.read(await readFile(join(root, 'src/assets/summer.png')))
const bird = clone(cleanSky)
for (let x = -52; x <= 52; x++) {
  const u = Math.abs(x) / 52
  const y = 170 - Math.round(18 * Math.sin(Math.PI * u * 0.93) + 12 * u)
  const dy = Math.round((1 - u) * 5 + 1 + 7 * Math.exp((-x * x) / 42))
  for (let k = -dy; k <= dy; k++) bird.data.set([24, 30, 38, 255], 4 * ((y + k) * bird.width + 248 + x))
}
const cleanWall = new PNG({ width: 960, height: 640 })
let seed = 235745
for (let y = 0; y < cleanWall.height; y++)
  for (let x = 0; x < cleanWall.width; x++) {
    seed = (1664525 * seed + 1013904223) >>> 0
    const shadow = x % 240 < 4 || y % 160 < 4 ? -36 : x % 240 === 4 || y % 160 === 4 ? 11 : 0
    const grit = (seed >>> 27) / 3 - 5
    const tint =
      176 + Math.round(shadow + grit + Math.sin(x * 0.016) * 3 + 6 * Math.sin(y * 0.07) + x / 43 - y / 53)
    cleanWall.data.set([tint + 13, tint + 2, tint - 18, 255], (y * cleanWall.width + x) * 4)
  }
const wall = clone(cleanWall)
for (let y = 160; y < 400; y++) {
  // A jagged chip in the plaster intersects a horizontal masonry joint.
  const t = (y - 160) / 240
  const at = Math.round(319 + t * 96 + 6 * Math.sin(y * 0.17) + 3 * Math.cos(y * 0.41))
  const radius = Math.max(1, Math.floor(12 * Math.sin(t * Math.PI) ** 2 + 1.5 * Math.sin(y * 1.3)))
  for (let x = at - radius; x <= at + radius; x++) {
    const lum = x < at - radius + 2 ? 219 : x > at + radius - 2 ? 54 : 76 + ((x * y) % 34)
    wall.data.set([lum + 15, lum, lum - 18, 255], (y * wall.width + x) * 4)
  }
}
const texture = new PNG({ width: 240, height: 240 })
PNG.bitblt(cleanWall, texture, 490, 175, 240, 240, 0, 0)
await save('bird', bird)
await save('wall', wall)
await save('texture', texture)
await save('bird-clean', cleanSky)
await save('wall-clean', cleanWall)
const setup = {
  flowers: {
    name: 'IMG_3024.JPG',
    task: '局部替换',
    template: '手持物替换',
    prompt: '把手里整束白色小雏菊替换为一束深红色玫瑰。花朵饱满，花茎自然握在原有双手中，保留手指。',
    polygon: [
      [155, 110],
      [174, 79],
      [233, 60],
      [279, 75],
      [294, 114],
      [277, 154],
      [250, 176],
      [220, 187],
      [199, 175],
      [181, 172],
      [161, 145],
    ],
  },
  bird: {
    name: 'bird.png',
    task: '消除杂物',
    template: '移除飞鸟',
    clean: cleanSky,
    polygon: [
      [178, 126],
      [320, 126],
      [320, 199],
      [178, 199],
    ],
  },
  wall: {
    name: 'wall.png',
    task: '修复破损',
    template: '建筑修复',
    clean: cleanWall,
    reference: 'texture',
    polygon: [
      [286, 145],
      [336, 136],
      [451, 416],
      [395, 427],
    ],
  },
}
function compare({ base, mask, result, clean }) {
  assert.deepEqual([base.width, base.height], [result.width, result.height])
  assert.deepEqual([base.width, base.height], [mask.width, mask.height])
  let selection = 0,
    changed = 0,
    protectedChanges = 0,
    defect = 0,
    before = 0,
    after = 0,
    redBefore = 0,
    redAfter = 0
  const red = (d, p) => d[p] > 100 && d[p] > d[p + 1] * 1.25 && d[p] > d[p + 2] * 1.24
  for (let p = 0; p < base.data.length; p += 4) {
    const a = base.data.readUInt32LE(p),
      b = result.data.readUInt32LE(p)
    if (!mask.data[p + 3]) {
      if (a !== b) protectedChanges++
      continue
    }
    selection++
    if (a !== b) changed++
    if (red(base.data, p)) redBefore++
    if (red(result.data, p)) redAfter++
    if (!clean || a === clean.data.readUInt32LE(p)) continue
    defect++
    for (let c = 0; c < 3; c++) {
      before += Math.abs(base.data[p + c] - clean.data[p + c])
      after += Math.abs(result.data[p + c] - clean.data[p + c])
    }
  }
  return {
    selection,
    changed,
    protectedChanges,
    ...(defect
      ? {
          defect,
          maeBefore: +(before / (defect * 3)).toFixed(2),
          maeAfter: +(after / (defect * 3)).toFixed(2),
        }
      : { redBefore, redAfter }),
  }
}
const rows = []
await session(ctx, async ({ page, btn, canvas, choose, screenshot, digest, work, savePng }) => {
  const d = page.getByRole('dialog', { name: '生成工作流' })
  const frame = d.locator('.gw-frame')
  const click = (label) => btn(label, d).click()
  async function capture(name, loc) {
    const encoded = await loc.evaluate((c) => c.toDataURL('image/png'))
    const bytes = Buffer.from(encoded.split(',')[1], 'base64')
    await writeFile(file(name), bytes)
    return PNG.sync.read(bytes)
  }
  for (const key of tasks) {
    const cfg = setup[key]
    if (key === 'flowers') {
      await btn(cfg.name, page.locator('.fs-root')).click()
    } else {
      await choose([file(key)])
      await page.keyboard.press('Control+o')
    }
    await expect(page.locator('.isv-meta')).toContainText(cfg.name)
    const expected = key === 'flowers' ? 439 : key === 'bird' ? 1536 : 960
    await expect.poll(() => canvas.evaluate((c) => c.width)).toBe(expected)
    const baseline = await digest()
    await btn('AI 生成', page.locator('.tools')).click()
    await expect(d).toBeVisible()
    await click('局部重绘')
    await pickTemplate(d, cfg.template)
    await expect(btn(cfg.task, d)).toHaveAttribute('aria-pressed', 'true')
    if (cfg.prompt) await d.getByLabel('生成指令').fill(cfg.prompt)
    await click('套索')
    const box = await frame.boundingBox()
    const base = await capture(key + '-original', frame.locator('canvas').first())
    const move = ([x, y]) =>
      page.mouse.move(box.x + (box.width * x) / base.width, box.y + (box.height * y) / base.height, {
        steps: 4,
      })
    await move(cfg.polygon[0])
    await page.mouse.down()
    for (const point of cfg.polygon.slice(1)) await move(point)
    await page.mouse.up()
    await expect(btn('定位选区', d)).toBeVisible()
    await page.keyboard.press('Control+z')
    await expect(btn('撤销选区笔画', d)).toBeDisabled()
    await click('重做选区笔画')
    await expect(btn('定位选区', d)).toBeVisible()
    if (key === 'flowers') {
      await click('修复破损')
      await expect(btn('定位选区', d)).toBeVisible()
      await d.getByLabel('参考图文件').setInputFiles(file('texture'))
      await expect(d.locator('.gw-reference')).toContainText('texture.png')
      await click('局部替换')
      await expect(btn('移除参考图', d)).toHaveCount(0)
      await expect(d.getByLabel('生成指令')).toHaveValue(cfg.prompt)
      await page.setViewportSize({ width: 1024, height: 668 })
      for (const selector of ['.gw-preview-tools', '.gw-right>aside', '.gw-paint-tools', '.gw-modes']) {
        const overflow = await d
          .locator(selector)
          .first()
          .evaluate((n) => n.scrollWidth - n.clientWidth)
        assert.ok(overflow <= 1, selector + ' overflow ' + overflow)
      }
      await screenshot('compact')
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    if (cfg.reference) {
      await d.getByLabel('参考图文件').setInputFiles(file(cfg.reference))
      await expect(d.locator('.gw-reference')).toContainText(cfg.reference + '.png')
    }
    const mask = await capture(key + '-selection', frame.locator('canvas').nth(1))
    await screenshot(key + '-selection-ui')
    await click('定位选区')
    await expect(frame).toBeVisible()
    await d.locator('button[title="适应窗口"]').click()
    await click('完成选区')
    if (!real) {
      await click('关闭工作流')
      await expect(d).toBeHidden()
      assert.equal(await digest(), baseline)
      continue
    }
    await d.getByLabel('生成分辨率').selectOption('768')
    await d.locator('.gw-advanced summary').click()
    await d.getByLabel('每次使用随机种子').uncheck()
    await d.getByLabel('生成种子').fill('42')
    await expect(btn('开始生成', d)).toBeEnabled()
    await click('开始生成')
    await expect(d.locator('.gw-job')).toBeVisible()
    await expect(d.locator('.gw-job')).toBeHidden({ timeout: 420000 })
    assert.deepEqual(await d.locator('.gw-error').allTextContents(), [])
    await expect(btn('看透明层', d)).toBeVisible()
    const result = await capture(key + '-result', frame.locator('canvas').last())
    const timing = await d.locator('.gw-section[data-step=mix] p').first().innerText()
    const stats = compare({ base, mask, result, clean: cfg.clean })
    console.log(key, timing, stats)
    assert.ok(stats.changed > 500)
    assert.equal(stats.protectedChanges, 0)
    await screenshot(key + '-result-ui')
    await click('看透明层')
    const patch = await capture(key + '-patch', frame.locator('canvas').last())
    assert.ok(patch.data.some((a, i) => i % 4 === 3 && a === 0))
    assert.ok(patch.data.some((a, i) => i % 4 === 3 && a > 120))
    await click('看合成')
    await click('添加为图层')
    await expect(d).toBeHidden()
    await expect(page.locator('.cr-layers')).toContainText(cfg.template)
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
    const output = await savePng(work, key + '-export')
    const exported = compare({ base, mask, result: output, clean: cfg.clean })
    console.log(key, '原尺寸补片图层导出', exported)
    rows.push({ key, template: cfg.template, timing, stats, exported })
    await writeFile(join(work, 'measurements.json'), JSON.stringify(rows, null, 2))
    assert.equal(exported.protectedChanges, 0)
    assert.ok(exported.changed > 500)
    await page.keyboard.press('Control+z')
    await expect.poll(digest).toBe(baseline)
    await btn('调色', page.locator('.panel-rail')).click()
  }
  console.log(
    real
      ? '局部重绘选区、真实生成、透明层、选区外保护和导出均通过'
      : '局部任务、套索、撤销重做、取景、参考图与窄屏通过，未执行生成',
  )
})
if (real)
  execFileSync(process.execPath, [join(root, 'tests/desktop/region-report.mjs'), ctx.work], {
    stdio: 'inherit',
  })
