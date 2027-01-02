// A reproducible 24 MP workload. The enlarged bundled image exercises memory
// and export dimensions. It is not a test of real restoration quality.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, realpath, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { totalmem } from 'node:os'
import { fileURLToPath } from 'node:url'
import { prime } from './model-cache.mjs'
import { importLooks, noiseLook } from '../fixtures/portrait-look.mjs'
import { offlineHub, openDevelop, openHardware, readRenderer } from './session.mjs'
import { _electron, expect as baseExpect } from '@playwright/test'
import { acceptAgreement, openTestProject } from './accept-agreement.mjs'
import { createInterface } from 'node:readline'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
const work = await mkdtemp(join(local, 'perf-portrait-'))
const source = join(work, 'portrait-24mp.jpg')
const expect = baseExpect.configure({ timeout: 60000 })
const executablePath = process.argv[2] && process.argv[2] !== '-' ? resolve(process.argv[2]) : undefined
const runs = []
const fullLook = process.argv.includes('--look')
const studio = process.argv.includes('--studio')
const learned = fullLook || studio || process.argv.includes('--learned')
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
  await acceptAgreement(fixturePage, fixture)
  await openTestProject(fixturePage)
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
  const command = String.raw`
    $ErrorActionPreference="Stop"
    $category=[System.Diagnostics.PerformanceCounterCategory]::new('GPU Process Memory')
    while($true){
      $sample=$category.ReadCategory()['Dedicated Usage']
      if(!$sample){throw 'Cannot read WDDM process memory'}
      $values=@()
      foreach($s in $sample.Values) {
        if($s.InstanceName -match '^pid_([0-9]+)_' -and $s.RawValue -gt 0) {
          $values += $Matches[1]+":"+[long]$s.RawValue
        }
      }
      [Console]::WriteLine(($values -join ","))
      Start-Sleep -Milliseconds 100
    }`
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
    // A native inference utility process starts lazily after the first model request.
    // Ignore every PID outside this isolated Electron instance.
    let bytes = 0,
      native = 0
    for (const pair of n.split(',')) {
      const [id, value] = pair.split(':').map(Number)
      if (pids.has(id) && Number.isFinite(value)) {
        bytes += value
        if (pids.get(id)) native += value
      }
    }
    if (!bytes) return
    report.gpuSamples++
    if (native) report.nativeGpuSamples++
    report.nativeDedicatedMiB = Math.max(report.nativeDedicatedMiB ?? 0, Math.round(native / 1048576))
    report.dedicatedMiB = Math.max(report.dedicatedMiB ?? 0, Math.round(bytes / 1048576))
  })
  return counter
}
for (const compact of [false, true]) {
  const output = join(work, compact ? 'compact' : 'normal')
  await mkdir(output)
  await prime(
    join(work, compact ? 'low' : 'standard'),
    fullLook
      ? ['face', 'pose-heavy', 'abpn', 'yunet', 'segment', 'drunet']
      : learned
        ? [
            'face',
            'pose-heavy',
            'abpn',
            'smooth',
            'yunet',
            'matte',
            'segment',
            ...(studio ? ['drunet', 'depth-full'] : []),
          ]
        : ['face', 'pose-lite'],
  )
  const app = await launch(compact ? 'low' : 'standard', compact)
  let timer, counter
  const report = {
    learned,
    fullLook,
    compact,
    totalMiB: Math.round(totalmem() / 1048576),
    workingSetMiB: 0,
    gpuSamples: 0,
  }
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
    await acceptAgreement(page, app)
    await openTestProject(page)
    const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
    const preview = page.locator('.isv-photo canvas').first()
    await expect(preview).toBeVisible()
    report.device = await readRenderer(page)
    const pids = new Map()
    report.nativeGpuSamples = 0
    report.nativeProcessSeen = false
    report.processTypes = []
    report.nativeWorkingSetMiB = 0
    counter = measureGpu(pids, report)
    let sampling = false
    timer = setInterval(async () => {
      if (sampling) return
      sampling = true
      const stats = await app
        .evaluate(({ app }) =>
          app
            .getAppMetrics()
            .map((p) => [p.pid, p.memory.workingSetSize, p.type, p.name ?? p.serviceName ?? '']),
        )
        .catch(() => [])
      let sum = 0
      for (const [pid, ws, type, description] of stats) {
        const name = type + ' ' + description
        if (!report.processTypes.includes(name)) report.processTypes.push(name)
        const native = /推理|node\.mojom\.NodeService|NodeService|ImageStride/i.test(description)
        pids.set(pid, native)
        if (native) {
          report.nativeProcessSeen = true
          report.nativeWorkingSetMiB = Math.max(report.nativeWorkingSetMiB, Math.round(ws / 1024))
        }
        sum += ws
      }
      report.workingSetMiB = Math.max(report.workingSetMiB, Math.round(sum / 1024))
      sampling = false
    }, 100)
    await page.keyboard.press('Control+o')
    await expect(page.locator('.isv-meta')).toContainText('portrait-24mp.jpg')
    await expect(preview).toBeVisible()
    report.edge = await preview.evaluate((c) => c.width)
    const demand = await page.locator('.stage').evaluate(el =>
      Math.ceil(Math.min(el.clientWidth, el.clientHeight * 1.5) * devicePixelRatio / 64) * 64)
    const cap = compact || totalmem() < 20 * 1024 ** 3 ? 2048 : 3072
    assert.equal(report.edge, Math.min(cap, Math.max(1600, demand)))
    let t = Date.now()
    if (fullLook) {
      await offlineHub(app)
      await button('预设', page.locator('.tools')).click()
      const book = page.locator('.lb-book')
      await importLooks(book, noiseLook)
      const look = button(noiseLook.name, book)
      await expect(look).toBeVisible()
      t = Date.now()
      await look.click()
      await expect(look).toHaveAttribute('aria-pressed', 'true', { timeout: 120000 })
      await expect(book.locator('.lb-dependency')).toHaveCount(0)
      await button('关闭预设', book).click()
      await expect(book).toHaveCount(0)
      await expect(page.locator('.stage-progress')).toBeHidden({ timeout: 120000 })
      await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
      report.lookMs = Date.now() - t
      const state = await page.evaluate(async () => {
        const l = await window.imageStride.load()
        const project = l.projects.find((p) => p.id === l.active)
        const { edit: e } = project.photos.find((p) => p.id === project.current)
        return {
          faces: e.portrait?.landmarks.faces.length,
          body: e.portrait?.landmarks.bodies.length,
          wrinkle: e.garment?.wrinkles,
          repair: e.repair?.patches.length,
          brightness: e.develop?.brightDetail,
          noise: e.develop?.neural,
          model: e.develop?.model,
          guard: e.guard?.enabled,
          masks: e.semantic?.layers.length,
        }
      })
      assert.equal(state.faces, 1)
      assert.equal(state.model, 'drunet')
      assert.ok(
        state.body &&
          state.wrinkle &&
          state.repair &&
          state.brightness &&
          state.noise &&
          state.guard &&
          state.masks,
      )
      report.active = state
    } else {
      await button('人像').click()
      await expect(page.locator('.pt-status')).toHaveAccessibleDescription(/^1 张脸/)
      report.detectMs = Date.now() - t
      report.engine = await page.locator('.pt-status').innerText()
      const startedSkin = Date.now()
      await button('自然美肤').click()
      await expect(page.locator('.blocker')).toBeHidden()
      if (learned) {
        await expect(button('与经典对比')).toBeVisible()
        await expect(page.getByLabel('匀肤强度数值')).toBeVisible()
        report.skinMs = Date.now() - startedSkin
      }
      await button('面部重塑').click()
      for (const [name, value] of [
        ['瘦脸', 35],
        ['眼睛大小', 28],
        ['微笑', 15],
      ]) {
        const field = page.getByLabel(name + '数值', { exact: true })
        await field.fill(String(value))
        const guardStart = Date.now()
        await field.press('Enter')
        if (learned && name === '瘦脸') {
          await expect(page.locator('.guard-panel')).toHaveAttribute('data-state', 'ready')
          await expect(page.getByLabel('启用背景保护')).toBeChecked()
          // The first shape edit prepares its own matte in the same history step.
          if (studio) report.guardMs = Date.now() - guardStart
        }
      }
      if (studio) {
        const tLight = Date.now()
        await button('光影', page.locator('.panel-rail')).click()
        await button('棚拍布光').click()
        await button('冷暖双灯').click()
        await expect(button('打光与经典对比')).toBeVisible()
        report.lightingMs = Date.now() - tLight
        const tLens = Date.now()
        await button('镜头虚化').click()
        await button('生成镜头虚化').click()
        await expect(button('启用镜头虚化')).toHaveAttribute('aria-pressed', 'true')
        report.lensMs = Date.now() - tLens
        const tNoise = Date.now()
        await button('调色', page.locator('.panel-rail')).click()
        await openDevelop(page, '细节 · 降噪')
        await button('自动降噪').click()
        await expect(page.getByRole('slider', { name: 'AI 降噪强度' })).toHaveValue('60')
        await expect(page.locator('.stage-progress')).toBeHidden()
        report.noiseMs = Date.now() - tNoise
        await button('100% 对比').click()
        const noise = page.locator('.noise-review')
        await expect(button('应用', noise)).toBeEnabled()
        report.reviewMs = Date.now() - tNoise - report.noiseMs
        await button('取消', noise).click()
      } else if (learned) {
        const ai = Date.now()
        await button('局部').click()
        await button('识别人物与背景').click()
        await button('头发').click()
        const field = page.getByLabel('选区曝光数值')
        await field.fill('0.15')
        await field.press('Enter')
        await button('背景', page.locator('.panel-rail')).click()
        await button('一键抠图').click()
        await expect(button('纯色')).toHaveAttribute('aria-pressed', 'true')
        report.maskMs = Date.now() - ai
      }
    }
    await page.locator('.export-action').click()
    const dialog = page.getByRole('dialog', { name: '导出照片' })
    await button('选择文件夹', dialog).click()
    t = Date.now()
    await button('导出 1 张', dialog).click()
    await expect(button('完成', dialog)).toBeVisible({ timeout: studio || fullLook ? 240000 : 60000 })
    report.exportMs = Date.now() - t
    clearInterval(timer)
    counter?.kill()
    const [file] = await readdir(output)
    report.output = await app.evaluate(
      ({ nativeImage }, path) => nativeImage.createFromPath(path).getSize(),
      join(output, file),
    )
    assert.deepEqual(report.output, { width: 6000, height: 4000 })
    const receipt = dialog.locator('.ex-precision-status')
    await expect(receipt).toBeVisible()
    report.exportBackend = await receipt.innerText()
    if (!learned) assert.match(report.exportBackend, /CPU FP32 · 由 CPU 处理所选效果|WebGPU/)
    await button('完成', dialog).click()
    await openHardware(page)
    report.hardware = await page.locator('.device-info').innerText()
    assert.ok(report.hardware.includes('当前工作图 ' + report.edge + ' ×'))
    if (!learned) assert.match(report.hardware, /高精度 · (WebGPU|CPU)/)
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
