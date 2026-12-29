// Run from the repository after a desktop build. The two local RAW samples,
// isolated application profile, report and JPEGs stay out of version control.
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, open, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, expect as baseExpect } from '@playwright/test'
import { acceptAgreement, openTestProject } from './accept-agreement.mjs'
import { openDevelop, openHardware } from './session.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
const executablePath = process.argv[2] ? resolve(process.argv[2]) : undefined
await access(executablePath || join(root, 'dist/windows/index.html'))
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
const files = ['sample0.CR2', 'sample2.NEF']
const sources = files.map((name) => join(local, 'raw-lab', name))
const sourceStats = async () =>
  Promise.all(
    sources.map(async (path) => {
      const { size, mtimeMs } = await stat(path)
      return { name: basename(path), size, mtimeMs }
    }),
  )
const inputs = await sourceStats()
const work = await realpath(await mkdtemp(join(local, 'benchmark-')))
const profile = join(work, 'profile')
const output = join(work, '成片')
await mkdir(profile)
await mkdir(output)
const expect = baseExpect.configure({ timeout: 60_000 })
const round = (n) => Math.round(n * 10) / 10
const report = {
  started: new Date().toISOString(),
  mode: executablePath ? 'packaged' : 'source',
  inputs,
  timings: [],
  devices: {},
  passed: false,
  units: 'ms',
  methodology: [
    'eventMs 从真实快捷键、单击或数值框回车事件，到页面首次在动画帧中观察到对应结果。不是独立着色器耗时。',
    'wallMs 包含 Playwright 执行、输入或点击、等待下一帧、像素采样和跨进程传输。像素变化按 64 × 64 缩略图 RGB 差计算。',
    '首次导入统计两张缩略图就绪和首张预览就绪。切片包含取片、解码和预览。导出从确认按钮到写完两张 JPEG 的界面提示。',
    'GPU 计数取自程序会话统计，不能当作屏幕帧率。新应用库不等于清空系统磁盘缓存。',
  ],
}
console.log('RAW 测试目录', work)

// Time the real input and the rendered UI on the renderer's monotonic clock.
// No app state or processing functions are injected. Retain only aggregate deltas.
async function measure(page, test, action) {
  const probe = await page.evaluateHandle(
    ({ kind, name, label, value, files }) => {
      const canvas = () => document.querySelector('.isv-photo canvas')
      const sample = () => {
        const context = new OffscreenCanvas(64, 64).getContext('2d', { willReadFrequently: true })
        context.drawImage(canvas(), 0, 0, 64, 64)
        return context.getImageData(0, 0, 64, 64).data
      }
      const before = kind === 'adjust' ? sample() : null
      const event = kind === 'import' || kind === 'adjust' ? 'keydown' : 'click'
      const end = new Promise((resolve) => {
        const begin = (e) => {
          if (kind === 'import' && !(e.ctrlKey && e.key.toLowerCase() === 'o')) return
          if (kind === 'adjust' && e.key !== 'Enter') return
          const start = performance.now()
          window.removeEventListener(event, begin, true)
          const result = {}
          const tick = () => {
            const ms = performance.now() - start
            if (ms > 180000) return resolve({ error: '等待画面更新超时' })
            if (kind === 'export') {
              const status = document.querySelector('.ex-status')?.textContent
              if (status?.includes('失败')) return resolve({ error: status })
              if (!status?.includes('已导出 2 张照片')) return requestAnimationFrame(tick)
            } else {
              if (kind === 'import' && result.thumbnailsMs == null) {
                const names = [...document.querySelectorAll('.fs-photo')].map((b) =>
                  b.getAttribute('aria-label'),
                )
                if (!files.every((file) => names.includes(file))) return requestAnimationFrame(tick)
                result.thumbnailsMs = ms
              }
              const meta = document.querySelector('.isv-meta')?.textContent
              if (!meta?.includes(name) || !canvas()?.width ||
                  document.querySelector('.isv-precision[aria-busy=true]')) return requestAnimationFrame(tick)
              if (kind === 'adjust') {
                const slider = document.querySelector('input[type=range][aria-label="' + label + '"]')
                if (!slider || Number(slider.value) !== value) return requestAnimationFrame(tick)
              }
              result.preview = [canvas().width, canvas().height]
              const box = canvas().getBoundingClientRect()
              result.physical = [box.width, box.height].map(n => Math.round(n * devicePixelRatio))
              result.window = [innerWidth, innerHeight].map(n => Math.round(n * devicePixelRatio))
              const dimensions = document.querySelector('.isv-meta span:last-child')?.textContent
              result.full = dimensions
                ?.match(/(\d+)\s*×\s*(\d+)/)
                ?.slice(1)
                .map(Number)
            }
            // Wait one more animation frame before sampling the committed canvas.
            requestAnimationFrame(() => {
              if (before) {
                const after = sample()
                let sum = 0,
                  changed = 0
                for (let i = 0; i < after.length; i += 4) {
                  const d =
                    Math.abs(after[i] - before[i]) +
                    Math.abs(after[i + 1] - before[i + 1]) +
                    Math.abs(after[i + 2] - before[i + 2])
                  sum += d
                  if (d >= 3) changed++
                }
                if (!changed) return requestAnimationFrame(tick)
                result.meanDelta = sum / (64 * 64 * 3)
                result.changedPercent = (changed * 100) / (64 * 64)
              }
              result.eventMs = performance.now() - start
              resolve(result)
            })
          }
          requestAnimationFrame(tick)
        }
        window.addEventListener(event, begin, true)
      })
      return { end }
    },
    { ...test, files },
  )
  const start = performance.now()
  let watchdog
  try {
    const timeout = new Promise((_, reject) => {
      watchdog = setTimeout(() => reject(new Error('未观察到操作完成 ' + test.kind)), 190_000)
    })
    await action()
    const result = await Promise.race([probe.evaluate((p) => p.end), timeout])
    assert.ok(!result.error, result.error)
    const row = { ...test, ...result, wallMs: performance.now() - start }
    for (const [key, n] of Object.entries(row))
      if (typeof n === 'number' && key !== 'value') row[key] = round(n)
    report.timings.push(row)
    console.log(JSON.stringify(row))
    if (test.kind === 'adjust') assert.ok(result.changedPercent > 0, '调参后预览像素没有变化')
    return row
  } finally {
    clearTimeout(watchdog)
    await probe.dispose()
  }
}

async function device(page, stage) {
  const { info, backend } = await openHardware(page)
  const lines = await info.locator('p').allTextContents()
  const count = lines.join(' ').match(/GPU 预览\s*(\d+)\s*次/)
  const exportCount = lines.join(' ').match(/GPU 导出\s*(\d+)\s*\/\s*(\d+)/)
  assert.ok(count, '未找到 GPU 处理计数')
  report.devices[stage] = {
    backend,
    renderer: lines[0],
    gpuPreviews: Number(count[1]),
    gpuExports: exportCount ? Number(exportCount[1]) : null,
    totalExports: exportCount ? Number(exportCount[2]) : null,
    detail: lines[1],
  }
  console.log(stage, report.devices[stage])
  await page.keyboard.press('Escape')
  await expect(info).toBeHidden()
}

// Read just the JPEG header through SOF; no exported image data enters the report.
async function jpegSize(path) {
  const file = await open(path, 'r')
  try {
    const header = Buffer.alloc(10)
    await file.read(header, 0, 2, 0)
    assert.equal(header.readUInt16BE(), 0xffd8)
    let pos = 2
    while ((await file.read(header, 0, 10, pos)).bytesRead === 10) {
      assert.equal(header[0], 0xff)
      if ([0xc0, 0xc1, 0xc2].includes(header[1])) return [header.readUInt16BE(7), header.readUInt16BE(5)]
      assert.notEqual(header[1], 0xda)
      pos += header.readUInt16BE(2) + 2
    }
    throw new Error('JPEG 不含完整尺寸记录')
  } finally {
    await file.close()
  }
}

async function run(application) {
  const meta = await application.evaluate(
    ({ app, dialog }, { sources, output }) => {
      // Use native IPC and actual local I/O, replacing only the chooser.
      dialog.showOpenDialog = async (_window, options) => {
        if (options.properties.includes('openDirectory') && options.title === '选择导出文件夹')
          return { canceled: false, filePaths: [output] }
        if (options.properties.includes('openFile') && options.properties.includes('multiSelections'))
          return { canceled: false, filePaths: sources }
        throw new Error('测试中出现非预期的选择窗口')
      }
      return { profile: app.getPath('userData'), packaged: app.isPackaged, version: app.getVersion() }
    },
    { sources, output },
  )
  assert.equal(relative(profile, await realpath(meta.profile)), '')
  assert.equal(meta.packaged, !!executablePath)
  report.version = meta.version
  const page = await application.firstWindow({ timeout: 35_000 })
  page.setDefaultTimeout(60_000)
  const errors = []
  let external = 0
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (req) => {
    if (/^https?:/i.test(req.url())) external++
  })
  page.on('websocket', () => {
    external++
  })
  await page.context().setOffline(true)
  await acceptAgreement(page, application)
  await openTestProject(page)
  report.offline = await page.evaluate(() => !navigator.onLine)
  assert.ok(report.offline)
  await expect(page.locator('.isv-photo canvas').first()).toBeVisible()
  const photo = (name) => page.getByRole('button', { name, exact: true })
  await device(page, 'before')
  await measure(page, { kind: 'import', name: files[0] }, () => page.keyboard.press('Control+o'))
  for (const [i, name] of files.entries()) {
    if (i) await measure(page, { kind: 'switch', name }, () => photo(name).click())
    await openDevelop(page, '白平衡')
    await openDevelop(page, '光线')
    for (const [label, value] of [
      ['曝光', 0.35],
      ['色温', 22],
      ['曝光', 0.15],
      ['色温', 8],
      ['曝光', 0.45],
      ['色温', 17],
    ]) {
      const field = page.getByLabel(label + '数值', { exact: true })
      await measure(page, { kind: 'adjust', name, label, value }, async () => {
        await field.fill(String(value))
        await field.press('Enter')
      })
    }
  }
  for (const name of files) await measure(page, { kind: 'switch', name }, () => photo(name).click())
  await device(page, 'afterAdjustments')
  await photo(files[0]).click({ modifiers: ['Control'] })
  await expect(page.locator('.fs-item[data-selected=true]')).toHaveCount(2)
  await page.locator('.export-action').click()
  const modal = page.getByRole('dialog', { name: '导出照片' })
  await modal.getByRole('button', { name: '选择文件夹' }).click()
  await expect(modal.getByText(output, { exact: true })).toBeVisible()
  await expect(modal.getByLabel('输出尺寸')).toHaveValue('full')
  report.jpegQuality = Number(await modal.getByRole('slider', { name: '图片质量' }).inputValue())
  await measure(page, { kind: 'export', count: 2 }, () =>
    modal.getByRole('button', { name: '导出 2 张' }).click(),
  )
  await modal.getByRole('button', { name: '完成', exact: true }).click()
  await device(page, 'afterExport')
  const entries = files.map((name) => basename(name, extname(name)) + '_精修.jpg')
  assert.deepEqual((await readdir(output)).sort(), [...entries].sort())
  report.outputs = []
  for (const [i, entry] of entries.entries()) {
    const size = await jpegSize(join(output, entry))
    assert.deepEqual(size, report.timings.find((row) => row.name === files[i]).full)
    report.outputs.push({ name: entry, size })
  }
  assert.deepEqual(await sourceStats(), inputs)
  assert.deepEqual(errors, [])
  report.externalRequests = external
  assert.equal(external, 0)
}

let application
try {
  application = await _electron.launch({
    cwd: root,
    executablePath,
    artifactsDir: work,
    args: [...(executablePath ? [] : ['.']), '--user-data-dir=' + profile],
    timeout: 45_000,
  })
  await run(application)
  report.passed = true
  console.log('两张全尺寸导出校验通过', report.outputs)
} catch (error) {
  report.error = error.message
  throw error
} finally {
  await writeFile(join(work, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  if (report.passed) await application.close()
  else if (application) await application.evaluate(({ app }) => app.exit(1)).catch(() => {})
}
