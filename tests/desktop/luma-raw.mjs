// Run after build:editor. The rotated DNG always runs. Optionally also set
// IMAGESTRIDE_TEST_RW2 to a local copy of the CC0 S5IIX 24 MP P1055415.RW2.
// Separate, disposable profiles. Never download or report source pixels.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { decodeRawLinear } from '../../desktop/raw.cjs'
import { outputSrgbIcc, tiffHeader } from '../../desktop/export-color.mjs'
import { blank } from '../../src/core/model.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'
import { readPng16 } from '../../src/engine/precision/png.ts'
import { makeProxy, readProxy } from '../../src/engine/precision/proxy.ts'
import { fromRawFrame } from '../../src/engine/precision/surface.ts'
import { makeDng } from '../fixtures/dng.mjs'
import { expect, session, workspace } from './session.mjs'

const wait = { timeout: 180000 }
const contrast = { ...blank(), curves: { luma: [[0, 0], [64, 45], [128, 128], [192, 211], [255, 255]] } }

async function fingerprint(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return { hash: hash.digest('hex'), modified: (await stat(file)).mtimeMs }
}

// Read all the tiny fixture or only a central patch of a real photo. The
// inspector tiles publish their position. The 100% proof starts centred.
async function sample(canvas, full) {
  return canvas.evaluate((c, size) => {
    const width = Number(c.dataset.imageWidth ?? size?.[0] ?? c.width)
    const height = Number(c.dataset.imageHeight ?? size?.[1] ?? c.height)
    const left = Number(c.dataset.offsetX ?? Math.round((width - c.width) / 2))
    const top = Number(c.dataset.offsetY ?? Math.round((height - c.height) / 2))
    const w = Math.min(width, 128), h = Math.min(height, 128)
    const x = Math.floor((width - w) / 2), y = Math.floor((height - h) / 2)
    if (x < left || y < top || x + w > left + c.width || y + h > top + c.height)
      throw Error('Sample is outside the viewport')
    const rgba = c.getContext('2d').getImageData(x - left, y - top, w, h).data
    const pixels = Array.from(rgba.filter((_, i) => i % 4 !== 3))
    return { width, height, x, y, w, h, pixels }
  }, full)
}

// The only edit is pointwise. Feed the same patch to the FP32 CPU renderer
// without allocating a second full-size output or scanning the whole RW2.
function reference(input, patch, edit = contrast) {
  const { width, height, x, y, w, h } = patch
  assert.deepEqual([input.width, input.height], [width, height])
  const data = new Uint16Array(w * h * 3)
  for (let j = 0; j < h; j++) {
    const i = ((y + j) * width + x) * 3
    data.set(input.data.subarray(i, i + 3 * w), j * 3 * w)
  }
  return renderCpu({ ...input, width: w, height: h, data }, edit, 0).data
}

function compare(label, actual, expected, depth = 8) {
  assert.equal(actual.length, expected.length)
  let sum = 0, peak = 0
  for (let i = 0; i < actual.length; i++) {
    const delta = Math.abs(actual[i] - (depth === 16 ? expected[i] : Math.round(expected[i] / 257)))
    sum += delta
    peak = Math.max(peak, delta)
  }
  const mae = sum / actual.length
  console.log(label, { depth, samples: actual.length, peak, mae: +mae.toFixed(4) })
  if (label === 'JPEG') assert.ok(mae < 2.5 && peak < 20)
  else assert.ok(peak <= (depth === 16 ? 2 : 1), label + ' differs from CPU')
}

async function tiffPatch(path, { width, height, x, y, w, h }) {
  const file = await open(path, 'r')
  try {
    const header = tiffHeader(width, height)
    const head = Buffer.alloc(header.length)
    await file.read(head, 0, head.length, 0)
    assert.ok(head.equals(header) && head.includes(outputSrgbIcc))
    const bits = head.readUInt32LE(10 + 2 * 12 + 8)
    assert.deepEqual([0, 2, 4].map(i => head.readUInt16LE(bits + i)), [16, 16, 16])
    assert.equal((await file.stat()).size, header.length + width * height * 6)
    const bytes = Buffer.alloc(w * h * 6)
    for (let j = 0; j < h; j++) {
      const start = header.length + ((y + j) * width + x) * 6
      const { bytesRead } = await file.read(bytes, j * w * 6, w * 6, start)
      assert.equal(bytesRead, w * 6)
    }
    const codes = Uint16Array.from({ length: w * h * 3 }, (_, i) => bytes.readUInt16LE(2 * i))
    assert.ok(new Set(codes).size > 256 && codes.some(v => v % 257))
    return codes
  } finally {
    await file.close()
  }
}

async function run(external) {
  const ctx = await workspace('luma-raw')
  const source = external ? resolve(external) : join(ctx.work, 'gradient.dng')
  if (!external) await writeFile(source, makeDng(6))
  const before = await fingerprint(source)
  const size = external ? [6008, 4008] : [80, 120]
  const reads = [], proofs = {}, files = {}, samples = {}
  let ordinary = 0, revisions = 0
  await session(ctx, async ({ page, choose, panel, btn, canvas }) => {
    page.on('response', response => {
      const { pathname } = new URL(response.url())
      if (pathname.startsWith('/linear/')) reads.push(JSON.parse(response.headers()['x-imagestride-frame'] ?? 'null'))
      if (pathname.startsWith('/linear-revision/')) revisions++
      if (pathname.startsWith('/photo/')) ordinary++
    })
    const viewer = page.locator('.isv-viewer')
    const status = viewer.locator('.isv-precision')
    const ready = async () => {
      await expect(status).toHaveAttribute('title', /高精度/, wait)
      await expect(status).toHaveAttribute('aria-busy', 'false', wait)
    }
    await choose([source])
    await page.keyboard.press('Control+o')
    await expect(viewer.locator('.isv-meta')).toContainText(basename(source), wait)
    await ready()
    assert.equal(reads.length, 1)
    assert.deepEqual([reads[0].width, reads[0].height], size)
    if (process.env.IMAGESTRIDE_REQUIRE_NATIVE) assert.equal(reads[0].variant.decoder, 'libraw-native')
    console.log('import', size, reads[0].variant, await status.getAttribute('title'))
    await panel('曲线')
    const channels = page.locator('.cv-channels')
    await expect(channels.locator('button')).toHaveText(['RGB', '明度', '红', '绿', '蓝'])
    await btn('明度', channels).click()
    await expect(channels.locator('b')).toHaveCount(0)
    const styles = page.locator('.cv-styles')
    const edited = viewer.locator('.isv-pixel-tile[data-side=edited]')
    const automatic = async () => {
      await btn('100%', viewer).click()
      await expect(viewer).toHaveAttribute('data-preview', 'ready', wait)
      const patch = await sample(edited)
      await btn('适应', viewer).click()
      await expect(viewer).toHaveAttribute('data-preview', 'proxy')
      return patch
    }
    samples.base = await sample(canvas)
    if (external) samples.baseHD = await automatic()
    const style = async name => {
      await btn(name, styles).click()
      await expect(channels.locator('b')).toHaveCount(name === '线性' ? 0 : 1)
      await ready()
      return sample(canvas)
    }
    samples.after = await style('对比')
    assert.ok(samples.after.pixels.some((v, i) => Math.abs(v - samples.base.pixels[i]) > 5))
    if (external) samples.afterHD = await automatic()
    const restored = await style('线性')
    assert.ok(restored.pixels.every((v, i) => v === samples.base.pixels[i]))
    const reapplied = await style('对比')
    assert.ok(reapplied.pixels.every((v, i) => v === samples.after.pixels[i]))
    await expect(btn('明度', channels).locator('b')).toHaveCount(1)
    await btn('原片检查', viewer).click()
    await expect(viewer).toHaveAttribute('data-inspection', 'ready', wait)
    samples.inspection = await sample(edited)
    await page.keyboard.down('Space')
    const original = viewer.locator('.isv-pixel-tile[data-side=original]')
    await expect(original).toBeVisible(wait)
    samples.original = await sample(original)
    await page.keyboard.up('Space')
    await expect(edited).toBeVisible(wait)
    await page.keyboard.press('Escape')
    await ready()
    console.log('preview', [samples.after.width, samples.after.height], { linear: reads.length, ordinary, revisions })

    for (const format of external ? ['TIFF'] : ['TIFF', 'PNG', 'JPEG']) {
      const dir = join(ctx.work, format)
      await mkdir(dir)
      await choose([dir])
      await page.locator('.export-action').click()
      const dialog = page.getByRole('dialog', { name: '导出照片' })
      const click = name => btn(name, dialog).click()
      await click('选择文件夹')
      if (format === 'TIFF') {
        await dialog.locator('.ex-precision summary').click()
        await dialog.getByRole('checkbox', { name: '高精度处理' }).check()
      }
      await click(format)
      await dialog.getByLabel('输出尺寸', { exact: true }).selectOption('full')
      await click('预览本张')
      const backend = dialog.locator('.ex-precision-status')
      await expect(backend).toContainText(/CPU FP32|WebGPU/, wait)
      console.log(format, await backend.innerText())
      await click('放大检查')
      const inspector = page.locator('.ep-dialog')
      const output = inspector.locator('canvas')
      await expect(output).toBeVisible(wait)
      await btn('100%', inspector).click()
      await expect(output).toHaveAttribute('data-actual', 'true')
      proofs[format] = await sample(output, size)
      await page.keyboard.press('Escape')
      assert.deepEqual(await readdir(dir), [])
      await click('导出 1 张')
      await expect(dialog.locator('.ex-status')).toContainText('已导出 1 张照片', wait)
      await click('完成')
      const names = await readdir(dir)
      assert.equal(names.length, 1)
      files[format] = join(dir, names[0])
    }
    console.log('export', { linear: reads.length, ordinary, revisions })
    assert.equal(ordinary, 0)
    assert.equal(reads.length, 1, 'One application linear decode for edits, inspection, proofs and files')
    // Reset and reapply keep the same source, backend and noise mode.
    // The diagnostics bridge should log that route once, never the knots.
    const { events } = await page.evaluate(() => window.imageStride.diagnostics('view'))
    const records = events.map(line => JSON.parse(line))
    const previews = records.filter(r => r.event === 'precision.preview' && r.format === 'raw')
    assert.equal(previews.length, 1)
    assert.equal(previews[0].repeat, 1)
    assert.ok(records.some(r => r.event === 'precision.output' && r.format === 'raw'))
    assert.ok(records.some(r => r.event === 'export.done'))
    assert.ok(!events.join('').includes(basename(source)))
    assert.ok(!records.some(r => Object.hasOwn(r, 'curves') || Object.hasOwn(r, 'luma')))
    console.log('RAW preview route events', previews.length, previews[0].backend)
  })
  assert.deepEqual(await fingerprint(source), before)
  const entries = await readdir(ctx.profile, { recursive: true })
  assert.ok(!entries.some(name => name.includes('last-raw') || /[.]rgb16$/i.test(name)))
  // Independent reference decode after Electron exits, excluded from its read count.
  const frame = await decodeRawLinear(source)
  assert.deepEqual(frame.variant, reads[0].variant)
  const input = fromRawFrame(frame)
  const proxy = readProxy(makeProxy(input, Math.max(samples.after.width, samples.after.height)))
  for (const [name, patch] of Object.entries(samples)) {
    const base = name.startsWith('base') || name === 'original'
    const surface = ['base', 'after'].includes(name) ? proxy : input
    compare(name, patch.pixels, reference(surface, patch, base ? blank() : contrast))
  }
  const expected = reference(input, proofs.TIFF)
  const tiff = await tiffPatch(files.TIFF, proofs.TIFF)
  compare('TIFF', tiff, expected, 16)
  compare('TIFF proof', proofs.TIFF.pixels, tiff)
  if (!external) {
    const bytes = await readFile(files.PNG)
    assert.ok(bytes.includes('iCCP'))
    const png = await readPng16(new Blob([bytes]), ...size)
    compare('PNG', png.data, expected, 16)
    compare('PNG proof', proofs.PNG.pixels, png.data)
    const jpeg = await readFile(files.JPEG)
    assert.equal(jpeg.readUInt16BE(0), 0xffd8)
    assert.ok(jpeg.includes('ICC_PROFILE\0') && jpeg.includes(outputSrgbIcc))
    const sof = jpeg.indexOf(Buffer.from([0xff, 0xc0]))
    assert.ok(sof > 0)
    assert.equal(jpeg[sof + 4], 8)
    assert.deepEqual([jpeg.readUInt16BE(sof + 7), jpeg.readUInt16BE(sof + 5)], size)
    compare('JPEG', proofs.JPEG.pixels, expected)
  }
}

await run()
if (process.env.IMAGESTRIDE_TEST_RW2) await run(process.env.IMAGESTRIDE_TEST_RW2)
