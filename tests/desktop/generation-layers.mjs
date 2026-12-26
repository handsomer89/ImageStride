// Use the built-in demo, local CUDA and fixed seeds. No network or user photo.
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { PNG } from 'pngjs'
import { session, workspace, expect, root } from './session.mjs'
import { skyEdges } from './sky-edges.mjs'

if (process.env.IMAGESTRIDE_TEST_GENERATION !== '1')
  throw Error('真实生成测试需显式设置 IMAGESTRIDE_TEST_GENERATION=1')
const ctx = await workspace('native-layers', ['segment', 'matte'])
const base = PNG.sync.read(await readFile(join(root, 'src/assets/summer.png')))
const { width, height } = base
let material, skyFile
const selectedModes = process.argv.length > 3 ? process.argv.slice(3) : ['insert', 'sky']
const times = []
await session(ctx, async ({ page, btn, screenshot, work, digest, profile, savePng }) => {
  const dialog = page.getByRole('dialog', { name: '生成工作流' })
  const click = (n) => btn(n, dialog).click()
  const stage = dialog.locator('.gw-frame')
  const original = await digest()
  const open = async () => {
    await btn('生成工作流', page.locator('.tools')).click()
    await expect(dialog.locator('.gw-engine')).toContainText(/校验|可离线运行/)
    await dialog.getByLabel('生成分辨率').selectOption('768')
  }
  const run = async (mode) => {
    await dialog.locator('.gw-advanced summary').click()
    await dialog.getByLabel('每次使用随机种子').uncheck()
    await dialog.getByLabel('生成种子').fill('42')
    const start = btn('开始生成', dialog)
    await expect(start).toBeEnabled()
    assert.equal(await start.evaluate((e) => getComputedStyle(e).backgroundColor), 'rgb(203, 62, 69)')
    await start.click()
    await expect(dialog.locator('.gw-job')).toBeVisible()
    await expect(dialog.locator('.gw-job')).toBeHidden({ timeout: 300000 })
    assert.deepEqual(await dialog.locator('.gw-error').allTextContents(), [])
    await expect(btn('看透明层', dialog)).toBeVisible()
    const stats = await dialog.locator('[data-step=mix] p').allTextContents()
    console.log(mode, stats.slice(0, 3))
    times.push({ mode, stats })
    await writeFile(join(work, 'timings.json'), JSON.stringify(times, null, 2))
  }
  const snap = async (name) => {
    const data = await stage
      .locator('canvas')
      .last()
      .evaluate((canvas) => canvas.toDataURL())
    const raw = Buffer.from(data.split(',')[1], 'base64')
    await writeFile(join(work, name + '.png'), raw)
    return PNG.sync.read(raw)
  }
  if (selectedModes.includes('insert')) {
    await open()
    await click('添加物件')
    const b = await stage.boundingBox()
    await page.mouse.click(b.x + 0.205 * b.width, b.y + 0.735 * b.height)
    const center = stage.locator('.gw-placement-center')
    await expect(center).toBeAttached()
    const x0 = (await center.boundingBox()).x
    await center.press('Shift+ArrowRight')
    assert.ok((await center.boundingBox()).x > x0)
    await stage.locator('[data-corner=se]').press('ArrowRight')
    await expect(dialog.getByRole('slider', { name: '物件大小' })).toHaveValue('25')
    await screenshot('position')
    await run('insert')
    const beforeMove = await snap('layer-composite')
    assert.deepEqual([beforeMove.width, beforeMove.height], [width, height])
    let count = 0
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        if (base.data.readUInt32LE(i) === beforeMove.data.readUInt32LE(i)) continue
        assert.ok(x < width * 0.36, '物件不应覆盖照片右侧')
        count++
      }
    assert.ok(count > 500)
    await screenshot('insert')
    await click('看透明层')
    const rgba = await snap('flower')
    await screenshot('flower-alpha')
    const alpha = rgba.data.filter((_, i) => i % 4 === 3)
    assert.ok(alpha.includes(0) && alpha.includes(255) && alpha.some((a) => a > 8 && a < 245))
    await click('看合成')
    await expect(center).toBeAttached()
    await center.press('Shift+ArrowLeft')
    const moved = await snap('moved')
    assert.ok(!moved.data.equals(beforeMove.data))
    await click('添加为图层')
    await expect(dialog).toBeHidden()
    await expect(page.locator('.cr-layers')).toContainText('添加花饰')
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
    await screenshot('creative-material')
    const result = await savePng(work, 'export-insert')
    assert.deepEqual([result.width, result.height], [width, height])
    let changed = 0
    for (let p = 0; p < result.data.length; p += 4) {
      if (result.data.readUInt32LE(p) !== base.data.readUInt32LE(p)) {
        changed++
        assert.ok((p / 4) % width < width * 0.36)
      }
    }
    assert.ok(changed > 500)
    material = await digest()
    await page.keyboard.press('Control+z')
    await expect.poll(digest).toBe(original)
    await page.keyboard.press('Control+y')
    await expect.poll(digest).toBe(material)
    await btn('精修', page.locator('.top-tabs')).click()
  }
  if (selectedModes.includes('sky')) {
    await open()
    await dialog.getByLabel('选择生成模板').selectOption({ label: '晚霞天空' })
    await expect(dialog.getByLabel('生效区域')).toHaveValue('sky')
    await run('sky')
    await screenshot('sky')
    const sky = await snap('sky-composite')
    const measurements = skyEdges(base, sky)
    await writeFile(join(work, 'edges.json'), JSON.stringify(measurements, null, 2))
    console.log('固定晚霞模板的发梢与暗部检查', measurements)
    assert.ok(measurements.right.blueAfter < measurements.right.blueBefore * 0.15)
    assert.equal(measurements.crown.darkChanged, 0)
    let changes = 0
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4
        if (sky.data.readUInt32LE(i) === base.data.readUInt32LE(i)) continue
        assert.ok(y < 550 && !(x > 810 && x < 910 && y > 305 && y < 423))
        changes++
      }
    assert.ok(changes > 100000)
    await click('看透明层')
    await screenshot('sky-alpha')
    const layer = await snap('sky-material')
    await click('保存透明层')
    await expect(dialog).toBeHidden()
    await expect(page.locator('.isv-meta')).toContainText('ImageStride-')
    await expect(page.locator('.stage.show-alpha')).toBeVisible()
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
    skyFile = await page.evaluate(async () => {
      const lib = await window.imageStride.load()
      const pj = lib.projects.find((p) => p.id === lib.active)
      return pj.photos.find((p) => p.id === pj.current).name
    })
    const saved = PNG.sync.read(await readFile(join(profile, 'generated', skyFile)))
    assert.deepEqual([saved.width, saved.height], [layer.width, layer.height])
    // A translucent canvas round trip can round RGB in the premultiplied
    // representation. Alpha, the clear background and solid colour stay exact.
    let rounding = 0
    for (let i = 0; i < saved.data.length; i += 4) {
      const a = layer.data[i + 3]
      if (a !== saved.data[i + 3]) throw Error('保存后透明度改变 ' + i)
      for (let k = 0; k < 3; k++) {
        const d = Math.abs(layer.data[i + k] - saved.data[i + k])
        if (!d) continue
        if (d > 1 || !a || a === 255) throw Error('透明层色彩不匹配 ' + i)
        rounding++
      }
    }
    console.log('透明通道逐像素一致，半透明边界 RGB 一档舍入数', rounding)
    await screenshot('sky-only')
  }
  await btn('设置', page.locator('.head-right')).click()
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  await btn('性能', settings).click()
  await expect(settings.locator('.is-cache-row')).toBeVisible()
  const release = btn('立即释放', settings)
  if (await release.isEnabled()) {
    await screenshot('release')
    await release.click()
  }
  await expect(settings.locator('.is-cache-row')).toContainText('未驻留')
  await btn('关闭', settings).click()
})
await session(ctx, async ({ page, btn, digest }) => {
  if (skyFile) {
    await expect(page.locator('.stage.show-alpha')).toBeVisible()
    await expect(page.locator('.isv-meta')).toContainText(skyFile)
  }
  if (material) {
    if (skyFile) await btn('IMG_3023.JPG', page.locator('.fs-root')).click()
    await btn('创意', page.locator('.top-tabs')).click()
    await expect(page.locator('.cr-layers')).toContainText('添加花饰')
    await expect.poll(digest).toBe(material)
  }
  console.log('原生透明层合成、局部保护、重开、输出和资源释放通过')
})
