// Offline desktop regression. The grid and two-person sample are built from
// repository artwork, never from the active user's catalog.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { expect, root, session, workspace } from './session.mjs'

const ctx = await workspace('face-boxes', ['face', 'yunet'])
const source = PNG.sync.read(await readFile(join(root, 'src/assets/summer.png')))
const pair = new PNG({ width: 1280, height: 768 })
for (const x of [0, 640]) PNG.bitblt(source, pair, 570, 40, 640, 768, x, 0)
const double = join(ctx.work, 'face-pair.png')
const series = join(ctx.work, 'series.png')
await writeFile(double, PNG.sync.write(pair))
await writeFile(series, await readFile(join(root, 'src/assets/series.png')))
const results = {}
await session(
  ctx,
  async ({ page, panel, btn, canvas, choose, numeric, digest, screenshot, savePng, work }) => {
    const toggle = btn('人脸框')
    const frames = page.locator('.pt-face-box')
    const avatars = page.locator('.pt-persons img')
    const frame = (n) => btn('选中人物 ' + n)
    const person = (n) => btn('人物 ' + n)
    const status = page.locator('.pt-status')
    const key = (name) => page.keyboard.press(name)
    const photo = page.locator('.isv-photo').last()
    const dimensions = () => canvas.evaluate((c) => [c.width, c.height])
    const pressed = (el, active = true) => expect(el).toHaveAttribute('aria-pressed', String(active))
    const selected = async (id) => {
      await pressed(person(id))
      await pressed(frame(id))
      await pressed(btn('单人'))
    }
    const snapshot = async (name) => {
      const boxes = await frames.evaluateAll((xs) =>
        xs.map((el) => {
          const b = el.getBoundingClientRect()
          const image = el.closest('.isv-photo').getBoundingClientRect()
          const w = b.width / image.width
          const h = b.height / image.height
          const x = (b.x - image.x) / image.width
          const y = (b.y - image.y) / image.height
          return {
            label: el.getAttribute('aria-label'),
            x,
            y,
            w,
            h,
            center: [x + w / 2, y + h / 2],
          }
        }),
      )
      if (name) {
        const item = { avatars: await avatars.count(), boxes, size: await dimensions() }
        results[name] = item
        console.log(
          name,
          item.avatars,
          boxes.map((b) => b.center.map((n) => +n.toFixed(4))),
        )
        await writeFile(join(work, 'face-boxes.json'), JSON.stringify(results, null, 2))
      }
      return boxes
    }
    const currentEdit = async () => {
      await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
      return page.evaluate(async () => {
        const lib = await window.imageStride.load()
        return lib.projects.find((p) => p.id === lib.active).photos.find((p) => p.name === 'face-pair.png')
          .edit
      })
    }
    const load = async (path, name) => {
      await choose([path])
      await key('Control+o')
      await expect(page.locator('.isv-meta')).toContainText(name)
      await panel('人像')
      await expect(status).toHaveAccessibleDescription(/^\d+ 张脸/)
    }
    const sameCenters = async (expected) => {
      await expect
        .poll(async () => {
          const actual = await snapshot()
          if (actual.length !== expected.length) return 1
          return Math.max(
            ...actual.map((box, i) =>
              Math.hypot(box.center[0] - expected[i][0], box.center[1] - expected[i][1]),
            ),
          )
        })
        .toBeLessThan(0.003)
    }

    // Single face stays unobstructed by default. Keyboard does not steal the
    // global hold-original or photo-switch shortcuts outside these controls.
    await panel('人像')
    await expect(status).toHaveAccessibleDescription(/^1 张脸/)
    await pressed(toggle, false)
    await expect(frames).toHaveCount(0)
    const single = await digest()
    await key('F6')
    await expect(toggle).toBeFocused()
    await key('Enter')
    await expect(frames).toHaveCount(1)
    await key('F6')
    await expect(frame(1)).toBeFocused()
    await key('Space')
    await selected(1)
    await key('Escape')
    await expect(toggle).toBeFocused()
    await snapshot('single')
    await key('Enter')
    await expect(frames).toHaveCount(0)
    assert.equal(await digest(), single)

    await load(double, 'face-pair.png')
    await expect(frames).toHaveCount(2)
    await expect(avatars).toHaveCount(2)
    await pressed(toggle)
    const fitted = await snapshot('pair')
    const centers = fitted.map((b) => b.center)
    assert.ok(centers[0][0] < 0.5 && centers[1][0] > 0.5)
    const original = await digest()
    const initialEdit = await currentEdit()
    await frame(2).click()
    await selected(2)
    await person(1).click()
    await selected(1)
    await key('F6')
    await key('ArrowRight')
    await expect(frame(2)).toBeFocused()
    await key('Enter')
    await selected(2)
    await key('Escape')
    await toggle.click()
    await expect(frames).toHaveCount(0)
    await pressed(person(2))
    await toggle.click()
    await selected(2)
    await screenshot('pair')
    await page.keyboard.down('Space')
    await expect(frames).toHaveCount(0)
    await page.keyboard.up('Space')
    await expect(frames).toHaveCount(2)
    await btn('对比视图').click()
    await expect(page.locator('.isv-pane').first().locator('.pt-face-box')).toHaveCount(0)
    await expect(page.locator('.isv-pane').last().locator('.pt-face-box')).toHaveCount(2)
    await btn('单图视图').click()
    await panel('调色')
    await expect(frames).toHaveCount(0)
    await panel('人像')
    await expect(frames).toHaveCount(2)
    await frame(2).click()
    await key('Control+1')
    await expect.poll(async () => (await photo.boundingBox()).width).toBeCloseTo(1280, 0)
    const native = await photo.boundingBox()
    const first = await frame(1).boundingBox()
    const x = first.x + first.width / 2,
      y = first.y + first.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 44, y + 19, { steps: 6 })
    await page.mouse.up()
    await selected(2)
    await expect.poll(async () => (await photo.boundingBox()).x - native.x).toBeCloseTo(44, 0)
    await sameCenters(centers)
    await frame(1).click()
    await selected(1)
    await snapshot('panned')
    await screenshot('panned')
    await key('Control+0')
    await sameCenters(centers)
    assert.equal(await digest(), original)
    assert.deepEqual(await currentEdit(), initialEdit)
    const clean = await savePng(work, 'without-overlay')
    assert.deepEqual([clean.width, clean.height], [1280, 768])
    assert.ok(clean.data.equals(pair.data), '导出的像素不应包含框、角标或选人高亮')

    // Rotate with only a temporary detection. No facial edit should be
    // necessary to keep the boxes and the active person on a sideways image.
    await frame(1).click()
    await btn('旋转').click()
    await expect.poll(dimensions).toEqual([768, 1280])
    await sameCenters(centers.map(([cx, cy]) => [1 - cy, cx]))
    await selected(1)
    assert.deepEqual((await currentEdit()).portrait, initialEdit.portrait)
    await key('Control+z')
    await sameCenters(centers)
    await selected(1)

    // Persist one real adjustment to exercise the same transform path as export.
    await numeric('祛油光', 37)
    await btn('旋转').click()
    await expect.poll(dimensions).toEqual([768, 1280])
    await sameCenters(centers.map(([cx, cy]) => [1 - cy, cx]))
    await snapshot('rotated')
    await btn('水平翻转').click()
    await sameCenters(centers.map(([cx, cy]) => [cy, cx]))
    await snapshot('mirrored')
    await key('Control+z')
    await sameCenters(centers.map(([cx, cy]) => [1 - cy, cx]))
    await key('Control+z')
    await sameCenters(centers)

    await btn('裁剪').click()
    await expect(frames).toHaveCount(0)
    await page.getByLabel('裁剪比例', { exact: true }).selectOption('1:1')
    await expect(page.locator('#isv-crop-size')).toContainText('768 × 768')
    const crop = await page.locator('.isv-selection').boundingBox()
    const full = await photo.boundingBox()
    const left = (crop.x - full.x) / full.width,
      w = crop.width / full.width
    const cropped = fitted.map((b) => {
      const start = Math.max(left, b.x),
        end = Math.min(left + w, b.x + b.w)
      return [((start + end) / 2 - left) / w, b.center[1]]
    })
    await btn('应用', page.getByRole('group', { name: '裁剪工具' })).click()
    await expect.poll(dimensions).toEqual([768, 768])
    await sameCenters(cropped)
    await snapshot('cropped')
    await screenshot('cropped')

    // Record actual detections on the full contact sheet. The result can depend
    // on model versions and the execution backend. Do not hard-code an identity count.
    await load(series, 'series.png')
    await expect.poll(() => avatars.count()).toBeGreaterThan(1)
    await expect(frames).toHaveCount(await avatars.count())
    const sheet = await snapshot('series')
    await frame(sheet.length).click()
    await selected(sheet.length)
    await expect(person(sheet.length)).toBeInViewport()
    await screenshot('series-boxes')
    await toggle.click()
    await expect(frames).toHaveCount(0)
    await pressed(person(sheet.length))
    await screenshot('series-clean')
  },
)
console.log('画布选人、键盘焦点、变换和无框导出通过。')
