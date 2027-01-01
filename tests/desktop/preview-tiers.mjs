// node tests/desktop/preview-tiers.mjs [executable|-]
// Synthetic PNGs, isolated profiles. Use at least 14 GiB RAM and 8 GiB free.
// Set IMAGESTRIDE_TEST_MP=96 to add the 96 MP manual inspection.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('preview-tiers')
const rows = [[6000, 4000], [8000, 6000]]
if (process.env.IMAGESTRIDE_TEST_MP === '96') rows.push([12000, 8000])
const name = (width) => 'grid-' + width + '.png'
function grid(width, height) {
  const png = new PNG({ width, height })
  const words = new Uint32Array(png.data.buffer, png.data.byteOffset, width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      words[y * width + x] = 0xff340000 | ((y % 256) << 8) | (x % 256)
  return PNG.sync.write(png, { filterType: 0, deflateLevel: 1 })
}
for (const [w, h] of rows) await writeFile(join(ctx.work, name(w)), grid(w, h))

for (const profile of ['auto', 'standard']) {
  const target = profile === 'auto' ? ctx : await workspace('preview-standard')
  if (profile === 'standard') await writeFile(join(target.profile, 'window.json'), JSON.stringify({ memory: profile }))
  await session(target, async ({ page, btn, canvas, choose, numeric, openDevelop, digest }) => {
    const { memoryProfile, compact, ramGiB, availableGiB } = await page.evaluate(async () => {
      const { memoryProfile, compact, previewMemory } = window.imageStride
      return { memoryProfile, compact, ...await previewMemory() }
    })
    assert.equal(memoryProfile, profile)
    assert.ok(ramGiB >= 14 && availableGiB >= 8, '请在有足够内存的测试环境运行')
    assert.equal(compact, profile === 'auto' && ramGiB < 20)
    console.log({ profile, compact, ramGiB, availableGiB })
    const viewer = page.locator('.isv-viewer')
    const tile = viewer.locator('.isv-pixel-tile[data-side=edited]')
    const actual = btn('100%', viewer)
    const fit = btn('适应', viewer)
    const read = async (w, h) => {
      await expect(tile).toBeVisible()
      const info = await tile.evaluate((c) => {
        const x = Math.floor(c.width / 2), y = Math.floor(c.height / 2)
        return {
          size: [+c.dataset.imageWidth, +c.dataset.imageHeight],
          x: x + Number(c.dataset.offsetX), y: y + Number(c.dataset.offsetY),
          pixel: Array.from(c.getContext('2d').getImageData(x, y, 1, 1).data),
        }
      })
      assert.deepEqual(info.size, [w, h])
      assert.deepEqual(info.pixel, [info.x % 256, info.y % 256, 52, 255])
    }
    const timed = async () => {
      await actual.evaluate((b) => {
        const viewer = b.closest('.isv-viewer')
        window.previewTime = null
        b.addEventListener('click', () => {
          const start = performance.now()
          const observer = new MutationObserver(() => {
            if (viewer.dataset.preview !== 'ready') return
            observer.disconnect()
            window.previewTime = performance.now() - start
          })
          observer.observe(viewer, { attributes: true, attributeFilter: ['data-preview'] })
        }, { capture: true, once: true })
      })
      await actual.click()
      await expect(viewer).toHaveAttribute('data-preview', 'ready')
      const elapsed = await page.evaluate(() => window.previewTime)
      assert.equal(typeof elapsed, 'number')
      return Math.round(elapsed * 10) / 10
    }
    for (const [w, h] of rows) {
      if (profile === 'standard' && w === 6000) continue
      await choose([join(ctx.work, name(w))])
      await page.keyboard.press('ControlOrMeta+o')
      await expect(viewer.locator('.isv-meta')).toContainText(name(w))
      await expect(canvas).toBeVisible()
      await expect(viewer).toHaveAttribute('data-preview', 'proxy')
      const proxy = await canvas.evaluate((c) => c.width)
      assert.ok(proxy <= (compact ? 2048 : 3072))
      if (w * h > (compact ? 25e6 : 48e6)) {
        await actual.click()
        await expect(viewer).toHaveAttribute('data-preview', 'proxy')
        await expect(viewer).toHaveAttribute('data-limited', 'true')
        await expect(tile).toHaveCount(0)
        console.log({ profile, w, proxy, limited: true })
        if (profile === 'standard') {
          await btn('原片检查', viewer).click()
          await expect(viewer).toHaveAttribute('data-inspection', 'ready')
          await read(w, h)
          await page.keyboard.press('Escape')
          await expect(tile).toHaveCount(0)
          console.log('96 MP 手动原片检查像素通过')
        }
      } else {
        const firstMs = await timed()
        await read(w, h)
        await fit.click()
        await expect(viewer).toHaveAttribute('data-preview', 'proxy')
        const warmMs = await timed()
        await read(w, h)
        // A live grade must update the same native canvas twice before
        // release, retain its pixels on commit and follow undo.
        if (w === 6000) {
          await openDevelop('光线')
          const slider = page.getByRole('slider', { name: '曝光', exact: true })
          await slider.scrollIntoViewIfNeeded()
          const box = await slider.boundingBox()
          const move = f => page.mouse.move(box.x + box.width * f, box.y + box.height / 2)
          const initial = await digest()
          const original = await tile.elementHandle()
          await move(.5)
          await page.mouse.down()
          let bright
          try {
            await move(.45)
            await expect.poll(digest).not.toBe(initial)
            const dark = await digest()
            await move(.55)
            await expect.poll(digest).not.toBe(dark)
            bright = await digest()
            assert.notEqual(bright, initial)
          } finally { await page.mouse.up() }
          await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
          assert.ok(await original.evaluate(c => c.isConnected))
          assert.equal(await digest(), bright)
          await page.keyboard.press('ControlOrMeta+z')
          await expect.poll(digest).toBe(initial)
        }
        await fit.click()
        await numeric('曝光', 0.36)
        await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
        const editedMs = await timed()
        await expect(tile).toBeVisible()
        console.log({ profile, w, proxy, firstMs, warmMs, editedMs })
      }
      await fit.click()
    }
  })
}
