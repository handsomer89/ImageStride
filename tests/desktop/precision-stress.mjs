// Opt-in memory and IPC check. Build the editor and native RAW helper first.
// Set IMAGESTRIDE_TEST_MP=24 (default), 48 or 96. The synthetic DNG and TIFF
// together need ~192, 384 or 768 MB in the isolated workspace.
// No full-resolution pixel transfer to the test driver or decoded output copy.
import assert from 'node:assert/strict'
import { mkdir, open, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { tiffHeader } from '../../desktop/export-color.mjs'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, session, workspace } from './session.mjs'

// Optional local copy of the public CC0 S5IIX pair. Do not download
// automatically or write originals, models or pixel samples to a report.
const raw = process.env.IMAGESTRIDE_TEST_RW2
const sizes = { 24: [6000, 4000], 48: [8000, 6000], 96: [12000, 8000] }
const synthetic = sizes[process.env.IMAGESTRIDE_TEST_MP || '24']
assert.ok(Array.isArray(synthetic), 'IMAGESTRIDE_TEST_MP 应为 24、48 或 96')
const [width, height] = raw ? basename(raw) === 'P1055419.RW2' ? [12008, 8008] : [6008, 4008] : synthetic
if (raw) assert.match(basename(raw), /^P105541[59]\.RW2$/)
const ctx = await workspace('precision-stress')
const source = raw ? resolve(raw) : join(ctx.work, 'gradient-' + width + '.dng')
const folder = join(ctx.work, 'TIFF')
const report = { ms: {}, peakMiB: {}, samples: 0, errors: [], linear: [] }
const wait = { timeout: 300000 }
await mkdir(folder)
if (!raw) await writeFile(source, makeDng(1, width, height))
const original = await stat(source)

try {
  await session(ctx, async ({ page, app, btn, choose, numeric }) => {
    const dialog = page.getByRole('dialog', { name: '导出照片' })
    const click = (name) => btn(name, dialog).click()
    page.on('crash', () => {
      console.error('Renderer crashed')
      report.errors.push('Renderer crashed')
    })
    page.on('pageerror', (e) => report.errors.push(e.message))
    page.on('response', (response) => {
      if (response.ok() && new URL(response.url()).pathname.startsWith('/linear/'))
        report.linear.push(JSON.parse(response.headers()['x-imagestride-frame'] ?? 'null'))
    })
    // Simultaneous working sets in Electron's app metrics. Shared pages may be
    // counted repeatedly. The external LibRaw helper is excluded here.
    let phase = 'ready', pending
    async function sample(name) {
      const kib = await app.evaluate(({ app }) => app.getAppMetrics().reduce(
        (n, p) => n + p.memory.workingSetSize, 0,
      ))
      report.peakMiB[name] = Math.max(report.peakMiB[name] ?? 0, Math.round(kib / 1024))
      report.samples++
    }
    await sample(phase)
    const timer = setInterval(() => {
      pending ??= sample(phase).catch(() => {}).finally(() => { pending = undefined })
    }, 150)
    async function measure(name, work) {
      phase = name
      console.log('Start', phase, Date.now())
      const start = performance.now()
      try {
        await work()
      } finally {
        report.ms[name] = Math.round(performance.now() - start)
        console.log(name, report.ms[name], 'ms', report.peakMiB[name], 'MiB')
      }
    }
    try {
      await choose([source])
      await measure('import', async () => {
        await page.keyboard.press('ControlOrMeta+o')
        await expect(page.locator('.isv-meta')).toContainText(basename(source), wait)
        await expect(page.locator('.isv-precision')).toHaveAttribute('title', /高精度/, wait)
        report.memory = await page.evaluate(async () => ({
          ...(await window.imageStride.previewMemory()), compact: window.imageStride.compact,
        }))
        console.log('Memory', report.memory, 'proxy', await page.locator('.isv-photo canvas').first()
          .evaluate(c => [c.width, c.height]))
        await expect(page.locator('dialog.blocker:visible, .stage-progress:visible')).toHaveCount(0, wait)
        await expect(page.locator('.export-action')).toBeEnabled(wait)
      })
      if (process.env.IMAGESTRIDE_TEST_CLASSIC === '1') {
        await measure('classic', async () => {
          await numeric('亮度降噪', 60)
          await numeric('颜色降噪', 70)
          await numeric('减少彩斑', 50)
          await numeric('锐化数量', 25)
          await numeric('锐化蒙版', 45)
          const status = page.locator('.isv-precision')
          await expect(status).toHaveAttribute('aria-busy', 'false', wait)
          await expect(status).toHaveAttribute('title', /高精度/, wait)
          report.cores = await page.evaluate(() => navigator.hardwareConcurrency)
        })
      }
      await choose([folder])
      await measure('settings', async () => {
        await page.locator('.export-action').click()
        await click('选择文件夹')
        await dialog.locator('.ex-precision summary').click()
        await dialog.getByRole('checkbox', { name: '高精度处理' }).check()
        await click('TIFF')
        const size = dialog.getByLabel('输出尺寸', { exact: true })
        await size.selectOption('full')
        await expect(size).toHaveValue('full')
      })
      await measure('preview', async () => {
        await click('预览本张')
        await expect(dialog.locator('.ex-precision-status, .ex-proof[role=alert], .ex-status .ex-warning').first()).toBeVisible(wait)
        report.backend = await dialog.locator('.ex-preview').innerText()
        console.log(report.backend)
        assert.match(report.backend, /CPU FP32|WebGPU/)
        await expect(dialog.locator('canvas[aria-label="TIFF 成片预览"]')).toBeVisible(wait)
        await expect(btn('放大检查', dialog)).toBeVisible()
        assert.deepEqual(await readdir(folder), [])
        assert.equal(report.linear[0]?.variant.decoder, 'libraw-native')
        assert.deepEqual([report.linear[0].width, report.linear[0].height], [width, height])
      })
      await measure('export', async () => {
        await click('导出 1 张')
        await expect(btn('完成', dialog).or(btn('重试失败项', dialog)).or(dialog.locator('.ex-status .ex-warning')).first()).toBeVisible(wait)
        assert.match(await dialog.locator('.ex-status').innerText(), /已导出 1 张照片/)
      })
      await click('完成')
      // A low-RAM profile can release the sensor after creating its proxy.
      assert.ok(report.linear.length === 1 || report.linear.length === 2)
      assert.ok(report.linear.every(frame => frame.variant.decoder === 'libraw-native'))
    } catch (error) {
      if (!page.isClosed()) report.message = await page.locator('body').innerText({ timeout: 1500 })
        .then(s => s.slice(-950)).catch(() => 'Renderer unavailable')
      throw error
    } finally {
      clearInterval(timer)
      await pending
    }
  })
  const files = await readdir(folder)
  assert.equal(files.length, 1)
  const file = await open(join(folder, files[0]), 'r')
  try {
    const expected = tiffHeader(width, height)
    const head = Buffer.alloc(expected.length)
    const { bytesRead } = await file.read(head, 0, head.length, 0)
    assert.equal(bytesRead, expected.length)
    assert.ok(head.equals(expected))
    const bits = head.readUInt32LE(10 + 2 * 12 + 8)
    report.bpc = [0, 2, 4].map(i => head.readUInt16LE(bits + i))
    report.size = (await file.stat()).size
    const row = Buffer.alloc(width * 6)
    await file.read(row, 0, row.length, expected.length + Math.floor(height / 2) * row.length)
    const codes = new Set()
    for (let i = 0; i < row.length; i += 2) codes.add(row.readUInt16LE(i))
    report.unique = codes.size
    assert.ok(codes.size > 256)
    assert.deepEqual(report.bpc, [16, 16, 16])
    assert.equal(report.size, expected.length + width * height * 6)
  } finally {
    await file.close()
  }
  const after = await stat(source)
  assert.equal(after.size, original.size)
  assert.equal(after.mtimeMs, original.mtimeMs)
  assert.deepEqual(report.errors, [])
  report.passed = true
} catch (error) {
  report.errors.push(String(error).slice(0, 1200))
  process.exitCode = 1
} finally {
  console.log(JSON.stringify(report))
  await writeFile(join(ctx.work, 'report.json'), JSON.stringify(report, null, 2))
}
