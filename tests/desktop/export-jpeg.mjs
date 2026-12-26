// node tests/desktop/export-jpeg.mjs [path/to/ImageStride.exe]
// Compare actual browser JPEG bytes with the final desktop files. The isolated
// fixture contains deterministic noise, a flat patch and a 50% alpha patch.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('export-jpeg')
const names = ['杂色.png', '纯色.png', '透明.png']
const folders = ['单张', '混合', '透明导出'].map((name) => join(ctx.work, name))
for (const folder of folders) await mkdir(folder)
let seed = 49
const next = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24
for (const [index, name] of names.entries()) {
  const image = new PNG({ width: 640, height: 400 })
  for (let i = 0; i < image.data.length; i += 4)
    image.data.set(index ? [0, 0, 255, index === 2 ? 128 : 255] : [next(), next(), next(), 255], i)
  await writeFile(join(ctx.work, name), PNG.sync.write(image))
}

await session(ctx, async ({ page, btn, choose, screenshot }) => {
  const dialog = page.getByRole('dialog', { name: '导出照片' })
  const open = () => page.locator('.export-action').click()
  const click = (label) => btn(label, dialog).click()
  const pick = async (folder) => {
    await choose([folder])
    await click('选择文件夹')
  }
  const enabled = dialog.getByRole('checkbox', { name: '限制文件大小' })
  const unit = dialog.getByLabel('文件大小单位')
  const value = dialog.getByLabel('每张文件上限')
  const plan = dialog.getByLabel('导出方案', { exact: true })
  const proof = dialog.locator('.ex-proof')
  const preset = '画册小样'
  await choose(names.map((name) => join(ctx.work, name)))
  await page.keyboard.press('Control+o')
  for (const name of names) await expect(btn(name)).toBeVisible()
  await btn(names[0]).click()
  await open()
  await expect(enabled).not.toBeChecked()
  await expect(value).toHaveCount(0)
  await enabled.check()
  const quality = dialog.getByRole('slider', { name: '质量上限' })
  await expect(quality).toHaveValue('95')
  await value.fill('0')
  await expect(btn('试算本张', dialog)).toBeDisabled()
  await expect(btn('保存方案', dialog)).toBeDisabled()
  await unit.selectOption('KiB')
  await value.fill('96')

  // Observe unmodified bytes. Holding just the first callback below exercises
  // cancellation at a deterministic boundary without changing encoder results.
  await page.evaluate(() => {
    const log = (window.jpegTest = { calls: [], renders: 0, hold: true })
    const encode = HTMLCanvasElement.prototype.toBlob
    HTMLCanvasElement.prototype.toBlob = function (done, format, quality) {
      if (format !== 'image/jpeg' || this.width !== 640 || this.height !== 400)
        return encode.call(this, done, format, quality)
      return encode.call(
        this,
        (blob) => {
          log.calls.push({ quality: Math.round(quality * 100), blob })
          if (!log.hold) return done(blob)
          log.hold = false
          log.resume = () => done(blob)
        },
        format,
        quality,
      )
    }
    const send = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message, ...args) {
      if (message?.input?.width === 640 && message?.input?.height === 400 && message.edit) log.renders++
      return send.call(this, message, ...args)
    }
  })
  const stats = () =>
    page.evaluate(() => ({
      renders: window.jpegTest.renders,
      calls: window.jpegTest.calls.length,
    }))
  await click('试算本张')
  await expect.poll(() => page.evaluate(() => !!window.jpegTest.resume)).toBe(true)
  await click('取消试算')
  await page.evaluate(() => window.jpegTest.resume())
  await expect(btn('试算本张', dialog)).toBeEnabled()
  await expect(proof).toHaveCount(0)
  assert.equal((await stats()).calls, 1)

  async function trial() {
    const before = await stats()
    await click('试算本张')
    await expect(proof).toContainText('质量')
    await expect(dialog.locator('.ex-jpeg-thumbnail')).toBeVisible()
    const after = await stats()
    assert.ok(after.calls > before.calls && after.calls - before.calls <= 11)
    const q = Number((await proof.innerText()).match(/质量\s*(\d+)%/)?.[1])
    const bytes = Number((await proof.getAttribute('title')).split(' ')[0])
    return { q, bytes, ...after }
  }
  const initial = await trial()
  assert.ok(initial.bytes <= 96 * 1024 && initial.q > 0 && initial.q < 95)
  await quality.press('ArrowLeft')
  await expect(proof).toHaveCount(0)
  await unit.selectOption('MiB')
  await value.fill('0.0625')
  const final = await trial()
  assert.equal(final.renders, initial.renders)
  assert.ok(final.bytes <= 64 * 1024 && final.q > 0 && final.q <= 94)
  const reference = await page.evaluate(async ({ q, bytes }) => {
    const call = window.jpegTest.calls.findLast((item) => item.quality === q && item.blob.size === bytes)
    return new Uint8Array(await call.blob.arrayBuffer())
  }, final)
  await screenshot('jpeg-proof')
  await click('保存方案')
  await dialog.getByLabel('方案名称').fill(preset)
  await click('确认保存')
  await pick(folders[0])
  await click('导出 1 张')
  await expect(btn('完成', dialog)).toBeVisible()
  await expect(proof).toContainText('已写入')
  assert.deepEqual(await stats(), { renders: final.renders, calls: final.calls })
  const actual = await readFile(join(folders[0], '杂色_精修.jpg'))
  assert.ok(actual.equals(Buffer.from(reference)), '正式输出与试算 JPEG 不符')
  assert.deepEqual(
    await page.evaluate(async (data) => {
      const image = await createImageBitmap(new Blob([data]))
      return [image.width, image.height]
    }, new Uint8Array(actual)),
    [640, 400],
  )
  await click('完成')

  // A flat image fits at full size. Its noisy neighbour must fail without
  // leaving a file. Relax the ceiling and retry the failed photo only.
  await btn(names[1]).click({ modifiers: ['Control'] })
  await open()
  await click('沿用上次')
  await expect(value).toHaveValue('0.0625')
  await expect(unit).toHaveValue('MiB')
  await expect(quality).toHaveValue('94')
  await expect(btn('导出 2 张', dialog)).toBeDisabled()
  await unit.selectOption('KiB')
  await value.fill('3')
  if (!(await dialog.locator('.ex-filename').innerText()).includes('杂色')) await click('下一张')
  await click('试算本张')
  await expect(proof).toContainText('超过 3 KiB')
  await pick(folders[1])
  await click('导出 2 张')
  await expect(btn('重试失败项', dialog)).toBeVisible()
  await expect(dialog.locator('.ex-run-items .failed')).toContainText('超过 3 KiB')
  assert.deepEqual(await readdir(folders[1]), ['纯色_精修.jpg'])
  const flat = await readFile(join(folders[1], '纯色_精修.jpg'))
  assert.ok(flat.length <= 3 * 1024)
  await screenshot('jpeg-oversize')
  await click('调整剩余项')
  await value.fill('96')
  await click('重试失败项')
  await click('完成')
  assert.equal((await readdir(folders[1])).length, 2)
  assert.ok(flat.equals(await readFile(join(folders[1], '纯色_精修.jpg'))))
  assert.ok((await readFile(join(folders[1], '杂色_精修.jpg'))).length <= 96 * 1024)

  // Loading a JPEG plan cannot make a transparent source lose its alpha.
  await btn(names[2]).click()
  await open()
  await plan.selectOption({ label: preset })
  await expect(btn('JPEG', dialog)).toBeDisabled()
  await expect(btn('PNG', dialog)).toHaveAttribute('aria-pressed', 'true')
  await expect(enabled).toHaveCount(0)
  await pick(folders[2])
  await click('导出 1 张')
  await click('完成')
  const alpha = PNG.sync.read(await readFile(join(folders[2], '透明_精修.png')))
  assert.equal(alpha.data[3], 128)
  const settings = await page.evaluate(() => JSON.parse(localStorage.getItem('imagestride.export.v1')))
  assert.equal(settings.last.jpegLimit, undefined)
  assert.deepEqual(settings.presets[0].settings.jpegLimit, { value: 0.0625, unit: 'MiB' })
  console.log('JPEG 限额、真实试算、取消、复用、超限失败与 PNG 透明保护通过', final)
})
