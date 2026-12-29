// node tests/desktop/export-proof.mjs [path/to/ImageStride.exe]
// Isolated profile, the bundled public practice photo only. No model downloads.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('export-proof')
const out = join(ctx.work, '成片')
await mkdir(out)
await session(ctx, async ({ page, btn, choose, numeric, screenshot }) => {
  const catalog = () =>
    page.evaluate(async () => {
      const library = await window.imageStride.load()
      const project = library?.projects.find((p) => p.id === library.active)
      const photo = project?.photos.find((p) => p.id === project.current)
      if (project?.id !== 'demo' || photo?.sample !== -1 || photo.name !== 'IMG_3023.JPG' || photo.raw)
        throw Error('成片检查验收仅使用内置练习片 IMG_3023.JPG')
      return { edit: photo.edit, exported: photo.exported }
    })
  const saved = page.getByText('已保存到本机', { exact: true })
  // The compact title bar hides this label. Confirm persistence through the
  // catalog itself as well, independently of the visible title bar width.
  await expect(saved).toBeAttached()
  await catalog()
  await numeric('曝光', 0.22)
  await numeric('对比度', 8)
  await expect.poll(async () => (await catalog()).edit.values.contrast).toBe(8)
  const original = await catalog()
  assert.equal(original.edit.values.exposure, 0.22)
  const dialog = page.getByRole('dialog', { name: '导出照片' })
  const inspect = page.getByRole('dialog', { name: '成片检查' })
  const canvas = inspect.locator('canvas')
  const action = (name) => btn(name, dialog).click()
  const open = () => page.locator('.export-action').click()
  const zoom = btn('放大检查', dialog)

  // Observe the same bytes sent to the native writer and the lifetime of each
  // full-size decode. The sidebar uses a separate resized decode.
  await page.evaluate(() => {
    const log = (window.proofLog = { files: [], images: [], renders: 0 })
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (done, type, quality) {
      if (this.width !== 1536 || this.height !== 1024 || !['image/jpeg', 'image/png'].includes(type))
        return encode.call(this, done, type, quality)
      return encode.call(
        this,
        (blob) => {
          log.files.push(blob)
          done(blob)
        },
        type,
        quality,
      )
    }
    const decode = window.createImageBitmap
    window.createImageBitmap = async (...args) => {
      const image = await decode.call(window, ...args)
      // proofBitmap passes an explicit undefined for a full-size decode.
      if (args[1] === undefined && log.files.includes(args[0])) {
        log.images.push(image)
        log.inspected = args[0]
        if (log.pause) {
          log.pause = false
          await new Promise((resolve) => {
            log.resume = resolve
          })
        }
      }
      return image
    }
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.input?.width === 1536 && message.input.height === 1024 && message.edit) log.renders++
      return send.call(this, message, ...args)
    }
  })
  const stats = () =>
    page.evaluate(() => ({ encodes: window.proofLog.files.length, renders: window.proofLog.renders }))
  const closed = async () => {
    await expect(inspect).toHaveCount(0)
    await expect(dialog).toBeVisible()
    await expect
      .poll(() => page.evaluate(() => window.proofLog.images.every((image) => image.width === 0)))
      .toBe(true)
  }
  const checkCenter = async () => {
    // Compare the displayed crop with a separate 32 x 32 read of the exact
    // JPEG/PNG bytes, accounting for physical pixels under Windows scaling.
    await expect
      .poll(() =>
        canvas.evaluate((c) => {
          const image = window.proofLog.images.at(-1)
          const box = c.getBoundingClientRect(),
            view = c.parentElement.getBoundingClientRect()
          const dpr = window.devicePixelRatio
          if (
            c.width !== Math.min(image.width, Math.round(view.width * dpr)) ||
            c.height !== Math.min(image.height, Math.round(view.height * dpr)) ||
            Math.abs(c.width - box.width * dpr) > 1 ||
            Math.abs(c.height - box.height * dpr) > 1
          )
            return false
          const x = Math.floor(c.width / 2) - 16,
            y = Math.floor(c.height / 2) - 16
          const patch = document.createElement('canvas')
          patch.width = patch.height = 32
          const ctx = patch.getContext('2d')
          ctx.drawImage(
            image,
            Math.round((image.width - c.width) / 2) + x,
            Math.round((image.height - c.height) / 2) + y,
            32,
            32,
            0,
            0,
            32,
            32,
          )
          const expected = ctx.getImageData(0, 0, 32, 32).data
          const displayed = c.getContext('2d').getImageData(x, y, 32, 32).data
          return expected.every((value, i) => value === displayed[i])
        }),
      )
      .toBe(true)
  }
  const digest = () =>
    canvas.evaluate((c) =>
      c
        .getContext('2d')
        .getImageData(Math.floor(c.width / 2) - 16, Math.floor(c.height / 2) - 16, 32, 32)
        .data.reduce((hash, v) => (Math.imul(31, hash) + v) | 0, 3),
    )
  const save = async (suffix) => {
    const baseline = await stats()
    const bytes = await page.evaluate(
      async () => new Uint8Array(await window.proofLog.inspected.arrayBuffer()),
    )
    await dialog.getByLabel('后缀', { exact: true }).fill(suffix)
    await choose([out])
    await action('选择文件夹')
    await expect(zoom).toBeEnabled()
    await action('导出 1 张')
    await action('完成')
    assert.deepEqual(await stats(), baseline, '正式导出重复渲染或编码')
    const file = await readFile(join(out, 'IMG_3023' + suffix + '.jpg'))
    assert.ok(file.equals(Buffer.from(bytes)), '成片检查使用的文件与实际写入字节不同')
  }

  await open()
  await expect(zoom).toHaveCount(0)
  await action('预览本张')
  await expect(dialog.locator('.ex-jpeg-thumbnail')).toBeVisible()
  const first = await stats()
  assert.equal(first.encodes, 1)
  await zoom.click()
  await expect(canvas).toBeVisible()
  await expect(inspect.locator('.ep-spec')).toContainText('1536 × 1024 px · JPEG 95%')
  await expect(inspect.locator('.ep-look')).toHaveText('按当前编辑')
  await expect(btn('适应窗口', inspect)).toHaveAttribute('aria-pressed', 'true')
  const dpr = await page.evaluate(() => devicePixelRatio)
  await page.setViewportSize({
    width: Math.max(420, Math.min(1024, Math.floor(1270 / dpr))),
    height: Math.max(350, Math.min(668, Math.floor(860 / dpr))),
  })
  await btn('100%', inspect).click()
  await expect(canvas).toHaveAttribute('data-pan', 'true')
  await checkCenter()
  const center = await digest()
  const bounds = await canvas.boundingBox()
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
  await page.mouse.down()
  await page.mouse.move(bounds.x + bounds.width / 2 - 56, bounds.y + bounds.height / 2 - 36, { steps: 6 })
  await page.mouse.up()
  await expect.poll(digest).not.toBe(center)
  await page.keyboard.press('Home')
  await expect.poll(digest).toBe(center)
  await page.keyboard.press('ArrowRight')
  await expect.poll(digest).not.toBe(center)
  await canvas.dblclick()
  await expect(canvas).toHaveAttribute('data-actual', 'false')
  await canvas.dblclick({ position: { x: 15, y: 15 } })
  await expect(canvas).toHaveAttribute('data-actual', 'true')
  await expect.poll(digest).not.toBe(center)
  await page.keyboard.press('0')
  await expect(canvas).toHaveAttribute('data-actual', 'false')
  await page.keyboard.press('1')
  await checkCenter()
  await screenshot('jpeg-actual')
  await page.setViewportSize({ width: 480, height: 378 })
  await checkCenter()
  assert.ok(
    await inspect.evaluate((el) =>
      [el, ...el.querySelectorAll('header,footer')].every(
        (node) => node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1,
      ),
    ),
  )
  await screenshot('compact')
  await page.keyboard.press('Escape')
  await closed()
  assert.deepEqual(await stats(), first)
  assert.deepEqual(await readdir(out), [])
  assert.deepEqual(await catalog(), original)
  await page.setViewportSize({ width: 1200, height: 810 })
  await save('_手动')
  await expect(saved).toBeAttached()
  await expect.poll(async () => (await catalog()).exported).toBe(true)
  const after = await catalog()
  assert.deepEqual(after.edit, original.edit)

  // Switching to a temporary look, then changing codec and JPEG ceiling, must
  // never expose a stale button. A late decode after Esc must also be closed.
  await open()
  await dialog.getByLabel('导出时套用预设').selectOption({ label: '晨雾白纱' })
  await action('PNG')
  await action('预览本张')
  await expect(dialog.locator('.ex-png-thumbnail')).toBeVisible()
  const png = await stats()
  await page.evaluate(() => {
    window.proofLog.pause = true
  })
  await zoom.click()
  await expect.poll(() => page.evaluate(() => !!window.proofLog.resume)).toBe(true)
  await page.keyboard.press('Escape')
  await expect(inspect).toHaveCount(0)
  await page.evaluate(() => window.proofLog.resume())
  await closed()
  await zoom.click()
  await expect(canvas).toBeVisible()
  await expect(inspect.locator('.ep-look')).toHaveText('晨雾白纱')
  await expect(inspect.locator('.ep-spec')).toContainText('PNG')
  await btn('100%', inspect).click()
  await checkCenter()
  await btn('返回导出', inspect).click()
  await closed()
  assert.deepEqual(await stats(), png)
  await action('JPEG')
  await expect(zoom).toHaveCount(0)
  await dialog.getByRole('checkbox', { name: '限制文件大小' }).check()
  await action('试算本张')
  await expect(zoom).toBeEnabled()
  await dialog.getByLabel('质量上限').press('ArrowLeft')
  await expect(zoom).toHaveCount(0)
  await action('试算本张')
  await expect(dialog.locator('.ex-jpeg-thumbnail')).toBeVisible()
  await zoom.click()
  await expect(canvas).toBeVisible()
  await expect(inspect.locator('.ep-spec')).toContainText('JPEG 94%')
  await btn('100%', inspect).click()
  await checkCenter()
  assert.notEqual(await digest(), center)
  await btn('关闭成片检查', inspect).click()
  await closed()
  assert.equal((await stats()).renders, png.renders, '换编码方式不应重复渲染临时预设')
  await save('_套用')
  await expect(saved).toBeAttached()
  assert.deepEqual(await catalog(), after)
  console.log('普通与预设成片检查、100% 实像素、拖动、窄屏、Esc、解码释放和正式输出字节一致')
})
