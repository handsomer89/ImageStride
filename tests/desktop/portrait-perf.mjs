// A reproducible 24 MP workload. The enlarged bundled image exercises memory
// and export dimensions. It is not a test of real restoration quality.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, realpath, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { totalmem } from 'node:os'
import { fileURLToPath } from 'node:url'
import { _electron, expect as baseExpect } from '@playwright/test'
import { createInterface } from 'node:readline'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
const work = await mkdtemp(join(local, 'perf-portrait-'))
const source = join(work, 'portrait-24mp.jpg')
const expect = baseExpect.configure({ timeout: 60000 })
const executablePath = process.argv[2] ? resolve(process.argv[2]) : undefined
const runs = []
console.log('24 MP 人像实测', work)
function launch(profile, compact = false) {
  return _electron.launch({
    cwd: root,
    executablePath,
    timeout: 45000,
    args: [
      ...(executablePath ? [] : ['.']),
      '--user-data-dir=' + join(work, profile),
      ...(compact ? ['--compact-memory'] : []),
    ],
  })
}
const fixture = await launch('fixture')
try {
  const fixturePage = await fixture.firstWindow()
  await expect(fixturePage.locator('.isv-photo canvas').first()).toBeVisible()
  const jpeg = await fixture.evaluate(
    ({ nativeImage }, file) =>
      nativeImage
        .createFromPath(file)
        .resize({ width: 6000, height: 4000, quality: 'best' })
        .toJPEG(96)
        .toString('base64'),
    join(root, 'src/assets/summer.png'),
  )
  await writeFile(source, Buffer.from(jpeg, 'base64'))
} finally {
  await fixture.close()
}

// Windows WDDM dedicated allocations, summed only for this instance's PIDs.
// A driver can account shared surfaces more than once. Not a hardware minimum.
function measureGpu(pids, report) {
  if (process.platform !== 'win32') return
  assert.ok(pids.every(Number.isInteger))
  const command =
    '$ErrorActionPreference="Stop"; $ids=@(' +
    pids.join(',') +
    '); ' +
    'Get-Counter -Counter "\\GPU Process Memory(*)\\Dedicated Usage" -Continuous -SampleInterval 1 | ForEach-Object { ' +
    '$sum=0; foreach ($s in $_.CounterSamples) { if ($s.InstanceName -match "^pid_([0-9]+)_" -and $ids -contains [int]$Matches[1]) { $sum += $s.CookedValue } }; [Console]::WriteLine([long]$sum) }'
  const counter = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  counter.on('error', () => {
    report.counterUnavailable = true
  })
  counter.stderr.on('data', () => {
    report.counterUnavailable = true
  })
  createInterface({ input: counter.stdout }).on('line', (n) => {
    if (!Number.isFinite(Number(n)) || Number(n) <= 0) return
    report.gpuSamples++
    report.dedicatedMiB = Math.max(report.dedicatedMiB ?? 0, Math.round(Number(n) / 1048576))
  })
  return counter
}
for (const compact of [false, true]) {
  const output = join(work, compact ? 'compact' : 'normal')
  await mkdir(output)
  const app = await launch(compact ? 'low' : 'standard', compact)
  let timer, counter
  const report = { compact, totalMiB: Math.round(totalmem() / 1048576), workingSetMiB: 0, gpuSamples: 0 }
  try {
    await app.evaluate(
      ({ dialog }, { source, output }) => {
        dialog.showOpenDialog = async (_w, options) => ({
          canceled: false,
          filePaths: [options.title === '选择导出文件夹' ? output : source],
        })
      },
      { source, output },
    )
    const page = await app.firstWindow()
    page.setDefaultTimeout(60000)
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
    const preview = page.locator('.isv-photo canvas').first()
    await expect(preview).toBeVisible()
    report.device = await page.locator('.device-chip').getAttribute('title')
    counter = measureGpu(await app.evaluate(({ app }) => app.getAppMetrics().map((p) => p.pid)), report)
    timer = setInterval(async () => {
      const ram = await app
        .evaluate(({ app }) => app.getAppMetrics().reduce((n, p) => n + p.memory.workingSetSize, 0))
        .catch(() => 0)
      report.workingSetMiB = Math.max(report.workingSetMiB, Math.round(ram / 1024))
    }, 200)
    await page.keyboard.press('Control+o')
    await expect(page.locator('.isv-meta')).toContainText('portrait-24mp.jpg')
    await expect(preview).toBeVisible()
    report.edge = await preview.evaluate((c) => c.width)
    assert.equal(report.edge, compact || totalmem() < 20 * 1024 ** 3 ? 2048 : 3072)
    let t = Date.now()
    await button('人像').click()
    await expect(page.locator('.pt-status')).toContainText('1 张脸')
    report.detectMs = Date.now() - t
    report.engine = await page.locator('.pt-status').innerText()
    await button('自然美肤').click()
    await button('面部重塑').click()
    for (const [name, value] of [
      ['瘦脸', 35],
      ['眼睛大小', 28],
      ['微笑', 15],
    ]) {
      const field = page.getByLabel(name + '数值', { exact: true })
      await field.fill(String(value))
      await field.press('Enter')
    }
    await page.locator('.export-action').click()
    const dialog = page.getByRole('dialog', { name: '导出照片' })
    await button('选择文件夹', dialog).click()
    t = Date.now()
    await button('导出 1 张', dialog).click()
    await expect(button('完成', dialog)).toBeVisible()
    report.exportMs = Date.now() - t
    clearInterval(timer)
    counter?.kill()
    const [file] = await readdir(output)
    report.output = await app.evaluate(
      ({ nativeImage }, path) => nativeImage.createFromPath(path).getSize(),
      join(output, file),
    )
    assert.deepEqual(report.output, { width: 6000, height: 4000 })
    await button('完成', dialog).click()
    await button('硬件加速').click()
    report.hardware = await page.locator('.device-info').innerText()
    if (/NVIDIA/.test(report.device)) assert.match(report.hardware, /GPU 1 \/ 1/)
    report.passed = true
  } finally {
    clearInterval(timer)
    counter?.kill()
    runs.push(report)
    await writeFile(join(work, 'report.json'), JSON.stringify(runs, null, 2))
    console.log(report)
    if (report.passed) await app.close()
    else await app.evaluate(({ app }) => app.exit(1)).catch(() => {})
  }
}
