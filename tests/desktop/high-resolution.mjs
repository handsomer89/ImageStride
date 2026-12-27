// node tests/desktop/high-resolution.mjs [ImageStride.exe|-] [--size=24|45|both]
//   [--input=png|dng|both] [--output=png|jpeg|both] [--fixtures-only]
// Use fresh offline catalogs and close each application before the next sensor.
// No model, personal source, paid export, or installed application profile.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir, open, stat, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { parseArgs } from 'node:util'
import { PNG } from 'pngjs'
import {
  inspectLossless,
  meter,
  selection,
  sizes,
  writeChart,
  scanPng,
} from '../fixtures/resolution-chart.mjs'
import { expect, session, workspace, openModels } from './session.mjs'

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    size: { type: 'string', default: 'both' },
    input: { type: 'string', default: 'both' },
    output: { type: 'string', default: 'both' },
    'fixtures-only': { type: 'boolean', default: false },
    denoise: { type: 'string' },
  },
})
assert.ok(positionals.length <= 1, '只可指定一个 ImageStride.exe 路径')
const executable = positionals[0] ?? '-'
function selected(name, options) {
  const value = values[name]
  if (value === 'both') return options
  assert.ok(options.includes(value), '不支持 --' + name + '=' + value)
  return [value]
}
const dimensions = selected('size', Object.keys(sizes))
const inputs = selected('input', ['png', 'dng'])
const formats = selected('output', ['png', 'jpeg'])
const noise = values.denoise
if (noise) {
  assert.ok(['denoise', 'drunet'].includes(noise), '使用 --denoise=denoise 或 --denoise=drunet')
  assert.ok(formats.includes('png') && !values['fixtures-only'])
}
const wait = { timeout: 180000 }

async function fingerprint(path) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  const { mtimeMs, size } = await stat(path)
  return { sha256: hash.digest('hex'), mtimeMs, size }
}

// Sample the simultaneous app working set. Do not add process lifetime peaks
// taken at different times, or include the test harness/JPEG verification.
async function track(app, report, run) {
  let phase = 'idle',
    pending
  const stats = (report.memory = { intervalMs: 150, samples: 0, peakMiB: 0, phases: {} })
  async function sample(label) {
    const kib = await app.evaluate(({ app }) =>
      app.getAppMetrics().reduce((sum, p) => sum + p.memory.workingSetSize, 0),
    )
    const mib = Math.round(kib / 1024)
    stats.samples++
    stats.peakMiB = Math.max(stats.peakMiB, mib)
    stats.phases[label] = Math.max(stats.phases[label] ?? 0, mib)
  }
  await sample(phase)
  const timer = setInterval(() => {
    pending ??= sample(phase)
      .catch(() => {
        stats.missed = (stats.missed ?? 0) + 1
      })
      .finally(() => {
        pending = undefined
      })
  }, stats.intervalMs)
  try {
    await run(async (label, fn) => {
      phase = label
      const t = performance.now()
      try {
        await fn()
      } finally {
        report.ms[label] = Math.round(performance.now() - t)
        await pending
        await sample(label)
        console.log(report.id, label, report.ms[label] + ' ms', stats.phases[label] + ' MiB')
      }
    })
  } finally {
    clearInterval(timer)
    await pending
  }
}

async function deliver({ page, btn, choose }, folder, format, name = format === 'png' ? 'local' : 'tone') {
  await choose([folder])
  await page.locator('.export-action').click()
  const dialog = page.getByRole('dialog', { name: '导出照片' })
  await btn('选择文件夹', dialog).click()
  const choice = btn(format.toUpperCase(), dialog)
  await choice.click()
  await expect(choice).toHaveAttribute('aria-pressed', 'true')
  if (format === 'jpeg') {
    await dialog.getByRole('checkbox', { name: '限制文件大小' }).uncheck()
    const quality = dialog.getByRole('slider', { name: '图片质量' })
    await quality.press('End')
    await expect(quality).toHaveValue('100')
  }
  const size = dialog.getByLabel('输出尺寸', { exact: true })
  await size.selectOption('full')
  await expect(size).toHaveValue('full')
  await dialog.getByLabel('文件命名').selectOption('base')
  await dialog.getByRole('textbox').fill(name)
  await btn('导出 1 张', dialog).click()
  const done = btn('完成', dialog)
  await expect(done.or(btn('重试失败项', dialog))).toBeVisible(wait)
  assert.ok(await done.isVisible(), await dialog.locator('.ex-status').innerText())
  await done.click()
  await expect(dialog).toBeHidden()
}

async function exercise(options, source, chart, folder, report) {
  const { page, btn, canvas, choose, panel, numeric, openDevelop } = options
  const title = page.locator('.isv-meta')
  const ready = async () => {
    await expect(page.locator('.stage-progress')).toBeHidden(wait)
    await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible(wait)
  }
  await track(options.app, report, async (stage) => {
    await stage('import', async () => {
      await choose([source])
      await page.keyboard.press('Control+o')
      await expect(title).toContainText(basename(source), wait)
      await expect(title).toContainText(chart.width + ' × ' + chart.height, wait)
      await expect(canvas).toBeVisible(wait)
      await ready()
      if (chart.input === 'dng') {
        await panel('调色')
        await openDevelop('RAW 影调')
        await expect(page.locator('.ac-profile')).toBeVisible()
      }
      report.preview = await canvas.evaluate((c) => [c.width, c.height])
      assert.ok(report.preview[0] > 0 && report.preview[1] > 0)
    })
    const local = page.locator('.local-panel')
    const exposure = local.getByRole('slider', { name: '曝光', exact: true })
    await stage('mask', async () => {
      await panel('局部')
      await expect(btn('径向渐变', local)).toHaveAttribute('aria-pressed', 'true')
      await expect(btn('显示蒙版', local)).toHaveAttribute('aria-pressed', 'false')
      await numeric('水平半径', selection.rx)
      await numeric('垂直半径', selection.ry)
      await numeric('羽化', 0)
      await numeric('曝光', selection.ev)
      await ready()
    })
    if (formats.includes('png')) await stage('png', () => deliver(options, folder, 'png'))
    await stage('undo', async () => {
      for (const [key, value] of [
        ['z', 0],
        ['y', selection.ev],
        ['z', 0],
      ]) {
        await page.keyboard.press('Control+' + key)
        await expect(exposure).toHaveValue(String(value))
      }
      await expect(local.getByRole('slider', { name: '水平半径' })).toHaveValue(String(selection.rx))
      await ready()
    })
    if (noise) {
      await stage('denoise-preview', async () => {
        const dialog = await openModels(page)
        await btn('算法选择', dialog).click()
        await btn(noise === 'denoise' ? 'NAFNet' : 'DRUNet', dialog.locator('[data-feature="noise"]')).click()
        await btn('关闭', dialog).click()
        await panel('调色')
        await openDevelop('细节 · 降噪')
        await btn('自动降噪', page.locator('.ac-noise')).click()
        await expect(page.getByRole('slider', { name: 'AI 降噪强度', exact: true })).toHaveValue('60')
        await ready()
        const saved = await page.evaluate(async () => {
          const lib = await window.imageStride.load()
          const p = lib.projects.find((p) => p.id === lib.active)
          return p.photos.find((row) => row.id === p.current).edit.develop
        })
        assert.equal(saved.model, noise)
        assert.equal(saved.neural, 60)
      })
      await stage('denoise-output', () => deliver(options, folder, 'png', 'denoised'))
      await page.keyboard.press('Control+z')
      await ready()
    }
    await stage('tone', async () => {
      await panel('调色')
      await numeric('曝光', 0.5)
      await ready()
    })
    if (formats.includes('jpeg')) await stage('jpeg', () => deliver(options, folder, 'jpeg'))
  })
}

// Decode only once after app memory sampling stops. Export only the 80x80
// crops, without inheriting the full source bitmap's stride.
async function inspectJpeg(app, path, chart) {
  const fd = await open(path, 'r')
  try {
    const magic = Buffer.alloc(4)
    await fd.read(magic, 0, 2, 0)
    await fd.read(magic, 2, 2, (await fd.stat()).size - 2)
    assert.equal(magic.toString('hex'), 'ffd8ffd9')
  } finally {
    await fd.close()
  }
  const { boxes, measure, result } = meter(chart)
  const { size, patches } = await app.evaluate(
    ({ nativeImage }, { path, boxes }) => {
      const image = nativeImage.createFromPath(path)
      const patches = boxes.map(({ x, y }) =>
        image.crop({ x, y, width: 80, height: 80 }).toPNG().toString('base64'),
      )
      return { size: image.getSize(), patches }
    },
    { path, boxes },
  )
  assert.deepEqual(size, { width: chart.width, height: chart.height })
  patches.forEach((encoded, i) => {
    const { width, height, data } = PNG.sync.read(Buffer.from(encoded, 'base64'))
    assert.deepEqual([width, height], [80, 80])
    for (let n = 0; n < 6400; n++) measure(i, n % 80, Math.floor(n / 80), data[4 * n + 1])
  })
  const levels = result()
  assert.ok(Math.abs(levels.centre - levels.reference) <= 3, '撤销局部调整后仍有明暗差')
  assert.ok(levels.reference > (chart.input === 'png' ? 106 : 130), '全局曝光未生效')
  return levels
}

async function stripDeviation(file, chart) {
  let n = 0,
    sum = 0,
    sum2 = 0
  const left = Math.floor(chart.width / 5)
  await scanPng(file, chart, (bytes, y, step) => {
    if (y < 128 || y >= chart.height - 128) return
    for (let x = left + 12; x < left + 116; x++) {
      const v = bytes[x * step + 1]
      sum += v
      sum2 += v * v
      n++
    }
  })
  return { mean: sum / n, deviation: Math.sqrt(sum2 / n - (sum / n) ** 2) }
}

for (const size of dimensions)
  for (const input of inputs) {
    const chart = { ...sizes[size], input, noise }
    const id = 'resolution-' + size + '-' + input + (noise ? '-' + noise : '')
    const ctx = await workspace(id, noise ? [noise] : [])
    const source = join(ctx.work, 'chart-' + size + '.' + input)
    const folder = join(ctx.work, 'out')
    await mkdir(folder)
    const report = { id, chart, ms: {}, fixturesOnly: values['fixtures-only'], passed: false }
    try {
      const start = performance.now()
      await writeChart(source, chart)
      report.ms.chart = Math.round(performance.now() - start)
      report.source = await fingerprint(source)
      if (report.fixturesOnly) {
        let path = source
        if (input === 'dng') {
          const {
            default: { decodeRaw },
          } = await import('../../desktop/raw.cjs')
          path = join(folder, 'decoded.png')
          await writeFile(path, await decodeRaw(source), { flag: 'wx' })
        }
        report.control = await inspectLossless(path, chart, false)
      } else {
        await session(
          ctx,
          async (options) => {
            await exercise(options, source, chart, folder, report)
            if (formats.includes('jpeg'))
              report.jpeg = await inspectJpeg(options.app, join(folder, 'tone.jpg'), chart)
          },
          executable,
        )
        if (formats.includes('png')) report.png = await inspectLossless(join(folder, 'local.png'), chart)
        if (noise) {
          const before = await stripDeviation(join(folder, 'local.png'), chart)
          const after = await stripDeviation(join(folder, 'denoised.png'), chart)
          report.noise = { before, after }
          assert.ok(
            after.deviation < before.deviation * 0.98 && Math.abs(after.mean - before.mean) < 10,
            'AI 降噪未生效或明显改变亮度',
          )
        }
        if (report.png && report.jpeg)
          assert.ok(report.jpeg.reference > report.png.reference + 8, '全局曝光未应用')
      }
      assert.deepEqual(await fingerprint(source), report.source, '原始文件被修改')
      report.passed = true
    } catch (error) {
      report.error = String(error)
      throw error
    } finally {
      await writeFile(join(ctx.work, 'report.json'), JSON.stringify(report, null, 2))
      console.log(report)
    }
  }
