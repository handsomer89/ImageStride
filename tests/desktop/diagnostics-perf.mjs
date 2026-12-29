// After npm run build:editor, run node tests/desktop/diagnostics-perf.mjs
// Default order is off/default/default/off. --pair runs only the first pair.
// --single runs the normal editor once for a build-to-build comparison.
// --reverse swaps the modes to check for order effects.
// Use an idle host and the same display for each fresh, offline Electron profile.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { access, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { readCatalog } from '../../desktop/catalog-rows.cjs'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'
import { _electron } from '@playwright/test'
import { PNG } from 'pngjs'
import { acceptAgreement, openTestProject } from './accept-agreement.mjs'
import { root, openDevelop, expect } from './session.mjs'

const { values } = parseArgs({ options: { single: { type: 'boolean' }, pair: { type: 'boolean' }, reverse: { type: 'boolean' } } })
const pair = values.reverse ? ['default', 'off'] : ['off', 'default']
const order = values.single ? ['default'] : values.pair ? pair : pair.concat(pair.toReversed())
const count = 500, width = 384, height = 256, steps = 32, intervalMs = 200
const filename = (i) => 'bench-' + String(i).padStart(3, '0') + '.png'
const local = join(root, '.local')
await access(join(root, 'dist/windows/index.html'))
await access(join(root, 'desktop/diagnostics/events.cjs'))
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
const work = await mkdtemp(join(local, 'diagnostics-perf-'))
const photos = join(work, 'photos')
await mkdir(photos)
console.log('诊断对照目录', work)

// Generate once, outside all measurements. Unique names and pixel data go
// through the normal folder scanner, decoder, thumbnailer and SQLite store.
const image = new PNG({ width, height })
for (let n = 0; n < count; n++) {
  for (let y = 0, k = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      image.data[k++] = (x + n) & 255
      image.data[k++] = (y + (n >> 1)) & 255
      image.data[k++] = (y + (x >> 2) + n) & 255
      image.data[k++] = 255
    }
  }
  await writeFile(join(photos, filename(n)), PNG.sync.write(image, { filterType: 1, deflateLevel: 1 }))
}

const round = (v) => Math.round(v * 100) / 100
function distribution(values) {
  const a = values.toSorted((x, y) => x - y)
  const n = a.length
  assert.ok(n && a.every((v) => Number.isFinite(v) && v >= 0))
  return {
    n,
    median: round((a[Math.floor((n - 1) / 2)] + a[Math.floor(n / 2)]) / 2),
    p95: round(a[Math.ceil(n * 0.95) - 1]),
    max: round(a[n - 1]),
  }
}

// CPU time may be absent from Electron's Linux metrics. Read kernel counters
// from the driver, for Electron's own PID set only, never the test process.
const hz = process.platform === 'linux' ? Number(execFileSync('getconf', ['CLK_TCK'])) : 0
function readCpu({ cpu, pid, creationTime }) {
  if (!hz) {
    assert.ok(Number.isFinite(cpu.cumulativeCPUUsage), 'Electron 未提供累计 CPU 时间')
    return { id: pid + ':' + creationTime, ms: 1000 * cpu.cumulativeCPUUsage }
  }
  try {
    const stat = readFileSync('/proc/' + pid + '/stat', 'utf8')
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    // Fields 14, 15 and 22 are utime, stime and starttime in clock ticks.
    const ms = ((Number(fields[11]) + Number(fields[12])) * 1000) / hz
    return { id: pid + ':' + fields[19], ms }
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error
  }
}

async function measure(app, action) {
  const previous = new Map()
  const rss = []
  let cpu = 0, pending, failed
  async function sample() {
    const processes = await app.evaluate(({ app }) => app.getAppMetrics())
    rss.push(processes.reduce((total, p) => total + p.memory.workingSetSize, 0) / 1024)
    for (const p of processes) {
      const usage = readCpu(p)
      if (!usage) continue
      // Preserve the last sample from departed workers and count new workers
      // from creation. Very short-lived child processes can escape sampling.
      if (rss.length > 1) cpu += Math.max(0, usage.ms - (previous.get(usage.id) ?? 0))
      previous.set(usage.id, usage.ms)
    }
  }
  const stats = () => app.evaluate(() => global.diagnosticsStats())
  const before = await stats()
  await sample()
  const timer = setInterval(() => {
    pending ??= sample().catch((error) => { failed = error }).finally(() => { pending = undefined })
  }, intervalMs)
  const start = performance.now()
  let wallMs, result
  try {
    result = await action()
    wallMs = performance.now() - start
  } finally {
    clearInterval(timer)
    await pending
  }
  if (failed) throw failed
  await sample()
  const after = await stats()
  assert.ok(Number.isFinite(cpu) && Math.max(...rss) > 0)
  return {
    wallMs: round(wallMs),
    cpuMs: round(cpu),
    workingSetMiB: distribution(rss),
    log: { bytes: after.bytes - before.bytes, writes: after.writes - before.writes, before, after },
    ...result,
  }
}

// Capture the real input and the matching React DOM commit on one clock.
// In the strip also wait for the matching filename and preview canvas, so a
// burst of keys cannot skip decodes. Gallery selection needs no editor frame.
async function navigate(page, gallery) {
  const probe = await page.evaluateHandle(({ gallery, width }) => {
    const current = () => document.querySelector('.fs-rail [data-current=true]')
    const selection = [], preview = []
    let start, next, selected
    const key = (event) => {
      if (event.key !== 'ArrowRight') return
      start = performance.now()
      next = Number(current().getAttribute('aria-posinset')) + 1
      selected = false
    }
    const observer = new MutationObserver(() => {
      if (start === undefined) return
      const item = current()
      if (Number(item?.getAttribute('aria-posinset')) !== next) return
      if (!selected) selection.push(performance.now() - start)
      selected = true
      if (!gallery) {
        const name = item.querySelector('.fs-photo').getAttribute('aria-label')
        if (document.querySelector('.isv-meta span')?.textContent !== name ||
            document.querySelector('.isv-photo canvas')?.width !== width) return
        preview.push(performance.now() - start)
      }
      start = undefined
    })
    observer.observe(document.querySelector('.fs-rail'), {
      subtree: true, childList: true, attributes: true, attributeFilter: ['data-current'],
    })
    if (!gallery) observer.observe(document.querySelector('.stage'), { childList: true, subtree: true })
    window.addEventListener('keydown', key, true)
    return {
      ready: () => start === undefined,
      stop() {
        observer.disconnect()
        window.removeEventListener('keydown', key, true)
        return { selection, preview }
      },
    }
  }, { gallery, width })
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction((p) => p.ready(), probe, { timeout: 10000 })
  }
  const { selection, preview } = await probe.evaluate((p) => p.stop())
  await probe.dispose()
  assert.equal(selection.length, steps)
  assert.equal(preview.length, gallery ? 0 : steps)
  return { selectionMs: selection, previewMs: preview }
}

async function drag(app, page) {
  await openDevelop(page, '光线')
  const slider = page.getByRole('slider', { name: '曝光', exact: true })
  await slider.scrollIntoViewIfNeeded()
  const box = await slider.boundingBox()
  const x = (part) => box.x + box.width * part
  const y = box.y + box.height / 2
  await page.mouse.move(x(0.37), y)
  const probe = await slider.evaluateHandle((control) => {
    const canvasMs = [], frameMs = []
    let started, previous, frame, inputs = 0
    const tick = (t) => {
      if (previous !== undefined) frameMs.push(t - previous)
      previous = t
      frame = requestAnimationFrame(tick)
    }
    const input = () => {
      started = performance.now()
      if (++inputs === 1) frame = requestAnimationFrame(tick)
    }
    // Preview sets the backing width on each completed edit, even if the
    // dimensions have not changed. Observe only the visible photo canvas.
    const observer = new MutationObserver(() => {
      if (started === undefined) return
      canvasMs.push(performance.now() - started)
      started = undefined
    })
    observer.observe(document.querySelector('.isv-photo canvas'), { attributes: true, attributeFilter: ['width'] })
    control.addEventListener('input', input, true)
    return () => {
      control.removeEventListener('input', input, true)
      observer.disconnect()
      cancelAnimationFrame(frame)
      return { inputs, canvasMs, frameMs, exposure: control.valueAsNumber }
    }
  })
  // Take the final counter snapshot while the pointer is still held. The
  // final edit, autosave and normal application exit are separate boundaries.
  const exposure = await measure(app, async () => {
    await page.mouse.down()
    await page.mouse.move(x(0.68), y, { steps: 28 })
    await page.mouse.move(x(0.37), y, { steps: 28 })
    await page.mouse.move(x(0.68), y, { steps: 27 })
    return probe.evaluate((stop) => stop())
  })
  await page.mouse.up()
  await probe.dispose()
  assert.ok(exposure.inputs >= 80 && exposure.inputs <= 84)
  assert.ok(exposure.canvasMs.length >= exposure.inputs - 1 && exposure.frameMs.length)
  assert.notEqual(exposure.exposure, 0)
  return exposure
}

function checkProject(profile, exposure) {
  const index = new DatabaseSync(join(profile, 'library.sqlite3'), { readOnly: true })
  const { file } = index.prepare('SELECT file FROM project_index_v1 JOIN workspace_v1 ON project_index_v1.id=workspace_v1.active').get()
  index.close()
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const library = readCatalog(db).library
    const project = library.projects.find((p) => p.id === library.active)
    const current = project.photos.find((photo) => photo.id === project.current)
    assert.equal(project.photos.filter((p) => /^bench-\d{3}\.png$/.test(p.name)).length, count)
    assert.equal(current.name, filename(2 * steps))
    assert.equal(current.edit.values.exposure, exposure)
  } finally {
    db.close()
  }
}

async function checkLog(profile, mode, stats) {
  const directory = join(profile, 'asset-cache', 'diagnostics')
  const files = await readdir(directory).catch((error) => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  const events = {}
  let bytes = 0
  for (const file of files.filter((name) => /^events-[0-3]\.jsonl$/.test(name))) {
    const raw = await readFile(join(directory, file))
    bytes += raw.length
    for (const line of raw.toString('utf8').split('\n').filter(Boolean)) {
      const { event } = JSON.parse(line)
      events[event] = (events[event] ?? 0) + 1
    }
  }
  // A short fresh run fits well below the rotation budget. These are logical
  // JSONL bytes and writer batches, not filesystem block or device counters.
  assert.equal(stats.bytes, bytes)
  assert.equal(stats.queued, 0)
  assert.equal(stats.dropped, 0)
  if (mode === 'off') {
    assert.deepEqual(files, [])
    assert.equal(stats.writes, 0)
    assert.equal(stats.accepted, 0)
  } else {
    assert.equal(events['app.start'], 1)
    assert.equal(events['app.exit'], 1)
    assert.ok(stats.writes > 0)
  }
  return { bytes, events, stats }
}

async function run(mode, index) {
  const name = index + '-' + mode
  const profile = join(work, name)
  await mkdir(profile)
  const app = await _electron.launch({
    cwd: root,
    args: [
      join(root, 'tests/desktop/diagnostics-bench-fixture.cjs'),
      '--user-data-dir=' + profile,
      '--bench-diagnostics=' + mode,
    ],
    timeout: 45000,
  })
  const errors = []
  const phases = {}
  let saved
  try {
    const page = await app.firstWindow()
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('request', (req) => {
      if (/^(https?|wss?):/.test(req.url())) errors.push('检测到外部请求')
    })
    await app.evaluate(({ dialog, session }, directory) => {
      session.defaultSession.enableNetworkEmulation({ offline: true })
      session.fromPartition('imagestride-library').enableNetworkEmulation({ offline: true })
      dialog.showOpenDialog = async (_window, options) => {
        if (!options.properties.includes('openDirectory')) throw Error('预期导入文件夹')
        return { canceled: false, filePaths: [directory] }
      }
    }, photos)
    await page.setViewportSize({ width: 1440, height: 900 })
    assert.ok(await acceptAgreement(page, app))
    await openTestProject(page)
    const active = page.locator('.fs-rail .fs-item[data-current=true]')
    const editor = page.locator('.isv-meta span').first()
    const settled = () => expect(page.locator('.head-right .local')).toHaveText('已保存到本机')
    await expect(page.locator('.isv-photo canvas')).toBeVisible()
    await settled()
    const total = Number(await active.getAttribute('aria-setsize')) + count
    phases.import = await measure(app, async () => {
      await page.keyboard.press('Control+Shift+o')
      await page.waitForFunction(({ total, first, width }) =>
        document.querySelector('.fs-rail .fs-item[data-current=true]')?.getAttribute('aria-setsize') === total &&
        document.querySelector('.isv-meta span')?.textContent === first &&
        document.querySelector('.isv-photo canvas')?.width === width &&
        !document.querySelector('dialog.blocker'),
      { total: String(total), first: filename(0), width }, { timeout: 180000 })
    })
    await settled()
    phases.strip = await measure(app, () => navigate(page, false))
    await expect(editor).toHaveText(filename(steps))
    await page.locator('.fs-gallery-button').click()
    await expect(page.locator('.fs-gallery')).toBeVisible()
    phases.gallery = await measure(app, () => navigate(page, true))
    await expect(active.locator('.fs-photo')).toHaveAttribute('aria-label', filename(2 * steps))
    await page.locator('.fs-gallery-button').click()
    await expect(editor).toHaveText(filename(2 * steps))
    await settled()
    phases.drag = await drag(app, page)
    await settled()
    saved = await app.evaluate(() => global.diagnosticsStats())
    assert.deepEqual(errors, [])
  } finally {
    await app.close()
  }
  const quit = JSON.parse(await readFile(join(work, name + '.json'), 'utf8'))
  const log = await checkLog(profile, mode, quit)
  checkProject(profile, phases.drag.exposure)
  // A startup or 60 s timer may fire mid-drag. A record or write per input or
  // animation frame is always a regression, even when the file stays small.
  const { before, after } = phases.drag.log
  const eventsDuringDrag = after.accepted - before.accepted + after.coalesced - before.coalesced
  assert.ok(eventsDuringDrag < 4 && phases.drag.log.writes < 4, '拖动期间诊断活动异常频繁')
  return { name, mode, phases, saved, log, eventsDuringDrag }
}

function summary(runs) {
  const phase = (name) => runs.map((r) => r.phases[name])
  const metrics = {}
  for (const name of ['import', 'strip', 'gallery', 'drag']) {
    const rows = phase(name)
    const responses = {}
    for (const key of ['selectionMs', 'previewMs', 'canvasMs', 'frameMs']) {
      const times = rows.flatMap((row) => row[key] ?? [])
      if (times.length) responses[key] = distribution(times)
    }
    metrics[name] = {
      wallMs: distribution(rows.map((row) => row.wallMs)),
      cpuMs: distribution(rows.map((row) => row.cpuMs)),
      peakMiB: distribution(rows.map((row) => row.workingSetMiB.max)),
      ...responses,
      bytes: rows.map((row) => row.log.bytes),
      writes: rows.map((row) => row.log.writes),
    }
  }
  metrics.exit = runs.map((r) => ({
    bytes: r.log.bytes,
    writes: r.log.stats.writes,
    exitWrites: r.log.stats.writes - r.saved.writes,
    eventsDuringDrag: r.eventsDuringDrag,
  }))
  metrics.timedPhases = runs.map(({ phases }) => {
    const rows = Object.values(phases)
    return {
      wallMs: round(rows.reduce((sum, row) => sum + row.wallMs, 0)),
      cpuMs: round(rows.reduce((sum, row) => sum + row.cpuMs, 0)),
      peakMiB: Math.max(...rows.map((row) => row.workingSetMiB.max)),
    }
  })
  return metrics
}

const report = {
  started: new Date().toISOString(),
  inputs: { order, count, width, height, steps, intervalMs },
  methodology: [
    '每次新建资料库，导入相同的 500 张 PNG，保留内置样片。不清空操作系统缓存。',
    '导入从发送文件夹快捷键到总数和首张预览就绪。墙钟含自动化开销。各阶段分别统计，不含启动和退出。',
    '交互统计从真实按键到卡片选中及胶片条对应画布就绪，从曝光 input 到预览画布属性更新。另计拖动期间动画帧间隔，不测物理屏幕延迟。',
    '交互样本按模式合并，耗时及峰值按进程轮次汇总。中位数取中间值或中间两值均值，P95 取最近秩。轮次数少时 P95 即最大值。',
    'CPU 为 Electron 进程组累计 CPU 毫秒增量，可超过墙钟。工作集为各采样时刻同时驻留内存之和，共享页可能重复计算，短命进程和峰值可能漏采。',
    '日志统计为实际 JSONL 文件逻辑字节与批量写入次数。拖动统计在松手前结束，另留保存后及正常退出后的统计。未主动刷新日志。',
  ],
  runs: [],
}
for (const [index, mode] of order.entries()) {
  const row = await run(mode, index + 1)
  report.runs.push(row)
  console.log(row.name, JSON.stringify(summary([row])))
  report.summary = Object.fromEntries([...new Set(report.runs.map((r) => r.mode))].map(
    (key) => [key, summary(report.runs.filter((r) => r.mode === key))],
  ))
  await writeFile(join(work, 'report.json'), JSON.stringify(report, null, 2))
}
console.log('诊断对照汇总', JSON.stringify(report.summary, null, 2))
