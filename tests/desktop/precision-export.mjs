// Run after npm run build:editor. Optional argument: path to the Windows executable.
// Isolated catalog, synthetic DNG, real RAW decoder, IPC, inspector and file writes.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { inspectOwnTiff, outputSrgbIcc } from '../../desktop/export-color.mjs'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, openSettings, session, workspace } from './session.mjs'

// Bound the test double to this 80 x 120 synthetic RAW and its disposable
// Electron process. The decoder, render engine and export pipeline stay real.
const testBudgets = process.env.IMAGESTRIDE_TEST_PREVIEW_BUDGETS === '1'
async function previewBudget(app, page, availableGiB) {
  await app.evaluate(({ ipcMain }, availableGiB) => {
    ipcMain.removeHandler('studio:previewMemory')
    ipcMain.handle('studio:previewMemory', () => ({ ramGiB: 8, availableGiB }))
  }, availableGiB)
  // A headless runner can leave the editor unfocused while testing it.
  // This fixture measures foreground reuse. raw-navigation separately
  // asserts that a real pressure notification evicts the inactive sensor.
  await page.evaluate(() => {
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => true })
    Object.defineProperty(document, 'hidden', { configurable: true, value: false })
    window.dispatchEvent(new Event('focus'))
  })
  console.log('Synthetic preview budget', availableGiB, 'GiB available')
}
if (testBudgets) {
  const low = await workspace('precision-limited')
  const file = join(low.work, 'limited.dng')
  const bytes = Buffer.from(makeDng(6))
  await writeFile(file, bytes)
  await session(low, async ({ app, page, choose }) => {
    await previewBudget(app, page, 1)
    await choose([file])
    await page.keyboard.press('ControlOrMeta+o')
    await expect(page.locator('.isv-meta')).toContainText('limited.dng')
    await expect(page.locator('.isv-precision')).toHaveAttribute('title', /可用内存不足/)
    await expect.poll(async () => {
      const { events } = await page.evaluate(() => window.imageStride.diagnostics('view'))
      return events.map(line => JSON.parse(line)).some(row =>
        row.event === 'precision.limited' && row.reason === 'memory' && row.format === 'raw')
    }).toBe(true)
    assert.deepEqual(await readFile(file), bytes)
  })
}
const ctx = await workspace('precision-export')
const source = join(ctx.work, 'gradient.dng')
const original = Buffer.from(makeDng(6))
await writeFile(source, original)
await session(ctx, async ({ app, page, btn, choose, openDevelop, numeric }) => {
  if (testBudgets) await previewBudget(app, page, 5)
  const linear = []
  page.on('response', (response) => {
    if (response.ok() && new URL(response.url()).pathname.startsWith('/linear/'))
      linear.push(response.headers()['x-imagestride-frame'])
  })
  await choose([source])
  await page.keyboard.press('ControlOrMeta+o')
  await expect(page.locator('.isv-meta')).toContainText('gradient.dng')
  await expect(page.locator('.isv-meta')).toContainText('80 × 120')

  const workspaceStatus = page.locator('.isv-precision')
  await expect(workspaceStatus).toHaveAttribute('title', /高精度/)
  await expect(workspaceStatus).toHaveAttribute('aria-busy', 'false')
  assert.equal(linear.length, 1)
  for (const format of ['TIFF', 'PNG', 'JPEG']) {
    if (format === 'PNG') {
      await openDevelop('RAW 影调')
      await page.locator('.ac-profile').getByRole('checkbox', { name: /高光保护/ }).check()
      await expect(page.locator('.stage-progress')).toBeHidden()
      await numeric('曝光', -0.3)
      await expect(workspaceStatus).toHaveAttribute('aria-busy', 'false')
      const settings = await openSettings(page)
      await settings.getByLabel('界面语言').selectOption('en-US')
      await expect(page.locator('html')).toHaveAttribute('lang', 'en-US')
      await page.keyboard.press('Escape')
    }
    const english = format !== 'TIFF'
    const directory = join(ctx.work, format)
    await mkdir(directory)
    await choose([directory])
    await page.locator('.export-action').click()
    const dialog = page.getByRole('dialog', { name: english ? 'Export photos' : '导出照片' })
    const click = (name) => btn(name, dialog).click()
    await click(english ? 'Choose folder' : '选择文件夹')
    await expect(btn('TIFF', dialog)).toHaveCount(0)
    if (format === 'TIFF') {
      await dialog.locator('.ex-precision summary').click()
      await dialog.getByRole('checkbox', { name: '高精度处理' }).check()
      await expect(dialog).toContainText('线性 RAW 不自动提亮')
    } else {
      await expect(workspaceStatus).toHaveAttribute('title', /High precision/)
      await expect(dialog.locator('.ex-precision summary')).toContainText('Automatic precision')
    }
    await click(format)
    if (format === 'JPEG') {
      await dialog.getByRole('checkbox', { name: 'Limit file size' }).check()
      await dialog.locator('.ex-target select').selectOption('KiB')
      await dialog.getByLabel('File limit per photo').fill('1.5')
      await click('Estimate photo')
    } else await click(english ? 'Preview photo' : '预览本张')
    const backend = dialog.locator('.ex-precision-status')
    await expect(backend).toContainText(/CPU FP32|WebGPU/)
    const label = format === 'TIFF' ? 'TIFF 成片预览' : format === 'PNG' ? 'PNG preview' : 'JPEG estimate'
    await expect(dialog.locator('canvas[aria-label="' + label + '"]')).toBeVisible()
    const frame = JSON.parse(linear.at(-1))
    assert.equal(frame.format, 'rgb16')
    assert.equal(frame.byteOrder, 'le')
    assert.equal(frame.transfer, 'linear')
    assert.equal(frame.whiteLevel, 65535)
    assert.equal(frame.blackLevel, 0)
    assert.ok(frame.variant.version)
    assert.match(frame.variant.decoder, /^libraw-(native|wasm)$/)
    if (process.env.IMAGESTRIDE_REQUIRE_NATIVE) assert.equal(frame.variant.decoder, 'libraw-native')
    assert.equal(frame.variant.recover, english)
    assert.equal(frame.scale, undefined)
    console.log(frame.variant.decoder, frame.variant.version, frame.width, frame.height, frame.variant.recover, 'linear reads', linear.length)
    console.log(format, await backend.innerText(), await dialog.locator('.ex-proof').innerText())
    await click(english ? 'Zoom in' : '放大检查')
    const inspector = page.locator('.ep-dialog')
    await expect(inspector.locator('.ep-spec')).toContainText('80 × 120 px · ' + format)
    const canvas = inspector.locator('canvas')
    await expect(canvas).toBeVisible()
    await btn('100%', inspector).click()
    await expect(canvas).toHaveAttribute('data-actual', 'true')
    const proof = await canvas.evaluate((c) => Array.from(c.getContext('2d').getImageData(0, 0, c.width, c.height).data))
    await page.keyboard.press('Escape')
    assert.deepEqual(await readdir(directory), [])
    await click(english ? 'Export 1 photo' : '导出 1 张')
    await expect(dialog.locator('.ex-status')).toContainText(english ? 'Exported 1 photo' : '已导出 1 张照片')
    await click(english ? 'Done' : '完成')
    const files = await readdir(directory)
    assert.equal(files.length, 1)
    const bytes = await readFile(join(directory, files[0]))
    if (format === 'TIFF') {
      const { width, height, offset } = inspectOwnTiff(bytes)
      assert.deepEqual([width, height], [80, 120])
      assert.equal(proof.length, width * height * 4)
      const samples = new Set()
      for (let i = 0; i < width * height * 3; i++) {
        const sample = bytes.readUInt16LE(offset + 2 * i)
        samples.add(sample)
        assert.equal(proof[i + Math.floor(i / 3)], Math.round(sample / 257))
      }
      assert.ok(samples.size > 256)
    } else if (format === 'PNG') {
      const image = PNG.sync.read(bytes, { skipRescale: true })
      assert.deepEqual([image.width, image.height, image.depth], [80, 120, 16])
      assert.ok(new Set(image.data).size > 256)
      assert.ok(image.data.every((code, i) => proof[i] === Math.round(code / 257)))
    } else {
      assert.equal(bytes.readUInt16BE(0), 0xffd8)
      assert.ok(bytes.includes(outputSrgbIcc))
      assert.ok(bytes.length <= 1536)
    }
  }
  assert.equal(linear.length, 2, 'One native read per RAW variant across the workspace, proofs and writes')
  const { events } = await page.evaluate(() => window.imageStride.diagnostics('view'))
  const records = events.map(line => JSON.parse(line))
  assert.ok(records.some(row => row.event === 'raw.done' && row.linear && row.format === 'dng'))
  for (const event of ['precision.preview', 'precision.output']) {
    assert.ok(records.some(row => row.event === event && row.format === 'raw' &&
      (row.backend === 'WebGPU' || (row.backend === 'CPU' && row.reason))))
  }
  assert.ok(records.some(row => row.event === 'export.done'))
  assert.ok(!events.join('').includes('gradient.dng'))
  assert.deepEqual(await readFile(source), original)
})
