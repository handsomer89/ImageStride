// node tests/desktop/denoise-navigation.mjs - [ordinary|detail]
// Local DRUNet. Use a machine that admits full-size automatic previews.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, openModels, root, session, workspace } from './session.mjs'

const cases = process.argv.length > 3 ? process.argv.slice(3) : ['ordinary', 'detail']
const ctx = await workspace('denoise-navigation', ['drunet'])
await session(ctx, async ({ app, page, choose, openDevelop, numeric, btn, digest }) => {
  const viewer = page.locator('.isv-viewer')
  const indicator = page.locator('.stage-progress')
  const status = viewer.locator('.isv-precision')
  const panel = page.locator('.ac-panel')
  const wait = { timeout: 90000 }
  const dialog = await openModels(page)
  await btn('算法选择', dialog).click()
  await btn('DRUNet', dialog).click()
  await btn('关闭', dialog).click()
  let reads = 0
  page.on('request', r => { if (new URL(r.url()).pathname.startsWith('/linear/')) reads++ })
  await page.evaluate(() => {
    const requests = new Set()
    window.denoiseCalls = 0
    window.imageStride.onDetailProgress(e => {
      requests.add(e.requestId)
      window.denoiseCalls = requests.size
    })
  })
  const calls = () => page.evaluate(() => window.denoiseCalls)
  const ready = async name => {
    await expect(viewer.locator('.isv-meta')).toContainText(name, wait)
    await expect(indicator).toBeHidden(wait)
    await expect(status).toHaveAttribute('aria-busy', 'false', wait)
  }
  const load = async names => {
    await choose(names.map(name => join(ctx.work, name)))
    await page.keyboard.press('Control+o')
    await ready(names[0])
    await expect(btn('停止后续导入')).toBeHidden(wait)
    await openDevelop('细节 · 降噪')
  }
  const denoise = async name => {
    const start = await calls()
    await btn('AI 降噪', panel).click()
    await expect.poll(calls, wait).toBeGreaterThan(start)
    await ready(name)
  }
  if (cases.includes('ordinary')) {
    const names = ['one.jpg', 'two.jpg']
    for (const [i, name] of names.entries()) {
      const jpg = await app.evaluate(({ nativeImage }, args) =>
        nativeImage.createFromPath(args.path).resize({ width: args.width }).toJPEG(92).toString('base64'),
      { path: join(root, 'src/assets/summer.png'), width: 800 - i * 128 })
      await writeFile(join(ctx.work, name), Buffer.from(jpg, 'base64'))
    }
    await load(names)
    const select = async i => {
      await btn(names[i], page.locator('.fs-root')).click()
      await ready(names[i])
    }
    await denoise(names[0])
    await numeric('阴影', -39)
    await numeric('对比度', 3)
    await ready(names[0])
    const first = await digest()
    await select(1)
    await denoise(names[1])
    const second = await digest()
    const warmed = await calls()
    await select(0)
    assert.equal(await digest(), first)
    await numeric('对比度', 4)
    await ready(names[0])
    const changed = await digest()
    assert.notEqual(changed, first)
    await select(1)
    assert.equal(await digest(), second)
    await select(0)
    assert.equal(await digest(), changed)
    assert.equal(await calls(), warmed)
    console.log('两张 JPEG 均完成降噪，切回和调色没有重跑模型')
  }
  if (cases.includes('detail')) {
    const name = 'detail.dng'
    await writeFile(join(ctx.work, name), makeDng(1, 3600, 2200))
    await load([name])
    await denoise(name)
    const preview = await calls()
    const cold = reads
    const detail = async () => {
      await ready(name)
      await expect(viewer).toHaveAttribute('data-preview', 'ready', wait)
      await expect(viewer.locator('.isv-pixel-tile')).toBeVisible()
      return digest()
    }
    await btn('100%', viewer).click()
    const initial = await detail()
    const warm = await calls()
    assert.ok(warm > preview)
    await numeric('对比度', 25)
    assert.notEqual(await detail(), initial)
    await numeric('对比度', 0)
    assert.equal(await detail(), initial)
    assert.equal(await calls(), warm)
    assert.equal(reads, cold)
    console.log('自动高清原尺寸降噪仅计算一次，反复调色和还原没有重读', { preview, warm, reads })
  }
})
