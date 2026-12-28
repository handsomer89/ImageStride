// Opt-in memory and IPC check. Build the editor and native RAW helper first.
// Uses one generated DNG, an isolated profile and ~800 MB of output/fixture disk.
// No full-resolution pixel transfer to the test driver or decoded output copy.
import assert from 'node:assert/strict'
import { mkdir, open, readdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tiffHeader } from '../../desktop/export-color.mjs'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, session, workspace } from './session.mjs'

const width = 12000, height = 8000
const ctx = await workspace('precision-96mp')
const source = join(ctx.work, 'gradient-96mp.dng')
const folder = join(ctx.work, 'TIFF')
const report = { ms: {}, peakMiB: {}, samples: 0, errors: [], linear: [] }
const wait = { timeout: 300000 }
await mkdir(folder)
await writeFile(source, makeDng(1, width, height))
const original = await stat(source)

try {
  await session(ctx, async ({ page, app, btn, choose }) => {
    const dialog = page.getByRole('dialog', { name: '导出照片' })
    const click = (name) => btn(name, dialog).click()
    page.on('crash', () => {
      console.error('Renderer crashed')
      report.errors.push('Renderer crashed')
    })
    page.on('pageerror', (e) => report.errors.push(e.message))
    page.on('response', (response) => {
      if (new URL(response.url()).pathname.startsWith('/linear/'))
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
        await page.keyboard.press('Control+o')
        await expect(page.locator('.isv-meta')).toContainText('gradient-96mp.dng', wait)
        await expect(page.locator('.isv-meta')).toContainText(/12,?000 × 8,?000/, wait)
        await expect(page.locator('dialog.blocker:visible, .stage-progress:visible')).toHaveCount(0, wait)
        await expect(page.locator('.export-action')).toBeEnabled(wait)
      })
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
      assert.equal(report.linear.length, 1)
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
