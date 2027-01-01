// Hold a synthetic photo at its real PNG encoder to deterministically exercise
// editing, cancellation and retries. Use the real picker, exporter and catalog.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'

const preview = process.argv.includes('--with-preview')
const ctx = await workspace('export-task', preview ? ['detail'] : [])
const names = ['任务一.png', '任务二.png', '任务三.png', '继续编辑.png']
const outputs = names.map((name) => name.replace('.png', '_精修.png'))
const originals = []
for (const [index, name] of names.entries()) {
  const image = new PNG({ width: 402, height: 262 })
  for (let j = 0; j < image.data.length; j += 4) image.data.set([40 + index * 23, 102, 168, 255], j)
  const data = PNG.sync.write(image)
  originals.push(data)
  await writeFile(join(ctx.work, name), data)
}
const folders = ['后台', '失败', '重试', '取消'].map((name) => join(ctx.work, name))
for (const folder of folders) await mkdir(folder)

async function intercept(page, { hold = 0, reject = [] }) {
  await page.evaluate(
    ({ hold, reject }) => {
      const send = Worker.prototype.postMessage
      let n = 0
      const end = Math.max(hold, ...reject)
      const gate = (window.exportTest = { waiting: false })
      Worker.prototype.postMessage = function (message, ...args) {
        if (message?.format !== 'image/png') return send.call(this, message, ...args)
        n++
        if (n === end) Worker.prototype.postMessage = send
        if (reject.includes(n)) {
          const receive = this.onmessage
          return queueMicrotask(() => receive.call(this, { data: { error: '编码失败，请减小输出尺寸后重试' } }))
        }
        if (n !== hold) return send.call(this, message, ...args)
        gate.waiting = true
        gate.release = () => send.call(this, message, ...args)
      }
    },
    { hold, reject },
  )
}

await session(ctx, async ({ page, btn, choose, panel, numeric, screenshot, openDevelop }) => {
  const dialog = page.getByRole('dialog', { name: '导出照片' })
  const action = page.locator('.export-action')
  const list = dialog.getByRole('region', { name: '导出列表' })
  const click = (label) => btn(label, dialog).click()
  const ready = () => expect.poll(() => page.evaluate(() => window.exportTest?.waiting)).toBe(true)
  const release = () => page.evaluate(() => window.exportTest.release())
  const select = async (folder) => {
    await btn(names[0]).click()
    for (const name of names.slice(1, 3)) await btn(name).click({ modifiers: ['Control'] })
    await action.click()
    await choose([folder])
    await click('选择文件夹')
    await click('PNG')
  }
  const finished = async () => {
    await expect(btn('完成', dialog)).toBeVisible()
    await expect(dialog.locator('.ex-status')).toContainText('已导出 3 张照片')
    await click('完成')
    await expect(dialog).toBeHidden()
  }
  const checkFiles = async (folder, indices) =>
    assert.deepEqual((await readdir(folder)).sort(), indices.map((i) => outputs[i]).sort())
  await choose(names.map((name) => join(ctx.work, name)))
  await page.keyboard.press('Control+o')
  for (const name of names) await expect(btn(name)).toBeVisible()

  // Edit a queued photo and an unrelated photo while the first image is held.
  await select(folders[0])
  await intercept(page, { hold: 1 })
  await click('后台导出')
  await ready()
  await expect(dialog).toBeHidden()
  await expect(action).toHaveAccessibleName(/导出列表 · 正在导出/)
  await page.setViewportSize({ width: 1024, height: 668 })
  await btn(names[1]).click()
  await numeric('曝光', 0.75)
  await expect(action).toBeInViewport({ ratio: 1 })
  await screenshot('background-editing')
  await action.click()
  await expect(list).toContainText('处理中')
  await expect(list).toContainText(outputs[2])
  await expect(list).not.toContainText(outputs[3])
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await btn(names[3]).click()
  await numeric('曝光', 0.25)

  // A project with no photos must still expose the running job.
  await page.getByTitle('返回主页', { exact: true }).click()
  await btn('新建项目').click()
  await page.getByLabel('项目名称', { exact: true }).fill('并行工作')
  await btn('创建项目').click()
  await expect(page.locator('.empty h2')).toHaveText('并行工作')
  await expect(action).toBeEnabled()
  await release()
  await expect(action).toHaveAccessibleName(/导出列表 · 导出完成/)
  await action.click()
  await expect(dialog.locator('.ex-summary')).toContainText('夏日原野')
  await finished()
  await expect(action).toBeDisabled()
  await checkFiles(folders[0], [0, 1, 2])
  for (const i of [0, 1, 2]) {
    const png = PNG.sync.read(await readFile(join(folders[0], outputs[i])))
    assert.ok(png.data.equals(PNG.sync.read(originals[i]).data), '后台导出使用了后续编辑')
  }
  await expect(page.getByText('已保存到本机', { exact: true })).toBeAttached()
  await page.getByTitle('返回主页', { exact: true }).click()
  await btn('打开项目「夏日原野」').click()
  await expect(btn(names[3])).toBeVisible()
  const snapshot = await page.evaluate(async (names) => {
    const lib = await window.imageStride.load()
    const project = lib.projects.find((p) => p.id === 'demo')
    return {
      active: lib.projects.find((p) => p.id === lib.active).name,
      current: project.photos.find((p) => p.id === project.current).name,
      photos: names.map((name) => {
        const photo = project.photos.find((p) => p.name === name)
        return [photo.exported, photo.edit.values.exposure]
      }),
    }
  }, names)
  assert.deepEqual(snapshot, {
    active: '夏日原野',
    current: names[3],
    photos: [
      [true, 0],
      [false, 0.75],
      [true, 0],
      [false, 0.25],
    ],
  })
  await page.setViewportSize({ width: 1440, height: 900 })

  // Two failures and one successful write. Retry only failures to another folder.
  await select(folders[1])
  // A codec error normally falls back. Strict output must expose per-photo failures.
  await dialog.locator('.ex-precision summary').click()
  await dialog.getByRole('checkbox', { name: '高精度处理' }).check()
  await intercept(page, { reject: [1, 3] })
  await click('导出 3 张')
  await expect(btn('重试失败项', dialog)).toBeVisible()
  await click('失败 2')
  await expect(list.locator('.failed')).toHaveCount(2)
  await expect(list).toContainText('编码失败')
  await expect(list).not.toContainText(outputs[1])
  await screenshot('failed-files')
  await click('调整剩余项')
  await dialog.getByLabel('输出尺寸').selectOption('edge')
  await dialog.getByLabel('长边像素').fill('201')
  const dimensions = dialog.locator('.ex-preview')
  await expect(dimensions).toContainText('201 × 131 px')
  await click('返回列表')
  await click('继续编辑')
  await btn(names[3]).click()
  await expect(action).toHaveAccessibleName(/导出失败/)
  await action.click()
  await choose([folders[2]])
  await click('更改文件夹')
  await click('重试失败项')
  await expect(list).toContainText('先前选择的文件夹')
  await expect(btn('完成', dialog)).toBeVisible()
  await list.getByText(outputs[1], { exact: true }).click()
  await expect(dimensions).toContainText('402 × 262 px')
  await list.getByText(outputs[2], { exact: true }).click()
  await expect(dimensions).toContainText('201 × 131 px')
  await finished()
  await checkFiles(folders[1], [1])
  await checkFiles(folders[2], [0, 2])
  for (const [index, folder] of [folders[2], folders[1], folders[2]].entries()) {
    const png = PNG.sync.read(await readFile(join(folder, outputs[index])))
    assert.deepEqual([png.width, png.height], index === 1 ? [402, 262] : [201, 131])
  }

  // Cancel at the second encode, then resume without re-exporting the first.
  await select(folders[3])
  await intercept(page, { hold: 2 })
  await click('导出 3 张')
  await ready()
  await click('继续编辑')
  await expect(dialog).toBeHidden()
  await action.click()
  await click('取消导出')
  await release()
  await expect(btn('继续导出 2 张', dialog)).toBeEnabled()
  await checkFiles(folders[3], [0])
  await click('继续编辑')
  await expect(action).toHaveAccessibleName(/导出已暂停/)
  await action.click()
  await click('继续导出 2 张')
  await finished()
  await checkFiles(folders[3], [0, 1, 2])
  if (preview) {
    // Delay the actual first worker send, then request a detail review for a
    // different photo. Do not change either payload or either worker response.
    const parallel = join(ctx.work, '并发预览')
    const exportedRed = PNG.sync.read(originals[0]).data[0]
    const previewRed = PNG.sync.read(originals[2]).data[0]
    assert.notEqual(exportedRed, previewRed)
    await mkdir(parallel)
    await btn(names[0]).click()
    await action.click()
    await choose([parallel])
    await click('选择文件夹')
    await click('PNG')
    await page.evaluate(() => {
      const send = Worker.prototype.postMessage
      const gate = (window.workerTest = { colors: [], sourceReady: false })
      Worker.prototype.postMessage = function (packet, ...rest) {
        const source = packet?.source && 'maxEdge' in packet ? packet.source : packet?.input
        if (source?.width === 402 && source?.height === 262 && packet.edit) {
          gate.colors.push(source.transfer === 'srgb' ? new Uint16Array(source.data)[0] / 257 : source.data[0])
          if (gate.colors.length === 1) {
            gate.release = () => send.call(this, packet, ...rest)
            return
          }
          Worker.prototype.postMessage = send
        }
        return send.call(this, packet, ...rest)
      }
    })
    await click('后台导出')
    await expect.poll(() => page.evaluate(() => window.workerTest.colors)).toEqual([exportedRed])
    await btn(names[2]).click()
    await panel('调色')
    await openDevelop('超清放大')
    const open = btn('预览细节')
    await expect(open).toBeVisible()
    await page.evaluate(() => {
      const draw = CanvasRenderingContext2D.prototype.drawImage
      CanvasRenderingContext2D.prototype.drawImage = function (image, ...rest) {
        draw.call(this, image, ...rest)
        if (image instanceof ImageBitmap && this.canvas.width === 402 && this.canvas.height === 262) {
          CanvasRenderingContext2D.prototype.drawImage = draw
          window.workerTest.sourceReady = true
        }
      }
    })
    await open.click()
    await expect.poll(() => page.evaluate(() => window.workerTest.sourceReady)).toBe(true)
    assert.equal(await page.evaluate(() => window.workerTest.colors[0]), exportedRed)
    await page.evaluate(() => window.workerTest.release())
    const review = page.getByRole('dialog', { name: '高清细节对比' })
    await expect(review).toBeVisible()
    await expect
      .poll(() =>
        review
          .locator('.dr-map canvas')
          .evaluate((canvas) => canvas.getContext('2d').getImageData(4, 4, 1, 1).data[0]),
      )
      .toBe(previewRed)
    assert.deepEqual(await page.evaluate(() => window.workerTest.colors), [exportedRed, previewRed])
    await btn('关闭高清细节对比', review).click()
    await action.click()
    await click('完成')
    const first = PNG.sync.read(await readFile(join(parallel, outputs[0])))
    assert.ok(first.data.equals(PNG.sync.read(originals[0]).data))
    console.log('高精度导出与另一张照片的超清预览并发，输入和返回互不串图')
  }
  for (const [index, name] of names.entries())
    assert.ok(originals[index].equals(await readFile(join(ctx.work, name))))
  console.log('后台编辑、跨项目恢复、版本角标、失败重试、换目录、取消与继续均通过')
})
